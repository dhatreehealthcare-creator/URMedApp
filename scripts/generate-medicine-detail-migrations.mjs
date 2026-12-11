// One-time generator: turns the long-text columns of the main medicine list (dosage,
// safety, storage, FAQs ...) into D1 migrations. Each distinct set of texts is stored once.
// Run: node --experimental-strip-types scripts/generate-medicine-detail-migrations.mjs
import * as fs from "node:fs";
import * as XLSX from "xlsx/xlsx.mjs";
import { cleanDetails } from "../lib/medicine-detail-text.ts";
import { referenceNameKey } from "../lib/medicine-info.ts";

XLSX.set_fs(fs);
const rows = XLSX.utils.sheet_to_json(
  XLSX.readFile("Seed/Indian Medicine Database - Brands and India Availability.xlsx", { sheets: ["All Products"] }).Sheets["All Products"],
  { defval: "" },
);

// A name that appears twice with different text is left out rather than guessed.
const byName = new Map();
const conflicting = new Set();
for (const row of rows) {
  const key = referenceNameKey(row["Product Name"]);
  const details = cleanDetails(row, String(row["Product Name"]));
  if (!key || !Object.keys(details).length) continue;
  const value = JSON.stringify(details);
  if (byName.has(key) && byName.get(key) !== value) conflicting.add(key);
  else byName.set(key, value);
}
for (const key of conflicting) byName.delete(key);

const profileIds = new Map();
const names = [...byName.keys()].sort().map((key) => {
  const value = byName.get(key);
  if (!profileIds.has(value)) profileIds.set(value, profileIds.size + 1);
  return [key, profileIds.get(value)];
});
const profiles = [...profileIds].map(([value, id]) => [id, value]);

const quote = (value) => (typeof value === "number" ? String(value) : `'${value.replace(/'/g, "''")}'`);
const delimiter = "\n--> statement-breakpoint\n";
// D1 refuses a statement over 100 KB, so statements are cut by size.
function statements(table, fields, values, limit = 60_000) {
  const out = [];
  let batch = [];
  let size = 0;
  const flush = () => {
    if (batch.length) out.push(`INSERT OR IGNORE INTO ${table} (${fields}) VALUES\n${batch.join(",\n")};`);
    batch = [];
    size = 0;
  };
  for (const row of values) {
    const text = `(${row.map(quote).join(",")})`;
    const bytes = Buffer.byteLength(text) + 2;
    if (size + bytes > limit || batch.length >= 200) flush();
    batch.push(text);
    size += bytes;
  }
  flush();
  return out;
}

let number = Math.max(...fs.readdirSync("drizzle").filter((name) => /^\d{4}_.+\.sql$/.test(name)).map((name) => Number(name.slice(0, 4)))) + 1;
function write(suffix, list) {
  const file = `drizzle/${String(number++).padStart(4, "0")}_${suffix}.sql`;
  fs.writeFileSync(file, list.join(delimiter) + delimiter, { flag: "wx" });
  console.log(`wrote ${file}`);
}
function writeInFiles(suffix, list, bytesPerFile) {
  let part = [];
  let size = 0;
  let count = 0;
  const flush = () => {
    if (part.length) write(`${suffix}_${String(++count).padStart(2, "0")}`, part);
    part = [];
    size = 0;
  };
  for (const statement of list) {
    part.push(statement);
    size += Buffer.byteLength(statement);
    if (size >= bytesPerFile) flush();
  }
  flush();
}

write("medicine_detail_info", [
  "-- Long-text medicine details from a third-party list, not reviewed by a pharmacist.\nCREATE TABLE IF NOT EXISTS `medicine_detail_profiles` (`id` integer PRIMARY KEY NOT NULL, `details_json` text NOT NULL);",
  "CREATE TABLE IF NOT EXISTS `medicine_detail_names` (`name_key` text PRIMARY KEY NOT NULL, `profile_id` integer NOT NULL) WITHOUT ROWID;",
]);
writeInFiles("medicine_detail_profiles_seed", statements("medicine_detail_profiles", "id,details_json", profiles), 2_800_000);
writeInFiles("medicine_detail_names_seed", statements("medicine_detail_names", "name_key,profile_id", names), 330_000);
console.log(`${names.length} medicine names, ${profiles.length} distinct sets, ${conflicting.size} conflicting names left out`);
