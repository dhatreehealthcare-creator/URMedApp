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
const listRoute = await import("../../app/api/admin/registrations/route.ts");
const detailRoute = await import("../../app/api/admin/registrations/[id]/route.ts");
const reviewRoute = await import("../../app/api/admin/vendor-compliance/route.ts");

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_admin_registrations_test";
const SUPABASE_URL = "https://supabase.admin-registrations-test.invalid";

test("admin registrations: views, filters, pages, details and approval, on PostgreSQL", {
  skip: process.env.PG_ADMIN_REGISTRATIONS_TEST !== "1" && "Set PG_ADMIN_REGISTRATIONS_TEST=1 for the explicit loopback PostgreSQL test",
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
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status, created_at) VALUES
      (1, 'auth-admin', 'admin', 'Admin', 'admin@urmed.test', '9000000000', TRUE, TRUE, 'active', '2026-08-01T10:00:00+05:30'),
      (2, 'auth-approved', 'vendor', 'Asha Owner', 'asha@alpha.test', '9100000001', TRUE, TRUE, 'active', '2026-08-02T10:00:00+05:30'),
      (3, 'auth-waiting', 'vendor', 'Bala Owner', 'bala@beta.test', '9100000002', TRUE, TRUE, 'active', '2026-08-03T10:00:00+05:30'),
      (4, 'auth-rejected', 'vendor', 'Chitra Owner', 'chitra@gamma.test', '9100000003', TRUE, TRUE, 'active', '2026-08-04T10:00:00+05:30'),
      (5, 'auth-draft', 'vendor', 'Dev Owner', 'dev@delta.test', '9100000004', TRUE, FALSE, 'active', '2026-08-05T00:30:00+05:30'),
      (6, 'auth-customer', 'customer', 'Esha Customer', 'esha@mail.test', '9200000001', TRUE, TRUE, 'active', '2026-08-06T10:00:00+05:30'),
      (7, 'auth-unverified', 'customer', 'Farid Customer', 'farid@mail.test', '9200000002', TRUE, FALSE, 'active', '2026-08-07T23:50:00+05:30');
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status, created_at)
      SELECT 100 + n, 'auth-bulk-' || n, 'customer', 'Bulk Customer ' || n, 'bulk' || n || '@mail.test', '93' || lpad(n::text, 8, '0'), TRUE, TRUE, 'active',
        TIMESTAMPTZ '2026-07-01T10:00:00+05:30' + (n || ' minutes')::interval FROM generate_series(1, 30) AS n;
    INSERT INTO vendors (id, profile_id, business_name, owner_name, address, registration_status, approval_status, compliance_status) VALUES
      (10, 2, 'Alpha Pharmacy', 'Asha Owner', '1 MG Road, Hyderabad 500001', 'submitted', 'approved', 'verified'),
      (11, 3, 'Beta Medicals', 'Bala Owner', '2 Anna Salai, Chennai - 600002', 'submitted', 'pending', 'pending'),
      (12, 4, 'Gamma Chemists', 'Chitra Owner', '3 Brigade Road, Bengaluru', 'submitted', 'rejected', 'rejected'),
      (13, 5, 'Delta Drugs', 'Dev Owner', '', 'draft', 'testing', 'pending');
    INSERT INTO customer_addresses (profile_id, label, address, latitude, longitude, is_default) VALUES (6, 'Home', '12 Lake View, Chennai', '13.0', '80.2', TRUE);
    INSERT INTO vendor_licences (id, vendor_id, licence_number, form_type, issuing_authority, valid_from, valid_until, verification_status) VALUES
      (50, 11, 'DL-BETA', '20B', 'State DCA', '2025-01-01', '2030-01-01', 'pending'),
      (51, 13, 'DL-DELTA', '20B', 'State DCA', '2025-01-01', '2030-01-01', 'pending');
    INSERT INTO pharmacists (id, vendor_id, profile_id, full_name, council_name, registration_number, valid_from, valid_until, verification_status, active)
      VALUES (60, 11, 3, 'Bala Owner', 'State Council', 'REG-B', '2025-01-01', '2030-01-01', 'pending', TRUE);
  `);

  const pool = createPgPool(connectionString, 10);
  pool.on("error", () => {});
  const db = createPgPoolDbClient(pool, { ownsPool: true });
  const realFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = realFetch;
    await setup.end();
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
  globalThis.__URMED_RUNTIME__ = { APP_STAGE: "testing", SUPABASE_URL, SUPABASE_ANON_KEY: "test-anon-key" };
  const confirmed = "2026-07-01T00:00:00Z";
  const user = (id, email, phone) => ({ id, email, phone: `+91${phone}`, email_confirmed_at: confirmed, phone_confirmed_at: confirmed });
  const users = {
    admin: user("auth-admin", "admin@urmed.test", "9000000000"),
    vendor: user("auth-approved", "asha@alpha.test", "9100000001"),
    customer: user("auth-customer", "esha@mail.test", "9200000001"),
  };
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith(`${SUPABASE_URL}/auth/v1/user`)) {
      const found = users[(new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "")];
      return found ? Response.json({ ...found, user_metadata: {} }) : Response.json({ message: "invalid" }, { status: 401 });
    }
    return realFetch(input, init);
  };
  const request = (target, token = "admin", body) => new Request(`https://urmed.test${target}`, {
    method: body ? "POST" : "GET",
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const list = async (query = "") => {
    const response = await listRoute.GET(request(`/api/admin/registrations?${query}`));
    const text = await response.text();
    assert.equal(response.status, 200, `${query}: ${text.slice(0, 300)}`);
    return JSON.parse(text);
  };
  const names = async (query) => (await list(`pageSize=100&${query}`)).registrations.filter((row) => !row.name.startsWith("Bulk")).map((row) => row.name);
  const detail = (id, token = "admin") => detailRoute.GET(request(`/api/admin/registrations/${id}`, token), { params: Promise.resolve({ id: String(id) }) });
  const review = (body, token = "admin") => reviewRoute.POST(request("/api/admin/vendor-compliance", token, body));

  await t.test("only administrators can list, open or decide", async () => {
    for (const [token, status] of [[null, 401], ["customer", 403], ["vendor", 403]]) {
      assert.equal((await listRoute.GET(request("/api/admin/registrations", token))).status, status, `list ${token}`);
      assert.equal((await detail(3, token)).status, status, `detail ${token}`);
      assert.equal((await review({ entity: "licence", id: 50, decision: "verified" }, token)).status, status, `review ${token}`);
    }
    const untouched = await db.queryOne("SELECT verification_status AS s FROM vendor_licences WHERE id = 50");
    assert.equal(untouched.s, "pending");
  });

  await t.test("all, vendor and customer views with their counts", async () => {
    const all = await list("pageSize=25");
    assert.deepEqual(all.tabs, { all: 37, vendors: 4, customers: 32 });
    assert.equal(all.summary.total, 37);
    assert.deepEqual([all.summary.approved, all.summary.pending, all.summary.rejected, all.summary.incomplete], [1, 1, 1, 1]);
    const vendors = await list("role=vendor");
    assert.equal(vendors.pagination.total, 4);
    assert.ok(vendors.registrations.every((row) => row.role === "vendor"));
    const customers = await list("role=customer");
    assert.equal(customers.pagination.total, 32);
    assert.deepEqual([customers.summary.active, customers.summary.unverified, customers.summary.approved], [31, 1, 0]);
  });

  await t.test("search by name, business, email and phone", async () => {
    assert.deepEqual(await names("q=bala"), ["Bala Owner"]);
    assert.deepEqual(await names("q=gamma%20chem"), ["Chitra Owner"]);
    assert.deepEqual(await names("q=esha%40mail"), ["Esha Customer"]);
    assert.deepEqual(await names("q=9200000002"), ["Farid Customer"]);
    assert.deepEqual(await names("q=%25"), [], "a percent sign is text, not a wildcard");
  });

  await t.test("status, location and date filters, alone and together", async () => {
    assert.deepEqual(await names("state=approved"), ["Asha Owner"]);
    assert.deepEqual(await names("state=pending"), ["Bala Owner"]);
    assert.deepEqual(await names("state=rejected"), ["Chitra Owner"]);
    assert.deepEqual(await names("state=incomplete"), ["Dev Owner"]);
    assert.deepEqual(await names("state=unverified"), ["Farid Customer"]);
    assert.deepEqual(await names("location=chennai"), ["Esha Customer", "Bala Owner"]);
    // 00:30 India time on the 5th is still the 4th in UTC.
    assert.deepEqual(await names("dateFrom=2026-08-05&dateTo=2026-08-05"), ["Dev Owner"]);
    assert.deepEqual(await names("dateFrom=2026-08-07&dateTo=2026-08-07"), ["Farid Customer"]);
    assert.deepEqual(await names("role=vendor&location=chennai&state=pending&q=beta&dateFrom=2026-08-01&dateTo=2026-08-31"), ["Bala Owner"]);
    assert.deepEqual(await names("role=customer&location=chennai&state=pending"), []);
    assert.equal((await listRoute.GET(request("/api/admin/registrations?state=unknown"))).status, 400);
    assert.equal((await listRoute.GET(request("/api/admin/registrations?dateFrom=2026-09-01&dateTo=2026-08-01"))).status, 400);
  });

  await t.test("pages keep the filters and do not repeat records", async () => {
    const first = await list("role=customer&pageSize=25");
    const second = await list("role=customer&pageSize=25&page=2");
    assert.deepEqual(first.pagination, { page: 1, pageSize: 25, total: 32, totalPages: 2 });
    assert.equal(first.registrations.length, 25);
    assert.equal(second.registrations.length, 7);
    assert.equal(new Set([...first.registrations, ...second.registrations].map((row) => row.profileId)).size, 32);
    const beyond = await list("role=customer&pageSize=25&page=9");
    assert.deepEqual(beyond.registrations, []);
    const empty = await list("q=nobody-at-all");
    assert.deepEqual([empty.pagination.total, empty.pagination.totalPages, empty.summary.total], [0, 1, 0]);
  });

  await t.test("details show the pharmacy records and no bank data", async () => {
    const response = await detail(3);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const text = await response.text();
    const body = JSON.parse(text);
    assert.equal(body.registration.businessName, "Beta Medicals");
    assert.equal(body.pharmacy.address, "2 Anna Salai, Chennai - 600002");
    assert.deepEqual(body.licences.map((row) => [row.licenceNumber, row.validUntil, row.verificationStatus]), [["DL-BETA", "2030-01-01", "pending"]]);
    assert.deepEqual(body.pharmacists.map((row) => row.fullName), ["Bala Owner"]);
    assert.doesNotMatch(text, /account_last4|accountLast4|ifsc|auth-waiting/i);
    const customer = await (await detail(6)).json();
    assert.equal(customer.pharmacy, null);
    assert.equal(customer.registration.location, "Chennai");
    assert.equal((await detail(9999)).status, 404);
    assert.equal((await detail("abc")).status, 400);
  });

  await t.test("approval still needs both checks, and every decision is audited", async () => {
    assert.equal((await review({ entity: "licence", id: 50, decision: "verified" })).status, 200);
    assert.deepEqual(await names("state=approved"), ["Asha Owner"], "a licence alone does not approve");
    assert.deepEqual(await names("state=pending"), ["Bala Owner"]);
    assert.equal((await review({ entity: "pharmacist", id: 60, decision: "verified" })).status, 200);
    assert.deepEqual(await names("state=approved"), ["Bala Owner", "Asha Owner"]);
    assert.equal((await review({ entity: "licence", id: 50, decision: "rejected", reason: "changed my mind" })).status, 409);
    const body = await (await detail(3)).json();
    assert.equal(body.registration.state, "approved");
    assert.deepEqual(body.history.map((row) => row.action), ["admin.pharmacist.verified", "admin.licence.verified"]);
  });

  await t.test("rejection needs a reason and is recorded", async () => {
    assert.equal((await review({ entity: "licence", id: 51, decision: "rejected", reason: "no" })).status, 400);
    assert.equal((await review({ entity: "licence", id: 51, decision: "rejected", reason: "Document is unreadable" })).status, 200);
    assert.deepEqual(await names("state=rejected"), ["Dev Owner", "Chitra Owner"]);
    const body = await (await detail(5)).json();
    assert.equal(body.history[0].reason, "Document is unreadable");
  });
});
