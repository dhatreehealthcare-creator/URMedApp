import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { createPgPool, createPgPoolDbClient } from "../../db/index.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && !/\.(ts|mjs|js)$/.test(specifier) && context.parentURL?.startsWith("file:")) {
      const candidate = path.resolve(path.dirname(fileURLToPath(context.parentURL)), `${specifier}.ts`);
      if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const catalogRoute = await import("../../app/api/vendor/pos/catalog/route.ts");
const salesRoute = await import("../../app/api/vendor/pos/sales/route.ts");
const receiptRoute = await import("../../app/api/vendor/pos/sales/[id]/route.ts");
const captureRoute = await import("../../app/api/vendor/pos/prescriptions/route.ts");
const reviewRoute = await import("../../app/api/vendor/pos/prescriptions/[id]/review/route.ts");
const { calculatePosBill } = await import("../../lib/vendor-pos-cart.ts");

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_pos_screen_test";
const SUPABASE_URL = "https://supabase.pos-screen-test.invalid";

test("Screen 09 counter sale on an isolated PostgreSQL database", {
  skip: process.env.PG_POS_TEST !== "1" && "Set PG_POS_TEST=1 for the explicit loopback PostgreSQL test",
}, async (t) => {
  assert.ok(["127.0.0.1", "localhost"].includes(new URL(BASE_URL).hostname), "loopback database only");
  // A separate database, so the seeded development data is never touched.
  const admin = new pg.Client({ connectionString: BASE_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${SCRATCH}`);
  const url = new URL(BASE_URL);
  url.pathname = `/${SCRATCH}`;
  const connectionString = url.toString();
  const pool = createPgPool(connectionString, 10);
  pool.on("error", () => {});
  const db = createPgPoolDbClient(pool, { ownsPool: true });
  const realFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = realFetch;
    await db.close();
    await pool.end().catch(() => {});
    // Give closing sockets a moment before the database is dropped.
    await new Promise((resolve) => setTimeout(resolve, 500));
    await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
    await admin.end();
  });

  await pool.query(execFileSync(process.execPath, ["node_modules/drizzle-kit/bin.cjs", "export", "--config", "drizzle.config.ts"], { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 }));
  for (const file of readdirSync("db/pg").filter((name) => name.endsWith(".sql")).sort()) {
    await pool.query(readFileSync(`db/pg/${file}`, "utf8"));
  }

  delete globalThis.__URMED_D1__;
  process.env.URMED_USE_POSTGRES = "1";
  process.env.DATABASE_URL = connectionString;
  delete process.env.URMED_PG_DATABASE_URL;
  globalThis.__URMED_RUNTIME__ = { APP_STAGE: "testing", SUPABASE_URL, SUPABASE_ANON_KEY: "test-anon-key" };
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith(`${SUPABASE_URL}/auth/v1/user`)) {
      return Response.json({ id: "auth-owner", email: "owner@urmed.test", phone: "+919000000004", email_confirmed_at: "2026-09-01T00:00:00Z", phone_confirmed_at: "2026-09-01T00:00:00Z" });
    }
    return realFetch(input, init);
  };

  await db.execute(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status)
    VALUES (4, 'auth-owner', 'vendor', 'Owner One', 'owner@urmed.test', '9000000004', TRUE, TRUE, 'active');
    INSERT INTO vendors (id, profile_id, business_name, owner_name, phone, email, gst_number, address, home_delivery, registration_status, approval_status, compliance_status)
    VALUES (10, 4, 'Test Pharmacy', 'Owner One', '9000000004', 'owner@urmed.test', '36ABCDE1234F1Z5', 'Hyderabad 500033', TRUE, 'submitted', 'approved', 'verified');
    INSERT INTO vendor_licences (vendor_id, licence_number, form_type, issuing_authority, valid_from, valid_until, verification_status)
    VALUES (10, 'DL-1', 'Form 20/21', 'TG DCA', '2025-01-01', '2029-12-31', 'verified');
    INSERT INTO pharmacists (vendor_id, profile_id, full_name, council_name, registration_number, valid_from, valid_until, verification_status, active)
    VALUES (10, 4, 'Owner Pharmacist', 'TS Council', 'REG-1', '2025-01-01', '2029-12-31', 'verified', TRUE);
    INSERT INTO vendor_branches (id, vendor_id, branch_code, name, is_default, status)
    VALUES (1, 10, 'MAIN', 'Main Branch', TRUE, 'active'), (2, 10, 'B2', 'Second Branch', FALSE, 'active');
    INSERT INTO categories (id, name) VALUES (1, 'General');
    INSERT INTO products (id, legacy_id, category_id, name, normalized_name, generic_name, trade_name, manufacturer, gst_percent, hsn_code, drug_schedule, prescription_required, governance_status, active, source)
    VALUES
      (1, 101, 1, 'Pantoprazole 40mg', 'pantoprazole 40mg', 'Pantoprazole', 'Pantocid', 'Sun', 12, '3004', 'OTC', FALSE, 'approved', TRUE, 'manual'),
      (2, 102, 1, 'Cetirizine 10mg', 'cetirizine 10mg', 'Cetirizine', 'Cetzin', 'Reddy', 5, '3004', 'OTC', FALSE, 'approved', TRUE, 'manual'),
      (3, 103, 1, 'Amoxicillin 500mg', 'amoxicillin 500mg', 'Amoxicillin', 'Amoxil', 'Cipla', 12, '3004', 'H', TRUE, 'approved', TRUE, 'manual');
    INSERT INTO pharmacy_inventory (id, vendor_id, branch_id, product_id, batch_number, expiry_date, purchase_price_paise, sale_price_paise, mrp_paise, quantity, gst_percent, active)
    VALUES
      (1, 10, 1, 1, 'PNT-LATE', '2028-06-30', 500, 1000, 1200, 50, 12, TRUE),
      (2, 10, 1, 1, 'PNT-EARLY', '2028-01-31', 500, 900, 1200, 3, 12, TRUE),
      (3, 10, 1, 1, 'PNT-EXPIRED', '2020-01-31', 500, 800, 1200, 99, 12, TRUE),
      (4, 10, 2, 1, 'PNT-OTHER-BRANCH', '2027-06-30', 500, 700, 1200, 99, 12, TRUE),
      (5, 10, 1, 2, 'CET-1', '2028-03-31', 200, 500, 600, 10, 5, TRUE),
      (6, 10, 1, 3, 'AMX-1', '2028-02-28', 300, 800, 900, 20, 12, TRUE);
    SELECT setval(pg_get_serial_sequence('offline_sales', 'id'), 100, true);
  `);

  const request = (target, method = "GET", body) => new Request(`https://urmed.test${target}`, {
    method,
    headers: { authorization: "Bearer token", ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const sell = async (key, items, extra = {}) => {
    const response = await salesRoute.POST(request("/api/vendor/pos/sales", "POST", { idempotencyKey: key, branchId: 1, customerName: "Rahul", paymentMode: "cash", discountType: "none", placeOfSupplyStateCode: "36", items, ...extra }));
    return { status: response.status, body: await response.json() };
  };
  const catalog = async (q) => (await (await catalogRoute.GET(request(`/api/vendor/pos/catalog?branchId=1&q=${q}`))).json()).products;
  const stock = async () => Object.fromEntries((await db.query("SELECT batch_number, quantity::int AS q FROM pharmacy_inventory ORDER BY id")).rows.map((row) => [row.batch_number, row.q]));
  const count = async (table) => Number((await db.queryOne(`SELECT COUNT(*)::int AS c FROM ${table}`)).c);

  await t.test("search by name, trade name and composition returns only sellable batches of the branch", async () => {
    for (const q of ["pantoprazole", "pantocid"]) {
      const [product] = await catalog(q);
      assert.equal(product.productName, "Pantoprazole 40mg");
      assert.deepEqual(product.batches.map((batch) => batch.batchNumber), ["PNT-EARLY", "PNT-LATE"]);
      assert.equal(product.availableQuantity, 53);
    }
    assert.equal((await catalog("amox"))[0].requiresPrescription, true);
    assert.equal((await catalog("nothing-like-this")).length, 0);
  });

  await t.test("a sale deducts the exact quantity, earliest batch first, and records everything", async () => {
    const products = [...await catalog("pantoprazole"), ...await catalog("cetirizine")];
    const preview = calculatePosBill([{ productId: 1, quantity: 5, batches: products[0].batches }, { productId: 2, quantity: 4, batches: products[1].batches }], "percent", "5");
    const result = await sell("pos:sale-one-0001", [{ productId: 1, quantity: 5 }, { productId: 2, quantity: 4 }], { discountType: "percent", discountValue: "5" });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    const receipt = result.body.receipt;
    assert.deepEqual([receipt.grossPaise, receipt.discountPaise, receipt.taxPaise, receipt.totalPaise], [preview.grossPaise, preview.discountPaise, preview.taxPaise, preview.totalPaise]);
    assert.ok(receipt.invoiceNumber);
    assert.deepEqual(await stock(), { "PNT-LATE": 48, "PNT-EARLY": 0, "PNT-EXPIRED": 99, "PNT-OTHER-BRANCH": 99, "CET-1": 6, "AMX-1": 20 });
    const moves = (await db.query("SELECT batch_number, (physical_after - physical_before)::int AS d, movement_type FROM stock_ledger WHERE reference_type = 'offline_sale' ORDER BY id")).rows;
    assert.deepEqual(moves.map((row) => [row.batch_number, row.d, row.movement_type]).sort(), [["CET-1", -4, "offline_sale"], ["PNT-EARLY", -3, "offline_sale"], ["PNT-LATE", -2, "offline_sale"]]);
    assert.equal(await count("offline_sales"), 1);
    assert.equal(await count("offline_sale_items"), 3);
    assert.equal(await count("tax_invoices"), 1);
    assert.equal(Number((await db.queryOne("SELECT COUNT(*)::int AS c FROM audit_events WHERE action = 'offline_sale.completed'")).c), 1);
    assert.equal((await db.queryOne("SELECT branch_id::int AS b FROM offline_sales")).b, 1);
    const fetched = await receiptRoute.GET(request(`/api/vendor/pos/sales/${receipt.id}`), { params: Promise.resolve({ id: String(receipt.id) }) });
    assert.equal((await fetched.json()).receipt.saleNumber, receipt.saleNumber);
  });

  await t.test("repeating the same request never sells twice", async () => {
    const before = await stock();
    const again = await sell("pos:sale-one-0001", [{ productId: 1, quantity: 5 }, { productId: 2, quantity: 4 }], { discountType: "percent", discountValue: "5" });
    assert.equal(again.status, 200);
    assert.equal(again.body.replayed, true);
    assert.deepEqual(await stock(), before);
    assert.equal(await count("offline_sales"), 1);
    const changed = await sell("pos:sale-one-0001", [{ productId: 2, quantity: 1 }]);
    assert.equal(changed.status, 409);
  });

  await t.test("two identical requests at the same moment create one sale", async () => {
    const results = await Promise.all([sell("pos:double-click-01", [{ productId: 2, quantity: 1 }]), sell("pos:double-click-01", [{ productId: 2, quantity: 1 }])]);
    assert.ok(results.some((result) => result.status === 201), JSON.stringify(results.map((r) => [r.status, r.body.error])));
    assert.equal((await stock())["CET-1"], 5);
    assert.equal(await count("offline_sales"), 2);
  });

  await t.test("two counters selling the last units: only one succeeds", async () => {
    const results = await Promise.all([sell("pos:counter-a-0001", [{ productId: 2, quantity: 4 }]), sell("pos:counter-b-0001", [{ productId: 2, quantity: 4 }])]);
    assert.deepEqual(results.map((result) => result.status).sort(), [201, 409], JSON.stringify(results.map((r) => r.body.error)));
    assert.equal((await stock())["CET-1"], 1);
  });

  await t.test("insufficient stock and bad quantities change nothing", async () => {
    const before = await stock();
    assert.equal((await sell("pos:too-many-00001", [{ productId: 2, quantity: 2 }])).status, 409);
    assert.equal((await sell("pos:zero-qty-00001", [{ productId: 2, quantity: 0 }])).status, 400);
    assert.equal((await sell("pos:negative-00001", [{ productId: 2, quantity: -1 }])).status, 400);
    assert.deepEqual(await stock(), before);
  });

  await t.test("a failure while issuing the invoice rolls the whole sale back", async () => {
    const before = await stock();
    const sales = await count("offline_sales");
    await pool.query(`CREATE FUNCTION test_fail_invoice() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced invoice failure'; END $$;
      CREATE TRIGGER test_fail_invoice BEFORE INSERT ON tax_invoices FOR EACH ROW EXECUTE FUNCTION test_fail_invoice();`);
    const result = await sell("pos:rollback-00001", [{ productId: 1, quantity: 2 }]);
    await pool.query("DROP TRIGGER test_fail_invoice ON tax_invoices");
    assert.notEqual(result.status, 201);
    assert.deepEqual(await stock(), before);
    assert.equal(await count("offline_sales"), sales);
  });

  await t.test("prescription medicine is blocked until a pharmacist approves it", async () => {
    assert.equal((await sell("pos:rx-none-000001", [{ productId: 3, quantity: 2 }])).status, 409);
    await db.execute(`INSERT INTO stored_documents (id, owner_profile_id, vendor_id, purpose, object_key, original_filename, mime_type, size_bytes, sha256, malware_status, status)
      VALUES (1, 4, 10, 'offline_prescription', 'test/rx-1', 'rx1.pdf', 'application/pdf', 10, repeat('a', 64), 'content_validated', 'active'),
             (2, 4, 10, 'offline_prescription', 'test/rx-2', 'rx2.pdf', 'application/pdf', 10, repeat('b', 64), 'content_validated', 'active')`);
    const capture = async (documentId) => (await (await captureRoute.POST(request("/api/vendor/pos/prescriptions", "POST", {
      documentId, patientName: "Rahul Kumar", patientAddress: "Hyderabad 500081", prescriberName: "Dr Rao", prescriberAddress: "Hyderabad 500081",
      prescribedOn: "2026-09-01", items: [{ productId: 3, medicineText: "Amoxicillin 500mg", quantityRequested: 2 }],
    }))).json()).prescription;
    const review = (id, decision, notes) => reviewRoute.POST(request(`/api/vendor/pos/prescriptions/${id}/review`, "POST", {
      decision, notes, items: decision === "approved" ? [{ productId: 3, quantityApproved: 2 }] : [],
    }), { params: Promise.resolve({ id: String(id) }) });

    const pending = await capture(1);
    assert.equal((await sell("pos:rx-pending-001", [{ productId: 3, quantity: 2 }], { prescriptionCaptureId: pending.id })).status, 409);
    assert.ok((await review(pending.id, "rejected", "Signature is missing")).ok);
    assert.equal((await sell("pos:rx-rejected-01", [{ productId: 3, quantity: 2 }], { prescriptionCaptureId: pending.id })).status, 409);

    const good = await capture(2);
    assert.ok((await review(good.id, "approved", "")).ok);
    assert.equal((await sell("pos:rx-too-much-01", [{ productId: 3, quantity: 3 }], { prescriptionCaptureId: good.id })).status, 409);
    assert.equal((await stock())["AMX-1"], 20);
    const sold = await sell("pos:rx-approved-01", [{ productId: 3, quantity: 2 }], { prescriptionCaptureId: good.id });
    assert.equal(sold.status, 201, JSON.stringify(sold.body));
    assert.equal((await stock())["AMX-1"], 18);
    assert.ok((await db.queryOne("SELECT pharmacist_id FROM offline_prescription_reviews WHERE offline_prescription_id = $1 AND decision = 'approved'", [good.id])).pharmacist_id);
    assert.equal((await sell("pos:rx-reused-0001", [{ productId: 3, quantity: 1 }], { prescriptionCaptureId: good.id })).status, 409);
  });

  assert.equal(await count("journal_entries"), 0, "gl_enabled=0: no journal entries");
});
