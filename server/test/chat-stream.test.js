import assert from "node:assert/strict";
import test from "node:test";
import {
  queueStreamRequest,
  requiredQuestion,
  takeStreamRequest,
} from "../routes/chat.js";

test("stream requests keep question text out of the one-use URL token", () => {
  const question = "这是一段不应出现在 URL 中的敏感问题？";
  const streamId = queueStreamRequest({
    question,
    documentId: "document-id",
    sessionId: "session-id",
  });

  assert.match(streamId, /^[0-9a-f]{8}-[0-9a-f-]{27}$/u);
  assert.equal(streamId.includes(encodeURIComponent(question)), false);
  const pending = takeStreamRequest(streamId);
  assert.deepEqual({
    question: pending.question,
    documentId: pending.documentId,
    sessionId: pending.sessionId,
  }, {
    question,
    documentId: "document-id",
    sessionId: "session-id",
  });
  assert.ok(Number.isFinite(pending.expiresAt));
  assert.equal(takeStreamRequest(streamId), null);
});

test("questions are trimmed, required, and bounded", () => {
  assert.equal(requiredQuestion("  What is the result?  "), "What is the result?");
  assert.throws(() => requiredQuestion("   "), (error) => error?.code === "INVALID_QUESTION");
  assert.throws(
    () => requiredQuestion("x".repeat(4_001)),
    (error) => error?.code === "QUESTION_TOO_LONG",
  );
});
