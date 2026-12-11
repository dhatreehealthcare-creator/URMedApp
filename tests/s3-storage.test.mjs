import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { encodeKey, signS3Request } from "../db/s3-storage.ts";
import { getR2 } from "../db/storage.ts";

const previous = { config: globalThis.__URMED_DOCUMENT_STORAGE__, r2: globalThis.__URMED_R2__, fetch: globalThis.fetch };
afterEach(() => {
  globalThis.__URMED_DOCUMENT_STORAGE__ = previous.config;
  globalThis.__URMED_R2__ = previous.r2;
  globalThis.fetch = previous.fetch;
});

// Amazon's own worked example for "GET Object" (Signature Version 4, S3 documentation).
test("requests are signed exactly as Amazon's published example", async () => {
  const headers = await signS3Request({
    method: "GET",
    url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
    headers: { range: "bytes=0-9" },
    payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    region: "us-east-1",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    now: new Date("2013-05-24T00:00:00.000Z"),
  });
  assert.match(headers.Authorization, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
  assert.match(headers.Authorization, /SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,/);
});

const s3 = { bucket: "medby-documents-test", region: "ap-south-1", accessKeyId: "AKIDTEST", secretAccessKey: "synthetic-secret" };

test("files are uploaded privately and encrypted, downloaded and deleted", async () => {
  const requests = [];
  globalThis.__URMED_DOCUMENT_STORAGE__ = { provider: "s3", s3 };
  globalThis.__URMED_R2__ = { get: () => { throw new Error("R2 must not be reached"); } };
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    if (request.method === "PUT") return new Response("", { status: 200 });
    if (request.method === "GET") return request.url.endsWith("missing.pdf") ? new Response("", { status: 404 }) : new Response("%PDF-synthetic");
    return new Response(null, { status: 204 });
  };
  const storage = getR2();
  await storage.put("prescription/12/a b.pdf", new TextEncoder().encode("%PDF-synthetic").buffer, {
    httpMetadata: { contentType: "application/pdf", contentDisposition: 'inline; filename="రసీదు.pdf"' },
    customMetadata: { purpose: "prescription", ownerProfileId: "12" },
  });
  assert.equal(await new Response((await storage.get("prescription/12/a b.pdf")).body).text(), "%PDF-synthetic");
  assert.equal(await storage.get("missing.pdf"), null);
  await storage.delete("prescription/12/a b.pdf");

  const [upload] = requests;
  assert.equal(upload.url, "https://medby-documents-test.s3.ap-south-1.amazonaws.com/prescription/12/a%20b.pdf");
  assert.equal(upload.headers.get("x-amz-server-side-encryption"), "AES256");
  assert.equal(upload.headers.get("x-amz-meta-purpose"), "prescription");
  assert.equal(upload.headers.get("x-amz-acl"), null, "nothing is ever made public");
  assert.ok(requests.every((request) => request.headers.get("authorization").startsWith("AWS4-HMAC-SHA256 Credential=AKIDTEST/")));
  assert.ok(requests.every((request) => !request.headers.get("authorization").includes("synthetic-secret")));
});

test("a missing or odd setting stops the upload instead of storing it somewhere else", () => {
  globalThis.__URMED_R2__ = { get: () => { throw new Error("R2 must not be reached"); } };
  for (const bad of [{}, { ...s3, secretAccessKey: "" }, { ...s3, bucket: "Bad Bucket" }, { ...s3, region: "evil.example.com/" }]) {
    globalThis.__URMED_DOCUMENT_STORAGE__ = { provider: "s3", s3: bad };
    assert.throws(() => getR2(), /secure document storage is (unavailable|misconfigured)/);
  }
});

test("a failed upload is reported", async () => {
  globalThis.__URMED_DOCUMENT_STORAGE__ = { provider: "s3", s3 };
  globalThis.fetch = async () => new Response("AccessDenied", { status: 403 });
  await assert.rejects(getR2().put("x.pdf", new ArrayBuffer(1)), /upload failed/);
  await assert.rejects(getR2().get("x.pdf"), /download failed/);
});

test("object names keep their folders", () => {
  assert.equal(encodeKey("a/b c/(1).pdf"), "a/b%20c/%281%29.pdf");
});
