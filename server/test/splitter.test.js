import assert from "node:assert/strict";
import test from "node:test";
import { calculateSplitMetrics, splitPages, splitText } from "../services/splitter.js";

test("fixed splitting uses exact character windows with overlap", async () => {
  const chunks = await splitText("abcdefghij", {
    strategy: "fixed",
    chunkSize: 5,
    chunkOverlap: 2,
  });

  assert.deepEqual(chunks, ["abcde", "defgh", "ghij"]);
  assert.equal(chunks[0].slice(-2), chunks[1].slice(0, 2));
  assert.equal(chunks[1].slice(-2), chunks[2].slice(0, 2));
});

test("recursive splitting prefers sentence boundaries", async () => {
  const source = "Alpha sentence. Beta sentence. Gamma sentence.";
  const fixed = await splitText(source, { strategy: "fixed", chunkSize: 20, chunkOverlap: 4 });
  const recursive = await splitText(source, { strategy: "recursive", chunkSize: 20, chunkOverlap: 4 });

  assert.deepEqual(recursive, ["Alpha sentence.", "Beta sentence.", "Gamma sentence."]);
  assert.ok(recursive.every((chunk) => chunk.length <= 20));
  assert.ok(calculateSplitMetrics(recursive).fragmentationRate < calculateSplitMetrics(fixed).fragmentationRate);
});

test("splitPages keeps page citations and document-wide chunk indexes", async () => {
  const chunks = await splitPages(
    [
      { pageNumber: 4, text: "First sentence. Second sentence.", metadata: { section: "intro" } },
      { pageNumber: 7, text: "Third sentence." },
    ],
    {
      strategy: "recursive",
      chunkSize: 18,
      chunkOverlap: 2,
      documentId: "doc-1",
      filename: "sample.pdf",
    },
  );

  assert.deepEqual(
    chunks.map(({ id, metadata }) => ({
      id,
      pageNumber: metadata.pageNumber,
      chunkIndex: metadata.chunkIndex,
      pageChunkIndex: metadata.pageChunkIndex,
      documentId: metadata.documentId,
    })),
    [
      { id: "doc-1:p4:c0", pageNumber: 4, chunkIndex: 0, pageChunkIndex: 0, documentId: "doc-1" },
      { id: "doc-1:p4:c1", pageNumber: 4, chunkIndex: 1, pageChunkIndex: 1, documentId: "doc-1" },
      { id: "doc-1:p7:c0", pageNumber: 7, chunkIndex: 2, pageChunkIndex: 0, documentId: "doc-1" },
    ],
  );
  assert.equal(chunks[0].metadata.section, "intro");
  assert.equal(chunks[0].metadata.filename, "sample.pdf");
});

test("splitters reject invalid overlap", async () => {
  await assert.rejects(
    splitText("content", { strategy: "fixed", chunkSize: 8, chunkOverlap: 8 }),
    /smaller than chunkSize/u,
  );
});
