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
const { FIXTURE, runSalesScenario } = await import("../helpers/sales-report-scenario.mjs");
const route = await import("../../app/api/vendor/reports/sales/route.ts");

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_sales_report_test";
const SUPABASE_URL = "https://supabase.sales-report-test.invalid";

test("Screen 10 sales reports on an isolated PostgreSQL database", {
  skip: process.env.PG_SALES_TEST !== "1" && "Set PG_SALES_TEST=1 for the explicit loopback PostgreSQL test",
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
  // The rows describe finished history, so transaction triggers are off while loading them.
  await setup.query("SET session_replication_role = replica");

  const insert = async (table, row) => {
    const required = (await setup.query(`SELECT column_name AS name, data_type AS type FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1 AND is_nullable = 'NO' AND column_default IS NULL AND is_identity = 'NO'`, [table])).rows;
    const full = Object.fromEntries(required.map(({ name, type }) => [name,
      /int|numeric|double|real/.test(type) ? 0 : type === "boolean" ? false : /timestamp|date/.test(type) ? "2026-01-01" : /json/.test(type) ? "{}" : `x${table}${row.id}`]));
    Object.assign(full, row);
    const names = Object.keys(full);
    await setup.query(`INSERT INTO ${table} (${names.join(",")}) OVERRIDING SYSTEM VALUE VALUES (${names.map((_, i) => `$${i + 1}`).join(",")})`, names.map((n) => full[n]));
  };
  // Constraints describe live writes; this history only needs the columns the report reads.
  const checks = (await setup.query("SELECT conrelid::regclass::text AS t, conname AS c FROM pg_constraint WHERE contype = 'c' AND connamespace = 'public'::regnamespace")).rows;
  for (const { t: table, c } of checks) await setup.query(`ALTER TABLE ${table} DROP CONSTRAINT "${c}"`);
  for (const [table, rows] of FIXTURE) {
    await setup.query(`DELETE FROM ${table}`);
    for (const row of rows) await insert(table, row);
  }
  for (const [id, auth, name, email, phone] of [[1, "auth-owner", "Owner", "owner@urmed.test", "9000000004"], [2, "auth-other", "Other Owner", "other@urmed.test", "9000000007"]]) {
    await insert("account_profiles", { id, auth_user_id: auth, role: "vendor", name, email, phone, email_verified: true, phone_verified: true, status: "active" });
  }
  await insert("vendors", { id: 10, profile_id: 1, business_name: "Test Pharmacy", phone: "9000000004", email: "owner@urmed.test", registration_status: "submitted", approval_status: "approved", compliance_status: "verified" });
  await insert("vendors", { id: 11, profile_id: 2, business_name: "Other Pharmacy", phone: "9000000007", email: "other@urmed.test", registration_status: "submitted", approval_status: "approved", compliance_status: "verified" });
  for (const [id, vendor, code, name, isDefault] of [[1, 10, "MAIN", "Main Branch", true], [2, 10, "B2", "Second Branch", false], [3, 11, "MAIN", "Other Main", true]]) {
    await insert("vendor_branches", { id, vendor_id: vendor, branch_code: code, name, is_default: isDefault, status: "active" });
  }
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

  await runSalesScenario(t, db);

  delete globalThis.__URMED_D1__;
  process.env.URMED_USE_POSTGRES = "1";
  process.env.DATABASE_URL = connectionString;
  delete process.env.URMED_PG_DATABASE_URL;
  globalThis.__URMED_RUNTIME__ = { APP_STAGE: "testing", SUPABASE_URL, SUPABASE_ANON_KEY: "test-anon-key" };
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith(`${SUPABASE_URL}/auth/v1/user`)) {
      if (new Headers(init?.headers).get("authorization") !== "Bearer good") return Response.json({ message: "invalid" }, { status: 401 });
      return Response.json({ id: "auth-owner", email: "owner@urmed.test", phone: "+919000000004", email_confirmed_at: "2026-09-01T00:00:00Z", phone_confirmed_at: "2026-09-01T00:00:00Z" });
    }
    return realFetch(input, init);
  };
  const get = (query, token = "good") => route.GET(new Request(`https://urmed.test/api/vendor/reports/sales?${query}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }));
  const range = "from=2026-12-04&to=2026-12-10";

  await t.test("the API returns this pharmacy's figures and branches", async () => {
    const response = await get(`view=overview&${range}`);
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.totals.totalPaise, 6500);
    assert.deepEqual(body.branches.map((b) => b.id).sort(), [1, 2]);
    assert.equal((await (await get(`view=offline&${range}&branchId=2`)).json()).summary.totalPaise, 3000);
    assert.equal((await (await get(`view=online&${range}`)).json()).summary.count, 4);
  });

  await t.test("no sign-in, another pharmacy's branch and bad input are refused", async () => {
    assert.equal((await get(`view=overview&${range}`, "")).status, 401);
    assert.equal((await get(`view=overview&${range}&branchId=3`)).status, 404);
    assert.equal((await get(`view=overview&${range}&branchId=3&format=csv`)).status, 404);
    assert.equal((await get("view=overview&from=2026-12-10&to=2026-12-01")).status, 400);
    assert.equal((await get(`view=offline&${range}&format=xml`)).status, 400);
    assert.equal((await get(`view=secrets&${range}`)).status, 400);
  });

  await t.test("exports download with the right type, name and an audit record", async () => {
    const csv = await get(`view=offline&${range}&format=csv`);
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get("content-disposition"), /medby-offline-sales-2026-12-04-to-2026-12-10\.csv/);
    const text = await csv.text();
    assert.ok(text.includes("POS-1") && text.includes("All branches") && !text.includes("POS-OTHER"));
    const pdf = await get(`view=overview&${range}&format=pdf`);
    assert.equal(pdf.headers.get("content-type"), "application/pdf");
    assert.equal(Buffer.from((await pdf.arrayBuffer()).slice(0, 5)).toString(), "%PDF-");
    assert.equal((await db.queryOne("SELECT COUNT(*)::int AS c FROM audit_events WHERE action = 'sales_report.exported'")).c, 2);
  });
});
