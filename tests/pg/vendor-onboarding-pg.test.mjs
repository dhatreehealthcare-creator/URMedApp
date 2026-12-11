import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createPgPool, createPgPoolDbClient } from "../../db/index.ts";
import {
  currentOperationalVendorExists,
  currentOperationalVendorPredicate,
  isVendorOperational,
  pgOperationalVendorExists,
  pgOperationalVendorPredicate,
} from "../../lib/operational-vendor.ts";
import { sha256 } from "../../lib/test-auth.ts";
import {
  ComplianceReviewError,
  reviewVendorCompliance,
} from "../../lib/vendor-compliance-review.ts";
import {
  BankAccountReviewError,
  reviewVendorBankAccount,
} from "../../lib/bank-account-review.ts";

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

const { GET: getSetupRoute, POST: postSetupRoute } = await import(
  "../../app/api/vendor/setup/route.ts"
);
const { GET: getRegStatusRoute } = await import(
  "../../app/api/vendor/registration/status/route.ts"
);
const { GET: getPublicLocationRoute, POST: postPublicLocationRoute } = await import(
  "../../app/api/vendor/public-location/route.ts"
);
const { GET: getVendorOpsRoute, POST: postVendorOpsRoute } = await import(
  "../../app/api/vendor/operations/route.ts"
);
const { GET: getAdminComplianceRoute, POST: postAdminComplianceRoute } = await import(
  "../../app/api/admin/vendor-compliance/route.ts"
);

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";

const SUPABASE_URL = "https://supabase.vendor-pg-test.invalid";
const SUPABASE_ANON_KEY = "vendor-pg-test-anon-key";
const ENCRYPTION_KEY = "pg-impl-10-vendor-encryption-secret-32chars";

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

