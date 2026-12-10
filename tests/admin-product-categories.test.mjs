import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { cleanCategoryName, listProductCategories, ProductCategoryError, saveProductCategoryForm } from "../lib/dosage-form-governance.ts";

// A minimal stand-in for Cloudflare D1, which staging runs on.
class Statement {
  constructor(sqlite, sql) { this.sqlite = sqlite; this.sql = sql; this.values = []; }
  bind(...values) { this.values = values; return this; }
  async first() { return this.sqlite.prepare(this.sql).get(...this.values) ?? null; }
  async all() { return { results: this.sqlite.prepare(this.sql).all(...this.values) }; }
  async run() { const result = this.sqlite.prepare(this.sql).run(...this.values); return { meta: { changes: Number(result.changes) } }; }
}
class D1 {
  constructor(sqlite) { this.sqlite = sqlite; }
  prepare(sql) { return new Statement(this.sqlite, sql); }
  async batch(statements) {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try { const results = []; for (const statement of statements) results.push(await statement.run()); this.sqlite.exec("COMMIT"); return results; }
    catch (error) { this.sqlite.exec("ROLLBACK"); throw error; }
  }
}
function fixture(t) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE dosage_forms (id INTEGER PRIMARY KEY,code TEXT NOT NULL UNIQUE,slug TEXT NOT NULL UNIQUE,name TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'active',sort_order INTEGER NOT NULL UNIQUE,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE products (id INTEGER PRIMARY KEY,dosage_form_id INTEGER);
    CREATE TABLE entity_sequences (entity_name TEXT PRIMARY KEY NOT NULL,last_value INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE audit_events (id INTEGER PRIMARY KEY AUTOINCREMENT,vendor_id INTEGER,actor_profile_id INTEGER,
      action TEXT,entity_type TEXT,entity_id TEXT,before_json TEXT,after_json TEXT,reason TEXT,request_id TEXT,
      previous_event_hash TEXT,event_hash TEXT,created_at TEXT);
    INSERT INTO dosage_forms (id,code,slug,name,sort_order) VALUES (1,'TAB','tablet','Tablet',10),(2,'CAP','capsule','Capsule',20);
    INSERT INTO products VALUES (1,1);
  `);
  t.after(() => sqlite.close());
  return { sqlite, db: new D1(sqlite) };
}
const list = (db, query = "") => listProductCategories(db, new URL(`https://urmed.test/${query}`));

test("D1: add, rename and deactivate keep IDs and product links, each with an audit record", async (t) => {
  const { sqlite, db } = fixture(t);
  const added = await saveProductCategoryForm({ db, name: "Syrup", actorProfileId: 9 });
  assert.deepEqual([added.id, added.status], [3, "active"]);
  await saveProductCategoryForm({ db, id: 1, name: "Tablets", actorProfileId: 9 });
  await saveProductCategoryForm({ db, id: 1, status: "inactive", actorProfileId: 9 });
  assert.deepEqual((await list(db)).categories.map((row) => [row.id, row.name, row.status, row.productCount]), [
    [1, "Tablets", "inactive", 1], [2, "Capsule", "active", 0], [3, "Syrup", "active", 0],
  ]);
  assert.deepEqual((await list(db, "?status=active&q=syr")).categories.map((row) => row.name), ["Syrup"]);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_events").get().n, 3);
});

test("D1: duplicates and missing categories change nothing", async (t) => {
  const { sqlite, db } = fixture(t);
  const refused = (status) => (error) => error instanceof ProductCategoryError && error.status === status;
  await assert.rejects(saveProductCategoryForm({ db, name: "TABLET", actorProfileId: 9 }), refused(409));
  await assert.rejects(saveProductCategoryForm({ db, id: 2, name: "tablet", actorProfileId: 9 }), refused(409));
  await assert.rejects(saveProductCategoryForm({ db, id: 99, name: "Ghost", actorProfileId: 9 }), refused(404));
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_events").get().n, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM dosage_forms").get().n, 2);
});

test("category names are tidied and validated", () => {
  assert.equal(cleanCategoryName("  Eye   Drops "), "Eye Drops");
  for (const bad of ["", "   ", "---", "x".repeat(61), null]) assert.throws(() => cleanCategoryName(bad), { status: 400 });
});

test("the page uses the admin-only API, offers no delete, and approvals stay reachable", () => {
  const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
  const route = read("../app/api/admin/product-categories/route.ts");
  assert.equal(route.match(/requireAdminProfile\(request\)/g).length, 3);
  assert.doesNotMatch(route, /export async function DELETE/);
  const ui = read("../app/admin-product-categories.tsx");
  assert.match(ui, /Loading categories/);
  assert.match(ui, /No categories match/);
  assert.match(ui, /role="alert"/);
  assert.doesNotMatch(ui, /"Tablet"|"Capsule"|Transdermal/, "the list comes from the database");
  const portal = read("../app/requirements-portal.tsx");
  assert.match(portal, /<AdminProductCategories /);
  assert.match(portal, /section === "products"\) return <ProductMaster role="admin"/);
  assert.match(read("../app/admin-portal-shell.tsx"), /label: "Product Master"/);
  assert.match(read("../app/admin-dashboard.tsx"), /onOpen\("products"\)/);
});
