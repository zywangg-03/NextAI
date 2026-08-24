import fs from "node:fs/promises";
import pdfParse from "pdf-parse";

const PDF_MAGIC = "%PDF-";
const HEADER_SCAN_BYTES = 1_024;
const MARGIN_LINE_LIMIT = 2;

function parserError(message, code, cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.code = code;
  return error;
}

function safeMetadata(value) {
  if (!value) return {};
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return {};
  }
}

function pageTextFromItems(items) {
  const lines = [];
  let line = "";
  let lastY;
  let lastEndX;
  let lastFontSize = 0;

  const finishLine = () => {
    const value = line.trim();
    if (value) lines.push(value);
    line = "";
    lastEndX = undefined;
  };

  for (const item of items) {
    const value = typeof item?.str === "string" ? item.str : "";
    if (!value) {
      if (item?.hasEOL) finishLine();
      continue;
    }

    const transform = Array.isArray(item.transform) ? item.transform : [];
    const x = Number(transform[4]);
    const y = Number(transform[5]);
    const fontSize = Math.max(Math.abs(Number(transform[0])) || 0, Math.abs(Number(transform[3])) || 0);
    const movedToAnotherLine =
      line && Number.isFinite(lastY) && Number.isFinite(y) && Math.abs(y - lastY) > Math.max(1.5, lastFontSize * 0.2);

    if (movedToAnotherLine) finishLine();

    if (line && !/\s$/u.test(line) && !/^\s/u.test(value)) {
      const gap = Number.isFinite(x) && Number.isFinite(lastEndX) ? x - lastEndX : 0;
      if (gap > Math.max(0.75, fontSize * 0.12)) line += " ";
    }

    line += value;
    lastY = Number.isFinite(y) ? y : lastY;
    lastFontSize = fontSize || lastFontSize;
    if (Number.isFinite(x)) {
      const width = Number(item.width);
      lastEndX = x + (Number.isFinite(width) ? width : 0);
    }

    if (item.hasEOL) finishLine();
  }

  finishLine();
  return lines.join("\n");
}

async function renderPage(pageData) {
  const textContent = await pageData.getTextContent({
    normalizeWhitespace: true,
    disableCombineTextItems: false,
  });
  return pageTextFromItems(textContent.items || []);
}

export function cleanExtractedText(text) {
  return String(text || "")
    .replace(/\u0000/gu, "")
    .replace(/\r\n?/gu, "\n")
    .replace(/\u00a0/gu, " ")
    .normalize("NFKC")
    // PDF line wrapping commonly splits a word after a discretionary hyphen.
    // Requiring a lower-case continuation avoids joining most real list dashes.
    .replace(/([\p{L}]{2,})-\s*\n\s*(?=[\p{Ll}])/gu, "$1")
    .split("\n")
    .map((line) => line.replace(/[\t\f\v ]+/gu, " ").trim())
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

function normalizedMarginLine(line) {
  const normalized = line
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/\d+/gu, "#")
    .replace(/\s+/gu, " ")
    .trim();
  return normalized && normalized.length <= 180 ? normalized : null;
}

function boundaryCandidates(lines, side) {
  const indexed = lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => line.trim());
  return side === "header" ? indexed.slice(0, MARGIN_LINE_LIMIT) : indexed.slice(-MARGIN_LINE_LIMIT);
}

function repeatedBoundaryLines(pageLines, side) {
  const occurrences = new Map();

  for (const lines of pageLines) {
    const seenOnPage = new Set();
    for (const { line } of boundaryCandidates(lines, side)) {
      const key = normalizedMarginLine(line);
      if (key) seenOnPage.add(key);
    }
    for (const key of seenOnPage) occurrences.set(key, (occurrences.get(key) || 0) + 1);
  }

  const threshold = Math.max(2, Math.ceil(pageLines.length * 0.6));
  return new Set([...occurrences].filter(([, count]) => count >= threshold).map(([line]) => line));
}

