import fs from "node:fs/promises";
import { config } from "../config/index.js";
import { documentRegistry } from "./documentRegistry.js";
import { embedDocuments } from "./embeddings.js";
import { parsePdf } from "./parser.js";
import { splitPages } from "./splitter.js";
import { vectorStore } from "./vectorStore.js";

const ingestionJobs = new Map();

function progressValues(progress, possibleTotal) {
  if (progress && typeof progress === "object") {
    return {
      completed: Number(progress.completed ?? progress.processed ?? 0),
      total: Number(progress.total ?? 0),
    };
  }
  return { completed: Number(progress ?? 0), total: Number(possibleTotal ?? 0) };
}

function processingErrorMessage(error, stage) {
  if (error?.code === "OPENAI_API_KEY_MISSING") return error.message;
  if (stage === "parsing") return "PDF parsing failed. The file may be damaged, encrypted, scanned, or contain no extractable text.";
  if (stage === "embedding") return "Embedding generation failed. Check the OpenAI configuration and try again.";
  return "Document ingestion failed. Please try again.";
}

function ensureIngestionActive(documentId, signal) {
  if (signal?.aborted || !documentRegistry.get(documentId)) {
    const error = new Error("Document ingestion was cancelled.");
    error.code = "INGESTION_CANCELLED";
    throw error;
  }
}

export async function ingestDocument(documentId, filePath, { signal } = {}) {
  const startedAt = Date.now();
  let stage = "parsing";

  try {
    ensureIngestionActive(documentId, signal);
    documentRegistry.update(documentId, { status: stage, progress: 15, error: null });
    const parsed = await parsePdf(filePath);
    ensureIngestionActive(documentId, signal);

    stage = "splitting";
    documentRegistry.update(documentId, {
      status: stage,
      progress: 40,
      pageCount: parsed.pageCount,
      metadata: parsed.metadata,
    });

    const document = documentRegistry.get(documentId);
    const chunks = await splitPages(parsed.pages, {
      strategy: document?.strategy || config.splitterStrategy,
      chunkSize: config.chunkSize,
      chunkOverlap: config.chunkOverlap,
      documentId,
      filename: document?.filename,
    });

    if (!chunks.length) throw new Error("The PDF produced no searchable chunks.");
    ensureIngestionActive(documentId, signal);

    stage = "embedding";
    documentRegistry.update(documentId, {
      status: stage,
      progress: 55,
      chunkCount: chunks.length,
    });

    const embeddingStartedAt = Date.now();
    const vectors = await embedDocuments(chunks.map((chunk) => chunk.text), {
      signal,
      onProgress(progress, total) {
        const values = progressValues(progress, total);
        const ratio = values.total > 0 ? values.completed / values.total : 0;
        documentRegistry.update(documentId, {
          progress: Math.min(92, 55 + Math.round(ratio * 37)),
        });
      },
    });

    ensureIngestionActive(documentId, signal);
    vectorStore.removeDocument(documentId);
    vectorStore.add(
      chunks.map((chunk, index) => ({
        id: chunk.id,
        text: chunk.text,
        vector: vectors[index],
        metadata: {
          ...chunk.metadata,
          documentId,
          filename: document?.filename,
        },
      })),
    );

    documentRegistry.update(documentId, {
      status: "ready",
      progress: 100,
      chunkCount: chunks.length,
      pageCount: parsed.pageCount,
      processingMs: Date.now() - startedAt,
      embeddingMs: Date.now() - embeddingStartedAt,
      readyAt: new Date().toISOString(),
    });
  } catch (error) {
    if (error?.code !== "INGESTION_CANCELLED" && documentRegistry.get(documentId)) {
      documentRegistry.update(documentId, {
        status: "failed",
        progress: 100,
        error: processingErrorMessage(error, stage),
        failedAt: new Date().toISOString(),
        processingMs: Date.now() - startedAt,
      });
      console.error(`Document ingestion failed at ${stage} for ${documentId}:`, error);
    }
  } finally {
    await fs.unlink(filePath).catch((error) => {
      if (error.code !== "ENOENT") console.error(`Failed to remove temporary upload ${filePath}:`, error);
    });
  }
}

export function scheduleIngestion(documentId, filePath) {
  const abortController = new AbortController();
  ingestionJobs.set(documentId, abortController);
  setImmediate(() => {
    void ingestDocument(documentId, filePath, { signal: abortController.signal }).finally(() => {
      if (ingestionJobs.get(documentId) === abortController) ingestionJobs.delete(documentId);
    });
  });
}

export function cancelIngestion(documentId) {
  const job = ingestionJobs.get(documentId);
  if (!job) return false;
  job.abort();
  ingestionJobs.delete(documentId);
  return true;
}

export function cancelAllIngestions() {
  const cancelled = ingestionJobs.size;
  for (const job of ingestionJobs.values()) job.abort();
  ingestionJobs.clear();
  return cancelled;
}
