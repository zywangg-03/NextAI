import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test, { afterEach } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";

// Configuration is read during the dynamic import. Tiny limits make batching
// and true LRU eviction observable without any external API calls.
process.env.EMBEDDING_BATCH_SIZE = "2";
process.env.EMBEDDING_CACHE_SIZE = "3";

const {
  embedDocuments,
  embedQuery,
  getEmbeddingStats,
  setEmbeddingClientForTests,
} = await import("../services/embeddings.js");

function vectorFor(text) {
  return [text.length || 1, [...text].reduce((sum, character) => sum + character.codePointAt(0), 0) || 1];
}

function fakeClient() {
  const documentBatches = [];
  const queries = [];
  return {
    documentBatches,
    queries,
    async embedDocuments(texts) {
      documentBatches.push([...texts]);
      return texts.map(vectorFor);
    },
    async embedQuery(text) {
      queries.push(text);
      return vectorFor(text);
    },
  };
}

function gateFirstDocumentBatch(client) {
  let markStarted;
  let release;
  let isFirstBatch = true;
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const originalEmbedDocuments = client.embedDocuments.bind(client);
  client.embedDocuments = async (texts) => {
    if (isFirstBatch) {
      isFirstBatch = false;
      markStarted();
      await gate;
    }
    return originalEmbedDocuments(texts);
  };
  return { started, release };
}

async function waitUntil(predicate, message) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await nextTurn();
  }
  assert.fail(message);
}

function isCancellation(error) {
  return error?.name === "AbortError" && error?.code === "INGESTION_CANCELLED";
}

afterEach(() => setEmbeddingClientForTests(null));

test("embedDocuments batches provider calls and preserves order", async () => {
  const client = fakeClient();
  setEmbeddingClientForTests(client);

  const inputs = ["one", "two", "three", "four", "five"];
  const vectors = await embedDocuments(inputs);

  assert.deepEqual(client.documentBatches, [["one", "two"], ["three", "four"], ["five"]]);
  assert.deepEqual(vectors, inputs.map(vectorFor));
  assert.equal(getEmbeddingStats().apiCalls, 3);
});

test("exact normalized text is shared by document and query cache lookups", async () => {
  const client = fakeClient();
  setEmbeddingClientForTests(client);

  const vectors = await embedDocuments(["Alpha \n Beta", "  Alpha\tBeta  "]);
  const queryVector = await embedQuery("Alpha Beta");
  const stats = getEmbeddingStats();

  assert.deepEqual(vectors[0], vectors[1]);
  assert.deepEqual(queryVector, vectors[0]);
  assert.deepEqual(client.documentBatches, [["Alpha Beta"]]);
  assert.deepEqual(client.queries, []);
  assert.equal(stats.misses, 1);
  assert.equal(stats.inFlightHits, 1);
  assert.equal(stats.hits, 1);
  assert.equal(stats.savedEmbeddings, 2);
  assert.equal(stats.savedCalls, 1);
});

test("cache hits promote entries before LRU eviction", async () => {
  const client = fakeClient();
  setEmbeddingClientForTests(client);

  await embedDocuments(["zero", "one", "two"]);
  await embedQuery("zero"); // Promote zero; one is now the least recently used.
  await embedQuery("three");
  await embedQuery("one");
  await embedQuery("zero");

  assert.deepEqual(client.queries, ["three", "one"]);
  assert.equal(getEmbeddingStats().evictions, 2);
  assert.equal(getEmbeddingStats().size, 3);
});

test("an abandoned multi-batch producer stops after its active provider call", async () => {
  const client = fakeClient();
  const firstBatch = gateFirstDocumentBatch(client);
  setEmbeddingClientForTests(client);

  const texts = Array.from({ length: 12 }, (_, index) => `abandoned-${index}`);
  const controller = new AbortController();
  const operation = embedDocuments(texts, { signal: controller.signal });
  await firstBatch.started;

  assert.equal(getEventListeners(controller.signal, "abort").length, 1);
  controller.abort();
  await assert.rejects(operation, isCancellation);
  firstBatch.release();
  await waitUntil(() => getEmbeddingStats().inFlight === 0, "abandoned flights were not cleaned up");

  assert.deepEqual(client.documentBatches, [texts.slice(0, 2)]);
  assert.equal(getEmbeddingStats().apiCalls, 1);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("one consumer can abort without cancelling a shared multi-batch producer", async () => {
  const client = fakeClient();
  const firstBatch = gateFirstDocumentBatch(client);
  setEmbeddingClientForTests(client);

  const texts = Array.from({ length: 12 }, (_, index) => `shared-${index}`);
  const controller = new AbortController();
  const cancelledConsumer = embedDocuments(texts, { signal: controller.signal });
  await firstBatch.started;
  const survivingConsumer = embedDocuments(texts);

  assert.equal(getEmbeddingStats().inFlightHits, texts.length);
  assert.equal(getEventListeners(controller.signal, "abort").length, 1);
  controller.abort();
  await assert.rejects(cancelledConsumer, isCancellation);

  firstBatch.release();
  assert.deepEqual(await survivingConsumer, texts.map(vectorFor));
  assert.equal(client.documentBatches.length, Math.ceil(texts.length / 2));
  assert.equal(getEmbeddingStats().inFlight, 0);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("embedQuery keeps a document flight alive through the shared key", async () => {
  const client = fakeClient();
  const firstBatch = gateFirstDocumentBatch(client);
  setEmbeddingClientForTests(client);

  const texts = ["owner-0", "owner-1", "cross-shared"];
  const controller = new AbortController();
  const documentConsumer = embedDocuments(texts, { signal: controller.signal });
  await firstBatch.started;
  const queryConsumer = embedQuery("cross-shared");

  controller.abort();
  await assert.rejects(documentConsumer, isCancellation);
  firstBatch.release();

  assert.deepEqual(await queryConsumer, vectorFor("cross-shared"));
  assert.deepEqual(client.documentBatches, [texts.slice(0, 2), ["cross-shared"]]);
  assert.deepEqual(client.queries, []);
  assert.equal(getEmbeddingStats().inFlight, 0);
});
