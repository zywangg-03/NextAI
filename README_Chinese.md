# NextAI

[English](README.md) | 简体中文

NextAI 是一个面向 PDF 的端到端 RAG 问答应用：本地解析与清洗文档，调用 OpenAI 生成 embedding，在进程内完成向量检索，并通过 React/Ant Design 页面流式展示带页码引用的回答。默认使用 Recursive 切分，参数为 `chunkSize=512`、`chunkOverlap=64`。

## 1. 架构图

```mermaid
flowchart LR
  subgraph ingest [文档摄取]
    A[上传 PDF] --> B[MIME / 20 MB / PDF 签名校验]
    B --> C[逐页解析与文本清洗]
    C --> D[Fixed 或 Recursive 切分 512/64]
    D --> E[批量 Embedding + LRU 缓存]
    E --> F[进程内向量库]
  end

  subgraph query [问答检索]
    G[问题 + 会话历史] --> H[多轮问题改写]
    H --> I[Query Embedding + 缓存]
    I --> J[按 documentId 余弦 Top-K 检索]
    F --> J
    J --> K[Token 预算内组装 Context]
    K --> L[LLM 生成带引用回答]
    L --> M[SSE: sources → token → done]
  end
```

PDF 按页切分以保留引用页码。Document/query embedding 共用带容量上限的 SHA-256 LRU；规范化后完全相同的文本可复用向量。文档记录、向量、缓存和会话均保存在当前 Node.js 进程内。

## 2. 技术栈

- 前端：React 18、Ant Design 5、Vite
- 服务端：Node.js、Express、Multer、`pdf-parse`
- RAG：LangChain text splitters、`@langchain/openai`、`js-tiktoken`
- 模型默认值：`text-embedding-3-small`、`gpt-4o-mini`
- 测试：Node.js `node:test`；自动化测试中的 OpenAI 调用使用 mock

## 3. 本地启动

要求 Node.js `>=22.13.0` 和 npm。

```bash
cp .env.example .env
npm ci
```

在根目录 `.env` 中填写：

```dotenv
OPENAI_API_KEY=sk-...
```

启动开发环境：

```bash
npm run dev
```

- 前端：`http://localhost:5173`
- API：`http://localhost:3000`
- 健康检查：`http://localhost:3000/api/health`

构建并由 Express 提供前端静态文件：

```bash
npm run build
npm start
```

验证代码：

```bash
npm test
npm run check
```

常用配置如下，完整示例见 `.env.example`：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | API 端口 |
| `CLIENT_ORIGIN` | `http://localhost:5173` | 允许的前端 Origin |
| `CHUNK_SIZE` / `CHUNK_OVERLAP` | `512` / `64` | 字符切分参数 |
| `SPLITTER_STRATEGY` | `recursive` | `fixed` 或 `recursive` |
| `TOP_K` | `5` | 检索块数量 |
| `EMBEDDING_MODEL` | `text-embedding-3-small` | Embedding 模型及缓存命名空间 |
| `GENERATION_MODEL` | `gpt-4o-mini` | 问题改写与回答模型 |
| `EMBEDDING_BATCH_SIZE` / `EMBEDDING_CACHE_SIZE` | `100` / `5000` | 批量大小与 LRU 上限 |
| `CONTEXT_TOKEN_BUDGET` | `6000` | Context token 预算 |
| `OPENAI_TIMEOUT_MS` / `OPENAI_MAX_RETRIES` | `30000` / `2` | API 超时与重试 |
| `OPENAI_BASE_URL`、`HTTPS_PROXY` / `HTTP_PROXY` | 空 | 可选兼容端点或代理 |

## 4. API

普通错误统一返回 `{ "error": { "code": "...", "message": "..." } }`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health` | 健康检查 |
| `GET` | `/api/stats` | 文档、向量、缓存与会话统计 |
| `POST` | `/api/documents/upload` | 上传 PDF，字段为 `file`，可选 `strategy` |
| `POST` | `/api/documents` | 上传 PDF 的简写别名 |
| `GET` | `/api/documents` | 文档列表 |
| `GET` | `/api/documents/:documentId` | 获取单个文档 |
| `GET` | `/api/documents/:documentId/status` | 查询摄取进度 |
| `DELETE` | `/api/documents/:documentId` | 删除文档、向量与关联会话 |
| `DELETE` | `/api/documents` | 清空当前进程内数据 |
| `POST` | `/api/chat` | 非流式问答 |
| `POST` | `/api/chat/stream` | 创建一次性 SSE 请求 |
| `GET` | `/api/chat/stream/:streamId` | 消费 SSE 流 |

上传后返回 `202`。状态依次为 `queued`、`parsing`、`splitting`、`embedding`，最终为 `ready` 或 `failed`。

```bash
curl -X POST http://localhost:3000/api/documents/upload \
  -F 'file=@./paper.pdf;type=application/pdf' \
  -F 'strategy=recursive'
