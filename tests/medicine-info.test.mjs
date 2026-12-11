import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { cleanDetails } from "../lib/medicine-detail-text.ts";
import { findReferenceMedicineInfo, referenceNameKey } from "../lib/medicine-info.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

// The generated migrations, loaded into SQLite behind the small part of D1 the lookup uses.
function database() {
  const db = new DatabaseSync(":memory:");
  const files = readdirSync(new URL("../drizzle/", import.meta.url)).filter((name) => /^\d{4}_medicine_(reference|detail)_.+\.sql$/.test(name)).sort();
  for (const file of files) for (const statement of read(`../drizzle/${file}`).split("--> statement-breakpoint")) {
    if (!statement.trim()) continue;
    assert.ok(Buffer.byteLength(statement) < 100_000, `${file} has a statement too large for D1`);
    db.exec(statement);
  }
  return { prepare: (sql) => ({ bind: (...values) => ({ first: async () => db.prepare(sql).get(...values) ?? null }) }), count: (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n };
}

test("a pack size does not change which medicine a name means", () => {
  assert.equal(referenceNameKey("Dolo 650 Tablet (15'S)"), "dolo 650 tablet");
  assert.equal(referenceNameKey("Benadryl Syrup (100ml)"), "benadryl syrup");
  assert.equal(referenceNameKey("Dolo 650mg Tablet (15'S)"), "dolo 650 tablet");
  assert.equal(referenceNameKey("Thyronorm 50mcg Tablet"), "thyronorm 50mcg tablet");
});

test("the loaded data answers for an exact name only", async () => {
  const db = database();
  assert.equal(db.count("medicine_reference_names"), 44670);
  assert.equal(db.count("medicine_reference_profiles"), 2594);
  assert.equal(db.count("medicine_detail_names"), 51061);
  assert.equal(db.count("medicine_detail_profiles"), 6367);
  const info = await findReferenceMedicineInfo(db, ["Dolo 650mg Tablet (15'S)"]);
  assert.ok(info.uses.includes("Treatment of Fever"));
  assert.ok(info.sideEffects.includes("Nausea"));
  assert.match(info.details.dosage, /Maximum dose: 4 g \/ day/);
  assert.match(info.details.storage, /Store at 15-30 degree C/);
  assert.equal(info.details.overdose, undefined);
  assert.equal(await findReferenceMedicineInfo(db, ["Dolo", "Dolo 650 Extra Tablet"]), null);
});

test("the product's own name is not repeated through the text", () => {
  const details = cleanDetails({ "How to Use": "1 AL AX 5mg/75mg Capsule (10'S) may be taken with food.", "Product and Alcohol Interaction": "Avoid alcohol with 1 AL AX 5mg/75mg Capsule (10'S)", "Typical Dosage": "N/A" }, "1 AL AX 5mg / 75mg Capsule (10'S)");
  assert.deepEqual(details, { howToUse: "This medicine may be taken with food.", alcohol: "Avoid alcohol with this medicine" });
});

test("a note that says both unsafe and safe is dropped", () => {
  const row = { "Pregnancy Related Information": "Contraindicated\nX Tablet is generally considered safe to use during pregnancy." };
  assert.deepEqual(cleanDetails(row, "X Tablet"), {});
  assert.deepEqual(cleanDetails({ "Pregnancy Related Information": "Contraindicated" }, "X Tablet"), { pregnancy: "Contraindicated" });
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
  for (const field of ["approvedUses", "directionsForUse", "commonSideEffects"]) {
    assert.match(page, new RegExp(`clinical\\.${field} \\? <p>\\{clinical\\.${field}\\}</p> : unreviewed \\?\\? pending`));
  }
  assert.match(page, /not reviewed by a Medby pharmacist/);
});

test("overdose is one clear line, and the long parts open on tap", () => {
  const page = read("../app/medicine-detail-client.tsx");
  assert.match(page, /Taken too much\?<\/b> Get medical help immediately, even if you feel well\. <a href="tel:112">/);
  assert.doesNotMatch(page, /\["overdose",/);
  assert.match(page, /\["dosage", "Show usual dosage", "closed"\]/);
  // Warnings must be readable without tapping.
  for (const key of ["doNotUse", "precautions", "pregnancy", "alcohol", "sideEffects"]) assert.doesNotMatch(page, new RegExp(`\\["${key}", "[^"]+", "closed"\\]`));
});
