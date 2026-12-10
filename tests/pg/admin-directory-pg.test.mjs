import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createPgPool, createPgPoolDbClient } from "../../db/client.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith("./") || specifier.startsWith("../"))
      && !/\.(?:ts|mjs|js)$/.test(specifier) && context.parentURL?.startsWith("file:")) {
      const candidate = path.resolve(path.dirname(fileURLToPath(context.parentURL)), `${specifier}.ts`);
      if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { GET: registrationsGet } = await import("../../app/api/admin/registrations/route.ts");
const { GET: mapGet } = await import("../../app/api/admin/stores/map/route.ts");

const baseUrl = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const providerUrl = "https://supabase.admin-directory-pg.invalid";

test("admin registration and store map routes use native PostgreSQL with poisoned D1", async (t) => {
  const schema = `admin_directory_pg_${process.pid}`;
  const scopedUrl = new URL(baseUrl);
  scopedUrl.searchParams.set("options", `-csearch_path=${schema}`);
  const setupPool = createPgPool(baseUrl, 2);
  const scopedDb = createPgPoolDbClient(scopedUrl.toString());
  const previous = {
    pg: process.env.URMED_USE_POSTGRES,
    database: process.env.DATABASE_URL,
    scoped: process.env.URMED_PG_DATABASE_URL,
    d1: globalThis.__URMED_D1__,
    runtime: globalThis.__URMED_RUNTIME__,
    fetch: globalThis.fetch,
  };
  t.after(async () => {
    for (const [key, value] of [["URMED_USE_POSTGRES", previous.pg], ["DATABASE_URL", previous.database],
      ["URMED_PG_DATABASE_URL", previous.scoped]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (previous.d1 === undefined) delete globalThis.__URMED_D1__;
    else globalThis.__URMED_D1__ = previous.d1;
    if (previous.runtime === undefined) delete globalThis.__URMED_RUNTIME__;
    else globalThis.__URMED_RUNTIME__ = previous.runtime;
    globalThis.fetch = previous.fetch;
    await scopedDb.close();
    await setupPool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await setupPool.end();
  });

  await setupPool.query(`CREATE SCHEMA ${schema}`);
  await scopedDb.execute(`
    CREATE TABLE account_profiles (
      id bigint PRIMARY KEY, auth_user_id text NOT NULL, role text NOT NULL, name text NOT NULL,
      email text NOT NULL, phone text NOT NULL, email_verified boolean NOT NULL,
      phone_verified boolean NOT NULL, status text NOT NULL, created_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE vendors (
      id bigint PRIMARY KEY, profile_id bigint, business_name text NOT NULL, owner_name text NOT NULL,
      registration_status text NOT NULL, approval_status text NOT NULL, compliance_status text NOT NULL,
      suspended_at timestamptz, home_delivery boolean NOT NULL, latitude text NOT NULL, longitude text NOT NULL,
      address text NOT NULL DEFAULT '', phone text NOT NULL DEFAULT '', email text NOT NULL DEFAULT ''
    );
    CREATE TABLE vendor_licences (vendor_id bigint, verification_status text, suspended_at timestamptz, valid_from date, valid_until date);
    CREATE TABLE pharmacists (vendor_id bigint, verification_status text, active boolean, valid_from date, valid_until date);
    CREATE TABLE customer_addresses (id bigint PRIMARY KEY, profile_id bigint NOT NULL, address text NOT NULL,
      is_default boolean NOT NULL);
    CREATE TABLE vendor_staff (id bigint PRIMARY KEY, vendor_id bigint NOT NULL, profile_id bigint NOT NULL,
      status text NOT NULL);
    CREATE TABLE vendor_public_locations (vendor_id bigint PRIMARY KEY, label text NOT NULL, address text NOT NULL,
      latitude text NOT NULL, longitude text NOT NULL, publication_status text NOT NULL,
      pickup_enabled boolean NOT NULL, service_enabled boolean NOT NULL);
    INSERT INTO account_profiles (id,auth_user_id,role,name,email,phone,email_verified,phone_verified,status,created_at)
    VALUES
      (1,'auth-admin','admin','Admin','admin@urmed.test','9000000001',true,true,'active','2026-08-09T10:00:00Z'),
      (2,'auth-owner','vendor','Owner One','owner@urmed.test','9000000002',true,true,'active','2026-08-10T10:00:00Z'),
      (3,'auth-customer','customer','Customer Two','customer@urmed.test','9000000003',true,false,'active','2026-08-11T10:00:00Z'),
      (4,'auth-staff','vendor','Suspended Staff','staff@urmed.test','9000000004',true,true,'active','2026-08-12T10:00:00Z'),
      (5,'auth-inactive','admin','Inactive Admin','inactive@urmed.test','9000000005',true,true,'inactive','2026-08-13T10:00:00Z');
    INSERT INTO vendors (id,profile_id,business_name,owner_name,registration_status,approval_status,
      compliance_status,suspended_at,home_delivery,latitude,longitude)
    VALUES
      (10,2,'Alpha Pharmacy','Owner One','submitted','approved','verified',NULL,true,'17.4300','78.4000'),
      (11,NULL,'Suspended Pharmacy','Owner Three','submitted','approved','verified','2026-08-12T11:00:00Z',true,'','');
    INSERT INTO vendor_staff VALUES (1,11,4,'active');
    INSERT INTO vendor_public_locations VALUES
      (10,'Published pickup','Public market road','17.4400','78.4100','published',true,true),
      (11,'Draft pickup','Private draft address','12.9800','77.6000','draft',false,false);
  `);

  process.env.URMED_USE_POSTGRES = "1";
  process.env.URMED_PG_DATABASE_URL = scopedUrl.toString();
  globalThis.__URMED_D1__ = { prepare() { throw new Error("D1 was called in PG mode"); } };
  globalThis.__URMED_RUNTIME__ = {
    APP_STAGE: "testing", SUPABASE_URL: providerUrl, SUPABASE_ANON_KEY: "admin-directory-key",
  };
  globalThis.fetch = async (input, init) => {
    if (String(input) === `${providerUrl}/auth/v1/user`) {
      const token = new Headers(init?.headers).get("authorization");
      if (token === "Bearer tok-admin") return Response.json({
        id: "auth-admin", email: "admin@urmed.test", phone: "+919000000001",
        email_confirmed_at: "2026-08-01T00:00:00Z", phone_confirmed_at: "2026-08-01T00:00:00Z",
      });
    }
    return previous.fetch(input, init);
  };
  const request = (path) => new Request(`https://urmed.test${path}`, {
    headers: { authorization: "Bearer tok-admin" },
  });

  const registrations = await registrationsGet(request("/api/admin/registrations?role=vendor&pageSize=5"));
  assert.equal(registrations.status, 200);
  assert.equal(registrations.headers.get("cache-control"), "private, no-store");
  const directory = await registrations.json();
  assert.deepEqual(directory.registrations.map((row) => [row.name, row.accountStatus]),
    [["Suspended Staff", "suspended"], ["Owner One", "active"]]);
  assert.equal(directory.counts.total, 2);
  assert.equal(directory.pagination.total, 2);
  const searched = await registrationsGet(request("/api/admin/registrations?q=customer&dateFrom=2026-08-11&dateTo=2026-08-11&pageSize=5"));
  assert.equal(searched.status, 200);
  assert.equal((await searched.json()).registrations[0].verificationStatus, "phone_pending");
  const badRegistration = await registrationsGet(request("/api/admin/registrations?dateFrom=2026-09-01&dateTo=2026-08-01"));
  assert.equal(badRegistration.status, 400);

  const map = await mapGet(request("/api/admin/stores/map"));
  assert.equal(map.status, 200);
  assert.equal(map.headers.get("cache-control"), "private, no-store");
  const stores = await map.json();
  assert.deepEqual(stores.counts, { total: 2, published: 1, privateLocated: 1, approved: 1, suspended: 1 });
  assert.deepEqual(stores.stores[0].privatePoint, { latitude: 17.43, longitude: 78.4 });
  assert.equal(stores.stores[0].publicLocation.address, "Public market road");
  const filtered = await mapGet(request("/api/admin/stores/map?location=private_missing&status=suspended&homeDelivery=yes"));
  assert.equal(filtered.status, 200);
  assert.equal((await filtered.json()).stores[0].businessName, "Suspended Pharmacy");
  const badMap = await mapGet(request("/api/admin/stores/map?location=invalid"));
  assert.equal(badMap.status, 400);
});
