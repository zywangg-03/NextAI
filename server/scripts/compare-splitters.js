#!/usr/bin/env node

import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { config } from "../config/index.js";
import { embedDocuments, embedQuery, getEmbeddingStats } from "../services/embeddings.js";
import { parsePdf } from "../services/parser.js";
import { calculateSplitMetrics, splitPages } from "../services/splitter.js";
import { InMemoryVectorStore } from "../services/vectorStore.js";

const STRATEGIES = ["fixed", "recursive"];

function usage() {
  return `Usage:
  npm run benchmark -- --pdf <file.pdf> [--questions <questions.json>] [--out <report.json>]

questions.json must be an array (or { "questions": [...] }) whose entries are:
  { "question": "...", "answer": "exact answer phrase" }
or:
  { "question": "...", "answers": ["accepted phrase", "alias"] }

Without --questions the script performs parsing/splitting only and does not emit
retrieval-quality numbers. With --questions it calls the configured OpenAI
embedding model and evaluates exact normalized answer-bearing retrieval.`;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function normalizedForMatch(value) {
  return String(value).normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

function answerBearing(text, answers) {
  const normalizedText = normalizedForMatch(text);
  return answers.some((answer) => normalizedText.includes(normalizedForMatch(answer)));
}

function parseQuestions(contents, filePath) {
  let parsed;
  try {
    parsed = JSON.parse(contents);
  } catch (cause) {
    throw new Error(`Could not parse questions JSON at ${filePath}.`, { cause });
  }

  const entries = Array.isArray(parsed) ? parsed : parsed?.questions;
  if (!Array.isArray(entries) || !entries.length) {
    throw new TypeError("Questions JSON must contain a non-empty array.");
  }

  return entries.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new TypeError(`questions[${index}] must be an object.`);
    }
    const question = typeof entry.question === "string" ? entry.question.trim() : "";
    const suppliedAnswers = Array.isArray(entry.answers) ? entry.answers : [entry.answer];
    const answers = suppliedAnswers
      .filter((answer) => typeof answer === "string")
      .map((answer) => answer.trim())
      .filter(Boolean);

    if (!question) throw new TypeError(`questions[${index}].question must be a non-empty string.`);
    if (!answers.length) {
      throw new TypeError(`questions[${index}] must provide a non-empty answer or answers array.`);
    }
    return { id: entry.id ?? index + 1, question, answers };
  });
}

function round(value, digits = 6) {
  return Number(value.toFixed(digits));
}

