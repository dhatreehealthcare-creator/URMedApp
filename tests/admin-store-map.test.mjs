import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { AdminStoreMapFilterError, loadAdminStoreMap } from "../lib/admin-store-map.ts";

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
    CREATE TABLE vendors (id INTEGER PRIMARY KEY,business_name TEXT,owner_name TEXT,registration_status TEXT,
      approval_status TEXT,compliance_status TEXT,suspended_at TEXT,home_delivery INTEGER,latitude TEXT,longitude TEXT,
      profile_id INTEGER,phone TEXT DEFAULT '',email TEXT DEFAULT '',address TEXT DEFAULT '');
    CREATE TABLE vendor_licences (vendor_id INTEGER,verification_status TEXT,suspended_at TEXT,valid_from TEXT,valid_until TEXT);
    CREATE TABLE pharmacists (vendor_id INTEGER,verification_status TEXT,active INTEGER,valid_from TEXT,valid_until TEXT);
    CREATE TABLE vendor_public_locations (vendor_id INTEGER,label TEXT,address TEXT,latitude TEXT,longitude TEXT,
      publication_status TEXT,pickup_enabled INTEGER,service_enabled INTEGER);
    INSERT INTO vendors VALUES
      (1,'Published Pharmacy','Owner A','submitted','approved','verified',NULL,1,'17.4300','78.4000',101,'9000000001','a@urmed.test','1 MG Road, Hyderabad 500001'),
      (2,'Private Pharmacy','Owner B','submitted','pending','pending',NULL,0,'12.9700','77.5900',102,'9000000002','b@urmed.test','2 Brigade Road, Bengaluru'),
      (3,'Suspended Pharmacy','Owner C','submitted','approved','verified','2026-08-01',1,'','',NULL,'9000000003','c@urmed.test','Anna Nagar, Hyderabad');
    INSERT INTO vendor_licences VALUES (1,'verified',NULL,'2000-01-01','2099-01-01'),(3,'verified',NULL,'2000-01-01','2099-01-01');
    INSERT INTO pharmacists VALUES (1,'verified',1,NULL,NULL),(3,'verified',1,NULL,NULL);
    INSERT INTO vendor_public_locations VALUES
      (1,'Published pickup','Public market road','17.4400','78.4100','published',1,1),
      (2,'Draft pickup','Private draft address','12.9800','77.6000','draft',0,0);
  `);
  t.after(() => sqlite.close());
  return new D1(sqlite);
}

test("admin store map filters public/private location state and effective vendor status", async (t) => {
  const db = fixture(t);
  const all = await loadAdminStoreMap(db, new URL("https://urmed.test/api/admin/stores/map"));
  assert.deepEqual(all.counts, { total: 3, published: 1, privateLocated: 2, approved: 1, suspended: 1 });
  const publishedStore = all.stores.find((store) => store.vendorId === 1);
  assert.equal(publishedStore.publicLocation.address, "Public market road");
  assert.deepEqual(publishedStore.privatePoint, { latitude: 17.43, longitude: 78.4 });
  const published = await loadAdminStoreMap(db, new URL("https://urmed.test/api/admin/stores/map?location=published&status=approved&homeDelivery=yes"));
  assert.equal(published.stores.length, 1);
  assert.equal(published.stores[0].businessName, "Published Pharmacy");
  const missing = await loadAdminStoreMap(db, new URL("https://urmed.test/api/admin/stores/map?location=private_missing"));
  assert.equal(missing.stores[0].effectiveStatus, "suspended");
});

const load = (db, query = "") => loadAdminStoreMap(db, new URL(`https://urmed.test/api/admin/stores/map${query}`));
const named = (result) => result.stores.map((store) => store.businessName);

test("active means the rule customers are served by; the rest say why not", async (t) => {
  const all = await load(fixture(t));
  assert.deepEqual(all.summary, { total: 3, active: 1, inactive: 2, cities: 2 });
  assert.deepEqual(all.cities, ["Bengaluru", "Hyderabad"]);
  assert.deepEqual(all.stores.map((store) => [store.businessName, store.active, store.inactiveReason, store.city]), [
    ["Private Pharmacy", false, "Awaiting review", "Bengaluru"],
    ["Published Pharmacy", true, "", "Hyderabad"],
    ["Suspended Pharmacy", false, "Suspended", "Hyderabad"],
  ]);
});

