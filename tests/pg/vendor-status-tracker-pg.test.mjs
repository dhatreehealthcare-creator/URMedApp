import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/^\.\.?\//.test(specifier) && !/\.(ts|mjs|js|json)$/.test(specifier) && context.parentURL?.startsWith("file:")) {
      const candidate = path.resolve(path.dirname(fileURLToPath(context.parentURL)), `${specifier}.ts`);
      if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { createPgPool, createPgPoolDbClient } = await import("../../db/index.ts");
const setupRoute = await import("../../app/api/vendor/setup/route.ts");
const statusRoute = await import("../../app/api/vendor/registration/status/route.ts");
const documentRoute = await import("../../app/api/documents/[id]/route.ts");
const adminRoute = await import("../../app/api/admin/vendor-compliance/route.ts");
const { reviewVendorCompliance } = await import("../../lib/vendor-compliance-review.ts");
const { reviewVendorBankAccount } = await import("../../lib/bank-account-review.ts");
const { overallStatus, trackerStages, verificationRows } = await import("../../lib/vendor-compliance-tracker.ts");
const { isVendorOperational } = await import("../../lib/operational-vendor.ts");

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_status_tracker_test";
const SUPABASE_URL = "https://supabase.status-tracker-test.invalid";

test("Screen 14 registration status on an isolated PostgreSQL database", {
  skip: process.env.PG_STATUS_TEST !== "1" && "Set PG_STATUS_TEST=1 for the explicit loopback PostgreSQL test",
}, async (t) => {
  assert.ok(["127.0.0.1", "localhost"].includes(new URL(BASE_URL).hostname), "loopback database only");
  const admin = new pg.Client({ connectionString: BASE_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${SCRATCH}`);
  const url = new URL(BASE_URL);
  url.pathname = `/${SCRATCH}`;
  const connectionString = url.toString();
  const setup = new pg.Client({ connectionString });
  await setup.connect();
  await setup.query(execFileSync(process.execPath, ["node_modules/drizzle-kit/bin.cjs", "export", "--config", "drizzle.config.ts"], { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 }));
  for (const file of readdirSync("db/pg").filter((name) => name.endsWith(".sql")).sort()) await setup.query(readFileSync(`db/pg/${file}`, "utf8"));
  await setup.query(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status) VALUES
      (1, 'auth-a', 'vendor', 'Owner A', 'a@urmed.test', '9000000001', TRUE, TRUE, 'active'),
      (2, 'auth-b', 'vendor', 'Owner B', 'b@urmed.test', '9000000002', TRUE, TRUE, 'active'),
      (9, 'auth-admin', 'admin', 'Admin', 'admin@urmed.test', '9000000009', TRUE, TRUE, 'active');
    INSERT INTO vendors (id, profile_id, business_name, owner_name, phone, email, address, latitude, longitude, registration_status, registration_submitted_at, approval_status, compliance_status) VALUES
      (10, 1, 'Pharmacy A', 'Owner A', '9000000001', 'a@urmed.test', 'Private address A', '17.4000', '78.4000', 'submitted', '2026-12-08T04:54:00Z', 'pending', 'pending'),
      (11, 2, 'Pharmacy B', 'Owner B', '9000000002', 'b@urmed.test', 'Private address B', '17.5000', '78.5000', 'submitted', NOW(), 'pending', 'pending');
    INSERT INTO stored_documents (id, owner_profile_id, vendor_id, purpose, object_key, original_filename, mime_type, size_bytes, sha256, malware_status, status)
      OVERRIDING SYSTEM VALUE VALUES
      (900, 1, 10, 'drug_licence', 'drug_licence/10/a.pdf', 'licence-a.pdf', 'application/pdf', 1200000, repeat('a', 64), 'content_validated', 'active'),
      (901, 2, 11, 'drug_licence', 'drug_licence/11/b.pdf', 'licence-b.pdf', 'application/pdf', 900, repeat('b', 64), 'content_validated', 'active');
    INSERT INTO vendor_licences (id, vendor_id, licence_number, form_type, licence_category, issuing_authority, valid_from, valid_until, document_id, verification_status)
      OVERRIDING SYSTEM VALUE VALUES
      (100, 10, 'DL-A', '20B', 'retail', 'DCA', '2025-01-01', '2030-01-01', 900, 'pending'),
      (101, 11, 'DL-B', '20B', 'retail', 'DCA', '2025-01-01', '2030-01-01', 901, 'pending');
    INSERT INTO pharmacists (id, vendor_id, profile_id, full_name, council_name, registration_number, valid_from, valid_until, verification_status, active)
      OVERRIDING SYSTEM VALUE VALUES (200, 10, 1, 'Pharmacist A', 'Council', 'REG-SECRET-9901', '2025-01-01', '2030-01-01', 'pending', TRUE);
    INSERT INTO vendor_bank_accounts (id, vendor_id, bank_name, account_name, account_number_encrypted, account_last4, ifsc_code, verification_status, active)
      OVERRIDING SYSTEM VALUE VALUES (300, 10, 'Test Bank', 'Owner A', 'v1.ciphertext-must-not-leave', '4321', 'HDFC0001234', 'pending', TRUE);
  `);
  await setup.end();

  const pool = createPgPool(connectionString, 10);
  pool.on("error", () => {});
  const db = createPgPoolDbClient(pool, { ownsPool: true });
  const realFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = realFetch;
    await db.close();
    await pool.end().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 500));
    await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
    await admin.end();
  });

  delete globalThis.__URMED_D1__;
  process.env.URMED_USE_POSTGRES = "1";
  process.env.DATABASE_URL = connectionString;
  delete process.env.URMED_PG_DATABASE_URL;
  process.env.DATA_ENCRYPTION_KEY = "test-only-encryption-key-0123456789";
  globalThis.__URMED_RUNTIME__ = { APP_STAGE: "testing", SUPABASE_URL, SUPABASE_ANON_KEY: "test-anon-key", DATA_ENCRYPTION_KEY: process.env.DATA_ENCRYPTION_KEY };
  const users = { a: ["auth-a", "a@urmed.test", "+919000000001"], b: ["auth-b", "b@urmed.test", "+919000000002"] };
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith(`${SUPABASE_URL}/auth/v1/user`)) {
      const user = users[(new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "")];
      if (!user) return Response.json({ message: "invalid" }, { status: 401 });
      return Response.json({ id: user[0], email: user[1], phone: user[2], email_confirmed_at: "2026-09-01T00:00:00Z", phone_confirmed_at: "2026-09-01T00:00:00Z" });
    }
    return realFetch(input, init);
  };
  const auth = (token) => (token ? { authorization: `Bearer ${token}` } : {});
  const status = async (token = "a", query = "") => {
    const response = await statusRoute.GET(new Request(`https://urmed.test/api/vendor/registration/status${query}`, { headers: auth(token) }));
    const text = await response.text();
    return { code: response.status, text, body: JSON.parse(text) };
  };
  const review = (entity, id, decision, reason = "") => reviewVendorCompliance({ db, entity, id, decision, reason, actorProfileId: 9 });

  await t.test("a pending pharmacy sees its own records, masked", async () => {
    const result = await status();
    assert.equal(result.code, 200, result.text);
    assert.equal(overallStatus(result.body).key, "under_review");
    assert.equal(result.body.registration.businessName, "Pharmacy A");
    assert.match(result.body.registration.registrationSubmittedAt, /^2026-12-08/);
    assert.equal(result.body.licences[0].documentName, "licence-a.pdf");
    assert.equal(result.body.licences[0].validUntil, "2030-01-01");
    assert.equal(result.body.pharmacists[0].registrationLast4, "9901");
    assert.equal(result.body.bank.accountLast4, "4321");
    for (const secret of ["ciphertext", "REG-SECRET-9901", "Private address", "17.4000", "drug_licence/10", "aaaaaaaa"]) {
      assert.ok(!result.text.includes(secret), secret);
    }
    assert.equal(verificationRows(result.body).length, 3);
  });

  await t.test("a vendor id from the browser is ignored and others cannot read this pharmacy", async () => {
    const other = await status("b", "?vendorId=10");
    assert.equal(other.body.registration.businessName, "Pharmacy B");
    assert.equal(other.body.bank, null);
    assert.ok(!other.text.includes("licence-a.pdf"));
    assert.equal((await status("")).code, 401);
    const open = (token) => documentRoute.GET(new Request("https://urmed.test/api/documents/900", { headers: auth(token) }), { params: Promise.resolve({ id: "900" }) });
    assert.equal((await open("b")).status, 404);
    assert.equal((await open("")).status, 401);
  });

  await t.test("a vendor cannot review their own records", async () => {
    const response = await adminRoute.POST(new Request("https://urmed.test/api/admin/vendor-compliance", { method: "POST", headers: auth("a"), body: JSON.stringify({ entity: "licence", id: 100, decision: "verified" }) }));
    assert.equal(response.status, 403);
    assert.equal((await status()).body.licences[0].verificationStatus, "pending");
  });

  const post = (body, token) => setupRoute.POST(new Request("https://urmed.test/api/vendor/setup", { method: "POST", headers: auth(token), body: JSON.stringify(body) }));
  // Made-up test value only.
  const bankBody = { action: "bank", bankName: "Test Bank", accountName: "Owner B", accountNumber: "500100200300400", ifscCode: "HDFC0001234" };

  await t.test("a pharmacy waiting for approval can add its own bank account, which stays pending", async () => {
    const response = await post({ ...bankBody, vendorId: 10, verificationStatus: "verified" }, "b");
    assert.equal(response.status, 200, await response.clone().text());
    assert.ok(!(await response.text()).includes(bankBody.accountNumber));
    const { body } = await status("b");
    assert.deepEqual([body.bank.accountLast4, body.bank.verificationStatus], ["0400", "pending"]);
    assert.equal((await status("a")).body.bank.accountLast4, "4321", "the other pharmacy is untouched");
    assert.equal(await isVendorOperational(db, 11), false, "bank details grant nothing");
    assert.equal((await post(bankBody, "")).status, 401);
    // Other approved-pharmacy actions stay closed.
    assert.equal((await post({ action: "profile", businessName: "X" }, "b")).status, 403);
  });

  await t.test("drafts and suspended applicants cannot add bank details", async () => {
    await db.execute("UPDATE vendors SET registration_status = 'draft' WHERE id = 11");
    assert.equal((await post(bankBody, "b")).status, 403);
    await db.execute("UPDATE vendors SET registration_status = 'submitted', suspended_at = NOW() WHERE id = 11");
    assert.equal((await post(bankBody, "b")).status, 403);
    await db.execute("UPDATE vendors SET suspended_at = NULL WHERE id = 11");
    assert.equal(Number((await db.queryOne("SELECT COUNT(*)::int AS c FROM vendor_bank_accounts WHERE vendor_id = 11")).c), 1);
  });

  await t.test("a rejected licence appears with the administrator's remark", async () => {
    await review("licence", 101, "rejected", "Scan is unreadable");
    const { body } = await status("b");
    assert.equal(overallStatus(body).key, "action_required");
    assert.equal(trackerStages(body)[2].state, "rejected");
    assert.equal(body.licences[0].remarks, "Scan is unreadable");
    assert.equal((await status()).body.licences[0].remarks, "", "never shown to another pharmacy");
  });

  await t.test("licence and pharmacist approval make the pharmacy approved; bank is separate", async () => {
    await review("licence", 100, "verified");
    let { body } = await status();
    assert.equal(overallStatus(body).key, "under_review", "one verified record is not enough");
    assert.equal(await isVendorOperational(db, 10), false);
    await review("pharmacist", 200, "verified");
    body = (await status()).body;
    assert.equal(overallStatus(body).key, "approved");
    assert.equal(await isVendorOperational(db, 10), true);
    assert.equal(body.bank.verificationStatus, "pending");
    assert.notEqual(trackerStages(body)[3].state, "done");
  });

  await t.test("a bank decision and its reason are reflected", async () => {
    await reviewVendorBankAccount({ db, id: 300, decision: "rejected", reason: "Name does not match", actorProfileId: 9 });
    const { body } = await status();
    assert.equal(body.bank.verificationStatus, "rejected");
    assert.equal(body.bank.remarks, "Name does not match");
    assert.equal(trackerStages(body)[3].state, "rejected");
  });

  await t.test("a suspended pharmacy is shown as suspended", async () => {
    await db.execute("UPDATE vendors SET suspended_at = NOW(), suspension_reason = 'Under investigation' WHERE id = 10");
    const { body } = await status();
    assert.equal(overallStatus(body).key, "suspended");
    assert.equal(body.registration.reviewNote, "Under investigation");
  });
});
