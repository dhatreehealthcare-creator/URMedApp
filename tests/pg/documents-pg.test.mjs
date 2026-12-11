import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createPgPool, createPgPoolDbClient } from "../../db/index.ts";
import { canDownloadStoredDocument } from "../../lib/document-access.ts";
import {
  DOCUMENT_UPLOAD_QUOTAS,
  DocumentUploadQuotaError,
  reserveDocumentUpload,
} from "../../lib/document-upload-quota.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      !specifier.endsWith(".ts") &&
      !specifier.endsWith(".mjs") &&
      !specifier.endsWith(".js") &&
      context.parentURL?.startsWith("file:")
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const tsCandidate = path.resolve(parentDir, `${specifier}.ts`);
      if (existsSync(tsCandidate)) {
        return { url: pathToFileURL(tsCandidate).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});

const { POST: postDocumentRoute } = await import("../../app/api/documents/route.ts");
const { GET: getDocumentRoute } = await import("../../app/api/documents/[id]/route.ts");

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";

const SUPABASE_URL = "https://supabase.doc-pg-test.invalid";
const SUPABASE_ANON_KEY = "doc-pg-test-anon-key";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const PDF_BYTES = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF");

function exportDrizzleSchemaSql() {
  return execFileSync(
    process.execPath,
    ["node_modules/drizzle-kit/bin.cjs", "export", "--config", "drizzle.config.ts"],
    {
      cwd: process.cwd(),
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
    },
  );
}

function createMockR2() {
  const objects = new Map();
  let failNextPut = false;
  return {
    objects,
    setFailNextPut(val) {
      failNextPut = val;
    },
    bucket: {
      async put(key, value, options) {
        if (failNextPut) {
          failNextPut = false;
          throw new Error("Simulated R2 outage during put");
        }
        const buf =
          value instanceof ArrayBuffer
            ? new Uint8Array(value.slice(0))
            : ArrayBuffer.isView(value)
              ? new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength))
              : new TextEncoder().encode(String(value));
        objects.set(key, { bytes: buf, options });
        return {};
      },
      async get(key) {
        const entry = objects.get(key);
        if (!entry) return null;
        return {
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(entry.bytes);
              controller.close();
            },
          }),
          httpEtag: "mock-etag",
          writeHttpMetadata() {},
        };
      },
      async delete(key) {
        const keys = Array.isArray(key) ? key : [key];
        for (const k of keys) objects.delete(k);
      },
    },
  };
}

