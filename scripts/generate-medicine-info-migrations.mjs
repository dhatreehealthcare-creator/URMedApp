// One-time generator: turns the "all medicine" spreadsheet into D1 migrations holding
// uses and side effects for the medicines in the main medicine list. Many medicines
// share the same text, so each distinct set is stored once.
// Run: node --experimental-strip-types scripts/generate-medicine-info-migrations.mjs
import { readdirSync, writeFileSync } from "node:fs";
import XLSX from "xlsx";
import { referenceNameKey } from "../lib/medicine-info.ts";

const INFO_FILE = "Seed/all_medicine databased.xlsx";
const CATALOG_FILE = "Seed/Indian Medicine Database - Brands and India Availability.xlsx";

const sheet = (file, name) => {
  const book = XLSX.readFile(file, { sheets: name ? [name] : undefined });
  return XLSX.utils.sheet_to_json(book.Sheets[name ?? book.SheetNames[0]], { defval: "" });
};
const columns = (row, prefix) => [...new Set(Object.keys(row)
  .filter((column) => new RegExp(`^${prefix}\\d+$`).test(column))
  .map((column) => String(row[column]).replace(/\s+/g, " ").trim())
  .filter(Boolean))];

// A name that appears twice with different information is left out rather than guessed.
const byName = new Map();
const conflicting = new Set();
for (const row of sheet(INFO_FILE)) {
  const key = referenceNameKey(row.name);
  const uses = columns(row, "use");
  const sideEffects = columns(row, "sideEffect");
  if (!key || (!uses.length && !sideEffects.length)) continue;
  const value = JSON.stringify([uses, sideEffects]);
  if (byName.has(key) && byName.get(key) !== value) conflicting.add(key);
  else byName.set(key, value);
}
for (const key of conflicting) byName.delete(key);

const wanted = [...new Set(sheet(CATALOG_FILE, "All Products").map((row) => referenceNameKey(row["Product Name"])))]
  .filter((key) => byName.has(key)).sort();
const profileIds = new Map();
const names = wanted.map((key) => {
  const value = byName.get(key);
  if (!profileIds.has(value)) profileIds.set(value, profileIds.size + 1);
  return [key, profileIds.get(value)];
});
const profiles = [...profileIds].map(([value, id]) => {
  const [uses, sideEffects] = JSON.parse(value);
  return [id, JSON.stringify(uses), JSON.stringify(sideEffects)];
});

const quote = (value) => (typeof value === "number" ? String(value) : `'${value.replace(/'/g, "''")}'`);
const delimiter = "\n--> statement-breakpoint\n";
const inserts = (table, fields, rows, batch) => {
  const statements = [];
  for (let at = 0; at < rows.length; at += batch) {
    statements.push(`INSERT OR IGNORE INTO ${table} (${fields}) VALUES\n${rows.slice(at, at + batch).map((row) => `(${row.map(quote).join(",")})`).join(",\n")};`);
  }
  return statements.join(delimiter) + delimiter;
};

let number = Math.max(...readdirSync("drizzle").filter((name) => /^\d{4}_.+\.sql$/.test(name)).map((name) => Number(name.slice(0, 4)))) + 1;
const write = (suffix, content) => {
  const file = `drizzle/${String(number++).padStart(4, "0")}_${suffix}.sql`;
  writeFileSync(file, content, { flag: "wx" });
  console.log(`wrote ${file}`);
};

write("medicine_reference_info", [
  "-- Uses and side effects from a third-party list, not reviewed by a pharmacist.",
  "CREATE TABLE IF NOT EXISTS `medicine_reference_profiles` (`id` integer PRIMARY KEY NOT NULL, `uses_json` text NOT NULL, `side_effects_json` text NOT NULL);",
].join("\n") + delimiter
  + "CREATE TABLE IF NOT EXISTS `medicine_reference_names` (`name_key` text PRIMARY KEY NOT NULL, `profile_id` integer NOT NULL) WITHOUT ROWID;" + delimiter
  + inserts("medicine_reference_profiles", "id,uses_json,side_effects_json", profiles, 40));
const perFile = 10000;
for (let at = 0; at < names.length; at += perFile) {
  write(`medicine_reference_names_seed_${String(at / perFile + 1).padStart(2, "0")}`, inserts("medicine_reference_names", "name_key,profile_id", names.slice(at, at + perFile), 200));
}
console.log(`${names.length} medicine names, ${profiles.length} distinct sets, ${conflicting.size} conflicting names left out`);
