import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { cleanExtractedText, parsePdf, removeRepeatedMargins } from "../services/parser.js";

function minimalTwoPagePdf() {
  const pageStream = (content, pageNumber) => `BT\n/F1 12 Tf\n72 720 Td\n(Quarterly Report) Tj\n0 -20 Td\n(${content}) Tj\n0 -20 Td\n(Page ${pageNumber}) Tj\nET`;
  const firstStream = pageStream("Alpha content", 1);
  const secondStream = pageStream("Beta content", 2);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(firstStream)} >>\nstream\n${firstStream}\nendstream`,
    `<< /Length ${Buffer.byteLength(secondStream)} >>\nstream\n${secondStream}\nendstream`,
  ];

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n`;
  // pdf-parse currently bundles an older pdf.js whose classic-xref reader
  // expects the spec's 20-byte CRLF records (LF plus padding is rejected).
  pdf += "0000000000 65535 f\r\n";
  pdf += offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n\r\n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf);
}

test("cleanExtractedText normalizes PDF whitespace and joins discretionary hyphenation", () => {
  const raw = "\u0000  ＡＢＣ\r\n\r\ninter-\n  national\t text\r\n\r\n\r\nEnd\u00a0note  ";

  assert.equal(cleanExtractedText(raw), "ABC\n\ninternational text\n\nEnd note");
});

test("cleanExtractedText keeps likely semantic dashes and paragraph boundaries", () => {
  const raw = "alpha -\nBeta\n\n\nitem-\nLower";

  assert.equal(cleanExtractedText(raw), "alpha -\nBeta\n\nitem-\nLower");
});

test("removeRepeatedMargins removes normalized headers and numbered footers only", () => {
  const pages = [
    "Quarterly Report\nAlpha content\nPage 1",
    "quarterly report\nBeta content\nPage 2",
    "Quarterly Report\nGamma content\nPage 3",
  ];

  assert.deepEqual(removeRepeatedMargins(pages), ["Alpha content", "Beta content", "Gamma content"]);
});

test("removeRepeatedMargins never empties a non-empty short page", () => {
  assert.deepEqual(removeRepeatedMargins(["Shared title", "Shared title"]), ["Shared title", "Shared title"]);
});

test("parsePdf extracts page-addressable clean text from a real two-page PDF", async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "nextai-parser-test-"));
  const pdfPath = path.join(directory, "sample.pdf");
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(pdfPath, minimalTwoPagePdf());

  const parsed = await parsePdf(pdfPath);

  assert.equal(parsed.pageCount, 2);
  assert.deepEqual(parsed.pages, [
    { pageNumber: 1, text: "Alpha content" },
    { pageNumber: 2, text: "Beta content" },
  ]);
});
