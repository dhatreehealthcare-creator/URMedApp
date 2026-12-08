// Local-only: one-time import of the "Indian Medicine Database" spreadsheet into the
// ungoverned catalog_medicines / catalog_manufacturers reference tables (see
// db/pg/0012_medicine_catalog_reference.sql). Idempotent — safe to re-run; existing
// rows are skipped via ON CONFLICT DO NOTHING keyed on source_product_id / normalized_name.
import { readFileSync } from "node:fs";
import pg from "pg";
import XLSX from "xlsx";

const SOURCE_FILE = "Seed/Indian Medicine Database - Brands and India Availability.xlsx";

const variables = Object.fromEntries(readFileSync(".dev.vars", "utf8").split(/\r?\n/)
  .map((line) => line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/))
  .filter(Boolean)
  .map((match) => [match[1], match[2].replace(/^['"]|['"]$/g, "")]));
const connectionString = variables.URMED_PG_DATABASE_URL || variables.DATABASE_URL;
const target = new URL(connectionString);
if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(target.hostname)) {
  throw new Error("Refusing a non-loopback PostgreSQL target");
}

// Mirrors lib/product-master.ts's cleanText/normalizeName (kept local since this is a
// one-off Node script run outside the app's TS build).
function cleanText(value, maximum) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, maximum);
}
function normalizeName(value) {
  return cleanText(value, 260).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}
function toPaise(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}
function toIntOrNull(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : null;
}

console.log(`Reading ${SOURCE_FILE} ...`);
const workbook = XLSX.readFile(SOURCE_FILE, { cellDates: false });

const client = new pg.Client({ connectionString });
await client.connect();

async function insertBatch(table, columns, rows, conflictColumn) {
  if (rows.length === 0) return 0;
  const colList = columns.join(", ");
  const valuesSql = [];
  const params = [];
  rows.forEach((row, rowIndex) => {
    const placeholders = columns.map((_, colIndex) => `$${rowIndex * columns.length + colIndex + 1}`);
    valuesSql.push(`(${placeholders.join(", ")})`);
    params.push(...row);
  });
  const sql = `INSERT INTO ${table} (${colList}) VALUES ${valuesSql.join(", ")} ON CONFLICT (${conflictColumn}) DO NOTHING`;
  const result = await client.query(sql, params);
  return result.rowCount ?? 0;
}

try {
  // --- Manufacturers sheet -> catalog_manufacturers ---
  console.log("Importing Manufacturers sheet...");
  const manuSheet = workbook.Sheets["Manufacturers"];
  const manuRows = XLSX.utils.sheet_to_json(manuSheet, { defval: null });
  const manuCols = ["name", "normalized_name", "product_count", "main_category"];
  let manuInserted = 0;
  const MANU_BATCH = 500;
  for (let i = 0; i < manuRows.length; i += MANU_BATCH) {
    const batch = manuRows.slice(i, i + MANU_BATCH)
      .map((r) => {
        const name = cleanText(r["Manufacturer"], 260);
        if (!name) return null;
        return [name, normalizeName(name), toIntOrNull(r["No. of Products"]) ?? 0, cleanText(r["Main Category"], 120)];
      })
      .filter(Boolean);
    manuInserted += await insertBatch("catalog_manufacturers", manuCols, batch, "normalized_name");
  }
  console.log(`  catalog_manufacturers: ${manuInserted} rows inserted (of ${manuRows.length} source rows)`);

  // --- All Products sheet -> catalog_medicines ---
  console.log("Importing All Products sheet...");
  const prodSheet = workbook.Sheets["All Products"];
  const prodRows = XLSX.utils.sheet_to_json(prodSheet, { defval: null });
  const prodCols = [
    "source_product_id", "name", "normalized_name", "brand", "normalized_brand",
    "brand_family", "manufacturer_name", "composition", "category", "pack_type",
    "packaging", "schedule", "mrp_paise", "gst_percent", "hsn_code", "india_status", "status_detail",
  ];
  let prodInserted = 0;
  let prodSkippedNoId = 0;
  const seenIds = new Set();
  const PROD_BATCH = 1000;
  for (let i = 0; i < prodRows.length; i += PROD_BATCH) {
    const chunk = prodRows.slice(i, i + PROD_BATCH);
    const batch = [];
    for (const r of chunk) {
      const sourceProductId = cleanText(r["Product ID"], 64);
      const name = cleanText(r["Product Name"], 400);
      if (!sourceProductId || !name || seenIds.has(sourceProductId)) {
        if (!sourceProductId || !name) prodSkippedNoId += 1;
        continue;
      }
      seenIds.add(sourceProductId);
      const brand = cleanText(r["Brand"], 260);
      batch.push([
        sourceProductId,
        name,
        normalizeName(name),
        brand,
        normalizeName(brand),
        cleanText(r["Brand Family"], 260),
        cleanText(r["Manufacturer"], 260),
        cleanText(r["Composition"], 1000),
        cleanText(r["Category"], 120),
        cleanText(r["Packing Type"], 60),
        cleanText(r["Packaging"], 200),
        cleanText(r["Schedule"], 20),
        toPaise(r["MRP (₹)"]),
        toIntOrNull(r["igst"]),
        cleanText(r["HSN"], 20),
        cleanText(r["India Status"], 120),
        cleanText(r["Status Detail"], 500),
      ]);
    }
    prodInserted += await insertBatch("catalog_medicines", prodCols, batch, "source_product_id");
    if ((i / PROD_BATCH) % 20 === 0) {
      console.log(`  ... processed ${Math.min(i + PROD_BATCH, prodRows.length)} / ${prodRows.length} source rows`);
    }
  }
  console.log(`  catalog_medicines: ${prodInserted} rows inserted (of ${prodRows.length} source rows, ${prodSkippedNoId} skipped for missing id/name)`);

  const counts = await client.query("SELECT (SELECT count(*) FROM catalog_medicines) AS medicines, (SELECT count(*) FROM catalog_manufacturers) AS manufacturers");
  console.log("Final counts:", counts.rows[0]);
} finally {
  await client.end();
}
