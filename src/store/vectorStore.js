import { MemoryVectorStore } from "langchain/vectorstores/memory";
import { OpenAIEmbeddings } from "@langchain/openai";
import { HttpsProxyAgent } from "https-proxy-agent";

// The openai SDK (used under the hood here) bundles its own node-fetch client
// with a default plain http.Agent — it does NOT use Node's native fetch, so
// undici's setGlobalDispatcher (see config.js) has no effect on it. Proxying
// requires explicitly passing a Node-Agent-compatible httpAgent instead.
const proxyUrl = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
const httpAgent = proxyUrl ? new HttpsProxyAgent(proxyUrl) : undefined;

const embeddings = new OpenAIEmbeddings({
  model: "text-embedding-3-small",
  configuration: httpAgent ? { httpAgent } : undefined,
});

let store = null;

export function getVectorStore() {
  if (!store) {
    store = new MemoryVectorStore(embeddings);
  }
  return store;
}

export function resetVectorStore() {
  store = new MemoryVectorStore(embeddings);
  return store;
}

export function hasIndexedDocuments() {
  return !!store && store.memoryVectors.length > 0;
}

export function getDocumentCount() {
  return store ? store.memoryVectors.length : 0;
}
