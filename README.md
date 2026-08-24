# NextAI

English | [简体中文](README_Chinese.md)

NextAI is an end-to-end Retrieval-Augmented Generation (RAG) application for question answering over user-uploaded PDFs. It parses and cleans page-level text, compares fixed and recursive chunking, generates embeddings, performs document-scoped vector retrieval, assembles citation-ready context, and streams grounded answers through a React interface.

The default retrieval configuration is recursive character splitting with a chunk size/overlap of `512/64` and `topK=5`. Documents, vectors, embedding cache entries, and chat sessions are intentionally kept in process memory.

## 1. Architecture Diagram

```mermaid
flowchart LR
  subgraph Ingestion
    A["PDF upload"] --> B["Validate MIME, size, signature"]
    B --> C["Parse and clean page text"]
    C --> D["Fixed or recursive split\n512 / 64"]
    D --> E["Batched embeddings"]
    E <--> F["Exact-normalized LRU cache"]
    E --> G["In-memory vector store"]
  end

  subgraph Query
    H["Question + documentId + sessionId"] --> I["Rewrite with recent history"]
    I --> J["Query embedding"]
    J <--> F
    J --> K["Document-filtered cosine search"]
    G --> K
    K --> L["Token-budgeted context"]
    L --> M["Grounded LLM response"]
    M --> N["SSE: sources → token* → done"]
  end
```

The raw PDF is parsed locally and its temporary file is removed after ingestion. Extracted chunks are sent to the configured embedding endpoint; the retrieved context, question, and recent conversation history are sent to the configured generation endpoint.

## 2. Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | React 18, Ant Design 5, Vite |
| API | Node.js 22, Express, Multer |
| PDF processing | `pdf-parse`, page-aware cleanup |
| RAG | LangChain text splitters, `@langchain/openai`, `js-tiktoken` |
| Retrieval | Custom in-memory cosine vector store |
| Runtime state | Bounded in-memory LRU caches and session store |
| Testing / CI | Node.js `node:test`, ESLint, GitHub Actions |

## 3. Local Setup

### Prerequisites

- Node.js `>=22.13.0` and npm (`.nvmrc` is included)
- An API key accepted by the configured OpenAI-compatible endpoint for real ingestion and chat

### Install and run

```bash
cp .env.example .env
npm ci
```

Set at least the following value in the root `.env` file:

```dotenv
OPENAI_API_KEY=your_api_key
```

Start the API and Vite development server:

```bash
npm run dev
```

| Service | URL |
| --- | --- |
| Web UI | `http://localhost:5173` |
| API | `http://localhost:3000` |
| Health check | `http://localhost:3000/api/health` |

Build the client and serve it from Express:

```bash
npm run build
npm start
```

Run all local checks:

```bash
npm run check
```

`npm run check` runs frontend linting, server tests, and the client build. Server tests use deterministic fake embedding providers and dynamically generated local test inputs; they do not call or validate a real OpenAI account, key, model, quota, proxy, or billing setup.

### Configuration

Server configuration is loaded from the root `.env` file.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Express port |
| `CLIENT_ORIGIN` | `http://localhost:5173` | Allowed browser origin for split deployments |
| `CHUNK_SIZE` | `512` | Target chunk limit in JavaScript string units |
| `CHUNK_OVERLAP` | `64` | Target overlap; must be smaller than chunk size |
| `SPLITTER_STRATEGY` | `recursive` | `fixed` or `recursive` |
| `TOP_K` | `5` | Retrieved chunks per question |
| `EMBEDDING_MODEL` | `text-embedding-3-small` | Document/query embedding model and cache namespace |
| `GENERATION_MODEL` | `gpt-4o-mini` | Query rewriting and answer generation model |
| `EMBEDDING_BATCH_SIZE` | `100` | Maximum document texts per provider batch |
| `EMBEDDING_CACHE_SIZE` | `5000` | Maximum exact embedding cache entries |
| `CONTEXT_TOKEN_BUDGET` | `6000` | Maximum retrieved-context token budget |
| `OPENAI_TIMEOUT_MS` | `30000` | Provider request timeout |
| `OPENAI_MAX_RETRIES` | `2` | Provider retry count |
| `MAX_SESSION_TURNS` | `6` | Recent turns retained per session |
| `MAX_SESSIONS` | `1000` | Maximum in-memory sessions |
| `OPENAI_BASE_URL` | unset | Optional compatible API endpoint |
| `HTTPS_PROXY` / `HTTP_PROXY` | unset | Optional outbound proxy |