export function removeRepeatedMargins(pageTexts) {
  if (pageTexts.length < 2) return pageTexts;

  const pageLines = pageTexts.map((text) => text.split("\n"));
  const repeatedHeaders = repeatedBoundaryLines(pageLines, "header");
  const repeatedFooters = repeatedBoundaryLines(pageLines, "footer");

  return pageLines.map((lines) => {
    const removable = new Set();
    for (const { line, index } of boundaryCandidates(lines, "header")) {
      if (repeatedHeaders.has(normalizedMarginLine(line))) removable.add(index);
    }
    for (const { line, index } of boundaryCandidates(lines, "footer")) {
      if (repeatedFooters.has(normalizedMarginLine(line))) removable.add(index);
    }

    const remaining = lines.filter((_, index) => !removable.has(index));
    // A repeated-content heuristic must never turn an otherwise non-empty page
    // into an empty one. This also protects short title-only PDFs.
    if (!remaining.some((line) => line.trim()) && lines.some((line) => line.trim())) return lines.join("\n").trim();
    return remaining.join("\n").replace(/^\n+|\n+$/gu, "").trim();
  });
}

function pdfMetadata(parsed) {
  const xmp = typeof parsed.metadata?.getAll === "function" ? safeMetadata(parsed.metadata.getAll()) : safeMetadata(parsed.metadata);
  const info = safeMetadata(parsed.info);
  return Object.keys(xmp).length ? { ...info, xmp } : info;
}

/**
 * Parse a PDF into cleaned, page-addressable text.
 *
 * @param {string} filePath absolute or working-directory-relative PDF path
 * @returns {Promise<{pages: Array<{pageNumber: number, text: string}>, pageCount: number, metadata: object}>}
 */
export async function parsePdf(filePath) {
  if (typeof filePath !== "string" || !filePath.trim()) {
    throw parserError("A PDF file path is required.", "PDF_PATH_REQUIRED");
  }

  let buffer;
  try {
    buffer = await fs.readFile(filePath);
  } catch (cause) {
    throw parserError("The uploaded PDF could not be read.", "PDF_READ_FAILED", cause);
  }

  if (!buffer.length) throw parserError("The uploaded PDF is empty.", "EMPTY_PDF_FILE");
  const prefix = buffer.subarray(0, Math.min(buffer.length, HEADER_SCAN_BYTES)).toString("latin1");
  if (!prefix.includes(PDF_MAGIC)) {
    throw parserError("The uploaded file does not have a valid PDF signature.", "INVALID_PDF_SIGNATURE");
  }

  const rawPages = [];
  let parsed;
  try {
    // pdf-parse 1.x bundles an older pdf.js that misreads Node Buffers as
    // binary strings on newer Node releases. A plain Uint8Array preserves the
    // bytes and works across the supported Node 20+ range.
    parsed = await pdfParse(new Uint8Array(buffer), {
      pagerender: async (pageData) => {
        const text = await renderPage(pageData);
        const pageNumber = Number(pageData.pageNumber) || rawPages.length + 1;
        rawPages[pageNumber - 1] = text;
        return text;
      },
    });
  } catch (cause) {
    throw parserError("The uploaded PDF could not be parsed.", "PDF_PARSE_FAILED", cause);
  }

  const pageCount = Number(parsed.numpages) || rawPages.length;
  const cleanedPages = removeRepeatedMargins(
    Array.from({ length: pageCount }, (_, index) => cleanExtractedText(rawPages[index] || "")),
  );
  const pages = cleanedPages.map((text, index) => ({ pageNumber: index + 1, text }));

  if (!pages.some(({ text }) => text.trim())) {
    throw parserError("The PDF does not contain extractable text.", "PDF_TEXT_EMPTY");
  }

  return { pages, pageCount, metadata: pdfMetadata(parsed) };
}
