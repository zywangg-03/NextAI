import fs from "node:fs/promises";
import path from "node:path";
import app from "./app.js";
import { config } from "./config/index.js";

await fs.mkdir(config.uploadDirectory, { recursive: true });

const uploadEntries = await fs.readdir(config.uploadDirectory, { withFileTypes: true });
const orphanedUploads = uploadEntries.filter((entry) => entry.isFile() && entry.name !== ".gitkeep");
await Promise.all(orphanedUploads.map((entry) => fs.unlink(path.join(config.uploadDirectory, entry.name))));
if (orphanedUploads.length) {
  console.log(`Removed ${orphanedUploads.length} orphaned temporary upload(s).`);
}

const server = app.listen(config.port, "0.0.0.0", () => {
  console.log(`NextAI is running at http://localhost:${config.port}`);
});

function shutDown(signal) {
  console.log(`Received ${signal}; closing HTTP server.`);
  server.close((error) => {
    if (error) {
      console.error(error);
      process.exitCode = 1;
    }
  });
}

process.once("SIGINT", () => shutDown("SIGINT"));
process.once("SIGTERM", () => shutDown("SIGTERM"));

export default server;
