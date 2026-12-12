import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const script = read("../scripts/staging-demo-accounts.mjs");

test("the demo account script does nothing without the service key", () => {
  const env = { ...process.env };
  delete env.SUPABASE_SERVICE_ROLE_KEY;
  const result = spawnSync(process.execPath, ["scripts/staging-demo-accounts.mjs"], { env, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /SUPABASE_SERVICE_ROLE_KEY/);
});

test("it only runs against staging, never prints a password, and its output file is ignored by git", () => {
  assert.match(script, /runtime\.stage !== "staging"/);
  assert.match(script, /email_confirm: true/);
  assert.doesNotMatch(script, /console\.(log|error)\([^)]*\bpassword\b[^)]*\$\{/, "no password in any printed line");
  assert.match(read("../.gitignore"), /^\.demo-accounts\.local\.json$/m);
});
