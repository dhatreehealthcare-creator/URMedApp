import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createPgPool, createPgPoolDbClient } from "../../db/index.ts";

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

const { GET: getMastersRoute, POST: postMastersRoute } = await import(
  "../../app/api/vendor/masters/route.ts"
);
const { GET: getSuppliersRoute } = await import(
  "../../app/api/vendor/suppliers/route.ts"
);
const { GET: getSupplierDetailRoute } = await import(
  "../../app/api/vendor/suppliers/[id]/route.ts"
);
const { GET: getSupplierPaymentsRoute, POST: postSupplierPaymentsRoute } = await import(
  "../../app/api/vendor/suppliers/[id]/payments/route.ts"
);
const { GET: getPurchasesRoute, POST: postPurchasesRoute } = await import(
  "../../app/api/purchases/route.ts"
);
const { GET: getPurchaseDetailRoute, POST: postPurchaseDetailRoute } = await import(
  "../../app/api/purchases/[id]/route.ts"
);
const { GET: getOperationsRoute, POST: postOperationsRoute } = await import(
  "../../app/api/vendor/operations/route.ts"
);
const { POST: postVendorManufacturers } = await import(
  "../../app/api/vendor/manufacturers/route.ts"
);
const { PATCH: patchAdminManufacturers } = await import(
  "../../app/api/admin/manufacturers/route.ts"
);
const { PurchaseTransitionError, receivePurchaseOrder } = await import(
  "../../lib/purchase-lifecycle.ts"
);
const { PurchaseLifecycleError, completeSupplierReturn, listReturnablePurchases } = await import(
  "../../lib/supplier-returns.ts"
);
const { SupplierPaymentError, recordSupplierPayment } = await import(
  "../../lib/supplier-payments.ts"
);

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";

const SUPABASE_URL = "https://supabase.procurement-pg-test.invalid";
const SUPABASE_ANON_KEY = "procurement-pg-test-anon-key";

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

