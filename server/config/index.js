import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const configDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(configDirectory, "../..");

dotenv.config({ path: path.join(repositoryRoot, ".env") });

function integerFromEnv(name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const rawValue = process.env[name];
  const value = rawValue === undefined || rawValue === "" ? fallback : Number(rawValue);

  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }

  return value;
}

function enumFromEnv(name, fallback, allowedValues) {
  const value = process.env[name] || fallback;
  if (!allowedValues.includes(value)) {
    throw new Error(`${name} must be one of: ${allowedValues.join(", ")}.`);
  }
  return value;
}

const chunkSize = integerFromEnv("CHUNK_SIZE", 512, { min: 64, max: 8_192 });
const chunkOverlap = integerFromEnv("CHUNK_OVERLAP", 64, { min: 0, max: 4_096 });

if (chunkOverlap >= chunkSize) {
  throw new Error("CHUNK_OVERLAP must be smaller than CHUNK_SIZE.");
}

export const config = Object.freeze({
  nodeEnv: process.env.NODE_ENV || "development",
  port: integerFromEnv("PORT", 3_000, { min: 1, max: 65_535 }),
  clientOrigin: process.env.CLIENT_ORIGIN || "http://localhost:5173",
  repositoryRoot,
  uploadDirectory: path.join(repositoryRoot, "server", "uploads"),
  clientDistDirectory: path.join(repositoryRoot, "client", "dist"),
  maxUploadBytes: 20 * 1024 * 1024,
  chunkSize,
  chunkOverlap,
  splitterStrategy: enumFromEnv("SPLITTER_STRATEGY", "recursive", ["fixed", "recursive"]),
  topK: integerFromEnv("TOP_K", 5, { min: 1, max: 20 }),
  embeddingModel: process.env.EMBEDDING_MODEL || "text-embedding-3-small",
  generationModel: process.env.GENERATION_MODEL || "gpt-4o-mini",
  embeddingBatchSize: integerFromEnv("EMBEDDING_BATCH_SIZE", 100, { min: 1, max: 2_048 }),
  embeddingCacheSize: integerFromEnv("EMBEDDING_CACHE_SIZE", 5_000, { min: 1, max: 100_000 }),
  contextTokenBudget: integerFromEnv("CONTEXT_TOKEN_BUDGET", 6_000, { min: 256, max: 100_000 }),
  openAITimeoutMs: integerFromEnv("OPENAI_TIMEOUT_MS", 30_000, { min: 1_000, max: 300_000 }),
  openAIMaxRetries: integerFromEnv("OPENAI_MAX_RETRIES", 2, { min: 0, max: 10 }),
  maxSessionTurns: integerFromEnv("MAX_SESSION_TURNS", 6, { min: 1, max: 50 }),
  maxSessions: integerFromEnv("MAX_SESSIONS", 1_000, { min: 1, max: 100_000 }),
  openAIProxyUrl: process.env.HTTPS_PROXY || process.env.HTTP_PROXY || "",
  openAIBaseUrl: process.env.OPENAI_BASE_URL || "",
});

export function assertOpenAIConfigured() {
  if (!process.env.OPENAI_API_KEY) {
    const error = new Error("OPENAI_API_KEY is required for PDF ingestion and chat.");
    error.code = "OPENAI_API_KEY_MISSING";
    throw error;
  }
}

export function publicConfig() {
  return {
    chunkSize: config.chunkSize,
    chunkOverlap: config.chunkOverlap,
    splitterStrategy: config.splitterStrategy,
    topK: config.topK,
    embeddingModel: config.embeddingModel,
    generationModel: config.generationModel,
    contextTokenBudget: config.contextTokenBudget,
    maxUploadMb: config.maxUploadBytes / 1024 / 1024,
  };
}
