import { randomUUID } from "node:crypto";
import { Router } from "express";
import { config } from "../config/index.js";
import { HttpError, asyncHandler } from "../middleware/errorHandler.js";
import { documentRegistry } from "../services/documentRegistry.js";
import { embedQuery } from "../services/embeddings.js";
import { assembleContext, rewriteQuestion, streamAnswer } from "../services/generator.js";
import { sessionStore } from "../services/sessionStore.js";
import { vectorStore } from "../services/vectorStore.js";

const router = Router();
const pendingStreams = new Map();
const streamRequestTtlMs = 60_000;
const maxPendingStreams = 1_000;

function requiredQuestion(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new HttpError(400, "A non-empty question is required.", "INVALID_QUESTION");
  }
  const question = value.trim();
  if (question.length > 4_000) {
    throw new HttpError(400, "Questions must be 4,000 characters or fewer.", "QUESTION_TOO_LONG");
  }
  return question;
}

function optionalClientId(value, fieldName) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !value.trim() || value.length > 200) {
    throw new HttpError(400, `${fieldName} must be a non-empty string of at most 200 characters.`, "INVALID_ID");
  }
  return value.trim();
}

function deletePendingStream(streamId) {
  const pending = pendingStreams.get(streamId);
  if (!pending) return false;
  clearTimeout(pending.expirationTimer);
  return pendingStreams.delete(streamId);
}

function prunePendingStreams(now = Date.now()) {
  for (const [streamId, pending] of pendingStreams) {
    if (pending.expiresAt <= now) deletePendingStream(streamId);
  }
}

function queueStreamRequest({ question, documentId, sessionId }) {
  prunePendingStreams();
  while (pendingStreams.size >= maxPendingStreams) {
    deletePendingStream(pendingStreams.keys().next().value);
  }

  const streamId = randomUUID();
  const pending = {
    question,
    documentId,
    sessionId,
    expiresAt: Date.now() + streamRequestTtlMs,
    expirationTimer: null,
  };
  pending.expirationTimer = setTimeout(() => {
    if (pendingStreams.get(streamId) === pending) pendingStreams.delete(streamId);
  }, streamRequestTtlMs);
  pending.expirationTimer.unref?.();
  pendingStreams.set(streamId, pending);
  return streamId;
}

function takeStreamRequest(streamId) {
  prunePendingStreams();
  const pending = pendingStreams.get(streamId);
  if (!pending) return null;
  deletePendingStream(streamId);
  return {
    question: pending.question,
    documentId: pending.documentId,
    sessionId: pending.sessionId,
    expiresAt: pending.expiresAt,
  };
}

function findReadyDocument(documentId) {
  const document = documentId
    ? documentRegistry.get(documentId)
    : documentRegistry.list().find((candidate) => candidate.status === "ready");

  if (!document) throw new HttpError(404, "The requested document was not found.", "DOCUMENT_NOT_FOUND");
  if (document.status !== "ready") {
    throw new HttpError(409, "The document is not ready for questions yet.", "DOCUMENT_NOT_READY");
  }
  return document;
}

async function prepareQuestion({ question, documentId, sessionId, signal }) {
  const document = findReadyDocument(documentId);
  const resolvedSessionId = sessionStore.create(document.id, sessionId || randomUUID());
  const history = sessionStore.getHistory(resolvedSessionId, document.id);
  const rewrittenQuestion = await rewriteQuestion(question, history, { signal });
  const queryVector = await embedQuery(rewrittenQuestion, { signal });
  const results = vectorStore.search(queryVector, config.topK, { documentId: document.id });

  if (!results.length) {
    throw new HttpError(409, "The document index does not contain searchable chunks.", "EMPTY_DOCUMENT_INDEX");
  }

  const assembled = assembleContext(results, config.contextTokenBudget);
  return {
    document,
    sessionId: resolvedSessionId,
    history,
    rewrittenQuestion,
    ...assembled,
  };
}

function writeEvent(response, event, payload) {
  response.write(`event: ${event}\n`);
  response.write(`data: ${JSON.stringify(payload)}\n\n`);
}