Uploads are limited to one PDF of at most 20 MB. For the frontend, `VITE_API_PROXY_TARGET` changes the development proxy and `VITE_API_BASE_URL` sets a separate API origin at build time.

## 4. API

Normal errors use `{ "error": { "code": "...", "message": "..." } }`. Document ingestion progresses through `queued`, `parsing`, `splitting`, and `embedding`, then ends as `ready` or `failed`.

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Health and public RAG configuration |
| `GET` | `/api/stats` | Document, vector, session, and embedding-cache statistics |
| `POST` | `/api/documents/upload` | Upload `multipart/form-data`; field `file`, optional `strategy` |
| `POST` | `/api/documents` | Short alias for upload |
| `GET` | `/api/documents` | List in-memory documents |
| `GET` | `/api/documents/:documentId` | Get one document |
| `GET` | `/api/documents/:documentId/status` | Poll ingestion status |
| `DELETE` | `/api/documents/:documentId` | Cancel ingestion and remove document state |
| `DELETE` | `/api/documents` | Clear all documents, vectors, sessions, and embedding cache |
| `POST` | `/api/chat` | Return one non-streaming answer |
| `POST` | `/api/chat/stream` | Create a short-lived one-use stream ticket |
| `GET` | `/api/chat/stream/:streamId` | Consume the SSE stream ticket |

Upload a PDF:

```bash
curl -X POST http://localhost:3000/api/documents/upload \
  -F 'file=@./paper.pdf;type=application/pdf' \
  -F 'strategy=recursive'
```

Non-streaming chat accepts `documentId`, optional `sessionId`, and `question`:

```bash
curl -X POST http://localhost:3000/api/chat \
  -H 'Content-Type: application/json' \
  -d '{"documentId":"<document-id>","sessionId":"demo","question":"What is the main conclusion?"}'
```

Streaming uses two steps so question text is sent in a JSON body rather than an EventSource URL:

```bash
# 1. Create a one-use ticket (201 Created, expires after 60 seconds).
curl -X POST http://localhost:3000/api/chat/stream \
  -H 'Content-Type: application/json' \
  -d '{"documentId":"<document-id>","sessionId":"demo","question":"What is the main conclusion?"}'

# Response: {"streamId":"...","streamUrl":"/api/chat/stream/...","expiresInMs":60000}

# 2. Consume the returned streamUrl once.
curl -N http://localhost:3000/api/chat/stream/<stream-id>
```

The SSE event sequence is:

```text
event: sources
data: {"sessionId":"...","rewrittenQuestion":"...","sources":[...],"contextTokens":321,"contextTruncated":false}

event: token
data: {"token":"answer fragment"}

event: done
data: {"sessionId":"..."}
```

Failures after the stream opens use an `error` event with `{ "code", "message" }`. Stream tickets expire, are consumed before model work starts, and cannot be replayed. `/api/upload` and `/api/ask` remain compatibility route prefixes; new clients should use the endpoints above.

## 5. Fixed vs Recursive Evaluation

The benchmark parses one real PDF once, then applies both splitters with the same configured chunk size, overlap, and `topK`. Without labeled questions it reports splitting metrics only and does not call an embedding provider:

