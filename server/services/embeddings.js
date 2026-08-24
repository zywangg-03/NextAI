import { createHash } from "node:crypto";
import { OpenAIEmbeddings } from "@langchain/openai";
import { fetch as undiciFetch, ProxyAgent } from "undici";
import { assertOpenAIConfigured, config } from "../config/index.js";

const cache = new Map();
const inFlight = new Map();
let embeddingClient;
let cacheGeneration = 0;

const counters = {
  hits: 0,
  misses: 0,
  apiCalls: 0,
  savedCalls: 0,
  savedEmbeddings: 0,
  inFlightHits: 0,
  evictions: 0,
};

function normalizedText(text, label = "text") {
  if (typeof text !== "string") throw new TypeError(`${label} must be a string.`);
  const normalized = text.normalize("NFKC").replace(/\s+/gu, " ").trim();
  if (!normalized) throw new RangeError(`${label} must not be empty.`);
  return normalized;
}

function cacheKey(text) {
  return createHash("sha256").update(`embedding:${config.embeddingModel}\u0000${text}`).digest("hex");
}

function cachedVector(key) {
  if (!cache.has(key)) return undefined;
  const vector = cache.get(key);
  // Map insertion order doubles as the LRU list: a read promotes the entry.
  cache.delete(key);
  cache.set(key, vector);
  return [...vector];
}

function storeVector(key, vector, generation) {
  if (generation !== cacheGeneration) return;
  if (cache.has(key)) cache.delete(key);
  cache.set(key, [...vector]);
  while (cache.size > config.embeddingCacheSize) {
    cache.delete(cache.keys().next().value);
    counters.evictions += 1;
  }
}

function validatedVector(vector, label) {
  if (!Array.isArray(vector) || !vector.length || vector.some((value) => !Number.isFinite(value))) {
    throw new TypeError(`${label} returned an invalid embedding vector.`);
  }
  return vector;
}

function openAIConfiguration() {
  const configuration = {};
  if (config.openAIProxyUrl) {
    configuration.fetch = undiciFetch;
    configuration.fetchOptions = { dispatcher: new ProxyAgent(config.openAIProxyUrl) };
  }
  if (config.openAIBaseUrl) configuration.baseURL = config.openAIBaseUrl;
  return configuration;
}

function getEmbeddingClient() {
  if (embeddingClient) return embeddingClient;
  assertOpenAIConfigured();
  embeddingClient = new OpenAIEmbeddings({
    apiKey: process.env.OPENAI_API_KEY,
    model: config.embeddingModel,
    batchSize: config.embeddingBatchSize,
    timeout: config.openAITimeoutMs,
    maxRetries: config.openAIMaxRetries,
    configuration: openAIConfiguration(),
  });
  return embeddingClient;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject, settled: false };
}

function cancellationError() {
  const error = new Error("Embedding operation was cancelled.");
  error.name = "AbortError";
  error.code = "INGESTION_CANCELLED";
  return error;
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw cancellationError();
}

