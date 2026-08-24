import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { Router } from "express";
import multer from "multer";
import { config } from "../config/index.js";
import { HttpError, asyncHandler } from "../middleware/errorHandler.js";
import { documentRegistry } from "../services/documentRegistry.js";
import { clearEmbeddingCache } from "../services/embeddings.js";
import { cancelAllIngestions, cancelIngestion, scheduleIngestion } from "../services/ingestion.js";
import { sessionStore } from "../services/sessionStore.js";
import { vectorStore } from "../services/vectorStore.js";

const router = Router();

const upload = multer({
  // Buffering is intentionally bounded by maxUploadBytes. diskStorage opens a
  // destination FD before multipart completion, which can leave the Multer
  // write stream alive when a client aborts halfway through an upload.
  storage: multer.memoryStorage(),
  limits: {
    fileSize: config.maxUploadBytes,
    files: 1,
    fields: 5,
  },
  fileFilter(request, file, callback) {
    if (file.mimetype !== "application/pdf") {
      callback(new HttpError(415, "Only application/pdf uploads are accepted.", "PDF_REQUIRED"));
      return;
    }
    callback(null, true);
  },
});

function hasPdfSignature(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return false;
  return buffer.subarray(0, Math.min(buffer.length, 1_024)).includes(Buffer.from("%PDF-", "ascii"));
}

function uploadAbortedError() {
  const error = new HttpError(499, "The PDF upload was interrupted.", "UPLOAD_ABORTED");
  error.name = "AbortError";
  return error;
}

function throwIfUploadAborted(signal) {
  if (!signal?.aborted) return;
  throw signal.reason instanceof Error ? signal.reason : uploadAbortedError();
}

function uploadConnectionWasInterrupted(request, response) {
  // IncomingMessage.destroyed may be true after Multer has normally consumed
  // the complete request body, so only the explicit aborted flag represents
  // an interrupted upload here.
  return Boolean(request.aborted || response.destroyed);
}

async function unlinkUpload(filePath) {
  if (!filePath) return;
  await fs.unlink(filePath).catch((error) => {
    if (error.code !== "ENOENT") console.error(`Failed to remove abandoned upload ${filePath}:`, error);
  });
}

/**
 * Land a validated in-memory upload without ever exposing a partial PDF.
 * writeFile closes its own descriptor before resolving/rejecting; the unique
 * .part path is renamed only after the complete buffer has been persisted.
 */
async function persistUploadBuffer(buffer, { directory = config.uploadDirectory, signal } = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new TypeError("A non-empty upload buffer is required.");
  throwIfUploadAborted(signal);

  await fs.mkdir(directory, { recursive: true });
  throwIfUploadAborted(signal);

  const basename = `${Date.now()}-${randomUUID()}`;
  const partialPath = path.join(directory, `${basename}.part`);
  const filePath = path.join(directory, `${basename}.pdf`);

  try {
    await fs.writeFile(partialPath, buffer, {
      flag: "wx",
      mode: 0o600,
      signal,
    });
    throwIfUploadAborted(signal);
    await fs.rename(partialPath, filePath);
    throwIfUploadAborted(signal);
    return filePath;
  } catch (error) {
    await Promise.all([unlinkUpload(partialPath), unlinkUpload(filePath)]);
    throw error;
  }
}

async function handleUpload(request, response) {
  if (!request.file) {
    throw new HttpError(400, "Upload a PDF using multipart field 'file'.", "FILE_REQUIRED");
  }

  if (!hasPdfSignature(request.file.buffer)) {
    throw new HttpError(415, "The uploaded file does not have a valid PDF signature.", "INVALID_PDF_SIGNATURE");
  }

  const strategy = request.body?.strategy || config.splitterStrategy;
  if (!["fixed", "recursive"].includes(strategy)) {
    throw new HttpError(400, "strategy must be 'fixed' or 'recursive'.", "INVALID_SPLITTER_STRATEGY");
  }

  const abortController = new AbortController();
  const abortUpload = () => abortController.abort(uploadAbortedError());
  const closeUpload = () => {
    if (!response.writableFinished) abortUpload();
  };
  request.once("aborted", abortUpload);
  response.once("close", closeUpload);

  let filePath;
  let document;
  let handedToIngestion = false;
  try {
    if (uploadConnectionWasInterrupted(request, response)) abortUpload();
    filePath = await persistUploadBuffer(request.file.buffer, { signal: abortController.signal });
    throwIfUploadAborted(abortController.signal);

    document = documentRegistry.create({
      filename: request.file.originalname,
      mimeType: request.file.mimetype,
      size: request.file.size,
      status: "queued",
      progress: 5,
      strategy,
      chunkSize: config.chunkSize,
      chunkOverlap: config.chunkOverlap,
    });

    // No asynchronous gap is left between this final abort check and the
    // hand-off, so an interrupted request cannot race a newly scheduled job.
    throwIfUploadAborted(abortController.signal);
    scheduleIngestion(document.id, filePath);
    handedToIngestion = true;
    response.status(202).json({ document });
  } catch (error) {
    if (!handedToIngestion) {
      if (document) documentRegistry.delete(document.id);
      await unlinkUpload(filePath);
    }
    throw error;
  } finally {
    // The asynchronous ingestion owns only the landed path; release the
    // bounded Multer buffer as soon as the request has been handed off.
    if (request.file) delete request.file.buffer;
    request.removeListener("aborted", abortUpload);
    response.removeListener("close", closeUpload);
  }
}

router.post("/", upload.single("file"), asyncHandler(handleUpload));
router.post("/upload", upload.single("file"), asyncHandler(handleUpload));

router.get("/", (request, response) => {
  response.json({ documents: documentRegistry.list() });
});

function requireDocument(documentId) {
  const document = documentRegistry.get(documentId);
  if (!document) throw new HttpError(404, "The requested document was not found.", "DOCUMENT_NOT_FOUND");
  return document;
}

router.get(
  "/:documentId",
  asyncHandler(async (request, response) => {
    response.json({ document: requireDocument(request.params.documentId) });
  }),
);

router.get(
  "/:documentId/status",
  asyncHandler(async (request, response) => {
    response.json({ document: requireDocument(request.params.documentId) });
  }),
);

router.delete(
  "/:documentId",
  asyncHandler(async (request, response) => {
    const document = requireDocument(request.params.documentId);
    cancelIngestion(document.id);
    vectorStore.removeDocument(document.id);
    sessionStore.deleteForDocument(document.id);
    documentRegistry.delete(document.id);
    response.json({ deleted: true, documentId: document.id });
  }),
);

router.delete("/", (request, response) => {
  const deleted = documentRegistry.list().length;
  cancelAllIngestions();
  vectorStore.clear();
  sessionStore.clear();
  documentRegistry.clear();
  clearEmbeddingCache();
  response.json({ deleted });
});

export { handleUpload, hasPdfSignature, persistUploadBuffer, upload, uploadConnectionWasInterrupted };
export default router;
