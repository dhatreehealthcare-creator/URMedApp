import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { TESTING_SWITCHES, activeTestingSwitches, testingSwitchOn } from "../lib/testing-switches.ts";
import { approveVendorForTesting } from "../lib/vendor-testing-approval.ts";
import { getVendorAccessStatus } from "../lib/identity-verification.ts";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const withEnv = async (env, fn) => { globalThis.__URMED_RUNTIME__ = env; try { return await fn(); } finally { delete globalThis.__URMED_RUNTIME__; } };

function build() {
  const db = new DatabaseSync(":memory:");
  const files = readdirSync(new URL("../drizzle/", import.meta.url))
    .filter((name) => /^\d{4}_.+\.sql$/.test(name) && !/medicine_(catalog_(medicines|manufacturers)|reference|detail)_.*seed/.test(name)).sort();
  for (const file of files) for (const statement of read(`../drizzle/${file}`).split("--> statement-breakpoint")) if (statement.trim()) db.exec(statement);
  const statement = (sql, values = []) => ({
    bind: (...next) => statement(sql, next),
    first: async () => db.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...values) }),
    run: async () => { const info = db.prepare(sql).run(...values); return { meta: { changes: Number(info.changes) } }; },
  });
  return { raw: db, d1: { prepare: (sql) => statement(sql), batch: async (list) => { const out = []; for (const item of list) out.push(await item.run()); return out; } } };
}

test("every testing switch works only on staging and only when set to 1", () => {
  for (const name of Object.keys(TESTING_SWITCHES)) {
    assert.equal(testingSwitchOn(name, { APP_STAGE: "staging", [name]: "1" }), true);
    assert.equal(testingSwitchOn(name, { APP_STAGE: "staging" }), false);
    assert.equal(testingSwitchOn(name, { APP_STAGE: "staging", [name]: "0" }), false);
    assert.equal(testingSwitchOn(name, { APP_STAGE: "production", [name]: "1" }), false, `${name} must be ignored in production`);
    assert.equal(testingSwitchOn(name, { [name]: "1" }), false, `${name} alone does nothing`);
  }
  assert.deepEqual(activeTestingSwitches({ APP_STAGE: "production", PHONE_OPTIONAL_FOR_TESTING: "1", ADMIN_APPROVAL_SHORTCUT_FOR_TESTING: "1" }), []);
});

test("the admin shortcut approves a pharmacy on staging only, records who did it, and leaves normal approval alone", async () => {
  const { raw, d1 } = build();
  raw.prepare("INSERT OR IGNORE INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status) VALUES (1, 'a-1', 'admin', 'Admin', 'a@example.test', '9000000001', 1, 1, 'active')").run();
  raw.prepare("INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status) VALUES (9101, 'v-1', 'vendor', 'Owner', 'v@example.test', '', 1, 0, 'active')").run();
  raw.prepare("INSERT INTO vendors (id, profile_id, business_name, owner_name, phone, email, address, registration_status, approval_status, compliance_status) VALUES (9101, 9101, 'Test Pharma 1', 'Tester', '', 'v@example.test', '', 'draft', 'draft', 'pending')").run();
  const status = () => raw.prepare("SELECT registration_status AS r, approval_status AS a, compliance_status AS c FROM vendors WHERE id = 9101").get();

  await withEnv({ APP_STAGE: "production", ADMIN_APPROVAL_SHORTCUT_FOR_TESTING: "1" }, async () => {
    await assert.rejects(() => approveVendorForTesting(d1, 9101, 1), /not switched on/);
  });
  await withEnv({ APP_STAGE: "staging" }, async () => {
    await assert.rejects(() => approveVendorForTesting(d1, 9101, 1), /not switched on/);
  });
  assert.deepEqual({ ...status() }, { r: "draft", a: "draft", c: "pending" }, "nothing changed while the switch was off");

  await withEnv({ APP_STAGE: "staging", ADMIN_APPROVAL_SHORTCUT_FOR_TESTING: "1" }, async () => {
    await assert.rejects(() => approveVendorForTesting(d1, 424242, 1), /does not exist/);
    await approveVendorForTesting(d1, 9101, 1, "ray-1");
    assert.deepEqual({ ...status() }, { r: "submitted", a: "approved", c: "verified" });
    assert.equal(getVendorAccessStatus({ status: "active", emailVerified: true, phoneVerified: false, vendorRegistrationStatus: "submitted", vendorApprovalStatus: "approved", vendorComplianceStatus: "verified" }), "phone_pending", "a missing phone still holds back unless the phone switch is also on");
  });
  await withEnv({ APP_STAGE: "staging", ADMIN_APPROVAL_SHORTCUT_FOR_TESTING: "1", PHONE_OPTIONAL_FOR_TESTING: "1" }, async () => {
    assert.equal(getVendorAccessStatus({ status: "active", emailVerified: true, phoneVerified: false, vendorRegistrationStatus: "submitted", vendorApprovalStatus: "approved", vendorComplianceStatus: "verified" }), "operational");
  });
  const event = raw.prepare("SELECT action FROM audit_events WHERE action = 'admin.vendor.approved_for_testing' AND entity_id = '9101'").get();
  assert.ok(event, "the shortcut leaves an audit entry");
});

test("the route and the screen only offer the shortcut where the switch is on", () => {
  const route = read("../app/api/admin/vendor-compliance/route.ts");
  assert.match(route, /requireAdminProfile\(request\)/);
  assert.ok(route.indexOf("requireAdminProfile(request)") < route.indexOf("approveVendorForTesting("));
  assert.match(read("../lib/vendor-testing-approval.ts"), /testingSwitchOn\("ADMIN_APPROVAL_SHORTCUT_FOR_TESTING"\)/);
  const screen = read("../app/vendor-compliance.tsx");
  assert.match(screen, /useTestingSwitches\(\)\.includes\("ADMIN_APPROVAL_SHORTCUT_FOR_TESTING"\)/);
  assert.match(screen, /\{shortcut && tab === "review"/);
  assert.match(read("../app/admin-portal-shell.tsx"), /Testing mode is on/);
});

test("every testing switch is documented, set only in the staging config, and can be checked before launch", () => {
  const doc = read("../docs/PRE-PRODUCTION-TESTING-SWITCHES.md");
  const staging = read("../scripts/prepare-free-staging-config.mjs");
  for (const name of Object.keys(TESTING_SWITCHES)) {
    assert.ok(doc.includes(name), `${name} is missing from docs/PRE-PRODUCTION-TESTING-SWITCHES.md`);
    assert.match(staging, new RegExp(`${name}: "1"`));
  }
  for (const file of readdirSync(new URL("../config/", import.meta.url))) assert.doesNotMatch(read(`../config/${file}`), /_FOR_TESTING/, `${file} must not carry a testing switch`);
  assert.match(doc, /Testing mode is on/);

  const dir = mkdtempSync(path.join(tmpdir(), "switches-"));
  const clean = path.join(dir, "clean.json");
  const dirty = path.join(dir, "dirty.json");
  writeFileSync(clean, JSON.stringify({ vars: { APP_STAGE: "production" } }));
  writeFileSync(dirty, JSON.stringify({ vars: { APP_STAGE: "production", PHONE_OPTIONAL_FOR_TESTING: "1" } }));
  assert.equal(spawnSync(process.execPath, ["scripts/check-no-testing-switches.mjs", clean], { encoding: "utf8" }).status, 0);
  const failed = spawnSync(process.execPath, ["scripts/check-no-testing-switches.mjs", dirty], { encoding: "utf8" });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /PHONE_OPTIONAL_FOR_TESTING/);
});
