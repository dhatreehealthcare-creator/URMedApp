import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { deleteCustomerAccount } from "../lib/account-deletion.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

// Every D1 migration (without the large medicine lists), behind the part of D1 the code uses.
let built;
/** Built once: applying the migrations takes a while. Each test uses its own account ids. */
function database() {
  return (built ??= build());
}
function build() {
  const db = new DatabaseSync(":memory:");
  const files = readdirSync(new URL("../drizzle/", import.meta.url))
    .filter((name) => /^\d{4}_.+\.sql$/.test(name) && !/medicine_(catalog_(medicines|manufacturers)|reference|detail)_.*seed/.test(name)).sort();
  for (const file of files) for (const statement of read(`../drizzle/${file}`).split("--> statement-breakpoint")) if (statement.trim()) db.exec(statement);
  const statement = (sql, values = []) => ({
    bind: (...next) => statement(sql, next),
    first: async () => db.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...values) }),
    run: async () => { const info = db.prepare(sql).run(...values); return { meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } }; },
  });
  return {
    raw: db,
    d1: {
      prepare: (sql) => statement(sql),
      batch: async (list) => { db.exec("BEGIN"); try { const out = []; for (const item of list) out.push(await item.run()); db.exec("COMMIT"); return out; } catch (error) { db.exec("ROLLBACK"); throw error; } },
    },
  };
}

function customer(raw, id) {
  raw.prepare(`INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status)
    VALUES (?, ?, 'customer', 'Asha Customer', ?, ?, 1, 1, 'active')`).run(id, `auth-${id}`, `asha${id}@example.test`, `90000${id}`);
  raw.prepare("INSERT INTO customer_addresses (profile_id, label, address) VALUES (?, 'Home', 'Plot 12')").run(id);
  raw.prepare("INSERT INTO pill_reminders (customer_profile_id, medicine_name, reminder_time, start_date) VALUES (?, 'Sampacet', '09:00', '2026-01-01')").run(id);
  return { id, role: "customer", authUserId: `auth-${id}` };
}
const count = (raw, sql, ...values) => raw.prepare(sql).get(...values).n;

test("deleting an account removes the personal details and saved data, and nothing else", async () => {
  const { raw, d1 } = database();
  const leaving = customer(raw, 9001);
  const staying = customer(raw, 9002);
  await deleteCustomerAccount(d1, leaving);

  const row = raw.prepare("SELECT * FROM account_profiles WHERE id = ?").get(leaving.id);
  assert.deepEqual([row.name, row.email, row.phone, row.status], ["Deleted account", "", "", "deleted"]);
  assert.match(row.auth_user_id, /^deleted:/);
  assert.equal(count(raw, "SELECT COUNT(*) AS n FROM customer_addresses WHERE profile_id = ?", leaving.id), 0);
  assert.equal(count(raw, "SELECT COUNT(*) AS n FROM pill_reminders WHERE customer_profile_id = ?", leaving.id), 0);
  assert.equal(count(raw, "SELECT COUNT(*) AS n FROM audit_events WHERE action = 'account.deleted' AND entity_id = ?", String(leaving.id)), 1);

  assert.equal(raw.prepare("SELECT name FROM account_profiles WHERE id = ?").get(staying.id).name, "Asha Customer");
  assert.equal(count(raw, "SELECT COUNT(*) AS n FROM customer_addresses WHERE profile_id = ?", staying.id), 1);
});

test("the same email and mobile number can be used again afterwards", async () => {
  const { raw, d1 } = database();
  await deleteCustomerAccount(d1, customer(raw, 9003));
  raw.prepare(`INSERT INTO account_profiles (auth_user_id, role, name, email, phone, status) VALUES ('auth-new', 'customer', 'Asha', 'asha9003@example.test', '900009003', 'active')`).run();
});

test("only customers can delete themselves here", async () => {
  const { d1 } = database();
  for (const role of ["vendor", "admin", "delivery"]) {
    await assert.rejects(deleteCustomerAccount(d1, { id: 1, role, authUserId: "x" }), { status: 403 });
  }
});

test("an order still in progress blocks deletion", async () => {
  const { d1 } = database();
  const busy = {
    ...d1,
    prepare: (sql) => (sql.includes("FROM orders") ? { bind: () => ({ first: async () => ({ n: 1 }) }) } : d1.prepare(sql)),
    batch: () => assert.fail("nothing may be changed"),
  };
  await assert.rejects(deleteCustomerAccount(busy, { id: 9001, role: "customer", authUserId: "auth-9001" }), { status: 409 });
});

test("the policy pages exist, are linked, and deletion needs an explicit confirmation", () => {
  for (const page of ["privacy", "terms", "refunds", "delete-account"]) assert.match(read(`../app/${page}/page.tsx`), /<LegalPage /);
  const home = read("../app/page.tsx");
  for (const link of ["/privacy", "/terms", "/refunds"]) assert.ok(home.includes(`href="${link}"`), link);
  assert.match(read("../app/requirements-portal.tsx"), /<DeleteMyAccount \/>/);
  assert.match(read("../app/api/customer/account/route.ts"), /body\.confirm !== "DELETE"/);
  // Records the law requires are never deleted.
  assert.doesNotMatch(read("../lib/account-deletion.ts"), /DELETE FROM (orders|prescriptions|tax_invoices|audit_events|stored_documents)/);
});

test("the sign-in is removed from the provider after the data is deleted", async () => {
  const { removeProviderLogin } = await import("../lib/supabase-admin.ts");
  const id = "0b6f6f0e-4b5a-4c8e-9d41-0f2f4a1b7c11";
  const original = globalThis.fetch;
  const calls = [];
  globalThis.__URMED_RUNTIME__ = { SUPABASE_URL: "https://example.supabase.co/", SUPABASE_SERVICE_ROLE_KEY: "service-key-for-test" };
  try {
    globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return new Response("{}", { status: 200 }); };
    assert.equal(await removeProviderLogin(id), "removed");
    assert.equal(calls[0].url, `https://example.supabase.co/auth/v1/admin/users/${id}`);
    assert.equal(calls[0].init.method, "DELETE");

    globalThis.fetch = async () => new Response("{}", { status: 404 });
    assert.equal(await removeProviderLogin(id), "removed", "a login that is already gone counts as removed");

    globalThis.fetch = async () => new Response("{}", { status: 500 });
    assert.equal(await removeProviderLogin(id), "failed");

    globalThis.fetch = async () => { throw new Error("network down"); };
    assert.equal(await removeProviderLogin(id), "failed");

    calls.length = 0;
    globalThis.fetch = async (url) => { calls.push(String(url)); return new Response("{}"); };
    assert.equal(await removeProviderLogin("../../admin/users"), "failed", "only a real id is put in the address");
    assert.equal(calls.length, 0);

    globalThis.__URMED_RUNTIME__ = { SUPABASE_URL: "https://example.supabase.co" };
    assert.equal(await removeProviderLogin(id), "not_configured");
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = original;
    delete globalThis.__URMED_RUNTIME__;
  }
});

test("the delete route removes the login only after the data is deleted and never leaks the key", () => {
  const route = read("../app/api/customer/account/route.ts");
  const helper = read("../lib/supabase-admin.ts");
  assert.ok(route.indexOf("deleteCustomerAccount(db") < route.indexOf("removeProviderLogin("), "the login goes last");
  assert.match(route, /account\.login_removal_pending/);
  assert.doesNotMatch(route, /SERVICE_ROLE/);
  assert.doesNotMatch(helper, /console\./);
  assert.match(helper, /\^\[0-9a-f\]\{8\}/);
});
