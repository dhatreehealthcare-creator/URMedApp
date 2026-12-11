import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createPgPool, createPgPoolDbClient } from "../../db/index.ts";
import { CategoryGovernanceError, saveProductCategory } from "../../lib/category-governance.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      !specifier.endsWith(".ts") &&
      !specifier.endsWith(".mjs") &&
      !specifier.endsWith(".js") &&
      context.parentURL?.startsWith("file:")
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const tsCandidate = path.resolve(parentDir, `${specifier}.ts`);
      if (existsSync(tsCandidate)) {
        return { url: pathToFileURL(tsCandidate).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});

const { GET: getCatalogRoute } = await import("../../app/api/catalog/route.ts");
const { GET: getVendorProducts, POST: postVendorProducts, PATCH: patchVendorProducts } = await import(
  "../../app/api/vendor/products/route.ts"
);
const { GET: getAdminProducts, PATCH: patchAdminProducts } = await import(
  "../../app/api/admin/products/route.ts"
);
const {
  GET: getVendorManufacturers,
  POST: postVendorManufacturers,
  DELETE: deleteVendorManufacturers,
} = await import("../../app/api/vendor/manufacturers/route.ts");
const { GET: getAdminManufacturers, PATCH: patchAdminManufacturers } = await import(
  "../../app/api/admin/manufacturers/route.ts"
);
const {
  GET: getVendorAlternates,
  POST: postVendorAlternates,
  DELETE: deleteVendorAlternates,
} = await import("../../app/api/vendor/product-alternates/route.ts");
const { GET: getAdminAlternates, PATCH: patchAdminAlternates } = await import(
  "../../app/api/admin/product-alternates/route.ts"
);

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";

const SUPABASE_URL = "https://supabase.catalog-pg-test.invalid";
const SUPABASE_ANON_KEY = "catalog-pg-test-anon-key";

function exportDrizzleSchemaSql() {
  return execFileSync(
    process.execPath,
    ["node_modules/drizzle-kit/bin.cjs", "export", "--config", "drizzle.config.ts"],
    {
      cwd: process.cwd(),
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
    },
  );
}

