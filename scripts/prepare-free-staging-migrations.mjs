// Build a synthetic, schema-complete D1 migration set for public free staging.
// The normal migrations include legacy customer/catalog rows and fixed-password
// test accounts, so they must never be run unchanged on a public Worker.
import assert from "node:assert/strict";
import { readFile, readdir, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceDir = path.join(root, "drizzle");
const outputDir = path.join(root, "dist/free-staging-drizzle");
const seed = `INSERT INTO categories (id,name,status) VALUES (1,'Synthetic Testing','active');
--> statement-breakpoint
INSERT INTO manufacturers (name,normalized_name) VALUES ('Synthetic Labs','synthetic labs');
--> statement-breakpoint
INSERT INTO products (legacy_id,category_id,display_category_id,name,normalized_name,composition,manufacturer,prescription_required,gst_percent,hsn_code,packaging,source) VALUES
(1,1,1,'Synthetic Test Tablet 100mg','synthetic test tablet 100mg','Test compound','Synthetic Labs',0,5,'30049099','Strip of 10','synthetic_staging'),
(2,1,1,'Synthetic Test Capsule 250mg','synthetic test capsule 250mg','Test compound','Synthetic Labs',1,12,'30049099','Strip of 10','synthetic_staging'),
(3,1,1,'Synthetic Test Syrup 5ml','synthetic test syrup 5ml','Test compound','Synthetic Labs',0,0,'30049099','Bottle of 50ml','synthetic_staging');
`;
const removedByMigration = {
  "0028": { account_profiles: 2, test_accounts: 2, vendors: 1, pharmacy_inventory: 1 },
  "0029": { account_profiles: 2, test_accounts: 2, delivery_agents: 1 },
};

function removePublicTestAccounts(name, sql) {
  const expected = removedByMigration[name.slice(0, 4)];
  if (!expected) return sql;
  const found = Object.fromEntries(Object.keys(expected).map((key) => [key, 0]));
  const kept = [];
  for (const part of sql.split("--> statement-breakpoint")) {
    const match = part.trim().match(/^INSERT INTO `(account_profiles|test_accounts|vendors|pharmacy_inventory|delivery_agents)`/);
    if (match) {
      assert.ok(match[1] in expected, `Unexpected seeded table in ${name}`);
      found[match[1]] += 1;
    } else if (part.trim()) {
      kept.push(part.trim());
    }
  }
  assert.deepEqual(found, expected, `Unexpected test-account seed in ${name}`);
  return `${kept.join("\n--> statement-breakpoint\n")}\n`;
}

export async function prepareFreeStagingMigrations({ write = false } = {}) {
  const names = (await readdir(sourceDir)).filter((name) => /^\d{4}_.+\.sql$/.test(name)).sort();
  assert.equal(names.length, 101, "Unexpected D1 source migration count");
  assert.deepEqual(names.map((name) => Number(name.slice(0, 4))), Array.from({ length: 101 }, (_, i) => i));
  const selected = names.filter((name) => name.startsWith("0000_") || Number(name.slice(0, 4)) >= 23);
  const files = new Map([["0001_synthetic_staging_catalog.sql", seed]]);
  for (const name of selected) {
    const source = await readFile(path.join(sourceDir, name), "utf8");
    files.set(name, removePublicTestAccounts(name, source));
  }
  assert.equal(files.size, 80);
  const serialized = [...files.values()].join("\n");
  for (const forbidden of ["test:customer", "test:vendor", "test:admin", "test:delivery", "@urmed.test", "legacy_backup',", "82653beae118d41e23e29c582a86f50675468ed1b588c284704a7a3491e32184"]) {
    assert.ok(!serialized.includes(forbidden), `Public staging migration contains disallowed seed: ${forbidden}`);
  }
  if (write) {
    await mkdir(outputDir, { recursive: true });
    const actual = (await readdir(outputDir)).sort();
    const expected = [...files.keys()].sort();
    assert.ok(actual.length === 0 || JSON.stringify(actual) === JSON.stringify(expected), "Unexpected existing staging migration files");
    for (const [name, content] of files) {
      const target = path.join(outputDir, name);
      try {
        await writeFile(target, content, { flag: "wx" });
      } catch (error) {
        if (error.code !== "EEXIST" || await readFile(target, "utf8") !== content) throw error;
      }
    }
  }
  return { files: [...files.keys()].sort(), statements: serialized };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  prepareFreeStagingMigrations({ write: process.argv.includes("--write") })
    .then(({ files }) => console.log(`Verified ${files.length} synthetic free-staging migrations`))
    .catch((error) => { console.error(error.message); process.exitCode = 1; });
}
