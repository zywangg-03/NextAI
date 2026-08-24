import { createHash } from "node:crypto";
import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import { config } from "../config/index.js";

const STRATEGIES = new Set(["fixed", "recursive"]);
const RECURSIVE_SEPARATORS = [
  "\n\n",
  "\n",
  "。",
  "！",
  "？",
  ". ",
  "! ",
  "? ",
  "；",
  "; ",
  "，",
  ", ",
  "、",
  " ",
  "",
];

function validatedOptions(options = {}) {
  const strategy = options.strategy ?? config.splitterStrategy;
  const chunkSize = options.chunkSize ?? config.chunkSize;
  const chunkOverlap = options.chunkOverlap ?? config.chunkOverlap;

  if (!STRATEGIES.has(strategy)) throw new RangeError(`Unknown splitting strategy: ${strategy}.`);
  if (!Number.isInteger(chunkSize) || chunkSize <= 0) throw new RangeError("chunkSize must be a positive integer.");
  if (!Number.isInteger(chunkOverlap) || chunkOverlap < 0 || chunkOverlap >= chunkSize) {
    throw new RangeError("chunkOverlap must be a non-negative integer smaller than chunkSize.");
  }

  return { strategy, chunkSize, chunkOverlap };
}

function fixedLengthSplit(text, chunkSize, chunkOverlap) {
  const chunks = [];
  const step = chunkSize - chunkOverlap;
  for (let start = 0; start < text.length; start += step) {
    const chunk = text.slice(start, start + chunkSize).trim();
    if (chunk) chunks.push(chunk);
    if (start + chunkSize >= text.length) break;
  }
  return chunks;
}

function attachLeadingPunctuation(chunks, chunkSize) {
  const adjusted = [];
  for (const original of chunks) {
    let chunk = original.trim();
    const leading = chunk.match(/^([。！？；，、]|[.!?;,](?=\s))\s*/u);
    const previousIndex = adjusted.length - 1;
    if (leading && previousIndex >= 0 && adjusted[previousIndex].length + leading[1].length <= chunkSize) {
      adjusted[previousIndex] += leading[1];
      chunk = chunk.slice(leading[0].length).trimStart();
    }
    if (chunk) adjusted.push(chunk);
  }
  return adjusted;
}

/** Split text with either the fixed baseline or the recursive production strategy. */
export async function splitText(text, options = {}) {
  if (typeof text !== "string") throw new TypeError("text must be a string.");
  const { strategy, chunkSize, chunkOverlap } = validatedOptions(options);
  const source = text.trim();
  if (!source) return [];

  if (strategy === "fixed") return fixedLengthSplit(source, chunkSize, chunkOverlap);

  const splitter = new RecursiveCharacterTextSplitter({
    chunkSize,
    chunkOverlap,
    keepSeparator: true,
    separators: RECURSIVE_SEPARATORS,
  });
  // LangChain keeps a matched separator at the beginning of the following
  // split. Move sentence punctuation back to the sentence it terminates so
  // benchmark metrics and retrieved excerpts reflect natural boundaries.
  return attachLeadingPunctuation(
    (await splitter.splitText(source)).map((chunk) => chunk.trim()).filter(Boolean),
    chunkSize,
  );
}

function pageNumberOf(page, index) {
  const pageNumber = Number(page?.pageNumber);
  return Number.isInteger(pageNumber) && pageNumber > 0 ? pageNumber : index + 1;
}

/**
 * Split each page independently so no chunk can lose its citation page.
 * chunkIndex is document-wide; pageChunkIndex is local to its source page.
 */
export async function splitPages(pages, options = {}) {
  if (!Array.isArray(pages)) throw new TypeError("pages must be an array.");
  const splitOptions = validatedOptions(options);
  const suppliedMetadata = options.metadata && typeof options.metadata === "object" ? options.metadata : {};
  const fallbackId = createHash("sha256")
    .update(pages.map((page) => String(page?.text || "")).join("\u0000"))
    .digest("hex")
    .slice(0, 16);
  const documentId = options.documentId || suppliedMetadata.documentId || fallbackId;
  const chunks = [];

  for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
    const page = pages[pageIndex];
    if (!page || typeof page.text !== "string") throw new TypeError(`pages[${pageIndex}].text must be a string.`);
    const pageNumber = pageNumberOf(page, pageIndex);
    const texts = await splitText(page.text, splitOptions);

    for (let pageChunkIndex = 0; pageChunkIndex < texts.length; pageChunkIndex += 1) {
      const chunkIndex = chunks.length;
      const metadata = {
        ...suppliedMetadata,
        ...(page.metadata && typeof page.metadata === "object" ? page.metadata : {}),
        documentId,
        pageNumber,
        chunkIndex,
        pageChunkIndex,
        strategy: splitOptions.strategy,
        chunkSize: splitOptions.chunkSize,
        chunkOverlap: splitOptions.chunkOverlap,
      };
      if (options.filename !== undefined) metadata.filename = options.filename;

      chunks.push({
        id: `${documentId}:p${pageNumber}:c${pageChunkIndex}`,
        text: texts[pageChunkIndex],
        metadata,
      });
    }
  }

  return chunks;
}

/** Metrics used by the fixed-vs-recursive benchmark and the README evidence table. */
export function calculateSplitMetrics(chunks) {
  if (!Array.isArray(chunks)) throw new TypeError("chunks must be an array.");
  const texts = chunks.map((chunk, index) => {
    const text = typeof chunk === "string" ? chunk : chunk?.text ?? chunk?.pageContent;
    if (typeof text !== "string") throw new TypeError(`chunks[${index}] must be text or contain a text field.`);
    return text.trim();
  });
  const lengths = texts.map((text) => text.length);
  const totalCharacters = lengths.reduce((sum, length) => sum + length, 0);
  const fragmentedChunks = texts.filter(
    (text) => text && !/[.!?。！？][\s"'”’）)\]}]*$/u.test(text),
  ).length;
  const chunkCount = texts.length;

  return {
    chunkCount,
    totalCharacters,
    averageChunkLength: chunkCount ? Number((totalCharacters / chunkCount).toFixed(2)) : 0,
    minChunkLength: chunkCount ? Math.min(...lengths) : 0,
    maxChunkLength: chunkCount ? Math.max(...lengths) : 0,
    fragmentedChunks,
    fragmentationRate: chunkCount ? Number((fragmentedChunks / chunkCount).toFixed(4)) : 0,
  };
}

export { RECURSIVE_SEPARATORS };
