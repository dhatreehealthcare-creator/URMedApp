import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { getR2 } from "../db/storage.ts";

const previousConfig = globalThis.__URMED_DOCUMENT_STORAGE__;
const previousR2 = globalThis.__URMED_R2__;
const previousFetch = globalThis.fetch;

afterEach(() => {
  globalThis.__URMED_DOCUMENT_STORAGE__ = previousConfig;
  globalThis.__URMED_R2__ = previousR2;
  globalThis.fetch = previousFetch;
});

test("explicit Supabase selection never falls back to R2 without its server key", () => {
  globalThis.__URMED_DOCUMENT_STORAGE__ = {
    provider: "supabase", url: "https://staging.supabase.invalid", bucket: "urmed-staging-documents",
  };
  globalThis.__URMED_R2__ = { get: () => { throw new Error("R2 must not be reached"); } };
  assert.throws(() => getR2(), /secure document storage is unavailable/);
});

test("private Supabase adapter uploads, downloads and deletes through authenticated Storage API", async () => {
  const requests = [];
  globalThis.__URMED_DOCUMENT_STORAGE__ = {
    provider: "supabase",
    url: "https://staging.supabase.invalid",
    secretKey: "sb_secret_synthetic_test_only",
    bucket: "urmed-staging-documents",
  };
  globalThis.__URMED_R2__ = undefined;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    assert.match(request.url, /\/storage\/v1\/object\//);
    assert.match(request.url, /urmed-staging-documents/);
    assert.equal(request.headers.get("apikey"), "sb_secret_synthetic_test_only");
    assert.equal(request.headers.get("authorization"), "Bearer sb_secret_synthetic_test_only");
    if (request.method === "POST") return Response.json({ Key: "test/path.pdf" });
    if (request.method === "GET") return new Response("%PDF-synthetic", { status: 200 });
    if (request.method === "DELETE") return Response.json([]);
    throw new Error(`Unexpected method ${request.method}`);
  };

  const storage = getR2();
  await storage.put("test/path.pdf", new TextEncoder().encode("%PDF-synthetic").buffer, {
    httpMetadata: { contentType: "application/pdf" },
    customMetadata: { purpose: "prescription" },
  });
  const object = await storage.get("test/path.pdf");
  assert.ok(object);
  assert.equal(await new Response(object.body).text(), "%PDF-synthetic");
  await storage.delete("test/path.pdf");
  assert.deepEqual(requests.map((request) => request.method), ["POST", "GET", "DELETE"]);
  assert.ok(requests.every((request) => !request.url.includes("/public/")));
});