```

非流式问答：

```bash
curl -X POST http://localhost:3000/api/chat \
  -H 'Content-Type: application/json' \
  -d '{"documentId":"uuid","sessionId":"demo","question":"作者的主要结论是什么？"}'
```

浏览器 `EventSource` 不能提交 JSON，因此流式问答分两步：

```bash
# 1. 提交问题，获得 60 秒有效、只能使用一次的 streamUrl
curl -X POST http://localhost:3000/api/chat/stream \
  -H 'Content-Type: application/json' \
  -d '{"documentId":"uuid","sessionId":"demo","question":"它的准确率是多少？"}'

# 2. 使用返回的 streamId 建立 SSE 连接
curl -N http://localhost:3000/api/chat/stream/<streamId>
```

事件顺序为 `sources` → `token`（零到多次）→ `done`；失败时为 `error`。`sources` 包含引用编号、页码、相似度和检索原文。

应用保留 `/api/upload` 与 `/api/ask` 作为旧原型兼容路由前缀；新客户端应使用上表中的主路径。

## 5. Fixed 与 Recursive 测试对比

无标注问题时，脚本只对同一 PDF 比较可验证的切分统计，不调用 OpenAI，也不输出检索质量数字：

```bash
npm run benchmark -- \
  --pdf ./path/to/paper.pdf \
  --out ./benchmark-splitting.json
```

如需 Recall@K 和 MRR，准备真实答案短语确实存在于 PDF 文本中的问题文件，再设置 `OPENAI_API_KEY`：

```json
[
  {
    "question": "训练集包含多少个样本？",
    "answers": ["12,480 个样本", "12480 个样本"]
  }
]
```

```bash
npm run benchmark -- \
  --pdf ./path/to/paper.pdf \
  --questions ./path/to/questions.json \
  --out ./benchmark-report.json
```

| 指标 | 口径 | Fixed / Recursive 报告字段 |
| --- | --- | --- |
| 平均块长度 | chunk 字符数均值 | `results.*.splitting.averageChunkLength` |
| 断句率 | 不以中英文句号、问号或感叹号结尾的 chunk 比例 | `results.*.splitting.fragmentationRate` |
| Recall@K | Top-K 至少含一个答案短语的题目比例 | `results.*.retrieval.recallAtK` |
| MRR | 首个答案块排名倒数的均值 | `results.*.retrieval.meanReciprocalRank` |

答案命中使用 `NFKC + lowercase + 折叠空白` 后的精确子串匹配，不使用 LLM 裁判。报告同时记录 PDF、解析文本和问题文件的 SHA-256，以及日期、模型和当前 chunk size、overlap、Top-K 配置；只有这些条件一致时才应比较 Fixed 与 Recursive。仓库没有内置标准语料和 qrels，因此不声明未经复现的提升比例。

## 6. 设计/部署说明

- PDF 在本机逐页解析；原始 PDF 不发送给 OpenAI，但清洗后的 chunks、问题、检索 context 和有限会话历史会发送到配置的 API endpoint。
- 上传使用 20 MB 上限的内存缓冲，校验后以临时文件交给异步摄取；摄取完成或取消后删除。扫描件没有 OCR，加密 PDF、复杂表格、多栏和公式可能解析失败。
- 向量检索为单进程内的线性扫描和排序，重启会丢失文档、向量、缓存与会话；不适合多实例或大规模生产数据。
- 当前没有登录、租户隔离、持久化、配额、速率限制、恶意文件扫描或审计。正式部署需在外层配置 TLS、访问控制、请求日志脱敏和资源限制，并正确设置 `CLIENT_ORIGIN`。
- LRU 仅复用规范化后完全相同、模型名相同的 embedding；相似问题不会命中，也不会缓存最终回答。
- 引用、余弦相似度和“只依据 context”的提示词不能保证事实正确。高风险场景仍需独立评测与人工复核。
- 仓库测试验证本地代码路径并 mock OpenAI，不代表已使用真实 API key、真实语料或云环境完成验收。