test("an expired licence makes an approved store inactive", async (t) => {
  const db = fixture(t);
  db.sqlite.exec("UPDATE vendor_licences SET valid_until='2001-01-01' WHERE vendor_id=1");
  const all = await load(db);
  assert.equal(all.summary.active, 0);
  assert.equal(all.stores.find((store) => store.vendorId === 1).inactiveReason, "Licence or pharmacist not current");
});

test("search, status and city filters combine, and cards do not change", async (t) => {
  const db = fixture(t);
  assert.deepEqual(named(await load(db, "?q=brigade")), ["Private Pharmacy"]);
  assert.deepEqual(named(await load(db, "?q=9000000003")), ["Suspended Pharmacy"]);
  assert.deepEqual(named(await load(db, "?city=hyderabad")), ["Published Pharmacy", "Suspended Pharmacy"]);
  const combined = await load(db, "?city=Hyderabad&state=inactive&q=pharmacy");
  assert.deepEqual(named(combined), ["Suspended Pharmacy"]);
  assert.deepEqual(combined.summary, { total: 3, active: 1, inactive: 2, cities: 2 });
});

test("list pages and map markers describe the same matches", async (t) => {
  const db = fixture(t);
  for (let id = 4; id <= 9; id += 1) db.sqlite.exec(`INSERT INTO vendors VALUES (${id},'Store ${id}','O','draft','testing','pending',NULL,0,'17.${id}','78.${id}',NULL,'','','Hyderabad')`);
  const first = await load(db, "?pageSize=5&city=Hyderabad");
  const second = await load(db, "?pageSize=5&page=2&city=Hyderabad");
  assert.deepEqual(first.pagination, { page: 1, pageSize: 5, total: 8, totalPages: 2 });
  assert.equal(second.stores.length, 3);
  assert.equal(first.points.length, 7);
  assert.deepEqual(second.points, first.points, "markers do not depend on the page");
  assert.equal(first.withoutLocation, 1, "the suspended store has no coordinates");
});

test("blank and 0,0 coordinates are not locations", async (t) => {
  const db = fixture(t);
  db.sqlite.exec("UPDATE vendors SET latitude='0.0000',longitude='0.0000' WHERE id=2");
  const all = await load(db);
  for (const id of [2, 3]) assert.equal(all.stores.find((store) => store.vendorId === id).privatePoint, null);
  assert.deepEqual(all.points.map((point) => point.vendorId), [1]);
  assert.equal(all.points[0].published, true);
  assert.equal(all.points[0].latitude, 17.44, "the published point is shown in preference");
});

test("admin store map rejects unsupported filters and sends the tile provider no store data", async (t) => {
  const db = fixture(t);
  await assert.rejects(loadAdminStoreMap(db, new URL("https://urmed.test/api/admin/stores/map?status=operational")),
    (error) => error instanceof AdminStoreMapFilterError);
  const { readFile } = await import("node:fs/promises");
  const [route, ui] = await Promise.all([
    readFile(new URL("../app/api/admin/stores/map/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/admin-registered-stores.tsx", import.meta.url), "utf8"),
  ]);
  const map = await readFile(new URL("../app/admin-store-map.tsx", import.meta.url), "utf8");
  assert.match(route, /requireAdminProfile\(request\)/);
  assert.match(route, /private, no-store/);
  assert.match(ui, /authenticatedFetch\(`\/api\/admin\/stores\/map/);
  // Street tiles were approved by the owner. The request carries only zoom and tile numbers, with attribution.
  assert.match(map, /https:\/\/tile\.openstreetmap\.org\/\{z\}\/\{x\}\/\{y\}\.png/);
  assert.equal(map.match(/openstreetmap\.org\/[^"']*\$\{/g), null, "no store values in any map provider address");
  assert.match(map, /OpenStreetMap<\/a> contributors/);
  assert.doesNotMatch(ui + map, /google\.com\/maps|api\.mapbox\.com/i);
  assert.doesNotMatch(ui, /Add Store/);
});