async function sendAnswerStream(response, pending) {
  response.status(200);
  response.set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-store, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  response.flushHeaders();
  response.write("retry: 86400000\n\n");

  const abortController = new AbortController();
  let completed = false;
  const heartbeat = setInterval(() => {
    if (!response.writableEnded) response.write(": keep-alive\n\n");
  }, 15_000);
  response.on("close", () => {
    clearInterval(heartbeat);
    if (!completed) abortController.abort();
  });

  try {
    const prepared = await prepareQuestion({
      question: pending.question,
      documentId: pending.documentId,
      sessionId: pending.sessionId,
      signal: abortController.signal,
    });

    writeEvent(response, "sources", {
      sessionId: prepared.sessionId,
      rewrittenQuestion: prepared.rewrittenQuestion,
      sources: prepared.sources,
      contextTokens: prepared.tokenCount,
      contextTruncated: prepared.truncated,
    });

    let answer = "";
    for await (const token of streamAnswer({
      question: pending.question,
      context: prepared.context,
      history: prepared.history,
      signal: abortController.signal,
    })) {
      answer += token;
      writeEvent(response, "token", { token });
    }

    if (!answer.trim()) {
      answer = "文档中未提及";
      writeEvent(response, "token", { token: answer });
    }

    sessionStore.addTurn(prepared.sessionId, prepared.document.id, {
      question: pending.question,
      rewrittenQuestion: prepared.rewrittenQuestion,
      answer,
    });
    completed = true;
    writeEvent(response, "done", { sessionId: prepared.sessionId });
    clearInterval(heartbeat);
    response.end();
  } catch (error) {
    clearInterval(heartbeat);
    if (!abortController.signal.aborted && !response.writableEnded) {
      writeEvent(response, "error", {
        code: error.code || "CHAT_FAILED",
        message: error.message || "The answer stream failed.",
      });
      response.end();
    }
  }
}

// EventSource cannot submit a JSON body. Create a short-lived, one-use stream
// request via POST so questions never appear in URLs or ordinary access logs.
router.post(
  "/stream",
  asyncHandler(async (request, response) => {
    const question = requiredQuestion(request.body?.question);
    const requestedDocumentId = optionalClientId(request.body?.documentId, "documentId");
    const document = findReadyDocument(requestedDocumentId);
    const sessionId = optionalClientId(request.body?.sessionId, "sessionId");
    const streamId = queueStreamRequest({ question, documentId: document.id, sessionId });

    response.set("Cache-Control", "no-store");
    response.status(201).json({
      streamId,
      streamUrl: `/api/chat/stream/${streamId}`,
      expiresInMs: streamRequestTtlMs,
    });
  }),
);

router.get(
  "/stream/:streamId",
  asyncHandler(async (request, response) => {
    const pending = takeStreamRequest(request.params.streamId);
    if (!pending) {
      throw new HttpError(404, "The answer stream was not found or has expired.", "STREAM_NOT_FOUND");
    }

    // Consume before streaming so browser reconnects cannot duplicate model calls.
    await sendAnswerStream(response, pending);
  }),
);

// Non-streaming endpoint retained for scripts and the original prototype client.
router.post(
  "/",
  asyncHandler(async (request, response) => {
    const question = requiredQuestion(request.body?.question);
    const documentId = optionalClientId(request.body?.documentId, "documentId");
    const sessionId = optionalClientId(request.body?.sessionId, "sessionId");
    const prepared = await prepareQuestion({
      question,
      documentId,
      sessionId,
    });

    let answer = "";
    for await (const token of streamAnswer({ question, context: prepared.context, history: prepared.history })) {
      answer += token;
    }
    if (!answer.trim()) answer = "文档中未提及";

    sessionStore.addTurn(prepared.sessionId, prepared.document.id, {
      question,
      rewrittenQuestion: prepared.rewrittenQuestion,
      answer,
    });

    response.json({
      answer,
      sessionId: prepared.sessionId,
      rewrittenQuestion: prepared.rewrittenQuestion,
      sources: prepared.sources,
    });
  }),
);

export {
  prepareQuestion,
  prunePendingStreams,
  queueStreamRequest,
  requiredQuestion,
  sendAnswerStream,
  takeStreamRequest,
  writeEvent,
};
export default router;
