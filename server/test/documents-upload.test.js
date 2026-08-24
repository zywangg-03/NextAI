import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  hasPdfSignature,
  persistUploadBuffer,
  uploadConnectionWasInterrupted,
} from "../routes/documents.js";

test("hasPdfSignature validates an in-memory upload without opening a file", () => {
  assert.equal(hasPdfSignature(Buffer.from("%PDF-1.7\nbody")), true);
  assert.equal(hasPdfSignature(Buffer.concat([Buffer.alloc(20), Buffer.from("%PDF-1.4")])), true);
  assert.equal(hasPdfSignature(Buffer.from("not a pdf")), false);
  assert.equal(hasPdfSignature(null), false);
});

test("a normally consumed request is not mistaken for an interrupted upload", () => {
  assert.equal(
    uploadConnectionWasInterrupted({ aborted: false, destroyed: true }, { destroyed: false }),
    false,
  );
  assert.equal(uploadConnectionWasInterrupted({ aborted: true }, { destroyed: false }), true);
  assert.equal(uploadConnectionWasInterrupted({ aborted: false }, { destroyed: true }), true);
});

test("persistUploadBuffer atomically renames a complete upload", async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "nextai-upload-test-"));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const contents = Buffer.from("%PDF-1.4\ncomplete payload");

  const filePath = await persistUploadBuffer(contents, { directory });

  assert.equal(path.dirname(filePath), directory);
  assert.match(path.basename(filePath), /^[\d]+-[0-9a-f-]+\.pdf$/u);
  assert.deepEqual(await fs.readFile(filePath), contents);
  assert.deepEqual(await fs.readdir(directory), [path.basename(filePath)]);
});

test("an already-aborted upload creates no file or open write lifecycle", async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "nextai-aborted-upload-test-"));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const abortController = new AbortController();
  abortController.abort();

  await assert.rejects(
    persistUploadBuffer(Buffer.from("%PDF-1.4\npartial"), {
      directory,
      signal: abortController.signal,
    }),
    (error) => error.name === "AbortError",
  );
  assert.deepEqual(await fs.readdir(directory), []);
});
