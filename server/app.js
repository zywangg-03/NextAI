import fs from "node:fs";
import path from "node:path";
import cors from "cors";
import express from "express";
import { config, publicConfig } from "./config/index.js";
import chatRouter from "./routes/chat.js";
import documentsRouter from "./routes/documents.js";
import statsRouter from "./routes/stats.js";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";

function corsOptions(request, callback) {
  const origin = request.get("Origin");
  let sameOrigin = false;
  try {
    const requestOrigin = `${request.protocol}://${request.get("host")}`;
    sameOrigin = Boolean(origin) && new URL(origin).origin === requestOrigin;
  } catch {
    sameOrigin = false;
  }

  if (!origin || origin === config.clientOrigin || sameOrigin) {
    callback(null, { origin: true });
    return;
  }

  callback(Object.assign(new Error("Origin is not allowed by CORS."), { status: 403, code: "CORS_DENIED" }));
}

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(cors(corsOptions));
  app.use(express.json({ limit: "64kb" }));

  const healthHandler = (request, response) => {
    response.json({ status: "ok", service: "nextai", config: publicConfig() });
  };

  app.get("/api/health", healthHandler);
  app.get("/health", healthHandler);
  app.use("/api/documents", documentsRouter);
  app.use("/api/chat", chatRouter);
  app.use("/api/stats", statsRouter);

  // Backward-compatible aliases for the original prototype API.
  app.use("/api/upload", documentsRouter);
  app.use("/api/ask", chatRouter);

  if (fs.existsSync(config.clientDistDirectory)) {
    app.use(express.static(config.clientDistDirectory));
    app.get(/^\/(?!api(?:\/|$)).*/, (request, response) => {
      response.sendFile(path.join(config.clientDistDirectory, "index.html"));
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

export default createApp();
