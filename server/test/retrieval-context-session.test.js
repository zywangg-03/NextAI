import assert from "node:assert/strict";
import test from "node:test";
import { assembleContext, countTokens } from "../services/generator.js";
import { SessionStore } from "../services/sessionStore.js";
import { InMemoryVectorStore, cosineSimilarity } from "../services/vectorStore.js";

test("cosine search ranks results and filters by document", () => {
  const store = new InMemoryVectorStore();
  store.add([
    { id: "a-best", text: "best", vector: [1, 0], metadata: { documentId: "doc-a", pageNumber: 1 } },
    { id: "a-next", text: "next", vector: [1, 1], metadata: { documentId: "doc-a", pageNumber: 2 } },
    { id: "b-best", text: "other document", vector: [1, 0], metadata: { documentId: "doc-b" } },
  ]);

  const results = store.search([1, 0], 5, { documentId: "doc-a" });

  assert.deepEqual(results.map(({ id }) => id), ["a-best", "a-next"]);
  assert.equal(results[0].score, 1);
  assert.ok(Math.abs(results[1].score - 1 / Math.sqrt(2)) < 1e-12);
  assert.equal(cosineSimilarity([0, 0], [1, 0]), 0);
});

test("assembleContext respects the token budget and preserves citation metadata", () => {
  const results = [
    {
      id: "chunk-1",
      text: "retrieval grounded answer ".repeat(30),
      score: 0.987654321,
      metadata: { pageNumber: 12, filename: "paper.pdf" },
    },
    {
      id: "chunk-2",
      text: "this lower-ranked block should not fit",
      score: 0.5,
      metadata: { pageNumber: 13, filename: "paper.pdf" },
    },
  ];

  const assembled = assembleContext(results, 24);

  assert.equal(assembled.sources.length, 1);
  assert.equal(assembled.sources[0].citation, 1);
  assert.equal(assembled.sources[0].pageNumber, 12);
  assert.equal(assembled.sources[0].filename, "paper.pdf");
  assert.equal(assembled.sources[0].score, 0.987654);
  assert.match(assembled.context, /^\[1\] \(p\.12\) /u);
  assert.ok(assembled.tokenCount <= 24);
  assert.equal(countTokens(assembled.context), assembled.tokenCount);
  assert.equal(assembled.truncated, true);
});

test("SessionStore keeps bounded history and evicts least-recently-used sessions", () => {
  const sessions = new SessionStore({ maxSessions: 2, maxTurns: 2 });
  sessions.addTurn("session-a", "doc-a", { question: "q1", answer: "a1" });
  sessions.addTurn("session-a", "doc-a", { question: "q2", rewrittenQuestion: "standalone q2", answer: "a2" });
  sessions.addTurn("session-a", "doc-a", { question: "q3", answer: "a3" });
  sessions.create("doc-b", "session-b");

  assert.deepEqual(
    sessions.getHistory("session-a", "doc-a").map(({ question, rewrittenQuestion }) => ({ question, rewrittenQuestion })),
    [
      { question: "q2", rewrittenQuestion: "standalone q2" },
      { question: "q3", rewrittenQuestion: "q3" },
    ],
  );
  assert.deepEqual(sessions.getHistory("session-a", "wrong-doc"), []);

  // Reading session-a above promotes it, so adding session-c evicts session-b.
  sessions.create("doc-c", "session-c");
  assert.deepEqual(sessions.getHistory("session-b", "doc-b"), []);
  assert.equal(sessions.getHistory("session-a", "doc-a").length, 2);
  assert.equal(sessions.size, 2);
});
