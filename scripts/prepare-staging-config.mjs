// Generates a Wrangler staging config next to Vinext's built config; never contacts Cloudflare.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const templatePath = path.join(root, "config/wrangler.staging.template.json");
const builtPath = path.join(root, "dist/server/wrangler.json");
const outputPath = path.join(root, "dist/server/wrangler.staging.json");
const PLACEHOLDER_D1_ID = "00000000-0000-4000-8000-000000000000";

function requireValue(value, name) {
  if (!value || /[<>]/.test(value)) throw new Error(`${name} must be supplied after staging provisioning`);
  return value;
}

export function validateTemplate(template, built) {
  assert.equal(template.name, "urmed-staging");
  assert.equal(template.workers_dev, false);
  assert.deepEqual(template.routes, [{ pattern: "staging.<approved-domain>", custom_domain: true }]);
  assert.deepEqual(template.vars, { APP_STAGE: "staging", URMED_USE_POSTGRES: "0" });
  assert.deepEqual(template.triggers, { crons: [] });
  assert.equal(template.images?.binding, "IMAGES");
  assert.equal(template.observability?.enabled, true);
  assert.equal(template.d1_databases?.length, 1);
  assert.equal(template.d1_databases[0].binding, "DB");
  assert.equal(template.d1_databases[0].migrations_dir, "../.openai/drizzle");
  assert.equal(template.r2_buckets?.length, 1);
  assert.equal(template.r2_buckets[0].binding, "BUCKET");
  assert.equal(built.d1_databases?.[0]?.binding, "DB");
  assert.equal(built.r2_buckets?.[0]?.binding, "BUCKET");
  assert.equal(built.main, "index.js");
  assert.equal(built.assets?.directory, "../client");
  assert.equal(built.d1_databases[0].migrations_dir, "../.openai/drizzle");
  assert.ok(built.compatibility_flags?.includes("nodejs_compat"));
  assert.equal(built.no_bundle, true);
  assert.match(built.compatibility_date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(built.d1_databases[0].database_id, PLACEHOLDER_D1_ID);
  const serialized = JSON.stringify(template);
  for (const forbidden of ["DATABASE_URL", "URMED_PG_DATABASE_URL", "INTEGRATION_TEST_AUTH_SECRET", "URMED_LOCAL_TEST_AUTH", "RAZORPAY_KEY_SECRET", "RESEND_API_KEY", "DATA_ENCRYPTION_KEY", "site-creator-d1", "site-creator-r2"]) {
    assert.ok(!serialized.includes(forbidden), `Template contains disallowed configuration: ${forbidden}`);
  }
}

export function makeStagingConfig(template, built, values) {
  validateTemplate(template, built);
  const accountId = requireValue(values.accountId, "URMED_STAGING_ACCOUNT_ID");
  const d1Id = requireValue(values.d1Id, "URMED_STAGING_D1_DATABASE_ID");
  const d1Name = requireValue(values.d1Name, "URMED_STAGING_D1_DATABASE_NAME");
  const r2Name = requireValue(values.r2Name, "URMED_STAGING_R2_BUCKET_NAME");
  const hostname = requireValue(values.hostname, "URMED_STAGING_HOSTNAME").toLowerCase();
  const zone = requireValue(values.zone, "URMED_STAGING_APPROVED_ZONE").toLowerCase();
  if (!/^[a-f0-9]{32}$/i.test(accountId)) throw new Error("Staging account ID must be a Cloudflare account identifier");
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(d1Id) || d1Id === PLACEHOLDER_D1_ID) {
    throw new Error("Staging D1 ID must be a provisioned non-placeholder UUID");
  }
  if (!/^urmed-staging-[a-z0-9-]+$/.test(d1Name) || !/^urmed-staging-[a-z0-9-]+$/.test(r2Name)) {
    throw new Error("Staging D1 and R2 names must start with urmed-staging-");
  }
  if (!/^[a-z0-9.-]+$/.test(zone) || zone.includes("example") || zone.includes("approved")
      || hostname !== `staging.${zone}`) throw new Error("Staging hostname must match the approved zone exactly");
  const config = {
    name: template.name,
    account_id: accountId,
    main: built.main,
    compatibility_date: built.compatibility_date,
    compatibility_flags: built.compatibility_flags,
    no_bundle: built.no_bundle,
    workers_dev: false,
    routes: [{ pattern: hostname, custom_domain: true }],
    assets: built.assets,
    vars: template.vars,
    d1_databases: [{ ...template.d1_databases[0], database_name: d1Name, database_id: d1Id }],
    r2_buckets: [{ binding: "BUCKET", bucket_name: r2Name }],
    images: template.images,
    observability: template.observability,
    triggers: { crons: [] },
  };
  validatePrepared(config, values);
  return config;
}

