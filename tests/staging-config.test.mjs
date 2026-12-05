import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import Ajv from "ajv";
import { makeStagingConfig, validateTemplate } from "../scripts/prepare-staging-config.mjs";

const [template, built] = await Promise.all([
  readFile("config/wrangler.staging.template.json", "utf8").then(JSON.parse),
  readFile("dist/server/wrangler.json", "utf8").then(JSON.parse),
]);
const wranglerSchema = JSON.parse(await readFile("node_modules/wrangler/config-schema.json", "utf8"));

const synthetic = {
  accountId: "11111111111111111111111111111111",
  d1Id: "22222222-2222-4222-8222-222222222222",
  d1Name: "urmed-staging-d1-test",
  r2Name: "urmed-staging-r2-test",
  hostname: "staging.staging-test.invalid",
  zone: "staging-test.invalid",
};

test("staging template preserves Vinext output and disables all four cron schedules", () => {
  validateTemplate(template, built);
  const config = makeStagingConfig(template, built, synthetic);
  assert.equal(config.main, built.main);
  assert.deepEqual(config.assets, built.assets);
  assert.equal(config.compatibility_date, built.compatibility_date);
  assert.equal(config.no_bundle, true);
  assert.deepEqual(config.triggers, { crons: [] });
  assert.equal(config.images.binding, "IMAGES");
  assert.equal(config.vars.URMED_USE_POSTGRES, "0");
  assert.equal(config.routes[0].custom_domain, true);
  const validator = new Ajv({ strict: false, allErrors: true });
  assert.equal(validator.validate(wranglerSchema, config), true,
    JSON.stringify(validator.errors?.map((error) => `${error.instancePath}: ${error.message}`)));
});

test("missing, placeholder and inconsistent staging identifiers fail closed", () => {
  assert.throws(() => makeStagingConfig(template, built, {}));
  assert.throws(() => makeStagingConfig(template, built, { ...synthetic, d1Id: built.d1_databases[0].database_id }));
  assert.throws(() => makeStagingConfig(template, built, { ...synthetic, hostname: "production.staging-test.invalid" }));
  assert.throws(() => makeStagingConfig(template, built, { ...synthetic, zone: "example.com" }));
  assert.throws(() => validateTemplate({ ...template, triggers: built.triggers }, built));
  assert.throws(() => validateTemplate({ ...template, vars: { ...template.vars, URMED_LOCAL_TEST_AUTH: "1" } }, built));
});
