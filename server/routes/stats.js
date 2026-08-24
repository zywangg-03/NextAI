import { Router } from "express";
import { publicConfig } from "../config/index.js";
import { documentRegistry } from "../services/documentRegistry.js";
import { getEmbeddingStats } from "../services/embeddings.js";
import { sessionStore } from "../services/sessionStore.js";
import { vectorStore } from "../services/vectorStore.js";

const router = Router();

router.get("/", (request, response) => {
  response.json({
    documents: documentRegistry.stats(),
    vectors: { count: vectorStore.count },
    embeddingCache: getEmbeddingStats(),
    sessions: { count: sessionStore.size },
    config: publicConfig(),
  });
});

export default router;
