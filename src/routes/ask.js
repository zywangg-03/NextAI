import { Router } from "express";
import Anthropic from "@anthropic-ai/sdk";
import { getVectorStore, hasIndexedDocuments } from "../store/vectorStore.js";

const router = Router();

// Calling the Anthropic SDK directly here (instead of @langchain/anthropic's
// ChatAnthropic) — that wrapper (0.3.x) hardcodes a legacy top_p/top_k
// sentinel for any model not in its internal allowlist, which current model
// generations (e.g. claude-opus-4-8) reject outright. Retrieval/splitting
// still goes through LangChain; only the final generation call is native.
const client = new Anthropic(); // reads ANTHROPIC_API_KEY from env

router.post("/", async (req, res) => {
  const { question } = req.body;
  if (!question) {
    return res.status(400).json({ error: "Missing 'question' in request body." });
  }

  if (!hasIndexedDocuments()) {
    return res.status(400).json({ error: "No documents indexed yet. Upload a PDF via POST /api/upload first." });
  }

  try {
    const vectorStore = getVectorStore();
    const retriever = vectorStore.asRetriever({ k: 4 });
    const relevantDocs = await retriever.invoke(question);

    const context = relevantDocs.map((d) => d.pageContent).join("\n\n---\n\n");

    const response = await client.messages.create({
      model: "claude-opus-4-8",
      max_tokens: 4096,
      messages: [
        {
          role: "user",
          content: `You are a helpful assistant answering questions based only on the provided document excerpts. If the answer isn't in the excerpts, say so honestly.\n\nDocument excerpts:\n${context}\n\nQuestion: ${question}`,
        },
      ],
    });

    const answer = response.content.find((block) => block.type === "text")?.text ?? "";

    res.json({
      answer,
      sourceChunks: relevantDocs.length,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

export default router;