function uploadFormRequest(token, { file, purpose, extra = {} }) {
  const form = new FormData();
  form.set("file", file);
  form.set("purpose", purpose);
  for (const [k, v] of Object.entries(extra)) form.set(k, String(v));
  return new Request("https://urmed.test/api/documents", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
}

test("PG-IMPL-11 Document Access, Upload Quota, Concurrency & R2 Rollback on PostgreSQL 16", async (t) => {
  const pool = createPgPool(DATABASE_URL, 10);
  // Dropping the test database at the end closes idle connections; that is not a failure of the test.
  pool.on("error", () => {});
  const db = createPgPoolDbClient(pool, { ownsPool: true });

  const prevUsePg = process.env.URMED_USE_POSTGRES;
  const prevDbUrl = process.env.DATABASE_URL;
  const prevD1 = globalThis.__URMED_D1__;
  const prevR2 = globalThis.__URMED_R2__;
  const prevRuntime = globalThis.__URMED_RUNTIME__;
  const prevFetch = globalThis.fetch;

  const mockR2 = createMockR2();
  const mockUsers = new Map();

  t.after(async () => {
    if (prevUsePg === undefined) delete process.env.URMED_USE_POSTGRES;
    else process.env.URMED_USE_POSTGRES = prevUsePg;

    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;

    if (prevD1 === undefined) delete globalThis.__URMED_D1__;
    else globalThis.__URMED_D1__ = prevD1;

    if (prevR2 === undefined) delete globalThis.__URMED_R2__;
    else globalThis.__URMED_R2__ = prevR2;

    if (prevRuntime === undefined) delete globalThis.__URMED_RUNTIME__;
    else globalThis.__URMED_RUNTIME__ = prevRuntime;

    globalThis.fetch = prevFetch;
    await db.close();
  });

  await db.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await pool.query(exportDrizzleSchemaSql());
  await pool.query(readFileSync("db/pg/0001_extensions_and_constraints.sql", "utf8"));
  await pool.query(readFileSync("db/pg/0002_triggers.sql", "utf8"));

  // Poison D1 binding to prove zero D1 calls in PG mode
  delete globalThis.__URMED_D1__;
  globalThis.__URMED_R2__ = mockR2.bucket;
  process.env.URMED_USE_POSTGRES = "1";
  process.env.DATABASE_URL = DATABASE_URL;
  globalThis.__URMED_RUNTIME__ = {
    APP_STAGE: "testing",
    SUPABASE_URL,
    SUPABASE_ANON_KEY,
  };

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith(`${SUPABASE_URL}/auth/v1/user`)) {
      const headers = new Headers(init?.headers);
      const token = (headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      const user = mockUsers.get(token);
      if (!user) return Response.json({ message: "invalid" }, { status: 401 });
      return Response.json(user);
    }
    return prevFetch(input, init);
  };

  await db.execute(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status)
    VALUES
      (1, 'auth-admin', 'admin', 'Admin One', 'admin@urmed.test', '9000000001', TRUE, TRUE, 'active'),
      (2, 'auth-cust-1', 'customer', 'Cust One', 'cust1@urmed.test', '9000000002', TRUE, TRUE, 'active'),
      (3, 'auth-cust-2', 'customer', 'Cust Two', 'cust2@urmed.test', '9000000003', TRUE, TRUE, 'active'),
      (4, 'auth-vendor-1-owner', 'vendor', 'Owner One', 'owner1@urmed.test', '9000000004', TRUE, TRUE, 'active'),
      (5, 'auth-vendor-1-pharm', 'vendor', 'Pharm One', 'pharm1@urmed.test', '9000000005', TRUE, TRUE, 'active'),
      (6, 'auth-vendor-1-counter', 'vendor', 'Counter One', 'counter1@urmed.test', '9000000006', TRUE, TRUE, 'active'),
      (7, 'auth-vendor-2-owner', 'vendor', 'Owner Two', 'owner2@urmed.test', '9000000007', TRUE, TRUE, 'active'),
      (8, 'auth-rider-1', 'delivery', 'Rider One', 'rider1@urmed.test', '9000000008', TRUE, TRUE, 'active'),
      (9, 'auth-rider-2', 'delivery', 'Rider Two', 'rider2@urmed.test', '9000000009', TRUE, TRUE, 'active'),
      (10, 'auth-quota-user', 'customer', 'Quota User', 'quota@urmed.test', '9000000010', TRUE, TRUE, 'active');

    INSERT INTO vendors (id, profile_id, business_name, owner_name, phone, email, registration_status, approval_status, compliance_status)
    VALUES
      (10, 4, 'Operational One', 'Owner One', '9000000004', 'owner1@urmed.test', 'submitted', 'approved', 'verified'),
      (11, 7, 'Operational Two', 'Owner Two', '9000000007', 'owner2@urmed.test', 'submitted', 'approved', 'verified');

    INSERT INTO vendor_staff (vendor_id, profile_id, staff_role, permissions_json, status)
    VALUES
      (10, 5, 'pharmacist', '[]'::jsonb, 'active'),
      (10, 6, 'counter_staff', '[]'::jsonb, 'active');

    INSERT INTO delivery_agents (id, profile_id, availability_status)
    VALUES
      (1, 8, 'available'),
      (2, 9, 'available');

    INSERT INTO orders (id, order_number, vendor_id, customer_profile_id, customer_name, customer_phone, delivery_address, subtotal_paise, total_paise, payment_method, payment_status, order_status, delivery_method, delivery_status)
    VALUES
      (100, 'ORD-DOC-100', 10, 2, 'Cust One', '9000000002', 'Address 1', 10000, 10000, 'cod', 'pending', 'confirmed', 'urmed', 'ready_for_pickup');

    INSERT INTO delivery_assignments (id, order_id, agent_id, status)
    VALUES
      (50, 100, 1, 'out_for_delivery');
  `);
  await db.execute(`
    SELECT setval(pg_get_serial_sequence('account_profiles', 'id'), 20, true);
    SELECT setval(pg_get_serial_sequence('vendors', 'id'), 20, true);
    SELECT setval(pg_get_serial_sequence('orders', 'id'), 200, true);
    SELECT setval(pg_get_serial_sequence('delivery_assignments', 'id'), 100, true);
  `);

  for (const [tok, id, email, phone] of [
    ["tok-admin", "auth-admin", "admin@urmed.test", "+919000000001"],
    ["tok-cust1", "auth-cust-1", "cust1@urmed.test", "+919000000002"],
    ["tok-cust2", "auth-cust-2", "cust2@urmed.test", "+919000000003"],
    ["tok-owner1", "auth-vendor-1-owner", "owner1@urmed.test", "+919000000004"],
    ["tok-pharm1", "auth-vendor-1-pharm", "pharm1@urmed.test", "+919000000005"],
    ["tok-counter1", "auth-vendor-1-counter", "counter1@urmed.test", "+919000000006"],
    ["tok-owner2", "auth-vendor-2-owner", "owner2@urmed.test", "+919000000007"],
    ["tok-rider1", "auth-rider-1", "rider1@urmed.test", "+919000000008"],
    ["tok-rider2", "auth-rider-2", "rider2@urmed.test", "+919000000009"],
  ]) {
    mockUsers.set(tok, {
      id,
      email,
      phone,
      email_confirmed_at: "2026-09-01T00:00:00.000Z",
      phone_confirmed_at: "2026-09-01T00:00:00.000Z",
    });
  }

  let custRxDocId = 0;

  await t.test("1. Document upload metadata creation & R2 retrieval with private sandboxed headers", async () => {
    const file = new File([PNG_BYTES], "rx-one.png", { type: "image/png" });
    const uploadRes = await postDocumentRoute(
      uploadFormRequest("tok-cust1", { file, purpose: "prescription" }),
    );
    assert.equal(uploadRes.status, 201);
    const uploadJson = await uploadRes.json();
    custRxDocId = uploadJson.document.id;
    assert.ok(Number.isInteger(custRxDocId) && custRxDocId >= 1);
    assert.equal(uploadJson.document.status, "content_validated");

    const dbRow = await db.queryOne(
      `SELECT status, object_key AS "objectKey", size_bytes AS "sizeBytes" FROM stored_documents WHERE id = $1`,
      [custRxDocId],
    );
    assert.equal(dbRow?.status, "active");
    assert.equal(dbRow?.sizeBytes, PNG_BYTES.length);
    assert.ok(mockR2.objects.has(dbRow.objectKey));

    const dlRes = await getDocumentRoute(
      new Request(`https://urmed.test/api/documents/${custRxDocId}`, {
        headers: { authorization: "Bearer tok-cust1" },
      }),
      { params: Promise.resolve({ id: String(custRxDocId) }) },
    );
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get("cache-control"), "private, no-store");
    assert.equal(dlRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(dlRes.headers.get("content-security-policy"), "default-src 'none'; sandbox");
    const dlBytes = new Uint8Array(await dlRes.arrayBuffer());
    assert.deepEqual(dlBytes, PNG_BYTES);

    const dlAudit = await db.queryOne(
      `SELECT action FROM audit_events WHERE entity_type = 'stored_document' AND entity_id = $1 AND action = 'document.downloaded'`,
      [String(custRxDocId)],
    );
    assert.equal(dlAudit?.action, "document.downloaded");
  });

  await t.test("2. Prescription, offline prescription, compliance, opening_balance & unauthorized access rules", async () => {
    const unauthRes = await getDocumentRoute(
      new Request(`https://urmed.test/api/documents/${custRxDocId}`),
      { params: Promise.resolve({ id: String(custRxDocId) }) },
    );
    assert.equal(unauthRes.status, 401);

    assert.equal(
      (await getDocumentRoute(
        new Request(`https://urmed.test/api/documents/${custRxDocId}`, {
          headers: { authorization: "Bearer tok-cust2" },
        }),
        { params: Promise.resolve({ id: String(custRxDocId) }) },
      )).status,
      404,
    );
    assert.equal(
      (await getDocumentRoute(
        new Request(`https://urmed.test/api/documents/${custRxDocId}`, {
          headers: { authorization: "Bearer tok-pharm1" },
        }),
        { params: Promise.resolve({ id: String(custRxDocId) }) },
      )).status,
      404,
    );

    await db.execute(
      `UPDATE stored_documents SET vendor_id = 10 WHERE id = $1`,
      [custRxDocId],
    );
    await db.execute(
      `INSERT INTO prescriptions (id, prescription_number, customer_profile_id, vendor_id, document_id, patient_name, status)
       VALUES (1, 'RX-100', 2, 10, $1, 'Cust One', 'uploaded')`,
      [custRxDocId],
    );

    assert.equal(
      (await getDocumentRoute(
        new Request(`https://urmed.test/api/documents/${custRxDocId}`, {
          headers: { authorization: "Bearer tok-pharm1" },
        }),
        { params: Promise.resolve({ id: String(custRxDocId) }) },
      )).status,
      200,
    );
    assert.equal(
      (await getDocumentRoute(
        new Request(`https://urmed.test/api/documents/${custRxDocId}`, {
          headers: { authorization: "Bearer tok-counter1" },
        }),
        { params: Promise.resolve({ id: String(custRxDocId) }) },
      )).status,
      403,
    );
    assert.equal(
      (await getDocumentRoute(
        new Request(`https://urmed.test/api/documents/${custRxDocId}`, {
          headers: { authorization: "Bearer tok-owner2" },
        }),
        { params: Promise.resolve({ id: String(custRxDocId) }) },
      )).status,
      404,
    );

    const offlineUpload = await postDocumentRoute(
      uploadFormRequest("tok-counter1", {
        file: new File([PDF_BYTES], "counter-rx.pdf", { type: "application/pdf" }),
        purpose: "offline_prescription",
      }),
    );
    assert.equal(offlineUpload.status, 201);
    const offlineDocId = (await offlineUpload.json()).document.id;
    await db.execute(
      `INSERT INTO offline_prescriptions (id, capture_number, vendor_id, document_id, patient_name, patient_address, prescriber_name, prescriber_address, prescribed_on, captured_by_profile_id, status)
       VALUES (1, 'OFF-RX-1', 10, $1, 'Walkin Patient', 'Hyderabad', 'Dr Rao', 'Hyderabad', '2026-09-01', 6, 'uploaded')`,
      [offlineDocId],
    );
    assert.equal(
      (await getDocumentRoute(
        new Request(`https://urmed.test/api/documents/${offlineDocId}`, {
          headers: { authorization: "Bearer tok-counter1" },
        }),
        { params: Promise.resolve({ id: String(offlineDocId) }) },
      )).status,
      200,
    );
    assert.equal(
      (await getDocumentRoute(
        new Request(`https://urmed.test/api/documents/${offlineDocId}`, {
          headers: { authorization: "Bearer tok-pharm1" },
        }),
        { params: Promise.resolve({ id: String(offlineDocId) }) },
      )).status,
      200,
    );
    assert.equal(
      (await getDocumentRoute(
        new Request(`https://urmed.test/api/documents/${offlineDocId}`, {
          headers: { authorization: "Bearer tok-owner2" },
        }),
        { params: Promise.resolve({ id: String(offlineDocId) }) },
      )).status,
      404,
    );

    assert.equal(
      await canDownloadStoredDocument({
        request: new Request("https://urmed.test/api/documents/999"),
        profile: { id: 1, role: "admin", vendorId: null },
        document: { id: 999, ownerProfileId: 1, vendorId: 10, purpose: "opening_balance_schedule" },
        database: db,
      }),
      true,
    );
    assert.equal(
      await canDownloadStoredDocument({
        request: new Request("https://urmed.test/api/documents/999"),
        profile: { id: 4, role: "vendor", vendorId: 10 },
        document: { id: 999, ownerProfileId: 1, vendorId: 10, purpose: "opening_balance_schedule" },
        database: db,
      }),
      false,
    );
  });

  await t.test("3. Delivery proof upload authorization, assignment link, non-replacement, and downloads", async () => {
    const deniedRider = await postDocumentRoute(
      uploadFormRequest("tok-rider2", {
        file: new File([PNG_BYTES], "proof.png", { type: "image/png" }),
        purpose: "delivery_proof",
        extra: { orderId: 100 },
      }),
    );
    assert.equal(deniedRider.status, 403);

    const okProof = await postDocumentRoute(
      uploadFormRequest("tok-rider1", {
        file: new File([PNG_BYTES], "proof.png", { type: "image/png" }),
        purpose: "delivery_proof",
        extra: { orderId: 100 },
      }),
    );
    assert.equal(okProof.status, 201);
    const proofJson = await okProof.json();
    const proofDocId = proofJson.document.id;
    assert.equal(proofJson.document.assignmentId, 50);

    const dupProof = await postDocumentRoute(
      uploadFormRequest("tok-rider1", {
        file: new File([PNG_BYTES], "proof2.png", { type: "image/png" }),
        purpose: "delivery_proof",
        extra: { orderId: 100 },
      }),
    );
    assert.equal(dupProof.status, 409);

    for (const [tok, expected] of [
      ["tok-cust1", 200],
      ["tok-rider1", 200],
      ["tok-owner1", 200],
      ["tok-cust2", 404],
      ["tok-rider2", 404],
      ["tok-owner2", 404],
    ]) {
      assert.equal(
        (await getDocumentRoute(
          new Request(`https://urmed.test/api/documents/${proofDocId}`, {
            headers: { authorization: `Bearer ${tok}` },
          }),
          { params: Promise.resolve({ id: String(proofDocId) }) },
        )).status,
        expected,
        `token ${tok} expected ${expected}`,
      );
    }
  });

  await t.test("4. Quota limits & concurrent upload quota reservations serialize safely on PostgreSQL", async () => {
    for (let i = 0; i < DOCUMENT_UPLOAD_QUOTAS.profile.documents - 1; i += 1) {
      await db.execute(
        `INSERT INTO stored_documents
          (owner_profile_id, vendor_id, purpose, object_key, original_filename, mime_type, size_bytes, sha256, malware_status, status)
         VALUES (10, NULL, 'prescription', $1, 'seed.png', 'image/png', 1024, $2, 'content_validated', 'active')`,
        [`quota-seed/${i}`, "a".repeat(64)],
      );
    }

    const attempts = await Promise.allSettled(
      Array.from({ length: 5 }, (_, idx) =>
        reserveDocumentUpload(db, {
          ownerProfileId: 10,
          vendorId: null,
          purpose: "prescription",
          objectKey: `quota-race/${idx}`,
          filename: `race-${idx}.png`,
          mimeType: "image/png",
          sizeBytes: 2048,
          checksum: "b".repeat(64),
        }),
      ),
    );
    const fulfilled = attempts.filter((r) => r.status === "fulfilled");
    const rejected = attempts.filter((r) => r.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 4);
    for (const r of rejected) {
      assert.ok(r.reason instanceof DocumentUploadQuotaError);
      assert.equal(r.reason.status, 429);
      assert.equal(r.reason.code, "document_count_quota_exceeded");
    }

    const totalCount = await db.queryOne(
      `SELECT COUNT(*) AS "count" FROM stored_documents WHERE owner_profile_id = 10`,
    );
    assert.equal(totalCount?.count, 100);

    await db.execute(
      `INSERT INTO stored_documents
        (owner_profile_id, vendor_id, purpose, object_key, original_filename, mime_type, size_bytes, sha256, malware_status, status)
       VALUES (3, NULL, 'prescription', 'byte-seed/1', 'big.pdf', 'application/pdf', $1, $2, 'content_validated', 'active')`,
      [250 * 1024 * 1024, "c".repeat(64)],
    );
    const byteRace = await Promise.allSettled([
      reserveDocumentUpload(db, {
        ownerProfileId: 3,
        vendorId: null,
        purpose: "prescription",
        objectKey: "byte-race/1",
        filename: "5m-a.pdf",
        mimeType: "application/pdf",
        sizeBytes: 5 * 1024 * 1024,
        checksum: "d".repeat(64),
      }),
      reserveDocumentUpload(db, {
        ownerProfileId: 3,
        vendorId: null,
        purpose: "prescription",
        objectKey: "byte-race/2",
        filename: "5m-b.pdf",
        mimeType: "application/pdf",
        sizeBytes: 5 * 1024 * 1024,
        checksum: "d".repeat(64),
      }),
    ]);
    assert.equal(byteRace.filter((r) => r.status === "fulfilled").length, 1);
    const byteErr = byteRace.find((r) => r.status === "rejected")?.reason;
    assert.ok(byteErr instanceof DocumentUploadQuotaError);
    assert.equal(byteErr.status, 413);
    assert.equal(byteErr.code, "document_storage_quota_exceeded");
  });

  await t.test("5. Invalid/duplicate metadata & transaction rollback on R2 or audit failure leave zero orphan metadata or R2 objects", async () => {
    const badBytesRes = await postDocumentRoute(
      uploadFormRequest("tok-cust1", {
        file: new File([new Uint8Array([1, 2, 3, 4, 5])], "fake.png", { type: "image/png" }),
        purpose: "prescription",
      }),
    );
    assert.equal(badBytesRes.status, 400);

    const dupKeyId = await reserveDocumentUpload(db, {
      ownerProfileId: 2,
      vendorId: null,
      purpose: "prescription",
      objectKey: "dup-key/unique-test",
      filename: "dup.png",
      mimeType: "image/png",
      sizeBytes: 100,
      checksum: "e".repeat(64),
    });
    assert.ok(dupKeyId >= 1);
    await assert.rejects(
      reserveDocumentUpload(db, {
        ownerProfileId: 2,
        vendorId: null,
        purpose: "prescription",
        objectKey: "dup-key/unique-test",
        filename: "dup.png",
        mimeType: "image/png",
        sizeBytes: 100,
        checksum: "e".repeat(64),
      }),
      (err) => err?.code === "23505",
    );
    await db.execute("DELETE FROM stored_documents WHERE id = $1", [dupKeyId]);

    const beforeCount = (await db.queryOne(`SELECT COUNT(*) AS "c" FROM stored_documents WHERE owner_profile_id = 2`)).c;
    const r2KeysBefore = mockR2.objects.size;
    mockR2.setFailNextPut(true);
    const r2FailRes = await postDocumentRoute(
      uploadFormRequest("tok-cust1", {
        file: new File([PNG_BYTES], "r2-fail.png", { type: "image/png" }),
        purpose: "prescription",
      }),
    );
    assert.equal(r2FailRes.status, 500);
    const afterR2FailCount = (await db.queryOne(`SELECT COUNT(*) AS "c" FROM stored_documents WHERE owner_profile_id = 2`)).c;
    assert.equal(afterR2FailCount, beforeCount);
    assert.equal(mockR2.objects.size, r2KeysBefore);

    await db.execute(`
      CREATE OR REPLACE FUNCTION public.abort_doc_audit() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'forced_doc_audit_failure';
      END;
      $$ LANGUAGE plpgsql;
    `);
    await db.execute(`
      CREATE TRIGGER trg_abort_doc_audit BEFORE INSERT ON audit_events
      FOR EACH ROW EXECUTE FUNCTION public.abort_doc_audit();
    `);

    const auditFailRes = await postDocumentRoute(
      uploadFormRequest("tok-cust1", {
        file: new File([PNG_BYTES], "audit-fail.png", { type: "image/png" }),
        purpose: "prescription",
      }),
    );
    assert.equal(auditFailRes.status, 500);
    const afterAuditFailCount = (await db.queryOne(`SELECT COUNT(*) AS "c" FROM stored_documents WHERE owner_profile_id = 2`)).c;
    assert.equal(afterAuditFailCount, beforeCount);
    assert.equal(mockR2.objects.size, r2KeysBefore);

    await db.execute(`DROP TRIGGER trg_abort_doc_audit ON audit_events; DROP FUNCTION public.abort_doc_audit();`);
  });
});