function authedReq(url, method, token, body = undefined) {
  return new Request(url, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      "cf-ray": "ray-pg-impl-20",
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function futureDate(days) {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function pastDate(days) {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

test("PG-IMPL-20 Procurement, Suppliers, POs, GRN, Supplier Returns, Payments & GL Boundary on PostgreSQL 16", async (t) => {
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
  await pool.query(readFileSync("db/pg/0003_views.sql", "utf8"));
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

  for (const [tok, id, email, phone] of [
    ["tok-admin", "auth-admin", "admin@urmed.test", "+919000000001"],
    ["tok-owner-1", "auth-owner-1", "owner1@urmed.test", "+919000000004"],
    ["tok-buyer-1", "auth-buyer-1", "buyer1@urmed.test", "+919000000005"],
    ["tok-inv-1", "auth-inv-1", "inv1@urmed.test", "+919000000006"],
    ["tok-owner-2", "auth-owner-2", "owner2@urmed.test", "+919000000007"],
    ["tok-cust-1", "auth-cust-1", "cust1@urmed.test", "+919000000008"],
  ]) {
    mockUsers.set(tok, {
      id,
      email,
      phone,
      email_confirmed_at: "2026-09-01T00:00:00.000Z",
      phone_confirmed_at: "2026-09-01T00:00:00.000Z",
    });
  }

  await db.execute(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status)
    VALUES
      (1, 'auth-admin', 'admin', 'Admin One', 'admin@urmed.test', '9000000001', TRUE, TRUE, 'active'),
      (4, 'auth-owner-1', 'vendor', 'Owner One', 'owner1@urmed.test', '9000000004', TRUE, TRUE, 'active'),
      (5, 'auth-buyer-1', 'vendor', 'Procurement Staff', 'buyer1@urmed.test', '9000000005', TRUE, TRUE, 'active'),
      (6, 'auth-inv-1', 'vendor', 'Inventory Only Staff', 'inv1@urmed.test', '9000000006', TRUE, TRUE, 'active'),
      (7, 'auth-owner-2', 'vendor', 'Owner Two', 'owner2@urmed.test', '9000000007', TRUE, TRUE, 'active'),
      (8, 'auth-cust-1', 'customer', 'Customer One', 'cust1@urmed.test', '9000000008', TRUE, TRUE, 'active');

    INSERT INTO vendors (
      id, profile_id, business_name, owner_name, phone, email,
      gst_number, address, home_delivery, registration_status, approval_status, compliance_status
    )
    VALUES
      (10, 4, 'Jubilee Hub Pharmacy', 'Owner One', '9000000004', 'owner1@urmed.test', '36ABCDE1234F1Z5', 'Road No 36, Hyderabad', TRUE, 'submitted', 'approved', 'verified'),
      (11, 7, 'Hitech Second Pharmacy', 'Owner Two', '9000000007', 'owner2@urmed.test', '27FGHIJ5678K1Z2', 'Plot 12, Pune', TRUE, 'submitted', 'approved', 'verified');

    INSERT INTO vendor_staff (vendor_id, profile_id, staff_role, permissions_json, status)
    VALUES
      (10, 5, 'pharmacist_cashier', '["purchase.write","inventory.read","inventory.write"]'::jsonb, 'active'),
      (10, 6, 'delivery_coordinator', '[]'::jsonb, 'active');

    INSERT INTO vendor_licences (vendor_id, licence_number, form_type, issuing_authority, valid_from, valid_until, verification_status)
    VALUES
      (10, 'DL-TG-100', 'Form 20/21', 'TG DCA', '2025-01-01', '2029-12-31', 'verified'),
      (11, 'DL-MH-101', 'Form 20/21', 'MH FDA', '2025-01-01', '2029-12-31', 'verified');

    INSERT INTO pharmacists (vendor_id, profile_id, full_name, council_name, registration_number, valid_from, valid_until, verification_status, active)
    VALUES
      (10, 4, 'Owner One Pharm', 'TS Pharmacy Council', 'REG-100', '2025-01-01', '2029-12-31', 'verified', TRUE),
      (11, 7, 'Owner Two Pharm', 'MH Pharmacy Council', 'REG-101', '2025-01-01', '2029-12-31', 'verified', TRUE);

    INSERT INTO vendor_public_locations (vendor_id, label, address, latitude, longitude, pickup_enabled, service_enabled, service_radius_km, publication_status)
    VALUES
      (10, 'Jubilee Hub', 'Road No 36, Hyderabad', '17.431800', '78.407300', TRUE, TRUE, 5, 'published'),
      (11, 'Hitech Pharmacy', 'Plot 12, Pune', '18.590000', '73.740000', TRUE, TRUE, 5, 'published');

    INSERT INTO dosage_forms (id, code, slug, name, sort_order) VALUES (1, 'TAB', 'tablet', 'Tablet', 1);
    INSERT INTO categories (id, name) VALUES (1, 'Analgesics');

    SELECT setval(pg_get_serial_sequence('account_profiles', 'id'), 20, true);
    SELECT setval(pg_get_serial_sequence('vendors', 'id'), 20, true);
    SELECT setval(pg_get_serial_sequence('categories', 'id'), 10, true);
    SELECT setval(pg_get_serial_sequence('dosage_forms', 'id'), 10, true);
  `);

  const mReq = await postVendorManufacturers(
    authedReq("https://urmed.test/api/vendor/manufacturers", "POST", "tok-owner-1", {
      requestType: "new",
      proposedName: "Sun Med Labs",
    }),
  );
  assert.equal(mReq.status, 201);
  const mApp = await patchAdminManufacturers(
    authedReq("https://urmed.test/api/admin/manufacturers", "PATCH", "tok-admin", {
      id: (await mReq.json()).request.id,
      action: "approve",
      reason: "Verified incorporated manufacturer",
    }),
  );
  assert.equal(mApp.status, 200);
  const mfrId = (await mApp.json()).manufacturer.manufacturerId;

  await db.execute(
    `
      INSERT INTO products (
        id, legacy_id, category_id, name, normalized_name, manufacturer, manufacturer_id,
        dosage_form_id, gst_percent, hsn_code, drug_schedule, governance_status, active, source
      )
      VALUES
        (1, 5001, 1, 'Dolo 650mg Tablet', 'dolo 650mg tablet', 'Sun Med Labs', $1, 1, 12, '30049099', 'OTC', 'approved', TRUE, 'manual'),
        (2, 5002, 1, 'Azithral 500mg Tablet', 'azithral 500mg tablet', 'Sun Med Labs', $1, 1, 12, '30042099', 'OTC', 'approved', TRUE, 'manual')
    `,
    [mfrId],
  );
  await db.execute(`SELECT setval(pg_get_serial_sequence('products', 'id'), 10, true);`);

  const invoiceDate = pastDate(2);
  const receiptDate = pastDate(1);
  const expiry1 = futureDate(365);
  const expiry2 = futureDate(420);
  const mfg1 = pastDate(90);

  let intraSupplierId = 0;
  let interSupplierId = 0;
  let draftPoId = 0;
  let draftPoItem1Id = 0;
  let draftPoItem2Id = 0;
  let immediatePoId = 0;

  await t.test("1. Vendor masters: suppliers CRUD, manufacturer proposal & authorization", async () => {
    // Missing purchase.write permission or unauthenticated must fail
    assert.equal((await getMastersRoute(authedReq("https://urmed.test/api/vendor/masters", "GET", "tok-inv-1"))).status, 403);
    assert.equal((await getMastersRoute(authedReq("https://urmed.test/api/vendor/masters", "GET", "tok-cust-1"))).status, 403);
    assert.equal((await getMastersRoute(authedReq("https://urmed.test/api/vendor/masters", "GET", null))).status, 401);

    const createIntra = await postMastersRoute(
      authedReq("https://urmed.test/api/vendor/masters", "POST", "tok-buyer-1", {
        action: "supplier",
        businessName: "Telangana Med Distributors",
        contactName: "Ramesh Rao",
        phone: "9848012345",
        email: "tgdist@supplier.test",
        address: "Abids, Hyderabad",
        gstNumber: "36AAAAT1234T1Z9",
        drugLicenceNumber: "TG-20B-55",
      }),
    );
    assert.equal(createIntra.status, 201);
    const intraJson = await createIntra.json();
    assert.equal(intraJson.saved, true);
    intraSupplierId = intraJson.suppliers[0].id;

    // Duplicate supplier business name for same vendor -> 409
    const dupRes = await postMastersRoute(
      authedReq("https://urmed.test/api/vendor/masters", "POST", "tok-owner-1", {
        action: "supplier",
        businessName: "Telangana Med Distributors",
        contactName: "Duplicate Contact",
        phone: "9848012346",
      }),
    );
    assert.equal(dupRes.status, 409);

    // Update intra supplier cleanly
    const updateIntra = await postMastersRoute(
      authedReq("https://urmed.test/api/vendor/masters", "POST", "tok-owner-1", {
        action: "supplier",
        id: intraSupplierId,
        businessName: "Telangana Med Distributors",
        contactName: "Ramesh K Rao",
        phone: "9848012345",
        email: "tgdist@supplier.test",
        address: "Koti, Hyderabad",
        gstNumber: "36AAAAT1234T1Z9",
        drugLicenceNumber: "TG-20B-55",
        status: "active",
      }),
    );
    assert.equal(updateIntra.status, 201);
    assert.equal((await updateIntra.json()).suppliers[0].contactName, "Ramesh K Rao");

    // Second (interstate) supplier with special characters in name for LIKE escape coverage
    const createInter = await postMastersRoute(
      authedReq("https://urmed.test/api/vendor/masters", "POST", "tok-owner-1", {
        action: "supplier",
        businessName: "Pune 100%_Direct Pharma",
        contactName: "Sneha Kulkarni",
        phone: "9820011223",
        email: "pune@supplier.test",
        gstNumber: "27AAAAP5678P1Z1",
      }),
    );
    assert.equal(createInter.status, 201);
    const interJson = await createInter.json();
    interSupplierId = interJson.suppliers.find((s) => s.businessName === "Pune 100%_Direct Pharma").id;

    // Propose new manufacturer via legacy masters action
    const propNew = await postMastersRoute(
      authedReq("https://urmed.test/api/vendor/masters", "POST", "tok-owner-1", {
        action: "manufacturer",
        name: "Deccan Bio Remedies",
      }),
    );
    assert.equal(propNew.status, 201);

    // Proposing existing canonical manufacturer rejects cleanly (409)
    const propDup = await postMastersRoute(
      authedReq("https://urmed.test/api/vendor/masters", "POST", "tok-owner-1", {
        action: "manufacturer",
        name: "Sun Med Labs",
      }),
    );
    assert.equal(propDup.status, 409);

    const mastersList = await (await getMastersRoute(authedReq("https://urmed.test/api/vendor/masters?q=sun", "GET", "tok-owner-1"))).json();
    assert.equal(mastersList.suppliers.length, 2);
    assert.equal(mastersList.manufacturers[0].name, "Sun Med Labs");
    assert.equal(mastersList.manufacturers[0].linkedProducts, 2);
  });

  await t.test("2. Draft PO lifecycle, approval, cancellation, partial & full GRN, stock_ledger & GST", async () => {
    const createDraftRes = await postPurchasesRoute(
      authedReq("https://urmed.test/api/purchases", "POST", "tok-buyer-1", {
        workflow: "draft",
        supplierId: intraSupplierId,
        invoiceNumber: "INV-TG-001",
        invoiceDate,
        items: [
          {
            legacyId: 5001,
            batchNumber: "DOLO-PG-01",
            expiryDate: expiry1,
            manufacturingDate: mfg1,
            dosage: "650mg",
            quantity: 10,
            freeQuantity: 2,
            purchasePrice: 20,
            salePrice: 28,
            mrp: 30,
            gstPercent: 12,
          },
          {
            legacyId: 5002,
            batchNumber: "AZI-PG-01",
            expiryDate: expiry2,
            dosage: "500mg",
            quantity: 5,
            freeQuantity: 0,
            purchasePrice: 40,
            salePrice: 55,
            mrp: 60,
            gstPercent: 12,
          },
        ],
      }),
    );
    assert.equal(createDraftRes.status, 201);
    const createdJson = await createDraftRes.json();
    assert.equal(createdJson.status, "draft");
    draftPoId = createdJson.purchaseOrderId;

    // Duplicate invoice number (even mixed case) -> 409
    const dupInvRes = await postPurchasesRoute(
      authedReq("https://urmed.test/api/purchases", "POST", "tok-owner-1", {
        workflow: "draft",
        supplierId: intraSupplierId,
        invoiceNumber: "inv-tg-001",
        invoiceDate,
        items: [
          {
            legacyId: 5001,
            batchNumber: "DOLO-PG-02",
            expiryDate: expiry1,
            quantity: 1,
            purchasePrice: 20,
            salePrice: 28,
            mrp: 30,
            gstPercent: 12,
          },
        ],
      }),
    );
    assert.equal(dupInvRes.status, 409);

    // Cross-vendor isolation on purchase detail
    assert.equal(
      (await getPurchaseDetailRoute(authedReq(`https://urmed.test/api/purchases/${draftPoId}`, "GET", "tok-owner-2"), {
        params: Promise.resolve({ id: String(draftPoId) }),
      })).status,
      404,
    );

    const detailBefore = await (
      await getPurchaseDetailRoute(authedReq(`https://urmed.test/api/purchases/${draftPoId}`, "GET", "tok-owner-1"), {
        params: Promise.resolve({ id: String(draftPoId) }),
      })
    ).json();
    assert.equal(detailBefore.purchase.subtotalPaise, 40000);
    assert.equal(detailBefore.purchase.taxPaise, 4800);
    assert.equal(detailBefore.purchase.totalPaise, 44800);
    draftPoItem1Id = detailBefore.purchase.items[0].id;
    draftPoItem2Id = detailBefore.purchase.items[1].id;

    // Receive before approval must fail cleanly
    const receiveBeforeApprove = await postPurchaseDetailRoute(
      authedReq(`https://urmed.test/api/purchases/${draftPoId}`, "POST", "tok-owner-1", {
        action: "receive",
        receivedOn: receiptDate,
        items: [{ purchaseOrderItemId: draftPoItem1Id, quantity: 5, freeQuantity: 0 }],
      }),
      { params: Promise.resolve({ id: String(draftPoId) }) },
    );
    assert.equal(receiveBeforeApprove.status, 409);

    // Approve PO
    const approveRes = await postPurchaseDetailRoute(
      authedReq(`https://urmed.test/api/purchases/${draftPoId}`, "POST", "tok-owner-1", {
        action: "approve",
      }),
      { params: Promise.resolve({ id: String(draftPoId) }) },
    );
    assert.equal(approveRes.status, 200);
    assert.equal((await approveRes.json()).purchase.status, "approved");

    // Partial GRN (6 paid + 1 free on line 1)
    const partialGrn = await postPurchaseDetailRoute(
      authedReq(`https://urmed.test/api/purchases/${draftPoId}`, "POST", "tok-owner-1", {
        action: "receive",
        receivedOn: receiptDate,
        notes: "Partial batch 1",
        idempotencyKey: "grn-pg-partial-1",
        items: [{ purchaseOrderItemId: draftPoItem1Id, quantity: 6, freeQuantity: 1 }],
      }),
      { params: Promise.resolve({ id: String(draftPoId) }) },
    );
    assert.equal(partialGrn.status, 200);
    const partialJson = await partialGrn.json();
    assert.equal(partialJson.purchase.status, "partially_received");
    assert.equal(partialJson.purchase.receipts.length, 1);

    // Replay same partial GRN with identical idempotency key (no duplicate GRN / stock)
    const replayPartial = await receivePurchaseOrder({
      db,
      vendorId: 10,
      actorProfileId: 4,
      purchaseOrderId: draftPoId,
      receivedOn: receiptDate,
      notes: "Partial batch 1",
      idempotencyKey: "grn-pg-partial-1",
      items: [{ purchaseOrderItemId: draftPoItem1Id, quantity: 6, freeQuantity: 1 }],
    });
    assert.equal(replayPartial.replayed, true);

    // Mismatched payload with same idempotencyKey -> 409
    await assert.rejects(
      () =>
        receivePurchaseOrder({
          db,
          vendorId: 10,
          actorProfileId: 4,
          purchaseOrderId: draftPoId,
          receivedOn: receiptDate,
          notes: "Changed payload",
          idempotencyKey: "grn-pg-partial-1",
          items: [{ purchaseOrderItemId: draftPoItem1Id, quantity: 6, freeQuantity: 1 }],
        }),
      (err) => err instanceof PurchaseTransitionError && err.status === 409,
    );

    // Complete remaining GRN (4 paid + 1 free on line 1, 5 paid on line 2)
    const finalGrn = await postPurchaseDetailRoute(
      authedReq(`https://urmed.test/api/purchases/${draftPoId}`, "POST", "tok-owner-1", {
        action: "receive",
        receivedOn: receiptDate,
        notes: "Final delivery",
        idempotencyKey: "grn-pg-final-2",
        items: [
          { purchaseOrderItemId: draftPoItem1Id, quantity: 4, freeQuantity: 1 },
          { purchaseOrderItemId: draftPoItem2Id, quantity: 5, freeQuantity: 0 },
        ],
      }),
      { params: Promise.resolve({ id: String(draftPoId) }) },
    );
    assert.equal(finalGrn.status, 200);
    const finalJson = await finalGrn.json();
    assert.equal(finalJson.purchase.status, "received");
    assert.equal(finalJson.purchase.receipts.length, 2);

    const inv1 = await db.queryOne(
      `SELECT quantity, free_quantity AS "freeQuantity" FROM pharmacy_inventory
       WHERE vendor_id = 10 AND product_id = 1 AND batch_number = 'DOLO-PG-01'`,
    );
    assert.equal(Number(inv1.quantity), 12);
    assert.equal(Number(inv1.freeQuantity), 2);

    const ledgerRows = (
      await db.query(
        `SELECT account_code AS "accountCode", SUM(debit_paise)::bigint AS debit, SUM(credit_paise)::bigint AS credit
         FROM ledger_entries
         WHERE vendor_id = 10 AND reference_type = 'purchase_receipt'
         GROUP BY account_code`,
      )
    ).rows;
    const ledgerByAcct = new Map(ledgerRows.map((r) => [r.accountCode, { debit: Number(r.debit), credit: Number(r.credit) }]));
    assert.equal(ledgerByAcct.get("PURCHASES").debit, 40000);
    assert.equal(ledgerByAcct.get("GST_INPUT").debit, 4800);
    assert.equal(ledgerByAcct.get("ACCOUNTS_PAYABLE").credit, 44800);

    // Check intrastate CGST/SGST split recorded on purchase_receipts
    const grnTax = await db.queryOne(
      `SELECT SUM(cgst_paise)::bigint AS cgst, SUM(sgst_paise)::bigint AS sgst, SUM(igst_paise)::bigint AS igst
       FROM purchase_receipts WHERE purchase_order_id = $1`,
      [draftPoId],
    );
    assert.equal(Number(grnTax.cgst), 2400);
    assert.equal(Number(grnTax.sgst), 2400);
    assert.equal(Number(grnTax.igst), 0);

    const listPurchasesRes = await getPurchasesRoute(
      authedReq("https://urmed.test/api/purchases", "GET", "tok-buyer-1"),
    );
    assert.equal(listPurchasesRes.status, 200);
    const listPurchasesJson = await listPurchasesRes.json();
    const listedDraftPo = listPurchasesJson.purchases.find((p) => p.id === draftPoId);
    assert.equal(listedDraftPo.status, "received");
    assert.equal(listedDraftPo.lineCount, 2);
    assert.equal(listedDraftPo.orderedUnitCount, 17);
    assert.equal(listedDraftPo.receivedUnitCount, 17);
    assert.ok(listPurchasesJson.ledger.length >= 3);

    // Also verify draft -> cancel PO lifecycle
    const cancelDraftRes = await postPurchasesRoute(
      authedReq("https://urmed.test/api/purchases", "POST", "tok-owner-1", {
        workflow: "draft",
        supplierId: intraSupplierId,
        invoiceNumber: "INV-TG-CANCEL",
        invoiceDate,
        items: [
          {
            legacyId: 5001,
            batchNumber: "DOLO-CANCEL",
            expiryDate: expiry1,
            quantity: 1,
            purchasePrice: 20,
            salePrice: 28,
            mrp: 30,
            gstPercent: 12,
          },
        ],
      }),
    );
    const cancelPoId = (await cancelDraftRes.json()).purchaseOrderId;
    const cancelledRes = await postPurchaseDetailRoute(
      authedReq(`https://urmed.test/api/purchases/${cancelPoId}`, "POST", "tok-owner-1", {
        action: "cancel",
        reason: "Ordered wrong strength by mistake",
      }),
      { params: Promise.resolve({ id: String(cancelPoId) }) },
    );
    assert.equal(cancelledRes.status, 200);
    assert.equal((await cancelledRes.json()).purchase.status, "cancelled");

    // Immediate receipt workflow + interstate IGST supplier
    const immRes = await postPurchasesRoute(
      authedReq("https://urmed.test/api/purchases", "POST", "tok-owner-1", {
        workflow: "immediate_receipt",
        supplierId: interSupplierId,
        invoiceNumber: "INV-MH-001",
        invoiceDate,
        items: [
          {
            legacyId: 5001,
            batchNumber: "DOLO-MH-01",
            expiryDate: expiry1,
            quantity: 10,
            freeQuantity: 0,
            purchasePrice: 20,
            salePrice: 28,
            mrp: 30,
            gstPercent: 12,
          },
        ],
      }),
    );
    assert.equal(immRes.status, 201);
    const immJson = await immRes.json();
    assert.equal(immJson.status, "received");
    immediatePoId = immJson.purchaseOrderId;

    const poTax = await db.queryOne(
      `SELECT supply_type AS "supplyType", cgst_paise AS cgst, sgst_paise AS sgst, igst_paise AS igst
       FROM purchase_orders WHERE id = $1`,
      [immediatePoId],
    );
    assert.equal(poTax.supplyType, "interstate");
    assert.equal(Number(poTax.cgst), 0);
    assert.equal(Number(poTax.sgst), 0);
    assert.equal(Number(poTax.igst), 2400);

    // Purchasing into an existing active non-zero batch with a different purchase price rejects cleanly (409)
    const costConflictDraft = await postPurchasesRoute(
      authedReq("https://urmed.test/api/purchases", "POST", "tok-owner-1", {
        workflow: "immediate_receipt",
        supplierId: intraSupplierId,
        invoiceNumber: "INV-COST-CONFLICT",
        invoiceDate,
        items: [
          {
            legacyId: 5001,
            batchNumber: "DOLO-MH-01",
            expiryDate: expiry1,
            quantity: 2,
            purchasePrice: 22,
            salePrice: 28,
            mrp: 30,
            gstPercent: 12,
          },
        ],
      }),
    );
    assert.equal(costConflictDraft.status, 409);
  });

  await t.test("3. Concurrent GRN & idempotency serialization + active batch bounds", async () => {
    const racePoRes = await postPurchasesRoute(
      authedReq("https://urmed.test/api/purchases", "POST", "tok-owner-1", {
        workflow: "draft",
        supplierId: intraSupplierId,
        invoiceNumber: "INV-RACE-001",
        invoiceDate,
        items: [
          {
            legacyId: 5002,
            batchNumber: "AZI-RACE-01",
            expiryDate: expiry2,
            quantity: 10,
            freeQuantity: 0,
            purchasePrice: 40,
            salePrice: 55,
            mrp: 60,
            gstPercent: 12,
          },
        ],
      }),
    );
    const racePoId = (await racePoRes.json()).purchaseOrderId;
    await postPurchaseDetailRoute(
      authedReq(`https://urmed.test/api/purchases/${racePoId}`, "POST", "tok-owner-1", { action: "approve" }),
      { params: Promise.resolve({ id: String(racePoId) }) },
    );
    const raceItem = await db.queryOne(`SELECT id FROM purchase_order_items WHERE purchase_order_id = $1`, [racePoId]);

    // 4 concurrent requests with identical idempotencyKey -> 1 creates, 3 replay
    const idemRace = await Promise.all(
      Array.from({ length: 4 }, () =>
        receivePurchaseOrder({
          db,
          vendorId: 10,
          actorProfileId: 4,
          purchaseOrderId: racePoId,
          receivedOn: receiptDate,
          idempotencyKey: "race-idem-key-1",
          items: [{ purchaseOrderItemId: raceItem.id, quantity: 6, freeQuantity: 0 }],
        }),
      ),
    );
    assert.equal(idemRace.filter((r) => !r.replayed).length, 1);
    assert.equal(idemRace.filter((r) => r.replayed).length, 3);
    assert.equal(new Set(idemRace.map((r) => r.receiptId)).size, 1);

    // 4 concurrent requests WITHOUT shared idempotencyKey for qty 4 (remaining is only 4) -> 1 wins, 3 fail cleanly
    const qtyRace = await Promise.allSettled(
      Array.from({ length: 4 }, (_, idx) =>
        receivePurchaseOrder({
          db,
          vendorId: 10,
          actorProfileId: 4,
          purchaseOrderId: racePoId,
          receivedOn: receiptDate,
          idempotencyKey: `race-qty-key-${idx}`,
          items: [{ purchaseOrderItemId: raceItem.id, quantity: 4, freeQuantity: 0 }],
        }),
      ),
    );
    assert.equal(qtyRace.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(qtyRace.filter((r) => r.status === "rejected").length, 3);

    const invRace = await db.queryOne(
      `SELECT quantity FROM pharmacy_inventory WHERE vendor_id = 10 AND product_id = 2 AND batch_number = 'AZI-RACE-01'`,
    );
    assert.equal(Number(invRace.quantity), 10);
  });

  await t.test("4. Supplier returns: paid/free stock reversal, GST split, concurrency & operations deferred boundary", async () => {
    const returnable = await listReturnablePurchases(db, 10);
    assert.ok(returnable.some((item) => item.purchaseOrderItemId === draftPoItem1Id));

    // Return 2 paid + 1 free units of draftPoItem1Id via /api/vendor/operations
    const sretRes = await postOperationsRoute(
      authedReq("https://urmed.test/api/vendor/operations", "POST", "tok-buyer-1", {
        action: "supplier_return",
        purchaseOrderItemId: draftPoItem1Id,
        quantity: 2,
        freeQuantity: 1,
        reason: "Damaged outer strip packaging on two paid + one free",
        idempotencyKey: "sret-pg-key-1",
      }),
    );
    assert.equal(sretRes.status, 201);
    const sretJson = await sretRes.json();
    assert.equal(sretJson.created, true);
    assert.equal(sretJson.taxablePaise, 4000);
    assert.equal(sretJson.taxPaise, 480);
    assert.equal(sretJson.totalPaise, 4480);
    assert.equal(sretJson.freeQuantity, 1);

    const invAfterRet = await db.queryOne(
      `SELECT quantity, free_quantity AS "freeQuantity" FROM pharmacy_inventory
       WHERE vendor_id = 10 AND product_id = 1 AND batch_number = 'DOLO-PG-01'`,
    );
    assert.equal(Number(invAfterRet.quantity), 9); // 12 - (2 + 1)
    assert.equal(Number(invAfterRet.freeQuantity), 1); // 2 - 1

    // Concurrent idempotent supplier return replay + over-return guard
    const concurrentRet = await Promise.all(
      Array.from({ length: 3 }, () =>
        completeSupplierReturn({
          db,
          vendorId: 10,
          actorProfileId: 4,
          purchaseOrderItemId: draftPoItem2Id,
          quantity: 1,
          freeQuantity: 0,
          reason: "Concurrent debit note test return",
          idempotencyKey: "sret-concurrent-1",
        }),
      ),
    );
    assert.equal(concurrentRet.filter((r) => !r.replayed).length, 1);
    assert.equal(concurrentRet.filter((r) => r.replayed).length, 2);

    // Excess return exceeds remaining paid/free stock -> 409
    await assert.rejects(
      () =>
        completeSupplierReturn({
          db,
          vendorId: 10,
          actorProfileId: 4,
          purchaseOrderItemId: draftPoItem1Id,
          quantity: 1,
          freeQuantity: 5,
          reason: "Exceeds remaining free units",
        }),
      (err) => err instanceof PurchaseLifecycleError && err.status === 409,
    );

    // Sales-return action on /api/vendor/operations is migrated in PG-IMPL-21 and rejects empty return payloads with 400 (not 501)
    const migratedReturnCheck = await postOperationsRoute(
      authedReq("https://urmed.test/api/vendor/operations", "POST", "tok-owner-1", {
        action: "return",
      }),
    );
    assert.equal(migratedReturnCheck.status, 400);

    // Operations GET loads supplierReturns + returnablePurchases cleanly via PG
    const opsGet = await getOperationsRoute(
      authedReq("https://urmed.test/api/vendor/operations", "GET", "tok-owner-1"),
    );
    assert.equal(opsGet.status, 200);
    const opsJson = await opsGet.json();
    assert.ok(opsJson.supplierReturns.length >= 2);
    assert.ok(opsJson.returnablePurchases.length >= 1);
  });

  await t.test("5. Supplier directory search/sort, supplier detail & supplier payments", async () => {
    // Escaped LIKE query matches 'Pune 100%_Direct Pharma' literally without matching other rows
    const dirRes = await getSuppliersRoute(
      authedReq("https://urmed.test/api/vendor/suppliers?q=100%25_&sort=payable_high", "GET", "tok-buyer-1"),
    );
    assert.equal(dirRes.status, 200);
    const dirJson = await dirRes.json();
    assert.equal(dirJson.suppliers.length, 1);
    assert.equal(dirJson.suppliers[0].businessName, "Pune 100%_Direct Pharma");
    assert.equal(Number(dirJson.suppliers[0].grossPurchasePaise), 22400);
    assert.equal(Number(dirJson.suppliers[0].payablePaise), 22400);

    // Supplier detail route for intraSupplierId (gross 44800 + racePo 44800 = 89600; returns 4480 + 4480 = 8960 -> payable 80640)
    const detailRes = await getSupplierDetailRoute(
      authedReq(`https://urmed.test/api/vendor/suppliers/${intraSupplierId}`, "GET", "tok-owner-1"),
      { params: Promise.resolve({ id: String(intraSupplierId) }) },
    );
    assert.equal(detailRes.status, 200);
    const detailJson = await detailRes.json();
    assert.equal(detailJson.summary.purchaseCount, 2);
    assert.equal(detailJson.summary.returnCount, 2);
    assert.equal(Number(detailJson.summary.payablePaise), 80640);
    assert.ok(detailJson.purchases[0].itemPreview.length > 0);
    assert.ok(detailJson.ledger.length >= 4);

    // Cross-vendor isolation on supplier detail & payments
    assert.equal(
      (
        await getSupplierDetailRoute(
          authedReq(`https://urmed.test/api/vendor/suppliers/${intraSupplierId}`, "GET", "tok-owner-2"),
          { params: Promise.resolve({ id: String(intraSupplierId) }) },
        )
      ).status,
      404,
    );

    // List payables before settlement: draftPo outstanding = 44800 - 8960 = 35840
    const payListBefore = await (
      await getSupplierPaymentsRoute(
        authedReq(`https://urmed.test/api/vendor/suppliers/${intraSupplierId}/payments`, "GET", "tok-owner-1"),
        { params: Promise.resolve({ id: String(intraSupplierId) }) },
      )
    ).json();
    const draftPayable = payListBefore.payables.find((p) => p.purchaseOrderId === draftPoId);
    assert.equal(Number(draftPayable.outstandingPaise), 35840);

    // Partial payment (20000 paise) + concurrent full settlement race
    const pay1 = await postSupplierPaymentsRoute(
      authedReq(`https://urmed.test/api/vendor/suppliers/${intraSupplierId}/payments`, "POST", "tok-buyer-1", {
        purchaseOrderId: draftPoId,
        amountPaise: 20000,
        paymentMode: "bank_transfer",
        referenceNumber: "UTR-PG-2001",
        paymentDate: receiptDate,
        idempotencyKey: "spay-pg-key-1",
      }),
      { params: Promise.resolve({ id: String(intraSupplierId) }) },
    );
    assert.equal(pay1.status, 201);

    // Idempotent replay -> 200 replayed
    const pay1Replay = await postSupplierPaymentsRoute(
      authedReq(`https://urmed.test/api/vendor/suppliers/${intraSupplierId}/payments`, "POST", "tok-buyer-1", {
        purchaseOrderId: draftPoId,
        amountPaise: 20000,
        paymentMode: "bank_transfer",
        referenceNumber: "UTR-PG-2001",
        paymentDate: receiptDate,
        idempotencyKey: "spay-pg-key-1",
      }),
      { params: Promise.resolve({ id: String(intraSupplierId) }) },
    );
    assert.equal(pay1Replay.status, 200);
    assert.equal((await pay1Replay.json()).replayed, true);

    // Concurrent settlement for remaining 15840 -> exact 1 wins, 2 reject cleanly
    const settleRace = await Promise.allSettled(
      Array.from({ length: 3 }, (_, idx) =>
        recordSupplierPayment({
          db,
          vendorId: 10,
          supplierId: intraSupplierId,
          actorProfileId: 4,
          body: {
            purchaseOrderId: draftPoId,
            amountPaise: 15840,
            paymentMode: "upi",
            referenceNumber: `UPI-PG-200${idx}`,
            paymentDate: receiptDate,
            idempotencyKey: `spay-race-key-${idx}`,
          },
        }),
      ),
    );
    assert.equal(settleRace.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(settleRace.filter((r) => r.status === "rejected").length, 2);

    const poAfterSettle = await db.queryOne(
      `SELECT paid_paise AS "paidPaise", payment_status AS "paymentStatus" FROM purchase_orders WHERE id = $1`,
      [draftPoId],
    );
    assert.equal(Number(poAfterSettle.paidPaise), 35840);
    assert.equal(poAfterSettle.paymentStatus, "paid");
  });

  await t.test("6. Rollback atomicity on audit failure, hash chain & GL-enabled fail-closed guards", async () => {
    // Prepare fresh approved PO for rollback + GL tests
    const prepPoRes = await postPurchasesRoute(
      authedReq("https://urmed.test/api/purchases", "POST", "tok-owner-1", {
        workflow: "draft",
        supplierId: interSupplierId,
        invoiceNumber: "INV-MH-ROLLBACK",
        invoiceDate,
        items: [
          {
            legacyId: 5002,
            batchNumber: "AZI-ROLLBACK-01",
            expiryDate: expiry2,
            quantity: 4,
            purchasePrice: 40,
            salePrice: 55,
            mrp: 60,
            gstPercent: 12,
          },
        ],
      }),
    );
    const prepPoId = (await prepPoRes.json()).purchaseOrderId;
    await postPurchaseDetailRoute(
      authedReq(`https://urmed.test/api/purchases/${prepPoId}`, "POST", "tok-owner-1", { action: "approve" }),
      { params: Promise.resolve({ id: String(prepPoId) }) },
    );

    const { rows: beforeInv } = await db.query(
      `SELECT COUNT(*)::int AS cnt FROM pharmacy_inventory WHERE vendor_id = 10 AND batch_number = 'AZI-ROLLBACK-01'`,
    );
    assert.equal(beforeInv[0].cnt, 0);

    await db.execute(`
      CREATE OR REPLACE FUNCTION test_abort_procurement_audit() RETURNS trigger AS $$
      BEGIN
        IF NEW.vendor_id = 10 THEN
          RAISE EXCEPTION 'simulated_procurement_audit_failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      CREATE TRIGGER trg_test_abort_procurement_audit
      BEFORE INSERT ON audit_events
      FOR EACH ROW EXECUTE FUNCTION test_abort_procurement_audit();
    `);

    // 6a. Supplier creation rolls back
    const abortedSup = await postMastersRoute(
      authedReq("https://urmed.test/api/vendor/masters", "POST", "tok-owner-1", {
        action: "supplier",
        businessName: "Rolled Back Supplier",
        contactName: "Nobody",
        phone: "9999988888",
      }),
    );
    assert.equal(abortedSup.status, 500);
    assert.equal(
      (await db.queryOne(`SELECT id FROM suppliers WHERE vendor_id = 10 AND business_name = 'Rolled Back Supplier'`)),
      null,
    );

    // 6b. Purchase receipt rolls back
    const prepItem = await db.queryOne(`SELECT id FROM purchase_order_items WHERE purchase_order_id = $1`, [prepPoId]);
    await assert.rejects(
      () =>
        receivePurchaseOrder({
          db,
          vendorId: 10,
          actorProfileId: 4,
          purchaseOrderId: prepPoId,
          receivedOn: receiptDate,
          idempotencyKey: "grn-rollback-1",
          items: [{ purchaseOrderItemId: prepItem.id, quantity: 4, freeQuantity: 0 }],
        }),
      /simulated_procurement_audit_failure/,
    );
    assert.equal(
      (await db.queryOne(`SELECT id FROM purchase_receipts WHERE purchase_order_id = $1`, [prepPoId])),
      null,
    );
    assert.equal(
      (await db.queryOne(`SELECT status FROM purchase_orders WHERE id = $1`, [prepPoId])).status,
      "approved",
    );

    // 6c. Supplier return & supplier payment roll back
    await assert.rejects(
      () =>
        completeSupplierReturn({
          db,
          vendorId: 10,
          actorProfileId: 4,
          purchaseOrderItemId: draftPoItem2Id,
          quantity: 1,
          reason: "Should roll back return",
          idempotencyKey: "sret-rollback-1",
        }),
      /simulated_procurement_audit_failure/,
    );
    assert.equal(
      (await db.queryOne(`SELECT id FROM supplier_returns WHERE vendor_id = 10 AND idempotency_key = 'sret-rollback-1'`)),
      null,
    );

    await assert.rejects(
      () =>
        recordSupplierPayment({
          db,
          vendorId: 10,
          supplierId: interSupplierId,
          actorProfileId: 4,
          body: {
            purchaseOrderId: immediatePoId,
            amountPaise: 5000,
            paymentMode: "cash",
            paymentDate: receiptDate,
            idempotencyKey: "spay-rollback-1",
          },
        }),
      /simulated_procurement_audit_failure/,
    );
    assert.equal(
      (await db.queryOne(`SELECT id FROM supplier_payments WHERE vendor_id = 10 AND idempotency_key = 'spay-rollback-1'`)),
      null,
    );

    await db.execute(`
      DROP TRIGGER trg_test_abort_procurement_audit ON audit_events;
      DROP FUNCTION test_abort_procurement_audit();
    `);

    // Verify vendor 10 audit chain integrity (previous_event_hash links continuously)
    const { rows: vendor10Audits } = await db.query(
      `SELECT id, previous_event_hash AS "previousEventHash", event_hash AS "eventHash"
       FROM audit_events
       WHERE vendor_id = 10
       ORDER BY id`,
    );
    assert.ok(vendor10Audits.length >= 10);
    for (let i = 1; i < vendor10Audits.length; i += 1) {
      assert.equal(vendor10Audits[i].previousEventHash, vendor10Audits[i - 1].eventHash);
    }

    // GL-enabled fail-closed guard: enabling GL must block PG GRN, supplier return & supplier payment with 409 and 0 journal_entries
    await db.execute(`
      INSERT INTO accounting_cutover_configs (
        entity_scope, vendor_id, cutover_date, gl_enabled, approved_by_profile_id, approval_note, activated_at
      )
      VALUES ('vendor', 10, '2026-12-01', TRUE, 1, 'PG-IMPL-20 GL guard test', NOW())
    `);

    await assert.rejects(
      () =>
        receivePurchaseOrder({
          db,
          vendorId: 10,
          actorProfileId: 4,
          purchaseOrderId: prepPoId,
          receivedOn: receiptDate,
          idempotencyKey: "grn-gl-blocked-1",
          items: [{ purchaseOrderItemId: prepItem.id, quantity: 4, freeQuantity: 0 }],
        }),
      (err) => err instanceof PurchaseTransitionError && err.status === 409,
    );

    await assert.rejects(
      () =>
        completeSupplierReturn({
          db,
          vendorId: 10,
          actorProfileId: 4,
          purchaseOrderItemId: draftPoItem2Id,
          quantity: 1,
          reason: "Blocked when GL enabled",
          idempotencyKey: "sret-gl-blocked-1",
        }),
      (err) => err instanceof PurchaseLifecycleError && err.status === 409,
    );

    await assert.rejects(
      () =>
        recordSupplierPayment({
          db,
          vendorId: 10,
          supplierId: interSupplierId,
          actorProfileId: 4,
          body: {
            purchaseOrderId: immediatePoId,
            amountPaise: 5000,
            paymentMode: "cash",
            paymentDate: receiptDate,
            idempotencyKey: "spay-gl-blocked-1",
          },
        }),
      (err) => err instanceof SupplierPaymentError && err.status === 409,
    );

    const jeCount = await db.queryOne(`SELECT COUNT(*)::int AS cnt FROM journal_entries`);
    assert.equal(jeCount.cnt, 0);
  });
});