test("PG-IMPL-10 Vendor Onboarding, Compliance, Bank Review, Public Location & Operational Eligibility on PostgreSQL 16", async (t) => {
  const pool = createPgPool(DATABASE_URL, 8);
  // Dropping the test database at the end closes idle connections; that is not a failure of the test.
  pool.on("error", () => {});
  const db = createPgPoolDbClient(pool, { ownsPool: true });

  const prevUsePg = process.env.URMED_USE_POSTGRES;
  const prevDbUrl = process.env.DATABASE_URL;
  const prevD1 = globalThis.__URMED_D1__;
  const prevRuntime = globalThis.__URMED_RUNTIME__;
  const prevFetch = globalThis.fetch;

  const mockUsers = new Map();

  t.after(async () => {
    if (prevUsePg === undefined) delete process.env.URMED_USE_POSTGRES;
    else process.env.URMED_USE_POSTGRES = prevUsePg;

    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;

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

  // Poison D1 binding to prove zero D1 calls in PG mode
  delete globalThis.__URMED_D1__;
  process.env.URMED_USE_POSTGRES = "1";
  process.env.DATABASE_URL = DATABASE_URL;
  globalThis.__URMED_RUNTIME__ = {
    APP_STAGE: "testing",
    SUPABASE_URL,
    SUPABASE_ANON_KEY,
    DATA_ENCRYPTION_KEY: ENCRYPTION_KEY,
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

  const docHash = await sha256("dummy-pdf");

  // Seed profiles, vendors (one draft onboarding #10, one other #11 with phone conflict), documents, products, inventory
  await db.execute(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status)
    VALUES
      (1, 'auth-admin', 'admin', 'Admin Reviewer', 'admin@urmed.test', '9000000001', TRUE, TRUE, 'active'),
      (2, 'auth-owner-10', 'vendor', 'Draft Owner', 'owner10@urmed.test', '9876500010', TRUE, TRUE, 'active'),
      (3, 'auth-owner-11', 'vendor', 'Other Owner', 'owner11@urmed.test', '9876500011', TRUE, TRUE, 'active'),
      (4, 'auth-customer', 'customer', 'Cust User', 'cust@urmed.test', '9876500012', TRUE, TRUE, 'active'),
      (5, 'auth-staff-10', 'vendor', 'Counter Staff', 'staff10@urmed.test', '9876500013', TRUE, TRUE, 'active');

    INSERT INTO vendors (id, profile_id, business_name, owner_name, phone, email, registration_status, approval_status, compliance_status)
    VALUES
      (10, 2, 'Alpha Draft Pharmacy', 'Draft Owner', '9876500010', 'owner10@urmed.test', 'draft', 'testing', 'pending'),
      (11, 3, 'Beta Operational Pharmacy', 'Other Owner', '9876500011', 'owner11@urmed.test', 'submitted', 'approved', 'verified');

    INSERT INTO vendor_staff (vendor_id, profile_id, staff_role, permissions_json, status)
    VALUES (10, 5, 'counter_staff', '[]'::jsonb, 'active');

    INSERT INTO stored_documents (id, owner_profile_id, vendor_id, purpose, object_key, original_filename, mime_type, size_bytes, sha256, malware_status, status)
    VALUES
      (100, 2, 10, 'drug_licence', 'vendors/10/lic1.pdf', 'dl-10.pdf', 'application/pdf', 1024, '${docHash}', 'content_validated', 'active'),
      (101, 2, 10, 'pharmacist_registration', 'vendors/10/pharm1.pdf', 'pharm-10.pdf', 'application/pdf', 1024, '${docHash}', 'content_validated', 'active'),
      (102, 2, 10, 'drug_licence', 'vendors/10/lic2.pdf', 'dl-10-renew.pdf', 'application/pdf', 1024, '${docHash}', 'content_validated', 'active');

    INSERT INTO categories (id, name, status) VALUES (1, 'Vaccines', 'active');
    INSERT INTO products (id, legacy_id, category_id, name, normalized_name, cold_chain_required, governance_status, active)
    VALUES (1, 1001, 1, 'Insulin Vial', 'insulin vial', TRUE, 'approved', TRUE);
    INSERT INTO pharmacy_inventory (id, vendor_id, product_id, batch_number, expiry_date, sale_price_paise, quantity, reorder_level, quarantine_status, active)
    VALUES (1, 10, 1, 'BATCH-COLD-1', '2028-12-31', 50000, 10, 5, 'available', TRUE);
  `);
  await db.execute(`
    SELECT setval(pg_get_serial_sequence('account_profiles', 'id'), 20, true);
    SELECT setval(pg_get_serial_sequence('vendors', 'id'), 20, true);
    SELECT setval(pg_get_serial_sequence('stored_documents', 'id'), 200, true);
    SELECT setval(pg_get_serial_sequence('pharmacy_inventory', 'id'), 20, true);
  `);

  mockUsers.set("tok-admin", {
    id: "auth-admin", email: "admin@urmed.test", phone: "+919000000001",
    email_confirmed_at: "2026-09-01T00:00:00.000Z", phone_confirmed_at: "2026-09-01T00:00:00.000Z",
  });
  mockUsers.set("tok-owner10", {
    id: "auth-owner-10", email: "owner10@urmed.test", phone: "+919876500010",
    email_confirmed_at: "2026-09-01T00:00:00.000Z", phone_confirmed_at: "2026-09-01T00:00:00.000Z",
  });
  mockUsers.set("tok-customer", {
    id: "auth-customer", email: "cust@urmed.test", phone: "+919876500012",
    email_confirmed_at: "2026-09-01T00:00:00.000Z", phone_confirmed_at: "2026-09-01T00:00:00.000Z",
  });
  mockUsers.set("tok-staff10", {
    id: "auth-staff-10", email: "staff10@urmed.test", phone: "+919876500013",
    email_confirmed_at: "2026-09-01T00:00:00.000Z", phone_confirmed_at: "2026-09-01T00:00:00.000Z",
  });

  await t.test("1. Vendor registration draft, submission, status, and authorization", async () => {
    // Non-owner staff and customers blocked from onboarding status & setup
    assert.equal(
      (await getRegStatusRoute(new Request("https://urmed.test/api/vendor/registration/status", {
        headers: { authorization: "Bearer tok-customer" },
      }))).status,
      403,
    );
    assert.equal(
      (await getSetupRoute(new Request("https://urmed.test/api/vendor/setup", {
        headers: { authorization: "Bearer tok-staff10" },
      }))).status,
      403,
    );

    // Save draft
    const draftRes = await postSetupRoute(
      new Request("https://urmed.test/api/vendor/setup", {
        method: "POST",
        headers: { authorization: "Bearer tok-owner10", "content-type": "application/json" },
        body: JSON.stringify({
          action: "registration_draft",
          businessName: "Alpha Medicos",
          ownerName: "Owner Ten",
          landline: "0441234567",
          gstNumber: "33ABCDE1234F1Z5",
          address: "12 MG Road, Chennai",
          latitude: "13.082700",
          longitude: "80.270700",
          homeDelivery: true,
          deliveryRadiusKm: 7,
          licenceNumber: "DL-TN-20B-10",
        }),
      }),
    );
    assert.equal(draftRes.status, 200);
    const draftJson = await draftRes.json();
    assert.equal(draftJson.saved, true);
    assert.equal(draftJson.registrationDraft.homeDelivery, true);

    // Registration status excludes private coordinates & returns complete_registration
    const statusBefore = await getRegStatusRoute(
      new Request("https://urmed.test/api/vendor/registration/status", {
        headers: { authorization: "Bearer tok-owner10" },
      }),
    );
    assert.equal(statusBefore.status, 200);
    const statusBeforeJson = await statusBefore.json();
    assert.equal(statusBeforeJson.registration.nextAction, "complete_registration");
    assert.equal(statusBeforeJson.registration.address, undefined);
    assert.equal(statusBeforeJson.registration.latitude, undefined);

    // Full registration submission
    const regRes = await postSetupRoute(
      new Request("https://urmed.test/api/vendor/setup", {
        method: "POST",
        headers: { authorization: "Bearer tok-owner10", "content-type": "application/json" },
        body: JSON.stringify({
          action: "registration",
          businessName: "Alpha Medicos Pvt",
          ownerName: "Owner Ten",
          phone: "9876500010",
          landline: "0441234567",
          gstNumber: "33ABCDE1234F1Z5",
          address: "12 MG Road, Chennai",
          latitude: "13.082700",
          longitude: "80.270700",
          homeDelivery: true,
          deliveryRadiusKm: 8,
          licenceNumber: "DL-TN-20B-10",
          formType: "20B",
          issuingAuthority: "TN DCA",
          issuedOn: "2025-01-01",
          validFrom: "2025-01-01",
          validUntil: "2028-12-31",
          documentId: 100,
        }),
      }),
    );
    assert.equal(regRes.status, 200);
    const regJson = await regRes.json();
    assert.equal(regJson.vendor.registrationStatus, "submitted");
    assert.equal(regJson.registrationDraft, null);
    assert.equal(regJson.licences.length, 1);

    // Cannot revert submitted registration back to draft
    const draftAfterSubmit = await postSetupRoute(
      new Request("https://urmed.test/api/vendor/setup", {
        method: "POST",
        headers: { authorization: "Bearer tok-owner10", "content-type": "application/json" },
        body: JSON.stringify({
          action: "registration_draft",
          businessName: "Rollback Try",
          ownerName: "Owner Ten",
          address: "12 MG Road",
          latitude: "13.082700",
          longitude: "80.270700",
        }),
      }),
    );
    assert.equal(draftAfterSubmit.status, 409);

    // Registration status now asks for pharmacist
    const statusNeedPharm = await (
      await getRegStatusRoute(
        new Request("https://urmed.test/api/vendor/registration/status", {
          headers: { authorization: "Bearer tok-owner10" },
        }),
      )
    ).json();
    assert.equal(statusNeedPharm.registration.nextAction, "add_pharmacist");

    // Submit pharmacist
    const pharmRes = await postSetupRoute(
      new Request("https://urmed.test/api/vendor/setup", {
        method: "POST",
        headers: { authorization: "Bearer tok-owner10", "content-type": "application/json" },
        body: JSON.stringify({
          action: "pharmacist",
          fullName: "Dr. Meera Pharm",
          councilName: "Tamil Nadu Pharmacy Council",
          registrationNumber: "TN-PHARM-9901",
          validFrom: "2025-01-01",
          validUntil: "2028-12-31",
          documentId: 101,
        }),
      }),
    );
    assert.equal(pharmRes.status, 200);
    const statusAwaitingReview = await (
      await getRegStatusRoute(
        new Request("https://urmed.test/api/vendor/registration/status", {
          headers: { authorization: "Bearer tok-owner10" },
        }),
      )
    ).json();
    assert.equal(statusAwaitingReview.registration.nextAction, "awaiting_review");
  });

  await t.test("2. Public location draft saves while onboarding, blocks publish until operational", async () => {
    const saveDraft = await postPublicLocationRoute(
      new Request("https://urmed.test/api/vendor/public-location", {
        method: "POST",
        headers: { authorization: "Bearer tok-owner10", "content-type": "application/json" },
        body: JSON.stringify({
          action: "save",
          label: "MG Road Pickup Counter",
          address: "Shop 2, MG Road, Chennai",
          latitude: "13.082800",
          longitude: "80.270800",
          pickupEnabled: true,
          serviceEnabled: true,
          serviceRadiusKm: 6,
        }),
      }),
    );
    assert.equal(saveDraft.status, 201);
    const savedLoc = await saveDraft.json();
    assert.equal(savedLoc.publicLocation.publicationStatus, "draft");

    // Cannot publish before admin approves operational compliance
    const blockedPublish = await postPublicLocationRoute(
      new Request("https://urmed.test/api/vendor/public-location", {
        method: "POST",
        headers: { authorization: "Bearer tok-owner10", "content-type": "application/json" },
        body: JSON.stringify({
          action: "publish",
          label: "MG Road Pickup Counter",
          address: "Shop 2, MG Road, Chennai",
          latitude: "13.082800",
          longitude: "80.270800",
          pickupEnabled: true,
          serviceEnabled: true,
          serviceRadiusKm: 6,
          publicationConsent: true,
        }),
      }),
    );
    assert.equal(blockedPublish.status, 403);
  });

  await t.test("3. Admin compliance review activates operational vendor, preserves suspension, and handles concurrency", async () => {
    // Customer denied on admin compliance
    assert.equal(
      (await getAdminComplianceRoute(new Request("https://urmed.test/api/admin/vendor-compliance", {
        headers: { authorization: "Bearer tok-customer" },
      }))).status,
      403,
    );

    const listRes = await getAdminComplianceRoute(
      new Request("https://urmed.test/api/admin/vendor-compliance", {
        headers: { authorization: "Bearer tok-admin" },
      }),
    );
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    const licenceRow = listJson.licences.find((l) => l.vendorId === 10);
    const pharmacistRow = listJson.pharmacists.find((p) => p.vendorId === 10);
    assert.ok(licenceRow && pharmacistRow);

    // Concurrent compliance review on licence (one verify + one verify OR verify vs reject):
    // Both serialize via FOR UPDATE; first wins, second either duplicates (same decision) or throws 409 (conflicting)
    const [race1, race2] = await Promise.all([
      reviewVendorCompliance({
        db,
        entity: "licence",
        id: licenceRow.id,
        decision: "verified",
        reason: "Verified Form 20B licence",
        actorProfileId: 1,
      }),
      reviewVendorCompliance({
        db,
        entity: "licence",
        id: licenceRow.id,
        decision: "verified",
        reason: "Concurrent duplicate verification",
        actorProfileId: 1,
      }),
    ]);
    assert.deepEqual([race1.duplicate, race2.duplicate].sort(), [false, true]);

    // Conflicting rejection after verification fails with 409
    await assert.rejects(
      reviewVendorCompliance({
        db,
        entity: "licence",
        id: licenceRow.id,
        decision: "rejected",
        reason: "Conflicting rejection",
        actorProfileId: 1,
      }),
      (err) => err instanceof ComplianceReviewError && err.status === 409,
    );

    // Only 1 licence audit event written despite concurrent requests
    const licAudits = await db.queryOne(
      `SELECT COUNT(*) AS "count" FROM audit_events WHERE vendor_id = 10 AND entity_type = 'vendor_licence'`,
    );
    assert.equal(licAudits?.count, 1);

    // Vendor still pending until pharmacist verified
    const midVendor = await db.queryOne(
      `SELECT compliance_status AS "complianceStatus", approval_status AS "approvalStatus" FROM vendors WHERE id = 10`,
    );
    assert.equal(midVendor?.complianceStatus, "pending");

    // Verify pharmacist via HTTP route -> vendor becomes operational
    const approvePharm = await postAdminComplianceRoute(
      new Request("https://urmed.test/api/admin/vendor-compliance", {
        method: "POST",
        headers: { authorization: "Bearer tok-admin", "content-type": "application/json" },
        body: JSON.stringify({
          entity: "pharmacist",
          id: pharmacistRow.id,
          decision: "verified",
          reason: "Pharmacist registration verified",
        }),
      }),
    );
    assert.equal(approvePharm.status, 200);

    const statusOperational = await (
      await getRegStatusRoute(
        new Request("https://urmed.test/api/vendor/registration/status", {
          headers: { authorization: "Bearer tok-owner10" },
        }),
      )
    ).json();
    assert.equal(statusOperational.registration.nextAction, "operational");
    assert.equal(await isVendorOperational(db, 10), true);
  });

  await t.test("4. Vendor profile update, duplicate phone conflict, public-location publish/unpublish, and ops temperature", async () => {
    // Reject duplicate phone with 409 IdentityConflictError
    const dupProfile = await postSetupRoute(
      new Request("https://urmed.test/api/vendor/setup", {
        method: "POST",
        headers: { authorization: "Bearer tok-owner10", "content-type": "application/json" },
        body: JSON.stringify({
          action: "profile",
          businessName: "Alpha Medicos Pvt",
          ownerName: "Owner Ten",
          phone: "9876500011",
          address: "12 MG Road, Chennai",
          latitude: "13.082700",
          longitude: "80.270700",
          homeDelivery: true,
          deliveryRadiusKm: 8,
        }),
      }),
    );
    // Token still has phone 9876500010 -> verified phone mismatch 400; test provider verified phone matching other vendor
    assert.equal(dupProfile.status, 400);

    mockUsers.set("tok-owner10-dupphone", {
      id: "auth-owner-10", email: "owner10@urmed.test", phone: "+919876500011",
      email_confirmed_at: "2026-09-01T00:00:00.000Z", phone_confirmed_at: "2026-09-01T00:00:00.000Z",
    });
    const dupPhone409 = await postSetupRoute(
      new Request("https://urmed.test/api/vendor/setup", {
        method: "POST",
        headers: { authorization: "Bearer tok-owner10-dupphone", "content-type": "application/json" },
        body: JSON.stringify({
          action: "profile",
          businessName: "Alpha Medicos Pvt",
          ownerName: "Owner Ten",
          phone: "9876500011",
          address: "12 MG Road, Chennai",
          latitude: "13.082700",
          longitude: "80.270700",
          homeDelivery: true,
          deliveryRadiusKm: 8,
        }),
      }),
    );
    assert.equal(dupPhone409.status, 409);
    const dupJson = await dupPhone409.json();
    assert.equal(dupJson.code, "identity_conflict");
    assert.deepEqual(dupJson.fields, ["phone"]);

    // Restore owner10 phone sync on profile update
    const validProfile = await postSetupRoute(
      new Request("https://urmed.test/api/vendor/setup", {
        method: "POST",
        headers: { authorization: "Bearer tok-owner10", "content-type": "application/json" },
        body: JSON.stringify({
          action: "profile",
          businessName: "Alpha Medicos Updated",
          ownerName: "Owner Ten",
          phone: "9876500010",
          address: "14 MG Road, Chennai",
          latitude: "13.083000",
          longitude: "80.271000",
          homeDelivery: false,
          deliveryRadiusKm: 10,
        }),
      }),
    );
    assert.equal(validProfile.status, 200);
    assert.equal((await validProfile.json()).vendor.homeDelivery, false);

    // Publish & unpublish public location
    const pubMissingConsent = await postPublicLocationRoute(
      new Request("https://urmed.test/api/vendor/public-location", {
        method: "POST",
        headers: { authorization: "Bearer tok-owner10", "content-type": "application/json" },
        body: JSON.stringify({
          action: "publish",
          label: "MG Road Pickup Counter",
          address: "Shop 2, MG Road, Chennai",
          latitude: "13.082800",
          longitude: "80.270800",
          pickupEnabled: true,
          serviceEnabled: false,
          serviceRadiusKm: 5,
        }),
      }),
    );
    assert.equal(pubMissingConsent.status, 400);

    const pubOk = await postPublicLocationRoute(
      new Request("https://urmed.test/api/vendor/public-location", {
        method: "POST",
        headers: { authorization: "Bearer tok-owner10", "content-type": "application/json" },
        body: JSON.stringify({
          action: "publish",
          label: "MG Road Pickup Counter",
          address: "Shop 2, MG Road, Chennai",
          latitude: "13.082800",
          longitude: "80.270800",
          pickupEnabled: true,
          serviceEnabled: false,
          serviceRadiusKm: 5,
          publicationConsent: true,
        }),
      }),
    );
    assert.equal(pubOk.status, 200);
    const pubJson = await pubOk.json();
    assert.equal(pubJson.publicLocation.publicationStatus, "published");
    assert.ok(pubJson.publicLocation.publishedAt);

    const getLoc = await getPublicLocationRoute(
      new Request("https://urmed.test/api/vendor/public-location", {
        headers: { authorization: "Bearer tok-owner10" },
      }),
    );
    assert.equal(getLoc.status, 200);
    assert.equal((await getLoc.json()).publicLocation.publicationStatus, "published");

    const unpubRes = await postPublicLocationRoute(
      new Request("https://urmed.test/api/vendor/public-location", {
        method: "POST",
        headers: { authorization: "Bearer tok-owner10", "content-type": "application/json" },
        body: JSON.stringify({ action: "unpublish" }),
      }),
    );
    assert.equal(unpubRes.status, 200);
    assert.equal((await unpubRes.json()).publicLocation.publicationStatus, "draft");

    // Operational vendor GET + cold-chain temperature excursion on PG
    const opsGet = await getVendorOpsRoute(
      new Request("https://urmed.test/api/vendor/operations", {
        headers: { authorization: "Bearer tok-owner10" },
      }),
    );
    assert.equal(opsGet.status, 200);
    const opsGetJson = await opsGet.json();
    assert.equal(opsGetJson.inventory.length, 1);

    const opsTemp = await postVendorOpsRoute(
      new Request("https://urmed.test/api/vendor/operations", {
        method: "POST",
        headers: { authorization: "Bearer tok-owner10", "content-type": "application/json" },
        body: JSON.stringify({
          action: "temperature",
          inventoryId: 1,
          temperatureCelsius: 14.5,
          storageLocation: "Fridge A",
        }),
      }),
    );
    assert.equal(opsTemp.status, 200);
    const tempJson = await opsTemp.json();
    assert.equal(tempJson.withinRange, false);

    // Migrated sales-return action in vendor/operations validates cleanly in PG mode (400 on missing return payload) rather than 501
    const unmigratedOp = await postVendorOpsRoute(
      new Request("https://urmed.test/api/vendor/operations", {
        method: "POST",
        headers: { authorization: "Bearer tok-owner10", "content-type": "application/json" },
        body: JSON.stringify({ action: "return" }),
      }),
    );
    assert.equal(unmigratedOp.status, 400);
    const invRow = await db.queryOne(
      `SELECT quarantine_status AS "quarantineStatus", cold_chain_status AS "coldChainStatus" FROM pharmacy_inventory WHERE id = 1`,
    );
    assert.equal(invRow?.quarantineStatus, "temperature_excursion");
    assert.equal(invRow?.coldChainStatus, "excursion");

    // Replacement licence keeps verified compliance if existing verified licence is non-expired
    const replLic = await postSetupRoute(
      new Request("https://urmed.test/api/vendor/setup", {
        method: "POST",
        headers: { authorization: "Bearer tok-owner10", "content-type": "application/json" },
        body: JSON.stringify({
          action: "licence",
          licenceNumber: "DL-TN-20B-10-RENEW",
          formType: "21B",
          issuingAuthority: "TN DCA",
          validFrom: "2026-01-01",
          validUntil: "2029-12-31",
          documentId: 102,
        }),
      }),
    );
    assert.equal(replLic.status, 200);
    assert.equal((await replLic.json()).vendor.complianceStatus, "verified");
  });

  await t.test("5. Bank account submission, masking, concurrency & admin review", async () => {
    const bank1 = await postSetupRoute(
      new Request("https://urmed.test/api/vendor/setup", {
        method: "POST",
        headers: { authorization: "Bearer tok-owner10", "content-type": "application/json" },
        body: JSON.stringify({
          action: "bank",
          bankName: "State Bank of India",
          accountName: "Alpha Medicos",
          accountNumber: "123456789012",
          ifscCode: "SBIN0001234",
        }),
      }),
    );
    assert.equal(bank1.status, 200);
    const bank1Json = await bank1.json();
    assert.equal(bank1Json.bank.accountLast4, "9012");
    assert.equal(bank1Json.bank.accountNumberEncrypted, undefined);
    const firstBankId = bank1Json.bank.id;

    // Submitting a second bank account deactivates the first atomically
    const bank2 = await postSetupRoute(
      new Request("https://urmed.test/api/vendor/setup", {
        method: "POST",
        headers: { authorization: "Bearer tok-owner10", "content-type": "application/json" },
        body: JSON.stringify({
          action: "bank",
          bankName: "HDFC Bank",
          accountName: "Alpha Medicos Pvt",
          accountNumber: "987654321098",
          ifscCode: "HDFC0000123",
        }),
      }),
    );
    assert.equal(bank2.status, 200);
    const bank2Json = await bank2.json();
    assert.equal(bank2Json.bank.accountLast4, "1098");
    const deactivated = await db.queryOne(
      `SELECT active FROM vendor_bank_accounts WHERE id = $1`,
      [firstBankId],
    );
    assert.equal(deactivated?.active, false);

    // Reviewing inactive bank account fails with 404
    await assert.rejects(
      reviewVendorBankAccount({
        db,
        id: firstBankId,
        decision: "verified",
        reason: "Inactive bank should 404",
        actorProfileId: 1,
      }),
      (err) => err instanceof BankAccountReviewError && err.status === 404,
    );

    // Concurrent bank account review on active account
    const [br1, br2] = await Promise.all([
      reviewVendorBankAccount({
        db,
        id: bank2Json.bank.id,
        decision: "verified",
        reason: "Penny-drop verified",
        actorProfileId: 1,
      }),
      reviewVendorBankAccount({
        db,
        id: bank2Json.bank.id,
        decision: "rejected",
        reason: "Concurrent opposing review",
        actorProfileId: 1,
      }).catch((err) => err),
    ]);
    assert.equal(br1.duplicate, false);
    assert.ok(br2 instanceof BankAccountReviewError && br2.status === 409);

    const adminAfterBank = await (
      await getAdminComplianceRoute(
        new Request("https://urmed.test/api/admin/vendor-compliance", {
          headers: { authorization: "Bearer tok-admin" },
        }),
      )
    ).json();
    const verifiedBank = adminAfterBank.bankAccounts.find((b) => b.id === bank2Json.bank.id);
    assert.equal(verifiedBank.verificationStatus, "verified");
    assert.equal(verifiedBank.accountNumberEncrypted, undefined);
  });

  await t.test("6. Operational vendor eligibility covers active, inactive, suspended, and expired cases", async () => {
    const asOf = "2026-09-01";
    const row = await db.queryOne(
      `SELECT 1 AS "ok" FROM vendors v WHERE v.id = 10 AND ${pgOperationalVendorPredicate("v", asOf)}`,
    );
    assert.equal(row?.ok, 1);

    const existsRow = await db.queryOne(
      `SELECT ${pgOperationalVendorExists("v.id", "op_v", asOf)} AS "exists" FROM vendors v WHERE v.id = 10`,
    );
    assert.equal(existsRow?.exists, true);
    assert.equal(await isVendorOperational(db, 10, asOf), true);
    assert.equal(await isVendorOperational(db, 10, "2030-01-01"), false); // licence/pharmacist expired
    assert.equal(await isVendorOperational(db, 10, "2024-01-01"), false); // future valid_from

    // Ensure SQLite dialect default preserves existing behavior
    assert.match(currentOperationalVendorPredicate("v"), /date\('now'\)/);
    assert.match(currentOperationalVendorExists("o.vendor_id"), /date\('now'\)/);

    // Suspension blocks operational eligibility and compliance verification never clears suspension
    await db.execute(
      `UPDATE vendors SET suspended_at = NOW(), suspension_reason = 'Regulatory hold' WHERE id = 10`,
    );
    assert.equal(await isVendorOperational(db, 10, asOf), false);

    // Verify compliance review on another record preserves vendor suspension
    const renewLic = await db.queryOne(
      `SELECT id FROM vendor_licences WHERE vendor_id = 10 AND licence_number = 'DL-TN-20B-10-RENEW'`,
    );
    await reviewVendorCompliance({
      db,
      entity: "licence",
      id: renewLic.id,
      decision: "verified",
      reason: "Renewal checked",
      actorProfileId: 1,
    });
    const heldVendor = await db.queryOne(
      `SELECT suspended_at AS "suspendedAt", suspension_reason AS "suspensionReason" FROM vendors WHERE id = 10`,
    );
    assert.ok(heldVendor?.suspendedAt);
    assert.equal(heldVendor?.suspensionReason, "Regulatory hold");

    // Clear suspension, test inactive pharmacist -> non-operational
    await db.execute(`UPDATE vendors SET suspended_at = NULL, suspension_reason = '' WHERE id = 10`);
    assert.equal(await isVendorOperational(db, 10, asOf), true);
    await db.execute(`UPDATE pharmacists SET active = FALSE WHERE vendor_id = 10`);
    assert.equal(await isVendorOperational(db, 10, asOf), false);
  });

  await t.test("7. Audit atomicity & transaction rollback when audit write fails", async () => {
    // Re-activate pharmacist and create a pending bank account to test rollback on audit failure
    await db.execute(`UPDATE pharmacists SET active = TRUE WHERE vendor_id = 10`);
    const pendingLic = await db.queryOne(
      `INSERT INTO vendor_licences (vendor_id, licence_number, form_type, issuing_authority, valid_from, valid_until, verification_status)
       VALUES (10, 'DL-ROLLBACK-1', '20', 'TN DCA', '2026-01-01', '2028-12-31', 'pending')
       RETURNING id`,
    );
    const pendingBank = await db.queryOne(
      `INSERT INTO vendor_bank_accounts (vendor_id, bank_name, account_name, account_number_encrypted, account_last4, ifsc_code, verification_status, active)
       VALUES (10, 'ICICI', 'Alpha', 'v1.fake.cipher', '7777', 'ICIC0000111', 'pending', TRUE)
       RETURNING id`,
    );

    // Inject temporary PG trigger aborting INSERT on audit_events
    await db.execute(`
      CREATE OR REPLACE FUNCTION pg_temp.abort_audit_test() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'forced_pg_audit_rollback';
      END;
      $$ LANGUAGE plpgsql;
    `);
    await db.execute(`
      CREATE TRIGGER trg_abort_audit_test BEFORE INSERT ON audit_events
      FOR EACH ROW EXECUTE FUNCTION pg_temp.abort_audit_test();
    `);

    await assert.rejects(
      reviewVendorCompliance({
        db,
        entity: "licence",
        id: pendingLic.id,
        decision: "rejected",
        reason: "Testing rollback",
        actorProfileId: 1,
      }),
      /forced_pg_audit_rollback/,
    );
    // Both vendor_licences AND vendors rolled back!
    const licAfter = await db.queryOne(
      `SELECT verification_status AS "verificationStatus" FROM vendor_licences WHERE id = $1`,
      [pendingLic.id],
    );
    const vendorAfter = await db.queryOne(
      `SELECT compliance_status AS "complianceStatus" FROM vendors WHERE id = 10`,
    );
    assert.equal(licAfter?.verificationStatus, "pending");
    assert.equal(vendorAfter?.complianceStatus, "verified");

    await assert.rejects(
      reviewVendorBankAccount({
        db,
        id: pendingBank.id,
        decision: "verified",
        reason: "Testing bank rollback",
        actorProfileId: 1,
      }),
      /forced_pg_audit_rollback/,
    );
    const bankAfter = await db.queryOne(
      `SELECT verification_status AS "verificationStatus" FROM vendor_bank_accounts WHERE id = $1`,
      [pendingBank.id],
    );
    assert.equal(bankAfter?.verificationStatus, "pending");

    await db.execute(`DROP TRIGGER trg_abort_audit_test ON audit_events`);
  });
});
