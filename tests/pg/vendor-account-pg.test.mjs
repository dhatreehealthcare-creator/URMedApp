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
const documentsRoute = await import("../../app/api/documents/route.ts");
const documentRoute = await import("../../app/api/documents/[id]/route.ts");

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_vendor_account_test";
const SUPABASE_URL = "https://supabase.vendor-account-test.invalid";
// Made-up test values only.
const ACCOUNT_NUMBER = "500100200300400";

test("Screen 12 profile, bank and licence security on an isolated PostgreSQL database", {
  skip: process.env.PG_ACCOUNT_TEST !== "1" && "Set PG_ACCOUNT_TEST=1 for the explicit loopback PostgreSQL test",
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
      (3, 'auth-c', 'vendor', 'Counter A', 'c@urmed.test', '9000000003', TRUE, TRUE, 'active');
    INSERT INTO vendors (id, profile_id, business_name, owner_name, phone, email, gst_number, address, latitude, longitude, home_delivery, registration_status, approval_status, compliance_status) VALUES
      (10, 1, 'Pharmacy A', 'Owner A', '9000000001', 'a@urmed.test', '36ABCDE1234F1Z5', 'Private address A', '17.4000', '78.4000', TRUE, 'submitted', 'approved', 'verified'),
      (11, 2, 'Pharmacy B', 'Owner B', '9000000002', 'b@urmed.test', '36ABCDE1234F1Z6', 'Private address B', '17.5000', '78.5000', FALSE, 'submitted', 'approved', 'verified');
    INSERT INTO vendor_licences (vendor_id, licence_number, form_type, licence_category, issuing_authority, valid_from, valid_until, verification_status) VALUES
      (10, 'DL-A', '20B', 'retail', 'DCA', '2025-01-01', '2030-01-01', 'verified'),
      (11, 'DL-B', '20B', 'retail', 'DCA', '2025-01-01', '2030-01-01', 'verified');
    INSERT INTO pharmacists (vendor_id, profile_id, full_name, council_name, registration_number, valid_from, valid_until, verification_status, active) VALUES
      (10, 1, 'Pharmacist A', 'Council', 'REG-A', '2025-01-01', '2030-01-01', 'verified', TRUE),
      (11, 2, 'Pharmacist B', 'Council', 'REG-B', '2025-01-01', '2030-01-01', 'verified', TRUE);
    INSERT INTO vendor_staff (vendor_id, profile_id, staff_role, permissions_json, status) VALUES (10, 3, 'counter_staff', '[]'::jsonb, 'active');
    INSERT INTO vendor_public_locations (vendor_id, label, address, latitude, longitude, pickup_enabled, service_enabled, service_radius_km, publication_status)
      VALUES (10, 'Shop front', 'Public address A', '17.4100', '78.4100', TRUE, TRUE, 5, 'published');
    INSERT INTO stored_documents (id, owner_profile_id, vendor_id, purpose, object_key, original_filename, mime_type, size_bytes, sha256, malware_status, status)
      OVERRIDING SYSTEM VALUE VALUES (900, 1, 10, 'drug_licence', 'drug_licence/10/a.pdf', 'licence-a.pdf', 'application/pdf', 1200000, repeat('a', 64), 'content_validated', 'active');
    UPDATE vendor_licences SET document_id = 900 WHERE vendor_id = 10;
  `);
  await setup.end();

  const pool = createPgPool(connectionString, 10);
  pool.on("error", () => {});
  const db = createPgPoolDbClient(pool, { ownsPool: true });
  const realFetch = globalThis.fetch;
  const logged = [];
  const realConsole = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  t.after(async () => {
    globalThis.fetch = realFetch;
    Object.assign(console, realConsole);
    await db.close();
    await pool.end().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 500));
    await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
    await admin.end();
  });
  for (const level of Object.keys(realConsole)) console[level] = (...args) => { logged.push(args.map(String).join(" ")); };

  delete globalThis.__URMED_D1__;
  process.env.URMED_USE_POSTGRES = "1";
  process.env.DATABASE_URL = connectionString;
  delete process.env.URMED_PG_DATABASE_URL;
  process.env.DATA_ENCRYPTION_KEY = "test-only-encryption-key-0123456789";
  globalThis.__URMED_RUNTIME__ = { APP_STAGE: "testing", SUPABASE_URL, SUPABASE_ANON_KEY: "test-anon-key", DATA_ENCRYPTION_KEY: process.env.DATA_ENCRYPTION_KEY };
  const users = { a: ["auth-a", "a@urmed.test", "+919000000001"], b: ["auth-b", "b@urmed.test", "+919000000002"], counter: ["auth-c", "c@urmed.test", "+919000000003"] };
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith(`${SUPABASE_URL}/auth/v1/user`)) {
      const user = users[(new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "")];
      if (!user) return Response.json({ message: "invalid" }, { status: 401 });
      return Response.json({ id: user[0], email: user[1], phone: user[2], email_confirmed_at: "2026-09-01T00:00:00Z", phone_confirmed_at: "2026-09-01T00:00:00Z" });
    }
    return realFetch(input, init);
  };
  const auth = (token) => (token ? { authorization: `Bearer ${token}` } : {});
  const get = (token = "a") => setupRoute.GET(new Request("https://urmed.test/api/vendor/setup", { headers: auth(token) }));
  const post = (body, token = "a") => setupRoute.POST(new Request("https://urmed.test/api/vendor/setup", { method: "POST", headers: auth(token), body: JSON.stringify(body) }));
  const vendor = (id) => db.queryOne("SELECT * FROM vendors WHERE id = $1", [id]);
  const profile = { action: "profile", businessName: "Pharmacy A New", ownerName: "Owner A New", phone: "9000000001", landline: "0402345678", gstNumber: "36ABCDE1234F1Z5", address: "New private address", latitude: "17.4123", longitude: "78.4482", homeDelivery: false, deliveryRadiusKm: 7 };

  await t.test("the owner loads only their own profile, with file details for the licence", async () => {
    const response = await get("a");
    assert.equal(response.status, 200, await response.clone().text());
    const body = await response.json();
    assert.equal(body.vendor.businessName, "Pharmacy A");
    assert.equal(body.licences[0].documentName, "licence-a.pdf");
    assert.equal(Number(body.licences[0].documentSizeBytes), 1200000);
    assert.equal((await (await get("b")).json()).vendor.businessName, "Pharmacy B");
  });

  await t.test("profile saves, keeps the sign-in email, and never touches the public location", async () => {
    const response = await post({ ...profile, email: "attacker@urmed.test", vendorId: 11 });
    assert.equal(response.status, 200, await response.clone().text());
    const saved = await vendor(10);
    assert.deepEqual([saved.business_name, saved.owner_name, saved.landline, saved.address, saved.latitude, saved.longitude, saved.home_delivery], ["Pharmacy A New", "Owner A New", "0402345678", "New private address", "17.4123", "78.4482", false]);
    assert.equal(saved.email, "a@urmed.test");
    assert.equal((await vendor(11)).business_name, "Pharmacy B", "a vendor id sent by the browser is ignored");
    const shopFront = await db.queryOne("SELECT address, latitude, longitude FROM vendor_public_locations WHERE vendor_id = 10");
    assert.deepEqual([shopFront.address, shopFront.latitude, shopFront.longitude], ["Public address A", "17.4100", "78.4100"]);
    assert.equal((await post({ ...profile, homeDelivery: true })).status, 200);
    assert.equal((await vendor(10)).home_delivery, true);
  });

  await t.test("invalid values and an unverified phone are refused and change nothing", async () => {
    const before = await vendor(10);
    for (const change of [{ businessName: "" }, { phone: "123" }, { landline: "12" }, { gstNumber: "BAD" }, { address: "" }, { latitude: "91" }, { longitude: "181" }, { latitude: "", longitude: "" }, { phone: "9111111111" }]) {
      assert.equal((await post({ ...profile, ...change, phoneVerified: true, verified: true })).status, 400, JSON.stringify(change));
    }
    assert.deepEqual(await vendor(10), before);
  });

  await t.test("a bank account is stored encrypted, shown masked and waits for review", async () => {
    const response = await post({ action: "bank", bankName: "Test Bank", accountName: "Owner A", accountNumber: ACCOUNT_NUMBER, ifscCode: "hdfc0001234", verificationStatus: "verified" });
    assert.equal(response.status, 200, await response.clone().text());
    const text = await response.text();
    assert.ok(!text.includes(ACCOUNT_NUMBER) && !text.includes("account_number_encrypted") && !text.includes("v1."), "no number or ciphertext in the response");
    const body = JSON.parse(text);
    assert.deepEqual([body.bank.accountLast4, body.bank.ifscCode, body.bank.verificationStatus], ["0400", "HDFC0001234", "pending"]);
    const stored = await db.queryOne("SELECT account_number_encrypted AS e, account_last4 AS l FROM vendor_bank_accounts WHERE vendor_id = 10 AND active");
    assert.match(stored.e, /^v1\./);
    assert.ok(!stored.e.includes(ACCOUNT_NUMBER));
    await post({ action: "bank", bankName: "Test Bank", accountName: "Owner A", accountNumber: "600100200300401", ifscCode: "HDFC0001234" });
    const rows = (await db.query("SELECT active, verification_status FROM vendor_bank_accounts WHERE vendor_id = 10 ORDER BY id")).rows;
    assert.deepEqual(rows.map((r) => [r.active, r.verification_status]), [[false, "pending"], [true, "pending"]], "history kept");
    assert.equal((await (await get("b")).json()).bank, null);
  });

  await t.test("bad bank input is refused", async () => {
    const good = { action: "bank", bankName: "B", accountName: "N", accountNumber: ACCOUNT_NUMBER, ifscCode: "HDFC0001234" };
    for (const change of [{ ifscCode: "HDFC1001234" }, { accountNumber: "12" }, { bankName: "" }, { accountName: "" }]) {
      assert.equal((await post({ ...good, ...change })).status, 400, JSON.stringify(change));
    }
  });

  await t.test("audit records exist and no full account number appears in them or in logs", async () => {
    const events = (await db.query("SELECT action, before_json, after_json FROM audit_events WHERE vendor_id = 10")).rows;
    assert.ok(events.some((e) => e.action === "vendor.profile.updated"));
    assert.equal(events.filter((e) => e.action === "vendor.bank.updated").length, 2);
    const everything = JSON.stringify(events) + logged.join("\n");
    assert.ok(!everything.includes(ACCOUNT_NUMBER) && !everything.includes("600100200300401"));
  });

  await t.test("staff and signed-out visitors cannot read or change profile or bank data", async () => {
    assert.equal((await get("")).status, 401);
    assert.equal((await get("counter")).status, 403);
    assert.equal((await post(profile, "counter")).status, 403);
    assert.equal((await post({ action: "bank", bankName: "X", accountName: "Y", accountNumber: ACCOUNT_NUMBER, ifscCode: "HDFC0001234" }, "counter")).status, 403);
    assert.equal((await post(profile, "")).status, 401);
  });

  await t.test("a licence is private to its pharmacy and a new one stays pending", async () => {
    const open = (token) => documentRoute.GET(new Request("https://urmed.test/api/documents/900", { headers: auth(token) }), { params: Promise.resolve({ id: "900" }) });
    assert.equal((await open("b")).status, 404, "another pharmacy");
    assert.ok([403, 404].includes((await open("counter")).status), "counter staff of the same pharmacy are refused");
    assert.equal((await open("")).status, 401);
    const bodyFor = (documentId) => ({ action: "licence", licenceNumber: "DL-NEW", formType: "20B", issuingAuthority: "DCA", validFrom: "2026-01-01", validUntil: "2030-01-01", documentId });
    assert.equal((await post(bodyFor(900), "b")).status, 400, "cannot attach another pharmacy's file");
    assert.equal((await post(bodyFor(900), "a")).status, 200);
    const licence = await db.queryOne("SELECT verification_status AS s FROM vendor_licences WHERE vendor_id = 10 AND licence_number = 'DL-NEW'");
    assert.equal(licence.s, "pending", "an upload is never approved automatically");
    assert.equal(Number((await db.queryOne("SELECT COUNT(*)::int AS c FROM vendor_licences WHERE vendor_id = 10")).c), 2, "old licence kept");
  });

  await t.test("unsupported files and files that are not what they claim are rejected", async () => {
    const upload = (name, type, bytes) => {
      const form = new FormData();
      form.set("purpose", "drug_licence");
      form.set("file", new File([bytes], name, { type }));
      return documentsRoute.POST(new Request("https://urmed.test/api/documents", { method: "POST", headers: auth("a"), body: form }));
    };
    assert.equal((await upload("tool.exe", "application/octet-stream", "MZ")).status, 400);
    assert.equal((await upload("fake.pdf", "application/pdf", "MZ not a pdf")).status, 400);
    assert.equal((await upload("fake.png", "image/jpeg", "x")).status, 400);
    assert.equal((await upload("big.pdf", "application/pdf", new Uint8Array(8 * 1024 * 1024 + 1))).status, 400);
  });
});
