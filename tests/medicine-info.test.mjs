import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { findReferenceMedicineInfo, referenceNameKey } from "../lib/medicine-info.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

// The generated migrations, loaded into SQLite behind the small part of D1 the lookup uses.
function database() {
  const db = new DatabaseSync(":memory:");
  const files = ["0095_medicine_reference_info", ...["01", "02", "03", "04", "05"].map((n, i) => `00${96 + i}_medicine_reference_names_seed_${n}`.replace("00100", "0100"))];
  for (const file of files) for (const statement of read(`../drizzle/${file}.sql`).split("--> statement-breakpoint")) if (statement.trim()) db.exec(statement);
  return { prepare: (sql) => ({ bind: (...values) => ({ first: async () => db.prepare(sql).get(...values) ?? null }) }), count: (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n };
}

test("a pack size does not change which medicine a name means", () => {
  assert.equal(referenceNameKey("Dolo 650 Tablet (15'S)"), "dolo 650 tablet");
  assert.equal(referenceNameKey("Benadryl Syrup (100ml)"), "benadryl syrup");
  assert.equal(referenceNameKey("Dolo 650mg Tablet (15'S)"), "dolo 650 tablet");
  assert.equal(referenceNameKey("Thyronorm 50mcg Tablet"), "thyronorm 50mcg tablet");
  assert.equal(referenceNameKey("dolo 650 tablet"), "dolo 650 tablet");
});

test("the loaded data answers for an exact name only", async () => {
  const db = database();
  assert.equal(db.count("medicine_reference_names"), 44670);
  assert.equal(db.count("medicine_reference_profiles"), 2594);
  const info = await findReferenceMedicineInfo(db, ["Dolo 650 Tablet (15'S)"]);
  assert.ok(info.uses.includes("Treatment of Fever"));
  assert.ok(info.sideEffects.includes("Nausea"));
  assert.equal(await findReferenceMedicineInfo(db, ["Dolo", "Dolo 650 Extra Tablet"]), null);
});

test("a missing table never breaks the medicine page", async () => {
  const broken = { prepare: () => { throw new Error("no such table"); } };
  const original = console.error;
  console.error = () => {};
  try { assert.equal(await findReferenceMedicineInfo(broken, ["Dolo 650 Tablet"]), null); }
  finally { console.error = original; }
});

test("pharmacist text wins, and database text is labelled as unreviewed", () => {
  const page = read("../app/medicine-detail-client.tsx");
  assert.match(page, /clinical\.approvedUses \? <p>\{clinical\.approvedUses\}<\/p> : unreviewed\(/);
  assert.match(page, /clinical\.commonSideEffects \? <p>\{clinical\.commonSideEffects\}<\/p> : unreviewed\(/);
  assert.match(page, /not reviewed by a Medby pharmacist/);
});
