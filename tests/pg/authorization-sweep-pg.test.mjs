import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_authorization_sweep_test";
const SUPABASE_URL = "https://supabase.sweep-test.invalid";

const files = (dir) => readdirSync(dir).flatMap((name) => {
  const full = `${dir}/${name}`;
  return statSync(full).isDirectory() ? files(full) : full.endsWith("/route.ts") ? [full] : [];
});
/** Which signed-in roles may use a route at all. Anything under these prefixes must refuse everyone else. */
const AREAS = [
  ["app/api/admin/", ["admin"]],
  ["app/api/vendor/", ["vendor"]],
  ["app/api/purchases/", ["vendor"]],
  ["app/api/inventory/ledger/", ["vendor"]],
  ["app/api/customer/", ["customer"]],
  ["app/api/refills/", ["customer"]],
  ["app/api/delivery/", ["delivery"]],
  ["app/api/payments/razorpay/order/", ["customer"]],
  ["app/api/payments/razorpay/verify/", ["customer"]],
];
/** Open to visitors by design: browsing the catalogue and reading public configuration. */
const PUBLIC = [/^app\/api\/catalog(-reference)?\//, /^app\/api\/runtime\//, /^app\/api\/inventory\/route\.ts$/];

test("every API refuses visitors and the wrong kinds of account, on PostgreSQL", {
  skip: process.env.PG_AUTH_SWEEP_TEST !== "1" && "Set PG_AUTH_SWEEP_TEST=1 for the explicit loopback PostgreSQL test",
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
  await setup.query(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status) VALUES
      (1, 'auth-admin', 'admin', 'Admin', 'admin@urmed.test', '9000000001', TRUE, TRUE, 'active'),
      (2, 'auth-vendor', 'vendor', 'Owner', 'vendor@urmed.test', '9000000002', TRUE, TRUE, 'active'),
      (3, 'auth-customer', 'customer', 'Customer', 'customer@urmed.test', '9000000003', TRUE, TRUE, 'active'),
      (4, 'auth-delivery', 'delivery', 'Rider', 'delivery@urmed.test', '9000000004', TRUE, TRUE, 'active'),
      (5, 'auth-blocked', 'admin', 'Former Admin', 'blocked@urmed.test', '9000000005', TRUE, TRUE, 'suspended');
    INSERT INTO vendors (id, profile_id, business_name, owner_name, registration_status, approval_status, compliance_status)
      VALUES (10, 2, 'Sample Medicals', 'Owner', 'submitted', 'approved', 'verified');
    INSERT INTO delivery_agents (profile_id, availability_status) VALUES (4, 'available');
  `);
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
  delete globalThis.__URMED_D1__;
  process.env.URMED_USE_POSTGRES = "1";
  process.env.DATABASE_URL = connectionString;
  delete process.env.URMED_PG_DATABASE_URL;
  globalThis.__URMED_RUNTIME__ = { APP_STAGE: "testing", SUPABASE_URL, SUPABASE_ANON_KEY: "test-anon-key", RAZORPAY_WEBHOOK_SECRET: "test-webhook-secret" };
  const roles = ["admin", "vendor", "customer", "delivery"];
  const users = Object.fromEntries([...roles, "blocked"].map((role, index) => [role, { id: `auth-${role}`, email: `${role}@urmed.test`, phone: `+91900000000${index + 1}`, email_confirmed_at: "2026-01-01T00:00:00Z", phone_confirmed_at: "2026-01-01T00:00:00Z", user_metadata: {} }]));
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith(`${SUPABASE_URL}/auth/v1/user`)) {
      const found = users[(new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "")];
      return found ? Response.json(found) : Response.json({ message: "invalid" }, { status: 401 });
    }
    return realFetch(input, init);
  };

  const modules = [];
  for (const file of files("app/api")) modules.push([file, await import(`../../${file}`)]);

  const call = async (file, handler, method, token) => {
    const target = file.replace(/^app/, "").replace(/\/route\.ts$/, "").replace(/\[id\]/g, "1");
    const request = new Request(`https://urmed.test${target}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
      ...(method === "GET" ? {} : { body: "{}" }),
    });
    try {
      return (await handler(request, { params: Promise.resolve({ id: "1" }) })).status;
    } catch (error) {
      return error instanceof Response ? error.status : `threw ${error.message}`;
    }
  };

  const problems = [];
  let checked = 0;
  await t.test("visitors without a session get nothing but the public catalogue", async () => {
    for (const [file, module] of modules) {
      if (PUBLIC.some((pattern) => pattern.test(file))) continue;
      for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
        if (!module[method]) continue;
        const status = await call(file, module[method], method, "");
        checked += 1;
        // The webhook is checked by signature and the test logins hide themselves, so they answer without 401.
        if (!(typeof status === "number" && [400, 401, 403, 404, 503].includes(status))) problems.push(`visitor ${method} ${file}: ${status}`);
      }
    }
    assert.deepEqual(problems, []);
  });

  await t.test("each area refuses every other role, and a suspended administrator", async () => {
    const wrong = [];
    for (const [file, module] of modules) {
      const area = AREAS.find(([prefix]) => file.startsWith(prefix));
      if (!area) continue;
      for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
        if (!module[method]) continue;
        for (const token of [...roles.filter((role) => !area[1].includes(role)), ...(area[1].includes("admin") ? ["blocked"] : [])]) {
          const status = await call(file, module[method], method, token);
          checked += 1;
          if (!(status === 401 || status === 403 || status === 404)) wrong.push(`${token} ${method} ${file}: ${status}`);
        }
      }
    }
    assert.deepEqual(wrong, []);
  });

  await t.test("the public stock feed shows offers only, and the pharmacy view of it needs a pharmacy", async () => {
    const inventory = modules.find(([name]) => name === "app/api/inventory/route.ts")[1];
    const open = await inventory.GET(new Request("https://urmed.test/api/inventory"));
    assert.equal(open.status, 200);
    assert.doesNotMatch(await open.text(), /purchasePricePaise|accountNumber|"phone"|"email"/);
    for (const token of ["", "customer", "delivery", "admin"]) {
      const mine = await inventory.GET(new Request("https://urmed.test/api/inventory?scope=mine", { headers: token ? { authorization: `Bearer ${token}` } : {} }));
      assert.ok([401, 403].includes(mine.status), `${token || "visitor"}: ${mine.status}`);
    }
  });

  await t.test("the right role is let in (the sweep is not just failing everything)", async () => {
    const get = (file, token) => call(file, modules.find(([name]) => name === file)[1].GET, "GET", token);
    assert.equal(await get("app/api/admin/dashboard/route.ts", "admin"), 200);
    assert.equal(await get("app/api/vendor/dashboard/route.ts", "vendor"), 200);
    assert.equal(await get("app/api/customer/orders/route.ts", "customer"), 200);
    assert.equal(await get("app/api/delivery/route.ts", "delivery"), 200);
    console.log(`# ${modules.length} route files, ${checked} refused calls checked`);
  });
});