```bash
npm run benchmark -- \
  --pdf ./path/to/paper.pdf \
  --out ./benchmark-splitting.json
```

For retrieval evaluation, provide a non-empty JSON array with exact answer-bearing phrases:

```json
[
  {
    "id": "q1",
    "question": "How many samples were used?",
    "answers": ["12,480 samples", "12480 samples"]
  }
]
```

Then run the benchmark with a configured API key:

```bash
npm run benchmark -- \
  --pdf ./path/to/paper.pdf \
  --questions ./path/to/questions.json \
  --out ./benchmark-report.json
```

| Measure | Fixed result | Recursive result |
| --- | --- | --- |
| Chunk count | `results.fixed.splitting.chunkCount` | `results.recursive.splitting.chunkCount` |
| Average chunk length | `results.fixed.splitting.averageChunkLength` | `results.recursive.splitting.averageChunkLength` |
| Fragmentation rate | `results.fixed.splitting.fragmentationRate` | `results.recursive.splitting.fragmentationRate` |
| Recall@K | `results.fixed.retrieval.recallAtK` | `results.recursive.retrieval.recallAtK` |
| MRR | `results.fixed.retrieval.meanReciprocalRank` | `results.recursive.retrieval.meanReciprocalRank` |
| Answer-bearing hits | `results.fixed.retrieval.answerBearingHits` | `results.recursive.retrieval.answerBearingHits` |

`fragmentationRate` is the fraction of chunks that do not end with recognized sentence punctuation. Retrieval relevance is an exact substring check after NFKC normalization, lowercasing, and whitespace collapse; it is not an LLM judgment. The report records UTC date, raw-PDF and parsed-text SHA-256 values, question-file SHA-256, configuration, model, and per-question rankings.

No benchmark scores are committed because this repository does not define a canonical PDF and labeled question set. Compare reports only when corpus/question hashes, model, and configuration match.

## 6. Design / Deployment Notes

- **Chunking:** fixed splitting is the character-window baseline; recursive splitting prefers paragraph, line, sentence, punctuation, and whitespace boundaries. Pages are split independently to preserve page citations.
- **Embedding cache:** document and query embeddings share one bounded LRU. A key is `SHA-256("embedding:" + model + "\0" + normalizedText)`, where text is NFKC-normalized, whitespace-collapsed, and trimmed. This is exact caching, not semantic caching; case changes and paraphrases miss.
- **Concurrent work:** identical in-flight embedding keys are shared. Consumer cancellation stops that consumer's wait; provider batches continue only while at least one subscriber still needs an unprocessed key.
- **Context and sessions:** cosine results are filtered by document, ordered by score, and assembled under a token budget. Recent in-memory turns are used to rewrite follow-up questions before retrieval.
- **Provider data and cost:** raw PDF files are not uploaded by this application, but extracted chunks, questions, retrieved context, and recent history are sent to the configured API endpoint. Embedding input plus generation input/output consume provider quota and may incur cost. Verify the selected provider's current pricing, retention, and compliance terms before using sensitive documents.
- **In-memory state:** a process restart loses document metadata, vectors, cache entries, pending stream tickets, and sessions. Uploaded PDFs are deleted after ingestion, so indexes cannot be rebuilt automatically.
- **Search complexity:** similarity scoring scans all vectors for the selected document (`O(n·d)`), followed by a full result sort (`O(n log n)`). This design is for a small single-process demo, not a large corpus.
- **PDF limits:** there is no OCR. Scanned, encrypted, table-heavy, multi-column, or complex-layout PDFs may fail or produce poor reading order.
- **Production gaps:** authentication, tenant isolation, persistence, distributed coordination, rate limiting, malware scanning, and durable audit logs are not included. No Docker or cloud deployment configuration is provided.
- **Validation boundary:** CI validates lint, mocked unit/integration behavior, and the frontend build. A real OpenAI-compatible ingestion/chat run must be performed separately in the target environment.
