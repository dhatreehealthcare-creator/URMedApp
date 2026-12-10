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
const route = await import("../../app/api/admin/product-categories/route.ts");
const { listProductMaster, loadProductReferences, parseProductMasterQuery } = await import("../../lib/product-master.ts");
const { CANONICAL_DOSAGE_FORMS } = await import("../../lib/dosage-forms.ts");

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_admin_categories_test";
const SUPABASE_URL = "https://supabase.admin-categories-test.invalid";

test("admin product categories, on PostgreSQL", {
  skip: process.env.PG_ADMIN_CATEGORIES_TEST !== "1" && "Set PG_ADMIN_CATEGORIES_TEST=1 for the explicit loopback PostgreSQL test",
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
  await setup.query("DELETE FROM dosage_forms");
  // The eight categories every installation starts with, inserted with fixed IDs as the migration does.
  for (const form of CANONICAL_DOSAGE_FORMS) {
    await setup.query("INSERT INTO dosage_forms (id, code, slug, name, status, sort_order) VALUES ($1, $2, $3, $4, $5, $6)",
      [form.id, form.code, form.slug, form.name, form.status, form.sortOrder]);
  }
  await setup.query(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status) VALUES
      (1, 'auth-admin', 'admin', 'Admin', 'admin@urmed.test', '9000000000', TRUE, TRUE, 'active'),
      (2, 'auth-customer', 'customer', 'Customer', 'customer@urmed.test', '9000000002', TRUE, TRUE, 'active'),
      (3, 'auth-vendor', 'vendor', 'Vendor', 'vendor@urmed.test', '9000000003', TRUE, TRUE, 'active');
    INSERT INTO categories (id, name, status) VALUES (1, 'General', 'active');
    INSERT INTO products (id, legacy_id, category_id, dosage_form_id, name, normalized_name, trade_name, normalized_trade_name, generic_name, normalized_generic_name, composition, manufacturer, gst_percent, hsn_code, drug_schedule, prescription_required, governance_status, active, source) VALUES
      (1, 101, 1, 1, 'Sampacet', 'sampacet', 'Sampacet', 'sampacet', 'Paracetamol', 'paracetamol', 'Paracetamol 500mg', 'Sample Pharma', 12, '3004', 'OTC', FALSE, 'approved', TRUE, 'manual'),
      (2, 102, 1, 1, 'Samprofen', 'samprofen', 'Samprofen', 'samprofen', 'Ibuprofen', 'ibuprofen', 'Ibuprofen 200mg', 'Sample Pharma', 12, '3004', 'OTC', FALSE, 'approved', TRUE, 'manual');
  `);

  const pool = createPgPool(connectionString, 10);
  pool.on("error", () => {});
  const db = createPgPoolDbClient(pool, { ownsPool: true });
  const realFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = realFetch;
    await setup.end();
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
  globalThis.__URMED_RUNTIME__ = { APP_STAGE: "testing", SUPABASE_URL, SUPABASE_ANON_KEY: "test-anon-key" };
  const confirmed = "2026-07-01T00:00:00Z";
  const user = (id, email, phone) => ({ id, email, phone: `+91${phone}`, email_confirmed_at: confirmed, phone_confirmed_at: confirmed });
  const users = {
    admin: user("auth-admin", "admin@urmed.test", "9000000000"),
    customer: user("auth-customer", "customer@urmed.test", "9000000002"),
    vendor: user("auth-vendor", "vendor@urmed.test", "9000000003"),
  };
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith(`${SUPABASE_URL}/auth/v1/user`)) {
      const found = users[(new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "")];
      return found ? Response.json({ ...found, user_metadata: {} }) : Response.json({ message: "invalid" }, { status: 401 });
    }
    return realFetch(input, init);
  };
  const call = (method, body, token = "admin", query = "") => route[method](new Request(`https://urmed.test/api/admin/product-categories${query}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  }));
  const list = async (query = "") => {
    const response = await call("GET", null, "admin", query);
    const text = await response.text();
    assert.equal(response.status, 200, `${query}: ${text.slice(0, 300)}`);
    return JSON.parse(text);
  };
  const names = async (query) => (await list(query)).categories.map((row) => row.name);
  const expect = async (promise, status, message) => {
    const response = await promise;
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    if (message) assert.match(body.error, message);
    return body;
  };
  /** The names a pharmacy can pick in Product Master. */
  const selectable = async () => (await listProductMaster(db, parseProductMasterQuery(new URL("https://urmed.test/?status=all")), { role: "admin" })).dosageForms.map((form) => form.name);
  const auditCount = async () => Number((await db.queryOne("SELECT COUNT(*)::int AS n FROM audit_events WHERE entity_type = 'dosage_form'")).n);

  await t.test("loads the existing categories with how many products use each", async () => {
    const data = await list();
    assert.deepEqual(data.categories.map((row) => row.name), ["Tablet", "Capsule", "Injection", "Ointment", "Cream", "Aerosol", "Transdermal Patch", "Syrup"]);
    assert.equal(data.categories[0].productCount, 2);
    assert.deepEqual(data.pagination, { page: 1, pageSize: 25, total: 8, totalPages: 1 });
  });

  await t.test("only administrators can read or change them", async () => {
    for (const [token, status] of [[null, 401], ["customer", 403], ["vendor", 403]]) {
      assert.equal((await call("GET", null, token)).status, status, `GET ${token}`);
      assert.equal((await call("POST", { name: "Sneaky" }, token)).status, status, `POST ${token}`);
      assert.equal((await call("PATCH", { id: 1, status: "inactive" }, token)).status, status, `PATCH ${token}`);
    }
    assert.equal((await list()).pagination.total, 8);
    assert.equal(await auditCount(), 0);
  });

  await t.test("adds a category, which pharmacies can then choose", async () => {
    const { category } = await expect(call("POST", { name: "  Eye   Drops " }), 201);
    assert.deepEqual([category.id, category.name, category.status], [9, "Eye Drops", "active"]);
    assert.deepEqual((await names()).at(-1), "Eye Drops");
    assert.ok((await selectable()).includes("Eye Drops"));
    assert.equal(await auditCount(), 1);
  });

  await t.test("refuses empty, invalid and duplicate names", async () => {
    await expect(call("POST", { name: "   " }), 400, /Enter a category name/);
    await expect(call("POST", {}), 400, /Enter a category name/);
    await expect(call("POST", { name: "---" }), 400, /letters or numbers/);
    await expect(call("POST", { name: "x".repeat(61) }), 400, /at most 60/);
    await expect(call("POST", "not json"), 400);
    await expect(call("POST", { name: " tABLET " }), 409, /already uses this name/);
    await expect(call("PATCH", { id: 2, name: "tablet" }), 409, /already uses this name/);
    await expect(call("PATCH", { id: 2, name: "" }), 400);
    await expect(call("PATCH", { id: 2, status: "deleted" }), 400);
    await expect(call("PATCH", { id: 2 }), 400);
    await expect(call("PATCH", { id: 999, name: "Ghost" }), 404, /not found/);
    assert.equal((await list()).pagination.total, 9);
    assert.equal(await auditCount(), 1);
  });

  await t.test("two people adding the same name at once create it once", async () => {
    const results = await Promise.all([call("POST", { name: "Inhaler" }), call("POST", { name: "inhaler" })]);
    assert.deepEqual(results.map((response) => response.status).sort(), [201, 409]);
    assert.equal((await list("?q=inhaler")).pagination.total, 1);
  });

  await t.test("renaming keeps the ID, status and every product link", async () => {
    const { category } = await expect(call("PATCH", { id: 1, name: "Tablets" }), 200);
    assert.deepEqual([category.id, category.name, category.status], [1, "Tablets", "active"]);
    const row = await db.queryOne("SELECT code, slug FROM dosage_forms WHERE id = 1");
    assert.deepEqual([row.code, row.slug], ["TAB", "tablet"], "stable identifiers do not change");
    assert.equal((await db.queryOne("SELECT COUNT(*)::int AS n FROM products WHERE dosage_form_id = 1")).n, 2);
    // The old name is free again, and gets its own identifiers.
    const reused = await expect(call("POST", { name: "Tablet" }), 201);
    assert.notEqual(reused.category.id, 1);
  });

  await t.test("deactivating deletes nothing and hides it from pharmacies", async () => {
    await expect(call("PATCH", { id: 1, status: "inactive" }), 200);
    assert.equal((await db.queryOne("SELECT COUNT(*)::int AS n FROM products WHERE dosage_form_id = 1 AND active")).n, 2);
    assert.ok(!(await selectable()).includes("Tablets"));
    await assert.rejects(loadProductReferences(db, { dosageFormId: 1, manufacturerId: 1 }), (error) => error instanceof Response && error.status === 400);
    assert.deepEqual(await names("?status=inactive"), ["Tablets"]);
    assert.ok(!(await names("?status=active")).includes("Tablets"));
  });

  await t.test("activating brings it back", async () => {
    await expect(call("PATCH", { id: 1, status: "active" }), 200);
    assert.ok((await selectable()).includes("Tablets"));
    assert.deepEqual(await names("?status=inactive"), []);
  });

  await t.test("search, status filter and pages work together", async () => {
    assert.deepEqual(await names("?q=CAP"), ["Capsule"]);
    assert.deepEqual(await names("?q=cr&status=active"), ["Cream"]);
    assert.deepEqual(await names("?q=cr&status=inactive"), []);
    assert.deepEqual(await names("?q=%25"), [], "a percent sign is text, not a wildcard");
    const first = await list("?pageSize=5");
    const third = await list("?pageSize=5&page=3");
    assert.deepEqual(first.pagination, { page: 1, pageSize: 5, total: 11, totalPages: 3 });
    assert.equal(third.categories.length, 1);
    assert.equal((await call("GET", null, "admin", "?status=gone")).status, 400);
    assert.equal((await call("GET", null, "admin", "?page=0")).status, 400);
  });

  await t.test("every change is in the audit log with before and after", async () => {
    const rows = (await db.query("SELECT action, entity_id, actor_profile_id::int AS actor, before_json, after_json FROM audit_events WHERE entity_type = 'dosage_form' ORDER BY id")).rows;
    assert.deepEqual(rows.map((row) => row.action), ["product_category.created", "product_category.created", "product_category.updated", "product_category.created", "product_category.updated", "product_category.updated"]);
    assert.ok(rows.every((row) => row.actor === 1));
    const rename = rows[2];
    assert.equal(JSON.parse(rename.before_json).name, "Tablet");
    assert.equal(JSON.parse(rename.after_json).name, "Tablets");
  });
});
