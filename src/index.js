import "./config.js"; // must run first: loads .env and validates required keys

import express from "express";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";
import os from "os";
import uploadRouter from "./routes/upload.js";
import askRouter from "./routes/ask.js";
import documentsRouter from "./routes/documents.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "../public")));

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

app.use("/api/upload", uploadRouter);
app.use("/api/ask", askRouter);
app.use("/api/documents", documentsRouter);

function getLanAddress() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === "IPv4" && !iface.internal) {
        return iface.address;
      }
    }
  }
  return null;
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, "0.0.0.0", () => {
  console.log(`NextAI server running on http://localhost:${PORT}`);
  const lanAddress = getLanAddress();
  if (lanAddress) {
    console.log(`On the same WiFi network, open: http://${lanAddress}:${PORT}`);
  }
});
