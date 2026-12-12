// Render a D1-default manifest from the verified Vinext build.
// The optional Medby staging domain gets a separate output file.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const builtPath = path.join(root, "dist/server/wrangler.json");
const outputPath = path.join(root, process.env.URMED_STAGING_CUSTOM_DOMAIN
  ? "dist/server/wrangler.free-staging.dhatree.medby.domain.json"
  : "dist/server/wrangler.free-staging.dhatree.medby.json");
const PLACEHOLDER_ID = "00000000-0000-4000-8000-000000000000";
const DHATREE_STAGING_ACCOUNT_ID = "7125383accf0a72f7447e8da728bf176";

export function makeFreeStagingConfig(built, values) {
  assert.equal(built.main, "index.js");
  assert.equal(built.assets?.directory, "../client");
  assert.ok(built.compatibility_flags?.includes("nodejs_compat"));
  assert.equal(built.d1_databases?.[0]?.binding, "DB");
  assert.equal(built.d1_databases[0].database_id, PLACEHOLDER_ID);
  assert.equal(values.accountId, DHATREE_STAGING_ACCOUNT_ID, "Unexpected Cloudflare staging account");
  assert.match(values.d1Id, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i);
  assert.notEqual(values.d1Id, PLACEHOLDER_ID);
  assert.equal(values.d1Name, "urmed-staging-db");
  assert.ok(
    ["urmed-staging-documents", "medby-staging-documents"].includes(values.storageBucket),
    "Unexpected staging Storage bucket",
  );
  const supabaseUrl = new URL(values.supabaseUrl);
  assert.equal(supabaseUrl.protocol, "https:");
  assert.match(supabaseUrl.hostname, /^[a-z0-9-]+\.supabase\.co$/);
  assert.equal(supabaseUrl.pathname, "/");
  if (values.customDomain !== undefined) {
    assert.equal(values.customDomain, "staging.medby.in", "Unexpected staging custom domain");
  }
  const config = {
    name: "urmed-staging-d1",
    account_id: values.accountId,
    main: built.main,
    compatibility_date: built.compatibility_date,
    compatibility_flags: built.compatibility_flags,
    no_bundle: built.no_bundle,
    rules: built.rules,
    workers_dev: true,
    preview_urls: false,
    ...(values.customDomain ? { routes: [{ pattern: values.customDomain, custom_domain: true }] } : {}),
    assets: built.assets,
    vars: {
      APP_STAGE: "staging",
      URMED_USE_POSTGRES: "0",
      URMED_DOCUMENT_STORAGE: "supabase",
      SUPABASE_URL: supabaseUrl.origin,
      SUPABASE_STORAGE_BUCKET: values.storageBucket,
      // Testing only: pharmacies may register without a verified phone until text-message codes are set up.
      // Delete this line to make the phone mandatory again. See lib/phone-policy.ts.
      PHONE_OPTIONAL_FOR_TESTING: "1",
      ADMIN_APPROVAL_SHORTCUT_FOR_TESTING: "1",
    },
    d1_databases: [{
      binding: "DB",
      database_name: values.d1Name,
      database_id: values.d1Id,
      migrations_dir: "../free-staging-drizzle",
    }],
    triggers: { crons: [] },
  };
  validateFreeStagingConfig(config);
  return config;
}

export function validateFreeStagingConfig(config) {
  assert.equal(config.name, "urmed-staging-d1");
  assert.equal(config.workers_dev, true);
  assert.equal(config.preview_urls, false);
  if ("routes" in config) {
    assert.deepEqual(config.routes, [{ pattern: "staging.medby.in", custom_domain: true }]);
  }
  assert.ok(!("r2_buckets" in config) && !("images" in config));
  assert.ok(!("hyperdrive" in config) && !("vpc_services" in config));
  assert.deepEqual(config.triggers, { crons: [] });
  assert.equal(config.vars?.URMED_USE_POSTGRES, "0");
  assert.equal(config.vars?.URMED_DOCUMENT_STORAGE, "supabase");
  assert.ok(["urmed-staging-documents", "medby-staging-documents"].includes(config.vars?.SUPABASE_STORAGE_BUCKET));
  assert.equal(config.d1_databases?.[0]?.binding, "DB");
  assert.equal(config.d1_databases[0].database_name, "urmed-staging-db");
  assert.equal(config.d1_databases[0].migrations_dir, "../free-staging-drizzle");
  const serialized = JSON.stringify(config);
  for (const forbidden of [PLACEHOLDER_ID, "site-creator-d1", "site-creator-r2", "DATABASE_URL", "URMED_PG_DATABASE_URL", "INTEGRATION_TEST_AUTH_SECRET", "URMED_LOCAL_TEST_AUTH", "RAZORPAY_KEY_SECRET", "RESEND_API_KEY", "DATA_ENCRYPTION_KEY", "SUPABASE_STORAGE_SECRET_KEY", "SUPABASE_ANON_KEY"]) {
    assert.ok(!serialized.includes(forbidden), `Staging manifest contains forbidden value: ${forbidden}`);
  }
}

async function main() {
  const built = JSON.parse(await readFile(builtPath, "utf8"));
  const config = makeFreeStagingConfig(built, {
    accountId: process.env.URMED_STAGING_ACCOUNT_ID,
    d1Id: process.env.URMED_STAGING_D1_DATABASE_ID,
    d1Name: process.env.URMED_STAGING_D1_DATABASE_NAME,
    supabaseUrl: process.env.URMED_STAGING_SUPABASE_URL,
    storageBucket: process.env.URMED_STAGING_SUPABASE_STORAGE_BUCKET,
    customDomain: process.env.URMED_STAGING_CUSTOM_DOMAIN || undefined,
  });
  const serialized = `${JSON.stringify(config, null, 2)}\n`;
  try {
    await writeFile(outputPath, serialized, { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST" || await readFile(outputPath, "utf8") !== serialized) throw error;
  }
  console.log("Verified free staging manifest; zero crons and no R2, Images or PostgreSQL binding");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