function authedReq(url, method, token, body) {
  return new Request(url, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      "cf-ray": "ray-pg-impl-13",
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

test("PG-IMPL-13 Catalog, Product Governance, Manufacturers, Alternates & Categories on PostgreSQL 16", async (t) => {
  const pool = createPgPool(DATABASE_URL, 10);
  // Dropping the test database at the end closes idle connections; that is not a failure of the test.
  pool.on("error", () => {});
  const db = createPgPoolDbClient(pool, { ownsPool: true });

  const prevUsePg = process.env.URMED_USE_POSTGRES;
  const prevDatabaseUrl = process.env.DATABASE_URL;
  const prevPgUrl = process.env.URMED_PG_DATABASE_URL;
  const prevD1 = globalThis.__URMED_D1__;
  const prevRuntime = globalThis.__URMED_RUNTIME__;
  const prevFetch = globalThis.fetch;

  const mockUsers = new Map();

  t.after(async () => {
    if (prevUsePg === undefined) delete process.env.URMED_USE_POSTGRES;
    else process.env.URMED_USE_POSTGRES = prevUsePg;

    if (prevDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDatabaseUrl;

    if (prevPgUrl === undefined) delete process.env.URMED_PG_DATABASE_URL;
    else process.env.URMED_PG_DATABASE_URL = prevPgUrl;

    if (prevD1 === undefined) delete globalThis.__URMED_D1__;
    else globalThis.__URMED_D1__ = prevD1;

    if (prevRuntime === undefined) delete globalThis.__URMED_RUNTIME__;
    else globalThis.__URMED_RUNTIME__ = prevRuntime;

    globalThis.fetch = prevFetch;
    await db.close();
  });

  await db.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await pool.query(exportDrizzleSchemaSql());
  await pool.query(readFileSync("db/pg/0001_extensions_and_constraints.sql", "utf8"));
  await pool.query(readFileSync("db/pg/0002_triggers.sql", "utf8"));
  await pool.query(readFileSync("db/pg/0004_search_indexes.sql", "utf8"));

  // Poison D1 binding to guarantee pure PostgreSQL execution
  delete globalThis.__URMED_D1__;
  process.env.URMED_USE_POSTGRES = "1";
  process.env.DATABASE_URL = DATABASE_URL;
  globalThis.__URMED_RUNTIME__ = {
    APP_STAGE: "testing",
    SUPABASE_URL,
    SUPABASE_ANON_KEY,
  };

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith(`${SUPABASE_URL}/auth/v1/user`)) {
      const headers = new Headers(init?.headers);
      const token = (headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      const user = mockUsers.get(token);
      if (!user) return Response.json({ message: "invalid" }, { status: 401 });
      return Response.json(user);
    }
    return prevFetch(input, init);
  };

  await db.execute(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status)
    VALUES
      (1, 'auth-admin', 'admin', 'Admin One', 'admin@urmed.test', '9000000001', TRUE, TRUE, 'active'),
      (2, 'auth-cust', 'customer', 'Cust One', 'cust@urmed.test', '9000000002', TRUE, TRUE, 'active'),
      (3, 'auth-owner-1', 'vendor', 'Owner One', 'owner1@urmed.test', '9000000003', TRUE, TRUE, 'active'),
      (4, 'auth-pharm-1', 'vendor', 'Pharm Verified', 'pharm1@urmed.test', '9000000004', TRUE, TRUE, 'active'),
      (5, 'auth-counter-1', 'vendor', 'Counter Staff', 'counter1@urmed.test', '9000000005', TRUE, TRUE, 'active'),
      (6, 'auth-owner-2', 'vendor', 'Owner Two', 'owner2@urmed.test', '9000000006', TRUE, TRUE, 'active');

    INSERT INTO vendors (id, profile_id, business_name, owner_name, phone, email, registration_status, approval_status, compliance_status)
    VALUES
      (10, 3, 'Hyderabad Meds', 'Owner One', '9000000003', 'owner1@urmed.test', 'submitted', 'approved', 'verified'),
      (11, 6, 'Second Pharmacy', 'Owner Two', '9000000006', 'owner2@urmed.test', 'submitted', 'approved', 'verified');

    INSERT INTO vendor_staff (vendor_id, profile_id, staff_role, permissions_json, status)
    VALUES
      (10, 4, 'pharmacist', '["product.submit"]'::jsonb, 'active'),
      (10, 5, 'counter_staff', '["product.submit"]'::jsonb, 'active');

    INSERT INTO vendor_licences (vendor_id, licence_number, form_type, issuing_authority, valid_from, valid_until, verification_status)
    VALUES
      (10, 'DL-TG-100', 'Form 20/21', 'TG DCA', '2025-01-01', '2028-12-31', 'verified'),
      (11, 'DL-TG-101', 'Form 20/21', 'TG DCA', '2025-01-01', '2028-12-31', 'verified');

    INSERT INTO pharmacists (vendor_id, profile_id, full_name, council_name, registration_number, valid_from, valid_until, verification_status, active)
    VALUES
      (10, 4, 'Pharm Verified', 'TS Pharmacy Council', 'REG-100', '2025-01-01', '2028-12-31', 'verified', TRUE),
      (11, 6, 'Owner Two Pharm', 'TS Pharmacy Council', 'REG-101', '2025-01-01', '2028-12-31', 'verified', TRUE);

    INSERT INTO vendor_public_locations (vendor_id, label, address, latitude, longitude, pickup_enabled, service_enabled, service_radius_km, publication_status)
    VALUES
      (10, 'Jubilee Hub', 'Road 36 Jubilee Hills', '17.431800', '78.407300', TRUE, TRUE, 5, 'published'),
      (11, 'Private Only', 'Secret Private Road', '17.440000', '78.380000', FALSE, FALSE, 5, 'draft');

    INSERT INTO dosage_forms (id, code, slug, name, status, sort_order)
    VALUES
      (1, 'TAB', 'tablet', 'Tablet', 'active', 1),
      (2, 'CAP', 'capsule', 'Capsule', 'inactive', 2);

    INSERT INTO categories (id, name, status)
    VALUES
      (1, 'Pain Relief', 'active');
  `);

  await db.execute(`
    SELECT setval(pg_get_serial_sequence('account_profiles', 'id'), 20, true);
    SELECT setval(pg_get_serial_sequence('vendors', 'id'), 20, true);
    SELECT setval(pg_get_serial_sequence('dosage_forms', 'id'), 10, true);
    SELECT setval(pg_get_serial_sequence('categories', 'id'), 10, true);
  `);

  for (const [tok, id, email, phone] of [
    ["tok-admin", "auth-admin", "admin@urmed.test", "+919000000001"],
    ["tok-cust", "auth-cust", "cust@urmed.test", "+919000000002"],
    ["tok-owner1", "auth-owner-1", "owner1@urmed.test", "+919000000003"],
    ["tok-pharm1", "auth-pharm-1", "pharm1@urmed.test", "+919000000004"],
    ["tok-counter1", "auth-counter-1", "counter1@urmed.test", "+919000000005"],
    ["tok-owner2", "auth-owner-2", "owner2@urmed.test", "+919000000006"],
  ]) {
    mockUsers.set(tok, {
      id,
      email,
      phone,
      email_confirmed_at: "2026-09-01T00:00:00.000Z",
      phone_confirmed_at: "2026-09-01T00:00:00.000Z",
    });
  }

  let mfrAcmeId = 0;
  let mfrBetaId = 0;
  let productAId = 0;
  let productBId = 0;

  function sampleProduct(overrides = {}) {
    return {
      genericName: "Paracetamol",
      tradeName: "Dolo 650 PG",
      dosageFormId: 1,
      manufacturerId: mfrAcmeId,
      strengthValue: "650.00",
      strengthUnit: "mg",
      packType: "Strip",
      packSizeValue: "15",
      packSizeUnit: "tablet",
      dispensingUom: "tablet",
      prescriptionRequired: false,
      gstPercent: 5,
      hsnCode: "300490",
      drugSchedule: "OTC",
      productInformation: "Fever and analgesic.",
      coldChainRequired: false,
      ...overrides,
    };
  }

  await t.test("1. Manufacturer governance lifecycle (propose, approve new, rename, merge, reject, withdraw, auth)", async () => {
    assert.equal(
      (await getAdminManufacturers(authedReq("https://urmed.test/api/admin/manufacturers", "GET", "tok-owner1"))).status,
      403,
    );
    assert.equal(
      (await getVendorManufacturers(authedReq("https://urmed.test/api/vendor/manufacturers", "GET", "tok-cust"))).status,
      403,
    );

    // Propose & approve Acme Pharma + Beta Labs genuinely through governance triggers
    const req1 = await postVendorManufacturers(
      authedReq("https://urmed.test/api/vendor/manufacturers", "POST", "tok-owner1", {
        requestType: "new",
        proposedName: "Acme Pharma PG",
      }),
    );
    assert.equal(req1.status, 201);
    const req1Id = (await req1.json()).request.id;

    // Duplicate pending new manufacturer rejected with 409
    assert.equal(
      (await postVendorManufacturers(
        authedReq("https://urmed.test/api/vendor/manufacturers", "POST", "tok-owner2", {
          requestType: "new",
          proposedName: "  acme pharma pg ",
        }),
      )).status,
      409,
    );

    const app1 = await patchAdminManufacturers(
      authedReq("https://urmed.test/api/admin/manufacturers", "PATCH", "tok-admin", {
        id: req1Id,
        action: "approve",
        reason: "Verified incorporated manufacturer",
      }),
    );
    assert.equal(app1.status, 200);
    mfrAcmeId = (await app1.json()).manufacturer.manufacturerId;
    assert.ok(mfrAcmeId >= 1);

    // Propose & approve Beta Labs
    const req2 = await postVendorManufacturers(
      authedReq("https://urmed.test/api/vendor/manufacturers", "POST", "tok-owner1", {
        requestType: "new",
        proposedName: "Beta Labs PG",
      }),
    );
    const req2Id = (await req2.json()).request.id;
    const app2 = await patchAdminManufacturers(
      authedReq("https://urmed.test/api/admin/manufacturers", "PATCH", "tok-admin", {
        id: req2Id,
        action: "approve",
        reason: "Verified second manufacturer",
      }),
    );
    mfrBetaId = (await app2.json()).manufacturer.manufacturerId;

    // Propose temporary manufacturer and reject, then propose another and withdraw
    const reqReject = await postVendorManufacturers(
      authedReq("https://urmed.test/api/vendor/manufacturers", "POST", "tok-owner1", {
        requestType: "new",
        proposedName: "Bogus Labs PG",
      }),
    );
    const reqRejectId = (await reqReject.json()).request.id;
    const rejRes = await patchAdminManufacturers(
      authedReq("https://urmed.test/api/admin/manufacturers", "PATCH", "tok-admin", {
        id: reqRejectId,
        action: "reject",
        reason: "Unverified entity documents",
      }),
    );
    assert.equal(rejRes.status, 200);
    assert.equal((await rejRes.json()).request.status, "rejected");

    const reqWithdraw = await postVendorManufacturers(
      authedReq("https://urmed.test/api/vendor/manufacturers", "POST", "tok-owner1", {
        requestType: "new",
        proposedName: "Temp Withdraw Labs",
      }),
    );
    const reqWithdrawId = (await reqWithdraw.json()).request.id;
    assert.equal(
      (await deleteVendorManufacturers(
        authedReq(`https://urmed.test/api/vendor/manufacturers?id=${reqWithdrawId}`, "DELETE", "tok-owner2"),
      )).status,
      404,
    );
    assert.equal(
      (await deleteVendorManufacturers(
        authedReq(`https://urmed.test/api/vendor/manufacturers?id=${reqWithdrawId}`, "DELETE", "tok-owner1"),
      )).status,
      200,
    );

    const listAdmin = await (
      await getAdminManufacturers(authedReq("https://urmed.test/api/admin/manufacturers?status=approved", "GET", "tok-admin"))
    ).json();
    assert.equal(listAdmin.manufacturers.length, 2);
    assert.equal(listAdmin.requests.length, 2);
  });

  await t.test("2. Product submission, products_legacy_id_seq (PG-OD-08), concurrency & admin governance", async () => {
    // Unauthorized checks
    assert.equal(
      (await postVendorProducts(authedReq("https://urmed.test/api/vendor/products", "POST", "tok-cust", sampleProduct()))).status,
      403,
    );
    assert.equal(
      (await getAdminProducts(authedReq("https://urmed.test/api/admin/products", "GET", "tok-owner1"))).status,
      403,
    );

    // Concurrent duplicate variant submissions must allow only 1 winner (201) and reject 4 others (409)
    const dupRace = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        postVendorProducts(
          authedReq(
            "https://urmed.test/api/vendor/products",
            "POST",
            idx % 2 === 0 ? "tok-owner1" : "tok-owner2",
            sampleProduct(),
          ),
        ),
      ),
    );
    const createdDup = dupRace.filter((r) => r.status === 201);
    const conflictDup = dupRace.filter((r) => r.status === 409);
    assert.equal(createdDup.length, 1);
    assert.equal(conflictDup.length, 4);

    const prodAJson = await createdDup[0].json();
    productAId = prodAJson.product.id;
    assert.equal(prodAJson.product.compatibilityId, 900000000);
    assert.equal(prodAJson.product.governanceStatus, "pending");
    assert.equal(prodAJson.product.active, false);

    // Concurrent distinct submissions allocate strictly monotonic unique compatibility IDs via products_legacy_id_seq
    const distinctRace = await Promise.all([
      postVendorProducts(
        authedReq("https://urmed.test/api/vendor/products", "POST", "tok-owner1", sampleProduct({
          tradeName: "Calpol 650 PG",
          manufacturerId: mfrBetaId,
        })),
      ),
      postVendorProducts(
        authedReq("https://urmed.test/api/vendor/products", "POST", "tok-owner1", sampleProduct({
          tradeName: "Dolo 500 PG",
          strengthValue: "500",
        })),
      ),
    ]);
    assert.equal(distinctRace[0].status, 201);
    assert.equal(distinctRace[1].status, 201);
    const pB = (await distinctRace[0].json()).product;
    const pC = (await distinctRace[1].json()).product;
    productBId = pB.id;
    assert.deepEqual([pB.compatibilityId, pC.compatibilityId].sort((a, b) => a - b), [900000001, 900000002]);

    // Vendor edit own pending product & reject cross-vendor edit; withdraw pC
    const ownerSource = await db.queryOne(`SELECT source FROM products WHERE id = $1`, [productAId]);
    const ownerTok = ownerSource.source === "vendor_submission:10" ? "tok-owner1" : "tok-owner2";
    const otherTok = ownerTok === "tok-owner1" ? "tok-owner2" : "tok-owner1";

    assert.equal(
      (await patchVendorProducts(
        authedReq("https://urmed.test/api/vendor/products", "PATCH", otherTok, {
          id: productAId,
          ...sampleProduct({ productInformation: "Hijacked" }),
        }),
      )).status,
      404,
    );
    assert.equal(
      (await patchVendorProducts(
        authedReq("https://urmed.test/api/vendor/products", "PATCH", ownerTok, {
          id: productAId,
          ...sampleProduct({ productInformation: "Updated information PG" }),
        }),
      )).status,
      200,
    );

    const withdrawRes = await patchVendorProducts(
      authedReq("https://urmed.test/api/vendor/products", "PATCH", "tok-owner1", {
        id: pC.id,
        action: "withdraw",
      }),
    );
    assert.equal(withdrawRes.status, 200);
    assert.equal((await withdrawRes.json()).product.governanceStatus, "inactive");

    // Admin approve productA & productB
    for (const pid of [productAId, productBId]) {
      const appRes = await patchAdminProducts(
        authedReq("https://urmed.test/api/admin/products", "PATCH", "tok-admin", {
          id: pid,
          action: "approve",
          reason: "Clinically verified",
        }),
      );
      assert.equal(appRes.status, 200);
      assert.equal((await appRes.json()).product.active, true);
    }

    // List checks on PG
    const adminList = await (
      await getAdminProducts(authedReq("https://urmed.test/api/admin/products?q=Dolo", "GET", "tok-admin"))
    ).json();
    assert.ok(adminList.products.some((p) => p.id === productAId && p.active === true));
    assert.equal(adminList.dosageForms.length, 1);

    const vendorList = await (
      await getVendorProducts(authedReq("https://urmed.test/api/vendor/products?status=approved", "GET", "tok-owner1"))
    ).json();
    assert.ok(vendorList.products.length >= 2);
  });

  await t.test("3. Manufacturer rename/merge updates product display & alias search; public /api/catalog reads inventory + published location", async () => {
    // Rename Beta Labs PG -> Beta LifeSciences PG (keeps 'Beta Labs PG' as alias)
    const renameReq = await postVendorManufacturers(
      authedReq("https://urmed.test/api/vendor/manufacturers", "POST", "tok-owner1", {
        requestType: "rename",
        manufacturerId: mfrBetaId,
        proposedName: "Beta LifeSciences PG",
      }),
    );
    assert.equal(renameReq.status, 201);
    const renameId = (await renameReq.json()).request.id;
    const renameApp = await patchAdminManufacturers(
      authedReq("https://urmed.test/api/admin/manufacturers", "PATCH", "tok-admin", {
        id: renameId,
        action: "approve",
        reason: "Corporate rename validated",
      }),
    );
    assert.equal(renameApp.status, 200);

    const prodBUpdated = await db.queryOne(`SELECT manufacturer FROM products WHERE id = $1`, [productBId]);
    assert.equal(prodBUpdated.manufacturer, "Beta LifeSciences PG");

    // Add valid future batch on operational vendor 10 (published) for productBId
    await db.execute(
      `INSERT INTO pharmacy_inventory (vendor_id, product_id, batch_number, expiry_date, sale_price_paise, quantity, reserved_quantity, quarantine_status, active)
       VALUES (10, $1, 'B-PG-1', '2028-12-31', 4200, 12, 2, 'available', TRUE)`,
      [productBId],
    );
    // Vendor 11 has unpublished draft location — must still return null publicLocation
    await db.execute(
      `INSERT INTO pharmacy_inventory (vendor_id, product_id, batch_number, expiry_date, sale_price_paise, quantity, reserved_quantity, quarantine_status, active)
       VALUES (11, $1, 'B-PG-2', '2028-12-31', 3900, 5, 0, 'available', TRUE)`,
      [productAId],
    );

    // Search by old alias 'Beta Labs PG' must still find productBId with canonical manufacturer name & publicLocation!
    const catAlias = await getCatalogRoute(new Request("https://urmed.test/api/catalog?q=Beta+Labs+PG"));
    assert.equal(catAlias.status, 200);
    const catAliasJson = await catAlias.json();
    assert.equal(catAliasJson.products.length, 1);
    assert.equal(catAliasJson.products[0].manufacturer, "Beta LifeSciences PG");
    assert.equal(catAliasJson.products[0].availableQuantity, 10);
    assert.equal(catAliasJson.products[0].publicLocation?.label, "Jubilee Hub");

    // Search productA (on draft vendor 11) exposes NO private location
    const catDraft = await getCatalogRoute(new Request("https://urmed.test/api/catalog?q=Dolo+650+PG"));
    const catDraftJson = await catDraft.json();
    assert.equal(catDraftJson.products.length, 1);
    assert.equal(catDraftJson.products[0].publicLocation, null);

    // Global product deactivation blocked while active stock > 0
    assert.equal(
      (await patchAdminProducts(
        authedReq("https://urmed.test/api/admin/products", "PATCH", "tok-admin", {
          id: productBId,
          action: "deactivate",
          reason: "Attempt while batch active",
        }),
      )).status,
      409,
    );

    // Test merge: create a 3rd manufacturer & merge into Acme Pharma PG
    const req3 = await postVendorManufacturers(
      authedReq("https://urmed.test/api/vendor/manufacturers", "POST", "tok-owner1", {
        requestType: "new",
        proposedName: "Old Division PG",
      }),
    );
    const mfrOldId = (await (await patchAdminManufacturers(
      authedReq("https://urmed.test/api/admin/manufacturers", "PATCH", "tok-admin", {
        id: (await req3.json()).request.id,
        action: "approve",
        reason: "Approve for merge test",
      }),
    )).json()).manufacturer.manufacturerId;

    const mergeReq = await postVendorManufacturers(
      authedReq("https://urmed.test/api/vendor/manufacturers", "POST", "tok-owner1", {
        requestType: "merge",
        manufacturerId: mfrOldId,
        targetManufacturerId: mfrAcmeId,
      }),
    );
    assert.equal(mergeReq.status, 201);
    const mergeId = (await mergeReq.json()).request.id;
    const mergeApp = await patchAdminManufacturers(
      authedReq("https://urmed.test/api/admin/manufacturers", "PATCH", "tok-admin", {
        id: mergeId,
        action: "approve",
        reason: "Confirmed duplicate division",
      }),
    );
    assert.equal(mergeApp.status, 200);
    const mergedState = await db.queryOne(
      `SELECT status, merged_into_manufacturer_id AS "mergedInto" FROM manufacturer_canonical_state WHERE manufacturer_id = $1`,
      [mfrOldId],
    );
    assert.deepEqual(mergedState, { status: "merged", mergedInto: mfrAcmeId });
  });

  await t.test("4. Product alternates submission (owner/verified pharmacist only), approval & clinical auto-deactivation", async () => {
    // Counter staff lacks pharmacist verification -> 403
    assert.equal(
      (await getVendorAlternates(
        authedReq(`https://urmed.test/api/vendor/product-alternates?productId=${productAId}`, "GET", "tok-counter1"),
      )).status,
      403,
    );

    // Verified pharmacist lists candidates using PostgreSQL LEAST/GREATEST canonical join
    const candRes = await getVendorAlternates(
      authedReq(`https://urmed.test/api/vendor/product-alternates?productId=${productAId}`, "GET", "tok-pharm1"),
    );
    assert.equal(candRes.status, 200);
    const candJson = await candRes.json();
    assert.ok(candJson.candidates.some((c) => c.id === productBId));
    assert.equal(candJson.policy.automaticSubstitution, false);

    // Verified pharmacist proposes alternate (reversed order tests canonical normalization)
    const propRes = await postVendorAlternates(
      authedReq("https://urmed.test/api/vendor/product-alternates", "POST", "tok-pharm1", {
        productId: productBId,
        alternateProductId: productAId,
      }),
    );
    assert.equal(propRes.status, 201);
    const propJson = await propRes.json();
    const altId = propJson.alternate.id;
    assert.equal(propJson.alternate.productId, Math.min(productAId, productBId));
    assert.equal(propJson.alternate.alternateProductId, Math.max(productAId, productBId));

    // Withdraw & resubmit flow
    assert.equal(
      (await deleteVendorAlternates(
        authedReq(`https://urmed.test/api/vendor/product-alternates?id=${altId}`, "DELETE", "tok-owner2"),
      )).status,
      404,
    );
    assert.equal(
      (await deleteVendorAlternates(
        authedReq(`https://urmed.test/api/vendor/product-alternates?id=${altId}`, "DELETE", "tok-pharm1"),
      )).status,
      200,
    );
    const resubRes = await postVendorAlternates(
      authedReq("https://urmed.test/api/vendor/product-alternates", "POST", "tok-owner1", {
        productId: productAId,
        alternateProductId: productBId,
      }),
    );
    assert.equal(resubRes.status, 200);

    // Admin queue & approve
    const adminQueue = await (
      await getAdminAlternates(authedReq("https://urmed.test/api/admin/product-alternates?status=pending", "GET", "tok-admin"))
    ).json();
    assert.ok(adminQueue.alternates.some((a) => a.id === altId && a.currentlyCompatible === 1));

    const altApp = await patchAdminAlternates(
      authedReq("https://urmed.test/api/admin/product-alternates", "PATCH", "tok-admin", {
        id: altId,
        action: "approve",
      }),
    );
    assert.equal(altApp.status, 200);
    assert.equal((await altApp.json()).automaticSubstitution, false);

    // Editing productA clinical strength atomically deactivates approved alternate links!
    const editRes = await patchAdminProducts(
      authedReq("https://urmed.test/api/admin/products", "PATCH", "tok-admin", {
        id: productAId,
        action: "save",
        ...sampleProduct({ strengthValue: "655" }),
      }),
    );
    assert.equal(editRes.status, 200);

    const altRow = await db.queryOne(`SELECT governance_status AS "status" FROM product_alternates WHERE id = $1`, [altId]);
    assert.equal(altRow.status, "inactive");
  });

  await t.test("5. Category governance (PG identity) & audit trigger failure rolls back transactions atomically", async () => {
    // Category governance on PG
    const catCreated = await saveProductCategory({
      db,
      name: "Vitamins",
      status: "active",
      actorProfileId: 1,
      requestId: "cat-pg-1",
    });
    assert.equal(catCreated.created, true);
    assert.ok(catCreated.id >= 11);

    const catUpdated = await saveProductCategory({
      db,
      id: catCreated.id,
      name: "Vitamins & Supplements",
      status: "active",
      actorProfileId: 1,
      requestId: "cat-pg-2",
    });
    assert.equal(catUpdated.created, false);

    await assert.rejects(
      saveProductCategory({ db, name: " vitamins & supplements ", status: "active", actorProfileId: 1 }),
      (err) => err instanceof CategoryGovernanceError && err.status === 409,
    );

    const prodCountBefore = (await db.queryOne(`SELECT COUNT(*) AS "c" FROM products`)).c;
    const mfrCountBefore = (await db.queryOne(`SELECT COUNT(*) AS "c" FROM manufacturers`)).c;
    const catCountBefore = (await db.queryOne(`SELECT COUNT(*) AS "c" FROM categories`)).c;

    await db.execute(`
      CREATE OR REPLACE FUNCTION public.abort_impl13_audit() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'forced_impl13_audit_failure';
      END;
      $$ LANGUAGE plpgsql;
    `);
    await db.execute(`
      CREATE TRIGGER trg_abort_impl13_audit BEFORE INSERT ON audit_events
      FOR EACH ROW EXECUTE FUNCTION public.abort_impl13_audit();
    `);

    assert.equal(
      (await postVendorProducts(
        authedReq("https://urmed.test/api/vendor/products", "POST", "tok-owner1", sampleProduct({
          tradeName: "Rollback Drug PG",
          strengthValue: "250",
        })),
      )).status,
      500,
    );

    const rbMfrReq = await db.queryOne(`
      SELECT id FROM manufacturer_change_requests WHERE status = 'pending' LIMIT 1
    `);
    if (rbMfrReq) {
      assert.equal(
        (await patchAdminManufacturers(
          authedReq("https://urmed.test/api/admin/manufacturers", "PATCH", "tok-admin", {
            id: rbMfrReq.id,
            action: "reject",
            reason: "Should rollback",
          }),
        )).status,
        500,
      );
    }

    await assert.rejects(
      saveProductCategory({ db, name: "Rollback Category", status: "active", actorProfileId: 1 }),
    );

    await db.execute(
      `DROP TRIGGER trg_abort_impl13_audit ON audit_events; DROP FUNCTION public.abort_impl13_audit();`,
    );

    assert.equal((await db.queryOne(`SELECT COUNT(*) AS "c" FROM products`)).c, prodCountBefore);
    assert.equal((await db.queryOne(`SELECT COUNT(*) AS "c" FROM manufacturers`)).c, mfrCountBefore);
    assert.equal((await db.queryOne(`SELECT COUNT(*) AS "c" FROM categories`)).c, catCountBefore);

    // Verify hash chain integrity for platform & tenant 10 audit chains
    for (const clause of ["vendor_id IS NULL", "vendor_id = 10"]) {
      const chain = await db.query(
        `SELECT previous_event_hash AS "prev", event_hash AS "curr" FROM audit_events WHERE ${clause} ORDER BY id`,
      );
      assert.ok(chain.rows.length >= 2);
      for (let i = 1; i < chain.rows.length; i += 1) {
        assert.equal(chain.rows[i].prev, chain.rows[i - 1].curr);
      }
    }
  });
});
