import { randomUUID } from "node:crypto";

function serializableCopy(value, label = "value") {
  try {
    // structuredClone rejects functions and other accidental live references;
    // the JSON round-trip guarantees the public result is wire-serializable.
    const cloned = structuredClone(value);
    return JSON.parse(JSON.stringify(cloned));
  } catch (cause) {
    throw new TypeError(`${label} must be JSON-serializable.`, { cause });
  }
}

function validId(value) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError("Document id must be a non-empty string.");
  return value.trim();
}

export class DocumentRegistry {
  constructor() {
    this.documents = new Map();
  }

  /** Create a processing record. Accepts either an object or `(id, object)`. */
  create(input = {}, details = {}) {
    const supplied = typeof input === "string" ? { ...details, id: input } : input;
    if (!supplied || typeof supplied !== "object" || Array.isArray(supplied)) {
      throw new TypeError("Document details must be an object.");
    }
    const values = serializableCopy(supplied, "Document details");
    const id = validId(values.id || randomUUID());
    if (this.documents.has(id)) {
      const error = new Error(`Document ${id} already exists.`);
      error.code = "DOCUMENT_ALREADY_EXISTS";
      throw error;
    }

    const now = new Date().toISOString();
    const record = {
      status: "processing",
      progress: 0,
      pageCount: 0,
      chunkCount: 0,
      ...values,
      id,
      createdAt: now,
      updatedAt: now,
    };
    this.documents.set(id, record);
    return serializableCopy(record);
  }

  update(id, changes) {
    id = validId(id);
    const current = this.documents.get(id);
    if (!current) return null;
    if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
      throw new TypeError("Document changes must be an object.");
    }

    const values = serializableCopy(changes, "Document changes");
    delete values.id;
    delete values.createdAt;
    const updated = {
      ...current,
      ...values,
      id,
      createdAt: current.createdAt,
      updatedAt: new Date().toISOString(),
    };
    this.documents.set(id, updated);
    return serializableCopy(updated);
  }

  get(id) {
    if (typeof id !== "string" || !id) return null;
    const document = this.documents.get(id);
    return document ? serializableCopy(document) : null;
  }

  list() {
    return [...this.documents.values()].map((document) => serializableCopy(document));
  }

  delete(id) {
    if (typeof id !== "string" || !id) return false;
    return this.documents.delete(id);
  }

  clear() {
    const removed = this.documents.size;
    this.documents.clear();
    return removed;
  }

  stats() {
    const byStatus = {};
    let pageCount = 0;
    let chunkCount = 0;
    let totalBytes = 0;

    for (const document of this.documents.values()) {
      const status = typeof document.status === "string" && document.status ? document.status : "unknown";
      byStatus[status] = (byStatus[status] || 0) + 1;
      pageCount += Number.isFinite(document.pageCount) ? document.pageCount : 0;
      chunkCount += Number.isFinite(document.chunkCount) ? document.chunkCount : 0;
      const bytes = document.sizeBytes ?? document.size ?? document.fileSize;
      totalBytes += Number.isFinite(bytes) ? bytes : 0;
    }

    const ready = byStatus.ready || 0;
    const failed = byStatus.failed || 0;

    return {
      total: this.documents.size,
      ready,
      failed,
      processing: Math.max(0, this.documents.size - ready - failed),
      byStatus,
      pageCount,
      chunkCount,
      totalBytes,
    };
  }
}

export const documentRegistry = new DocumentRegistry();
