// Local-only: reads the already-imported, already-normalized catalog_manufacturers /
// catalog_medicines rows from the local Postgres dev DB and emits the D1 (SQLite)
// equivalent as batched drizzle/NNNN_*.sql migration files, guaranteeing Postgres/D1
// data parity without re-deriving normalization logic from the source spreadsheet.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

const variables = Object.fromEntries(readFileSync(".dev.vars", "utf8").split(/\r?\n/)
  .map((line) => line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/))
  .filter(Boolean)
  .map((match) => [match[1], match[2].replace(/^['"]|['"]$/g, "")]));
const connectionString = variables.URMED_PG_DATABASE_URL || variables.DATABASE_URL;
const target = new URL(connectionString);
if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(target.hostname)) {
  throw new Error("Refusing a non-loopback PostgreSQL target");
}

const outputDir = path.resolve("drizzle");
const existing = readdirSync(outputDir).filter((name) => /^\d{4}_.+\.sql$/.test(name)).sort();
const nextNumber = Math.max(...existing.map((name) => Number(name.slice(0, 4)))) + 1;
console.log(`Continuing migration numbering from ${String(nextNumber).padStart(4, "0")} (found ${existing.length} existing files)`);

function sql(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  return `'${String(value).replaceAll("'", "''")}'`;
}

const delimiter = "\n--> statement-breakpoint\n";
function insertSql(table, columns, rows, batchSize = 50) {
  const statements = [];
  for (let index = 0; index < rows.length; index += batchSize) {
    const values = rows.slice(index, index + batchSize).map((row) => `(${row.map(sql).join(",")})`).join(",\n");
    statements.push(`INSERT OR IGNORE INTO ${table} (${columns.join(",")}) VALUES\n${values};`);
  }
  return statements.join(delimiter) + delimiter;
}

const client = new pg.Client({ connectionString });
await client.connect();

let fileNumber = nextNumber;
function nextFile(suffix) {
  return path.join(outputDir, `${String(fileNumber++).padStart(4, "0")}_${suffix}.sql`);
}

try {
  // --- Schema file ---
  const schemaSql = `CREATE TABLE IF NOT EXISTS \`catalog_manufacturers\` (
  \`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  \`name\` text NOT NULL,
  \`normalized_name\` text NOT NULL,
  \`product_count\` integer DEFAULT 0 NOT NULL,
  \`main_category\` text DEFAULT '' NOT NULL,
  \`created_at\` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS \`catalog_manufacturers_normalized_name_uidx\` ON \`catalog_manufacturers\` (\`normalized_name\`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS \`catalog_medicines\` (
  \`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  \`source_product_id\` text NOT NULL,
  \`name\` text NOT NULL,
  \`normalized_name\` text NOT NULL,
  \`brand\` text DEFAULT '' NOT NULL,
  \`normalized_brand\` text DEFAULT '' NOT NULL,
  \`brand_family\` text DEFAULT '' NOT NULL,
  \`manufacturer_name\` text DEFAULT '' NOT NULL,
  \`composition\` text DEFAULT '' NOT NULL,
  \`category\` text DEFAULT '' NOT NULL,
  \`pack_type\` text DEFAULT '' NOT NULL,
  \`packaging\` text DEFAULT '' NOT NULL,
  \`schedule\` text DEFAULT '' NOT NULL,
  \`mrp_paise\` integer,
  \`gst_percent\` integer,
  \`hsn_code\` text DEFAULT '' NOT NULL,
  \`india_status\` text DEFAULT '' NOT NULL,
  \`status_detail\` text DEFAULT '' NOT NULL,
  \`created_at\` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS \`catalog_medicines_source_product_id_uidx\` ON \`catalog_medicines\` (\`source_product_id\`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS \`idx_catalog_medicines_normalized_name\` ON \`catalog_medicines\` (\`normalized_name\`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS \`idx_catalog_medicines_normalized_brand\` ON \`catalog_medicines\` (\`normalized_brand\`);
--> statement-breakpoint
`;
  const schemaFile = nextFile("medicine_catalog_reference_schema");
  writeFileSync(schemaFile, schemaSql);
  console.log(`wrote ${schemaFile}`);

  // --- Manufacturers seed ---
  const mfgResult = await client.query(
    "SELECT name, normalized_name, product_count, main_category FROM catalog_manufacturers ORDER BY id",
  );
  const mfgRows = mfgResult.rows.map((r) => [r.name, r.normalized_name, r.product_count, r.main_category]);
  const mfgFile = nextFile("medicine_catalog_manufacturers_seed");
  writeFileSync(mfgFile, insertSql("catalog_manufacturers", ["name", "normalized_name", "product_count", "main_category"], mfgRows));
  console.log(`wrote ${mfgFile} (${mfgRows.length} rows)`);

  // --- Medicines seed, chunked ---
  const medResult = await client.query(`
    SELECT source_product_id, name, normalized_name, brand, normalized_brand, brand_family,
           manufacturer_name, composition, category, pack_type, packaging, schedule,
           mrp_paise, gst_percent, hsn_code, india_status, status_detail
    FROM catalog_medicines ORDER BY id
  `);
  const medColumns = [
    "source_product_id", "name", "normalized_name", "brand", "normalized_brand", "brand_family",
    "manufacturer_name", "composition", "category", "pack_type", "packaging", "schedule",
    "mrp_paise", "gst_percent", "hsn_code", "india_status", "status_detail",
  ];
  const medRows = medResult.rows.map((r) => medColumns.map((c) => r[c]));
  const chunkSize = 5000;
  let written = 0;
  for (let i = 0; i < medRows.length; i += chunkSize) {
    const chunk = medRows.slice(i, i + chunkSize);
    const from = String(i + 1).padStart(6, "0");
    const to = String(Math.min(i + chunkSize, medRows.length)).padStart(6, "0");
    const file = nextFile(`medicine_catalog_medicines_seed_${from}_${to}`);
    writeFileSync(file, insertSql("catalog_medicines", medColumns, chunk));
    written += chunk.length;
    console.log(`wrote ${file} (${chunk.length} rows)`);
  }
  console.log(`Total: ${mfgRows.length} manufacturers, ${written} medicines`);
} finally {
  await client.end();
}
