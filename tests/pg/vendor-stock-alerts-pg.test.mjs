import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/^\.\.?\//.test(specifier) && !/\.(ts|mjs|js|json)$/.test(specifier) && context.parentURL?.startsWith("file:")) {
      const candidate = path.resolve(path.dirname(fileURLToPath(context.parentURL)), `${specifier}.ts`);
      if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { createPgPool, createPgPoolDbClient } = await import("../../db/index.ts");
const { FIXTURE, runStockAlertsScenario } = await import("../helpers/stock-alerts-scenario.mjs");
const route = await import("../../app/api/vendor/stock-alerts/route.ts");

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_stock_alerts_test";
const SUPABASE_URL = "https://supabase.stock-alerts-test.invalid";

test("Screen 11 stock alerts on an isolated PostgreSQL database", {
  skip: process.env.PG_ALERTS_TEST !== "1" && "Set PG_ALERTS_TEST=1 for the explicit loopback PostgreSQL test",
}, async (t) => {
  assert.ok(["127.0.0.1", "localhost"].includes(new URL(BASE_URL).hostname), "loopback database only");
  const admin = new pg.Client({ connectionString: BASE_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${SCRATCH}`);
  const url = new URL(BASE_URL);
  url.pathname = `/${SCRATCH}`;
  const connectionString = url.toString();
  const setup = new pg.Client({ connectionString });
  await setup.connect();
  await setup.query(execFileSync(process.execPath, ["node_modules/drizzle-kit/bin.cjs", "export", "--config", "drizzle.config.ts"], { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 }));
  for (const file of readdirSync("db/pg").filter((name) => name.endsWith(".sql")).sort()) await setup.query(readFileSync(`db/pg/${file}`, "utf8"));
  // Fixture rows are history; triggers are off only on this loading connection.
  await setup.query("SET session_replication_role = replica");
  const insert = async (table, row) => {
    const columns = (await setup.query(`SELECT column_name AS name, data_type AS type, is_nullable, column_default, is_identity FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1`, [table])).rows;
    const full = Object.fromEntries(columns.filter((c) => c.is_nullable === "NO" && c.column_default === null && c.is_identity === "NO").map(({ name, type }) => [name,
      /int|numeric|double|real/.test(type) ? 0 : type === "boolean" ? false : /timestamp|date/.test(type) ? "2026-01-01" : /json/.test(type) ? "{}" : `x${table}${row.id}`]));
    Object.assign(full, row);
    const names = Object.keys(full).filter((name) => columns.some((c) => c.name === name));
    await setup.query(`INSERT INTO ${table} (${names.join(",")}) OVERRIDING SYSTEM VALUE VALUES (${names.map((_, i) => `$${i + 1}`).join(",")})`, names.map((n) => full[n]));
  };
  // The fixture only fills what the alerts read, so unrelated row checks are dropped; the preference and notification rules stay.
  const checks = (await setup.query(`SELECT conrelid::regclass::text AS t, conname AS c FROM pg_constraint
    WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conrelid::regclass::text NOT IN ('notifications', 'notification_preferences')`)).rows;
  for (const { t: table, c } of checks) await setup.query(`ALTER TABLE ${table} DROP CONSTRAINT "${c}"`);
  for (const [table, rows] of FIXTURE) {
    await setup.query(`DELETE FROM ${table}`);
    for (const row of rows) await insert(table, row);
  }
  await insert("account_profiles", { id: 3, auth_user_id: "auth-counter", role: "vendor", name: "Counter", email: "counter@urmed.test", phone: "9000000003", email_verified: true, phone_verified: true, status: "active" });
  await insert("vendor_staff", { id: 1, vendor_id: 10, profile_id: 3, staff_role: "counter_staff", permissions_json: "[]", status: "active" });
  await setup.end();

  const pool = createPgPool(connectionString, 10);
  pool.on("error", () => {});
  const db = createPgPoolDbClient(pool, { ownsPool: true });
  const realFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = realFetch;
    await db.close();
    await pool.end().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 500));
    await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
    await admin.end();
  });

  await runStockAlertsScenario(t, db, async (sql) => (await db.query(sql)).rows);

  delete globalThis.__URMED_D1__;
  process.env.URMED_USE_POSTGRES = "1";
  process.env.DATABASE_URL = connectionString;
  delete process.env.URMED_PG_DATABASE_URL;
  globalThis.__URMED_RUNTIME__ = { APP_STAGE: "testing", SUPABASE_URL, SUPABASE_ANON_KEY: "test-anon-key" };
  const users = { owner: ["auth-owner", "owner@urmed.test", "+919000000001"], counter: ["auth-counter", "counter@urmed.test", "+919000000003"] };
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith(`${SUPABASE_URL}/auth/v1/user`)) {
      const user = users[(new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "")];
      if (!user) return Response.json({ message: "invalid" }, { status: 401 });
      return Response.json({ id: user[0], email: user[1], phone: user[2], email_confirmed_at: "2026-09-01T00:00:00Z", phone_confirmed_at: "2026-09-01T00:00:00Z" });
    }
    return realFetch(input, init);
  };
  const request = (query, token, body) => new Request(`https://urmed.test/api/vendor/stock-alerts?${query}`, {
    method: body ? "POST" : "GET", headers: { ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const get = (query, token = "owner") => route.GET(request(query, token));
  const post = (body, token = "owner") => route.POST(request("", token, body));

  await t.test("API: lists, reminders and branches for the signed-in pharmacy", async () => {
    for (const view of ["near", "zero", "reminders"]) {
      const response = await get(`view=${view}`);
      assert.equal(response.status, 200, `${view} ${await response.clone().text()}`);
    }
    const body = await (await get("view=near&period=all")).json();
    assert.deepEqual(body.branches.map((b) => b.id).sort(), [1, 2]);
    assert.ok(body.canManage);
  });

  await t.test("API: sign-in, other pharmacy's branch and bad input are refused", async () => {
    assert.equal((await get("view=near", "")).status, 401);
    assert.equal((await get("view=near&branchId=3")).status, 404);
    assert.equal((await get("view=near&period=soon")).status, 400);
    assert.equal((await get("view=everything")).status, 400);
    assert.equal((await post({ action: "setting", setting: "somethingElse", enabled: true })).status, 400);
    assert.equal((await post({ action: "delete" })).status, 400);
  });

  await t.test("API: counter staff can look but cannot change settings or run checks", async () => {
    const body = await (await get("view=near", "counter")).json();
    assert.equal(body.canManage, false);
    assert.equal((await post({ action: "setting", setting: "nearExpiry", enabled: false }, "counter")).status, 403);
    assert.equal((await post({ action: "check" }, "counter")).status, 403);
  });

  await t.test("API: the owner saves a setting and runs a check; concurrent checks never duplicate", async () => {
    const saved = await (await post({ action: "setting", setting: "zeroStock", enabled: false })).json();
    assert.equal(saved.settings.zeroStock, false);
    assert.equal((await (await get("view=reminders")).json()).reminders.zeroStock.length, 0, "switched off, so no popup");
    await post({ action: "setting", setting: "zeroStock", enabled: true });
    const results = await Promise.all([post({ action: "check" }), post({ action: "check" }), post({ action: "check" })]);
    assert.ok(results.every((r) => r.status === 200));
    const duplicates = await db.query(`SELECT reference_type, reference_id FROM notifications WHERE lifecycle_status <> 'resolved'
      GROUP BY vendor_id, reference_type, reference_id HAVING COUNT(*) > 1`);
    assert.equal(duplicates.rows.length, 0);
  });
});
