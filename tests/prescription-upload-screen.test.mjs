import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const documents = readFileSync(new URL("../app/api/documents/route.ts", import.meta.url), "utf8");
const screen = readFileSync(new URL("../app/prescription-upload-client.tsx", import.meta.url), "utf8");

test("server rejects non JPG/PNG/PDF files for prescription purposes before storage", () => {
  const rule = documents.indexOf('(purpose === "prescription" || purpose === "offline_prescription") && !proofExtensions.has(extension)');
  const storage = documents.indexOf("getR2().put(");
  assert.ok(rule > 0, "prescription extension rule exists");
  assert.ok(rule < storage, "rule runs before any quota reservation or storage write");
});

test("upload screen limits mirror the server (8 MB, JPG/PNG/PDF) and never auto-approve", () => {
  assert.match(documents, /MAX_FILE_BYTES = 8 \* 1024 \* 1024/);
  assert.match(screen, /MAX_BYTES = 8 \* 1024 \* 1024/);
  assert.match(screen, /\.jpg,\.jpeg,\.png,\.pdf/);
  assert.match(screen, /not approved yet/);
  assert.doesNotMatch(screen, /status: ?["']approved["']/);
});

test("upload screen submits through the existing prescription APIs only", () => {
  assert.match(screen, /\/api\/documents/);
  assert.match(screen, /\/api\/prescriptions/);
  assert.doesNotMatch(screen, /\/api\/documents\/\$\{[^}]+\}\?public/);
});