async function evaluateStrategy(chunks, vectors, questions, queryVectors, strategy) {
  const documentId = `benchmark-${strategy}`;
  const store = new InMemoryVectorStore();
  store.add(
    chunks.map((chunk, index) => ({
      ...chunk,
      vector: vectors[index],
      metadata: { ...chunk.metadata, documentId },
    })),
  );

  const startedAt = performance.now();
  const cases = questions.map((entry, index) => {
    const results = store.search(queryVectors[index], config.topK, { documentId });
    const ranked = results.map((result, resultIndex) => ({
      rank: resultIndex + 1,
      id: result.id,
      pageNumber: result.metadata.pageNumber ?? null,
      score: round(result.score),
      answerBearing: answerBearing(result.text, entry.answers),
    }));
    const firstMatch = ranked.find(({ answerBearing: isMatch }) => isMatch);

    return {
      id: entry.id,
      question: entry.question,
      hitAtK: Boolean(firstMatch),
      firstAnswerBearingRank: firstMatch?.rank ?? null,
      reciprocalRank: firstMatch ? round(1 / firstMatch.rank) : 0,
      retrieved: ranked,
    };
  });

  const hits = cases.filter(({ hitAtK }) => hitAtK).length;
  const reciprocalRankTotal = cases.reduce((sum, entry) => sum + entry.reciprocalRank, 0);
  return {
    topK: config.topK,
    questionCount: cases.length,
    recallAtK: round(hits / cases.length),
    meanReciprocalRank: round(reciprocalRankTotal / cases.length),
    answerBearingHits: hits,
    answerBearingHitRate: round(hits / cases.length),
    retrievalMs: round(performance.now() - startedAt, 2),
    cases,
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      pdf: { type: "string" },
      questions: { type: "string" },
      out: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
    allowPositionals: false,
  });

  if (values.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  if (!values.pdf) throw new TypeError(`--pdf is required.\n\n${usage()}`);

  const pdfPath = path.resolve(values.pdf);
  const outputPath = values.out ? path.resolve(values.out) : null;
  const questionsPath = values.questions ? path.resolve(values.questions) : null;
  if (outputPath === pdfPath || (questionsPath && outputPath === questionsPath)) {
    throw new RangeError("--out must not overwrite the input PDF or questions file.");
  }
  const pdfBytes = await fs.readFile(pdfPath);
  const parsed = await parsePdf(pdfPath);
  const parsedText = parsed.pages.map(({ pageNumber, text }) => `${pageNumber}\u0000${text}`).join("\u000c");

  const chunksByStrategy = {};
  for (const strategy of STRATEGIES) {
    chunksByStrategy[strategy] = await splitPages(parsed.pages, {
      strategy,
      chunkSize: config.chunkSize,
      chunkOverlap: config.chunkOverlap,
      documentId: `benchmark-${strategy}`,
      filename: path.basename(pdfPath),
    });
  }

  let questions = null;
  let questionsMetadata = null;
  if (questionsPath) {
    const questionsContents = await fs.readFile(questionsPath, "utf8");
    questions = parseQuestions(questionsContents, questionsPath);
    questionsMetadata = {
      file: path.basename(questionsPath),
      sha256: sha256(questionsContents),
      count: questions.length,
      answerMatch: "NFKC + Unicode lowercase + collapsed-whitespace exact substring",
    };
  }

  const report = {
    schemaVersion: 1,
    date: new Date().toISOString(),
    corpus: {
      file: path.basename(pdfPath),
      sha256: sha256(pdfBytes),
      sha256Basis: "raw PDF bytes",
      parsedTextSha256: sha256(parsedText),
      bytes: pdfBytes.length,
      pageCount: parsed.pageCount,
    },
    config: {
      strategies: STRATEGIES,
      chunkSize: config.chunkSize,
      chunkOverlap: config.chunkOverlap,
      topK: config.topK,
    },
    model: {
      embedding: questions ? config.embeddingModel : null,
      note: questions
        ? "Configured embedding model used for document and query vectors."
        : "Not used: --questions was not supplied.",
    },
    questions: questionsMetadata,
    results: {},
  };

  if (questions) {
    const queryVectors = [];
    for (const { question } of questions) queryVectors.push(await embedQuery(question));

    for (const strategy of STRATEGIES) {
      const embeddingStartedAt = performance.now();
      const vectors = await embedDocuments(chunksByStrategy[strategy].map(({ text }) => text));
      const embeddingMs = round(performance.now() - embeddingStartedAt, 2);
      report.results[strategy] = {
        splitting: calculateSplitMetrics(chunksByStrategy[strategy]),
        embeddingMs,
        retrieval: await evaluateStrategy(
          chunksByStrategy[strategy],
          vectors,
          questions,
          queryVectors,
          strategy,
        ),
      };
    }
    report.embeddingCache = getEmbeddingStats();
  } else {
    for (const strategy of STRATEGIES) {
      report.results[strategy] = {
        splitting: calculateSplitMetrics(chunksByStrategy[strategy]),
        retrieval: null,
      };
    }
    report.retrievalNote = "No retrieval metrics were computed because --questions was not supplied.";
  }

  const serialized = `${JSON.stringify(report, null, 2)}\n`;
  if (outputPath) {
    await fs.writeFile(outputPath, serialized, "utf8");
    process.stderr.write(`Benchmark report written to ${outputPath}\n`);
  }
  process.stdout.write(serialized);
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message || error}\n`);
  process.exitCode = 1;
});