function abortable(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(cancellationError());

  return new Promise((resolve, reject) => {
    const abort = () => reject(cancellationError());
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

function subscribeToFlight(key, flight, subscriptions) {
  if (subscriptions.has(key)) return;
  flight.subscribers += 1;
  subscriptions.set(key, flight);
}

function unsubscribeFromFlights(subscriptions) {
  for (const flight of subscriptions.values()) {
    flight.subscribers = Math.max(0, flight.subscribers - 1);
  }
  subscriptions.clear();
}

function abandonEntry(entry) {
  if (!entry.deferred.settled) {
    entry.deferred.settled = true;
    entry.deferred.reject(cancellationError());
  }
  if (inFlight.get(entry.key) === entry.flight) inFlight.delete(entry.key);
}

async function reportProgress(onProgress, completed, total) {
  if (typeof onProgress !== "function") return;
  try {
    await onProgress({
      phase: "embedding",
      completed,
      total,
      percent: total ? Math.round((completed / total) * 100) : 100,
      cacheHits: counters.hits,
      apiCalls: counters.apiCalls,
    });
  } catch {
    // Progress reporting is observational and must not corrupt ingestion.
  }
}

// A producer may be shared by multiple callers through `inFlight`, so it must
// not belong to (or be cancelled by) any one consumer's AbortSignal. Callers
// independently stop waiting through `abortable`; the producer continues only
// while at least one consumer still needs an unprocessed entry.
async function processDocumentMisses(entries, generation) {
  const pending = [...entries];
  try {
    while (pending.length) {
      const batch = [];
      while (pending.length && batch.length < config.embeddingBatchSize) {
        const entry = pending.shift();
        if (entry.flight.subscribers > 0) batch.push(entry);
        else abandonEntry(entry);
      }
      if (!batch.length) break;

      counters.apiCalls += 1;
      const vectors = await getEmbeddingClient().embedDocuments(batch.map(({ text }) => text));
      if (!Array.isArray(vectors) || vectors.length !== batch.length) {
        throw new TypeError("The embedding provider returned the wrong number of document vectors.");
      }

      batch.forEach((entry, index) => {
        const vector = validatedVector(vectors[index], "embedDocuments");
        storeVector(entry.key, vector, generation);
        entry.deferred.settled = true;
        entry.deferred.resolve(vector);
      });
    }
  } catch (error) {
    for (const entry of entries) {
      if (!entry.deferred.settled) {
        entry.deferred.settled = true;
        entry.deferred.reject(error);
      }
    }
    throw error;
  } finally {
    for (const entry of entries) {
      if (inFlight.get(entry.key) === entry.flight) inFlight.delete(entry.key);
    }
  }
}

/** Embed documents in configured batches while preserving input order. */
export async function embedDocuments(texts, { onProgress, signal } = {}) {
  if (!Array.isArray(texts)) throw new TypeError("texts must be an array.");
  throwIfAborted(signal);
  if (!texts.length) {
    await reportProgress(onProgress, 0, 0);
    return [];
  }

  const normalizedTexts = texts.map((text, index) => normalizedText(text, `texts[${index}]`));
  const generation = cacheGeneration;
  const outputPromises = new Array(texts.length);
  const misses = [];
  const subscriptions = new Map();

  try {
    normalizedTexts.forEach((normalized, index) => {
      const key = cacheKey(normalized);
      const hit = cachedVector(key);

      if (hit) {
        counters.hits += 1;
        counters.savedEmbeddings += 1;
        outputPromises[index] = Promise.resolve(hit);
        return;
      }

      const pendingFlight = inFlight.get(key);
      if (pendingFlight) {
        counters.inFlightHits += 1;
        counters.savedEmbeddings += 1;
        subscribeToFlight(key, pendingFlight, subscriptions);
        outputPromises[index] = pendingFlight.promise;
        return;
      }

      counters.misses += 1;
      const pendingEmbedding = deferred();
      const flight = { promise: pendingEmbedding.promise, subscribers: 0 };
      const entry = { key, text: normalized, deferred: pendingEmbedding, flight };
      misses.push(entry);
      inFlight.set(key, flight);
      subscribeToFlight(key, flight, subscriptions);
      outputPromises[index] = flight.promise;
    });

    const baselineCalls = Math.ceil(texts.length / config.embeddingBatchSize);
    const requiredCalls = Math.ceil(misses.length / config.embeddingBatchSize);
    counters.savedCalls += Math.max(0, baselineCalls - requiredCalls);

    let completed = 0;
    const trackedOutputs = outputPromises.map(async (promise) => {
      const vector = await promise;
      // Shared work may outlive this caller, but its observational progress
      // callback must stop once this caller has aborted.
      if (!signal?.aborted) {
        completed += 1;
        await reportProgress(onProgress, completed, texts.length);
      }
      return vector;
    });
    const processing = misses.length ? processDocumentMisses(misses, generation) : Promise.resolve();
    // One caller-level listener avoids attaching one AbortSignal listener per
    // chunk (and the resulting MaxListenersExceededWarning on larger documents).
    const [, vectors] = await Promise.all([processing, abortable(Promise.all(trackedOutputs), signal)]);
    return vectors.map((vector) => [...vector]);
  } finally {
    unsubscribeFromFlights(subscriptions);
  }
}

/** Embed one query, sharing the same model-namespaced LRU as document inputs. */
export async function embedQuery(text, { signal } = {}) {
  throwIfAborted(signal);
  const normalized = normalizedText(text, "query");
  const key = cacheKey(normalized);
  const subscriptions = new Map();

  try {
    const hit = cachedVector(key);
    if (hit) {
      counters.hits += 1;
      counters.savedCalls += 1;
      counters.savedEmbeddings += 1;
      return [...(await abortable(Promise.resolve(hit), signal))];
    }

    const pendingFlight = inFlight.get(key);
    if (pendingFlight) {
      counters.inFlightHits += 1;
      counters.savedCalls += 1;
      counters.savedEmbeddings += 1;
      subscribeToFlight(key, pendingFlight, subscriptions);
      return [...(await abortable(pendingFlight.promise, signal))];
    }

    counters.misses += 1;
    const generation = cacheGeneration;
    const request = (async () => {
      counters.apiCalls += 1;
      const vector = validatedVector(await getEmbeddingClient().embedQuery(normalized), "embedQuery");
      storeVector(key, vector, generation);
      return vector;
    })();
    const flight = { promise: request, subscribers: 0 };
    inFlight.set(key, flight);
    subscribeToFlight(key, flight, subscriptions);
    void request.then(() => {
      if (inFlight.get(key) === flight) inFlight.delete(key);
    }, () => {
      if (inFlight.get(key) === flight) inFlight.delete(key);
    });
    return [...(await abortable(request, signal))];
  } finally {
    unsubscribeFromFlights(subscriptions);
  }
}

export function getEmbeddingStats() {
  const lookups = counters.hits + counters.inFlightHits + counters.misses;
  return {
    ...counters,
    requests: lookups,
    size: cache.size,
    maxSize: config.embeddingCacheSize,
    cacheSize: cache.size,
    cacheCapacity: config.embeddingCacheSize,
    inFlight: inFlight.size,
    model: config.embeddingModel,
    hitRate: lookups ? Number(((counters.hits + counters.inFlightHits) / lookups).toFixed(4)) : 0,
  };
}

export function clearEmbeddingCache() {
  cache.clear();
  inFlight.clear();
  cacheGeneration += 1;
  for (const key of Object.keys(counters)) counters[key] = 0;
}

/** Inject a deterministic fake in unit tests; pass null to restore lazy OpenAI construction. */
export function setEmbeddingClientForTests(client) {
  if (client !== null && client !== undefined) {
    if (typeof client.embedDocuments !== "function" || typeof client.embedQuery !== "function") {
      throw new TypeError("An embedding test client must implement embedDocuments() and embedQuery().");
    }
  }
  embeddingClient = client || undefined;
  clearEmbeddingCache();
}
