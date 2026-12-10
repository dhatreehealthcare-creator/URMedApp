import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { parseManufacturerProposal } from "../lib/manufacturer-governance.ts";
import { buildManufacturerWhere, manufacturerFrom, parseManufacturerListQuery } from "../lib/vendor-manufacturers-list.ts";

const parse = (qs) => parseManufacturerListQuery(new URLSearchParams(qs));

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE manufacturers (id INTEGER PRIMARY KEY, name TEXT, normalized_name TEXT);
    CREATE TABLE manufacturer_canonical_state (manufacturer_id INTEGER PRIMARY KEY, status TEXT);
    CREATE TABLE manufacturer_aliases (manufacturer_id INTEGER, normalized_alias TEXT);
    INSERT INTO manufacturers VALUES (1, 'Cipla', 'cipla'), (2, 'Sun Pharma', 'sun pharma'), (3, 'Old Name', 'old name');
    INSERT INTO manufacturer_canonical_state VALUES (1, 'active'), (2, 'active'), (3, 'merged');
    INSERT INTO manufacturer_aliases VALUES (2, 'sunpharma labs');
  `);
  return db;
}
const names = (db, qs) => {
  const { where, params } = buildManufacturerWhere(false, parse(qs));
  return db.prepare(`SELECT m.name ${manufacturerFrom} WHERE ${where} ORDER BY m.name`).all(...params).map((r) => r.name);
};

test("only active manufacturers are listed (SQLite)", () => {
  assert.deepEqual(names(database(), ""), ["Cipla", "Sun Pharma"]);
});

test("search is partial, case-insensitive and includes aliases", () => {
  const db = database();
  assert.deepEqual(names(db, "q=CIP"), ["Cipla"]);
  assert.deepEqual(names(db, "q=labs"), ["Sun Pharma"]);
  assert.deepEqual(names(db, "q=old"), []);
  assert.deepEqual(names(db, "q=%25"), []);
});

test("paging values are bounded", () => {
  const q = parse("page=-4&pageSize=1000");
  assert.deepEqual([q.page, q.pageSize], [1, 50]);
});

test("the server accepts the add and rename bodies the screen sends, and rejects blank names", () => {
  assert.equal(parseManufacturerProposal({ requestType: "new", proposedName: "Acme Labs" }).proposedName, "Acme Labs");
  assert.equal(parseManufacturerProposal({ requestType: "rename", manufacturerId: 1, proposedName: "Cipla Ltd" }).manufacturerId, 1);
  assert.throws(() => parseManufacturerProposal({ requestType: "new", proposedName: "   " }));
});