export function validatePrepared(config, values) {
  assert.equal(config.name, "urmed-staging");
  assert.equal(config.account_id, values.accountId);
  assert.equal(config.routes?.[0]?.pattern, values.hostname.toLowerCase());
  assert.equal(config.routes?.[0]?.custom_domain, true);
  assert.equal(config.workers_dev, false);
  assert.deepEqual(config.vars, { APP_STAGE: "staging", URMED_USE_POSTGRES: "0" });
  assert.deepEqual(config.triggers, { crons: [] });
  assert.equal(config.d1_databases?.[0]?.binding, "DB");
  assert.equal(config.d1_databases[0].database_id, values.d1Id);
  assert.equal(config.r2_buckets?.[0]?.binding, "BUCKET");
  assert.equal(config.r2_buckets[0].bucket_name, values.r2Name);
  assert.equal(config.images?.binding, "IMAGES");
  assert.equal(config.assets?.directory, "../client");
  assert.equal(config.main, "index.js");
  assert.ok(!("hyperdrive" in config) && !("vpc_services" in config));
  const serialized = JSON.stringify(config);
  for (const forbidden of ["INTEGRATION_TEST_AUTH_SECRET", "URMED_LOCAL_TEST_AUTH", "DATABASE_URL", "URMED_PG_DATABASE_URL", "site-creator-d1", "site-creator-r2", PLACEHOLDER_D1_ID]) {
    assert.ok(!serialized.includes(forbidden), `Prepared config contains forbidden value: ${forbidden}`);
  }
}

async function main() {
  const mode = process.argv[2] ?? "--check-template";
  if (!["--check-template", "--render", "--validate-prepared"].includes(mode) || process.argv.length > 3) {
    throw new Error("Usage: node scripts/prepare-staging-config.mjs [--check-template|--render|--validate-prepared]");
  }
  const [template, built] = await Promise.all([templatePath, builtPath].map(async (name) => JSON.parse(await readFile(name, "utf8"))));
  validateTemplate(template, built);
  if (mode === "--check-template") {
    console.log("Staging template matches built Worker; resource identifiers remain unconfigured");
    return;
  }
  const values = {
    accountId: process.env.URMED_STAGING_ACCOUNT_ID,
    d1Id: process.env.URMED_STAGING_D1_DATABASE_ID,
    d1Name: process.env.URMED_STAGING_D1_DATABASE_NAME,
    r2Name: process.env.URMED_STAGING_R2_BUCKET_NAME,
    hostname: process.env.URMED_STAGING_HOSTNAME,
    zone: process.env.URMED_STAGING_APPROVED_ZONE,
  };
  const expected = makeStagingConfig(template, built, values);
  if (mode === "--render") {
    await writeFile(outputPath, `${JSON.stringify(expected, null, 2)}\n`, { flag: "wx" });
    console.log("Prepared dist/server/wrangler.staging.json from approved staging identifiers");
    return;
  }
  const actual = JSON.parse(await readFile(outputPath, "utf8"));
  assert.deepEqual(actual, expected);
  console.log("Prepared staging config matches the approved identifiers and current build");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
