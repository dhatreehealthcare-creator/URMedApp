import assert from "node:assert/strict";
import { test } from "node:test";

import { makeFreeStagingConfig } from "../scripts/prepare-free-staging-config.mjs";
import { prepareFreeStagingMigrations } from "../scripts/prepare-free-staging-migrations.mjs";

const built = {
  main: "index.js",
  assets: { directory: "../client" },
  compatibility_date: "2026-05-15",
  compatibility_flags: ["nodejs_compat"],
  no_bundle: true,
  rules: [{ type: "ESModule", globs: ["**/*.js"] }],
  d1_databases: [{ binding: "DB", database_id: "00000000-0000-4000-8000-000000000000" }],
};
const values = {
  accountId: "7125383accf0a72f7447e8da728bf176",
  d1Id: "67b824eb-70f0-425d-b7af-212d1210f5e3",
  d1Name: "urmed-staging-db",
  supabaseUrl: "https://synthetic-test.supabase.co",
  storageBucket: "medby-staging-documents",
};

test("free staging manifest has only isolated D1 and private Supabase storage selection", () => {
  const config = makeFreeStagingConfig(built, values);
  assert.equal(config.name, "urmed-staging-d1");
  assert.equal(config.workers_dev, true);
  assert.equal(config.preview_urls, false);
  assert.deepEqual(config.triggers.crons, []);
  assert.equal(config.d1_databases[0].binding, "DB");
  assert.equal(config.vars.URMED_DOCUMENT_STORAGE, "supabase");
  assert.equal(config.vars.SUPABASE_STORAGE_BUCKET, "medby-staging-documents");
  assert.equal(config.vars.URMED_USE_POSTGRES, "0");
  assert.ok(!("r2_buckets" in config));
  assert.ok(!("images" in config));
  assert.ok(!("routes" in config));
  assert.ok(!("SUPABASE_STORAGE_SECRET_KEY" in config.vars));
  assert.throws(() => makeFreeStagingConfig(built, { ...values, accountId: "270ba639e964abf1550d77d053b42ac3" }));
  assert.throws(() => makeFreeStagingConfig(built, { ...values, storageBucket: "production-documents" }));
});

test("free staging custom domain targets only staging.medby.in and retains workers.dev", () => {
  const config = makeFreeStagingConfig(built, { ...values, customDomain: "staging.medby.in" });
  assert.deepEqual(config.routes, [{ pattern: "staging.medby.in", custom_domain: true }]);
  assert.equal(config.workers_dev, true);
  assert.equal(config.preview_urls, false);
  assert.deepEqual(config.triggers.crons, []);
  assert.throws(() => makeFreeStagingConfig(built, { ...values, customDomain: "medby.in" }));
});

test("free staging migration set omits legacy imports and fixed-password test identities", async () => {
  const { files, statements } = await prepareFreeStagingMigrations();
  assert.equal(files.length, 95);
  assert.ok(files.includes("0001_synthetic_staging_catalog.sql"));
  assert.ok(files.includes("0059_medby_phase2_phase3_staging.sql"));
  assert.ok(files.includes("0060_medby_group1_catalogue_matching.sql"));
  assert.ok(files.includes("0061_medby_group2_inventory_stock.sql"));
  assert.ok(files.includes("0062_medby_group3_vendor_portal.sql"));
  assert.ok(files.includes("0063_medby_group4_customer_checkout_idempotency.sql"));
  assert.ok(files.includes("0064_medby_group5_prescription_management.sql"));
  assert.match(statements, /Synthetic Test Tablet 100mg/);
  assert.doesNotMatch(statements, /test:customer|test:admin|@urmed\.test|legacy_backup'\s*,/);
});
