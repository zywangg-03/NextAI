import { Router } from "express";
import { resetVectorStore, hasIndexedDocuments, getDocumentCount } from "../store/vectorStore.js";

const router = Router();

router.get("/", (req, res) => {
  res.json({
    indexed: hasIndexedDocuments(),
    chunkCount: getDocumentCount(),
  });
});

router.delete("/", (req, res) => {
  resetVectorStore();
  res.json({ message: "Document index cleared." });
});

export default router;
