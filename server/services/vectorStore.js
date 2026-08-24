import { config } from "../config/index.js";

function validatedVector(vector, label = "vector") {
  if (!Array.isArray(vector) || !vector.length || vector.some((value) => !Number.isFinite(value))) {
    throw new TypeError(`${label} must be a non-empty array of finite numbers.`);
  }
  return [...vector];
}

function copyMetadata(metadata) {
  if (metadata === undefined) return {};
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    throw new TypeError("metadata must be an object.");
  }
  return structuredClone(metadata);
}

function cosineSimilarity(left, right) {
  let dot = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
    leftMagnitude += left[index] ** 2;
    rightMagnitude += right[index] ** 2;
  }
  if (!leftMagnitude || !rightMagnitude) return 0;
  return dot / Math.sqrt(leftMagnitude * rightMagnitude);
}

export class InMemoryVectorStore {
  constructor() {
    this.entries = new Map();
    this.dimensions = null;
  }

  /**
   * Add `{ id, vector, text, metadata }` items atomically. For ingestion
   * convenience, vectors may alternatively be supplied as the second array.
   */
  add(items, vectors) {
    if (!Array.isArray(items)) throw new TypeError("items must be an array.");
    if (vectors !== undefined && (!Array.isArray(vectors) || vectors.length !== items.length)) {
      throw new TypeError("vectors must be an array matching items.length.");
    }

    const prepared = items.map((item, index) => {
      if (!item || typeof item !== "object") throw new TypeError(`items[${index}] must be an object.`);
      if (typeof item.id !== "string" || !item.id) throw new TypeError(`items[${index}].id must be a non-empty string.`);
      if (typeof item.text !== "string" || !item.text.trim()) {
        throw new TypeError(`items[${index}].text must be a non-empty string.`);
      }
      const vector = validatedVector(vectors?.[index] ?? item.vector ?? item.embedding, `items[${index}].vector`);
      return { id: item.id, vector, text: item.text, metadata: copyMetadata(item.metadata) };
    });

    const expectedDimensions = this.dimensions ?? prepared[0]?.vector.length ?? null;
    for (const item of prepared) {
      if (item.vector.length !== expectedDimensions) {
        throw new RangeError(`All vectors must have ${expectedDimensions} dimensions.`);
      }
    }

    if (prepared.length) this.dimensions = expectedDimensions;
    for (const item of prepared) this.entries.set(item.id, item);
    return prepared.length;
  }

  search(queryVector, topK = config.topK, options = {}) {
    if (topK && typeof topK === "object") {
      options = topK;
      topK = config.topK;
    }
    const query = validatedVector(queryVector, "queryVector");
    if (!Number.isInteger(topK) || topK <= 0) throw new RangeError("topK must be a positive integer.");
    if (this.dimensions !== null && query.length !== this.dimensions) {
      throw new RangeError(`queryVector must have ${this.dimensions} dimensions.`);
    }
    const filter = typeof options === "string" ? { documentId: options } : options || {};

    return [...this.entries.values()]
      .filter((entry) => filter.documentId === undefined || entry.metadata.documentId === filter.documentId)
      .map((entry) => ({
        id: entry.id,
        text: entry.text,
        metadata: copyMetadata(entry.metadata),
        score: cosineSimilarity(query, entry.vector),
      }))
      .sort((left, right) => right.score - left.score)
      .slice(0, topK);
  }

  /** Remove every vector belonging to a document, returning the number removed. */
  remove(documentId) {
    if (typeof documentId !== "string" || !documentId) throw new TypeError("documentId must be a non-empty string.");
    let removed = 0;
    for (const [id, entry] of this.entries) {
      if (entry.metadata.documentId === documentId || id === documentId) {
        this.entries.delete(id);
        removed += 1;
      }
    }
    if (!this.entries.size) this.dimensions = null;
    return removed;
  }

  // Explicit alias used by the document lifecycle service and routes.
  removeDocument(documentId) {
    return this.remove(documentId);
  }

  clear() {
    const removed = this.entries.size;
    this.entries.clear();
    this.dimensions = null;
    return removed;
  }

  get count() {
    return this.entries.size;
  }
}

export const vectorStore = new InMemoryVectorStore();
export { cosineSimilarity };
