import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { AdminRegistrationFilterError, listAdminRegistrations } from "../lib/admin-registrations.ts";

class Statement {
  constructor(sqlite, sql) { this.sqlite = sqlite; this.sql = sql; this.parameters = []; }
  bind(...parameters) { this.parameters = parameters; return this; }
  async first() { return this.sqlite.prepare(this.sql).get(...this.parameters) ?? null; }
  async all() { return { results: this.sqlite.prepare(this.sql).all(...this.parameters) }; }
}
class D1 { constructor(sqlite) { this.sqlite = sqlite; } prepare(sql) { return new Statement(this.sqlite, sql); } }

function fixture(t) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE account_profiles (id INTEGER PRIMARY KEY,role TEXT,name TEXT,email TEXT,phone TEXT,
      email_verified INTEGER,phone_verified INTEGER,status TEXT,created_at TEXT);
    CREATE TABLE vendors (id INTEGER PRIMARY KEY,profile_id INTEGER,business_name TEXT,registration_status TEXT,
      approval_status TEXT,compliance_status TEXT,suspended_at TEXT,address TEXT DEFAULT '');
    CREATE TABLE customer_addresses (id INTEGER PRIMARY KEY,profile_id INTEGER,address TEXT,is_default INTEGER);
    CREATE TABLE vendor_staff (id INTEGER PRIMARY KEY,vendor_id INTEGER,profile_id INTEGER,status TEXT);
    INSERT INTO account_profiles VALUES
      (1,'vendor','Owner One','owner@example.test','+917000000001',1,1,'active','2026-08-10T10:00:00Z'),
      (2,'customer','Customer Two','customer@example.test','+917000000002',1,0,'active','2026-08-11T10:00:00Z'),
      (3,'vendor','Suspended Staff','staff@example.test','+917000000003',1,1,'active','2026-08-12T10:00:00Z'),
      (4,'admin','Inactive Admin','admin@example.test','',1,1,'inactive','2026-08-13T10:00:00Z');
    INSERT INTO vendors VALUES (10,1,'Alpha Pharmacy','submitted','approved','verified',NULL,'12 MG Road, Hyderabad 500001'),
      (11,NULL,'Suspended Pharmacy','submitted','approved','verified','2026-08-12T11:00:00Z','Anna Salai, Chennai');
    INSERT INTO customer_addresses VALUES (1,2,'4 Lake View, Coimbatore',1);
    INSERT INTO vendor_staff VALUES (1,11,3,'active');
  `);
  t.after(() => sqlite.close());
  return new D1(sqlite);
}

test("registration directory filters live roles, effective status, dates and names with pagination", async (t) => {
  const db = fixture(t);
  const vendors = await listAdminRegistrations(db, new URL("https://urmed.test/api/admin/registrations?role=vendor&pageSize=5"));
  assert.equal(vendors.categoryDefinition.includes("live account role"), true);
  assert.deepEqual(vendors.registrations.map((row) => [row.name, row.accountStatus]), [
    ["Suspended Staff", "suspended"], ["Owner One", "active"],
  ]);
  const customer = await listAdminRegistrations(db, new URL("https://urmed.test/api/admin/registrations?q=customer&dateFrom=2026-08-11&dateTo=2026-08-11&pageSize=5"));
  assert.equal(customer.registrations.length, 1);
  assert.equal(customer.registrations[0].verificationStatus, "phone_pending");
  const inactive = await listAdminRegistrations(db, new URL("https://urmed.test/api/admin/registrations?status=inactive&pageSize=5"));
  assert.equal(inactive.registrations[0].role, "admin");
});

test("registration directory rejects unbounded or ambiguous filters", async (t) => {
  const db = fixture(t);
  await assert.rejects(listAdminRegistrations(db, new URL("https://urmed.test/api/admin/registrations?role=owner")),
    (error) => error instanceof AdminRegistrationFilterError);
  await assert.rejects(listAdminRegistrations(db, new URL("https://urmed.test/api/admin/registrations?dateFrom=2026-09-01&dateTo=2026-08-01")),
    /must not be after/);
});

test("each registration gets one status and a town, with counts per status and per tab", async (t) => {
  const db = fixture(t);
  const all = await listAdminRegistrations(db, new URL("https://urmed.test/api/admin/registrations?pageSize=5"));
  assert.deepEqual(all.registrations.map((row) => [row.name, row.state, row.location]), [
    ["Inactive Admin", "inactive", ""], ["Suspended Staff", "suspended", "Chennai"],
    ["Customer Two", "unverified", "Coimbatore"], ["Owner One", "approved", "Hyderabad"],
  ]);
  assert.deepEqual(all.tabs, { all: 4, vendors: 2, customers: 1 });
  assert.equal(all.registrations.some((row) => "address" in row), false, "full addresses are not sent");
  const approved = await listAdminRegistrations(db, new URL("https://urmed.test/api/admin/registrations?state=approved&pageSize=5"));
  assert.deepEqual(approved.registrations.map((row) => row.name), ["Owner One"]);
  assert.equal(approved.pagination.total, 1);
  assert.deepEqual([approved.summary.total, approved.summary.approved, approved.summary.suspended, approved.summary.unverified], [4, 1, 1, 1], "cards ignore the status filter");
  const town = await listAdminRegistrations(db, new URL("https://urmed.test/api/admin/registrations?location=coimbat&role=customer&pageSize=5"));
  assert.deepEqual(town.registrations.map((row) => row.name), ["Customer Two"]);
  assert.equal(town.summary.total, 1);
  const phone = await listAdminRegistrations(db, new URL("https://urmed.test/api/admin/registrations?q=7000000001&pageSize=5"));
  assert.deepEqual(phone.registrations.map((row) => row.name), ["Owner One"]);
  await assert.rejects(listAdminRegistrations(db, new URL("https://urmed.test/api/admin/registrations?state=deleted")), AdminRegistrationFilterError);
});

test("a registration date is the Indian calendar date", async (t) => {
  const db = fixture(t);
  // 20:00 UTC on the 14th is 01:30 on the 15th in India.
  db.sqlite.exec("INSERT INTO account_profiles VALUES (5,'customer','Late Night','late@example.test','',1,1,'active','2026-08-14T20:00:00Z')");
  const find = async (day) => (await listAdminRegistrations(db, new URL(`https://urmed.test/api/admin/registrations?dateFrom=${day}&dateTo=${day}&pageSize=5`))).registrations.map((row) => row.name);
  assert.deepEqual(await find("2026-08-15"), ["Late Night"]);
  assert.deepEqual(await find("2026-08-14"), []);
});

test("registration HTTP and UI surfaces use admin auth, no-store and authenticated requests", async () => {
  const { readFile } = await import("node:fs/promises");
  const [route, ui, portal] = await Promise.all([
    readFile(new URL("../app/api/admin/registrations/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/admin-registration-list.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/requirements-portal.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(route, /requireAdminProfile\(request\)/);
  assert.match(route, /private, no-store/);
  assert.match(ui, /authenticatedFetch\(`\/api\/admin\/registrations/);
  assert.match(ui, /Registration Type/);
  assert.match(portal, /<AdminRegistrationList initialQuery=\{view\.query\}/);
  // No controls for things the application cannot do.
  assert.doesNotMatch(ui, /Add Registration|type="checkbox"/);
  const [detailRoute, panel] = await Promise.all([
    readFile(new URL("../app/api/admin/registrations/[id]/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/admin-registration-detail-panel.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(detailRoute, /requireAdminProfile\(request\)/);
  assert.match(detailRoute, /private, no-store/);
  // Decisions go through the existing review, which owns the rules and the audit trail.
  assert.match(panel, /authenticatedFetch\("\/api\/admin\/vendor-compliance"/);
  assert.doesNotMatch(panel, /accountLast4|ifsc/i);
});
