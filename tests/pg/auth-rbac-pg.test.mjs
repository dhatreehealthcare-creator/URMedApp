import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  createPgPool,
  createPgPoolDbClient,
} from "../../db/index.ts";
import { requireAdminProfile } from "../../lib/admin-access.ts";
import { appendAuditEvent } from "../../lib/audit.ts";
import {
  errorResponse,
  getLocalProfile,
  requireAuthUser,
  requireLocalProfile,
  synchronizeProviderIdentity,
} from "../../lib/auth-server.ts";
import { sha256 } from "../../lib/test-auth.ts";
import {
  enqueueTransactionalEmailInTransaction,
  processTransactionalEmailOutbox,
} from "../../lib/transactional-email-outbox.ts";
import {
  requireVendorOnboardingAccess,
  requireVendorPermission,
} from "../../lib/vendor-access.ts";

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

const { GET: getProfileRoute, POST: postProfileRoute } = await import(
  "../../app/api/auth/profile/route.ts"
);
const { DELETE: deleteTestLoginRoute, POST: postTestLoginRoute } = await import(
  "../../app/api/auth/test-login/route.ts"
);
const { GET: getNotificationPrefsRoute, POST: postNotificationPrefsRoute } = await import(
  "../../app/api/notification-preferences/route.ts"
);
const { GET: getEmailOutboxRoute, POST: postEmailOutboxRoute } = await import(
  "../../app/api/admin/email-outbox/route.ts"
);
const { GET: getRemindersProcessRoute, POST: postRemindersProcessRoute } = await import(
  "../../app/api/admin/reminders/process/route.ts"
);
const { GET: getArchitectureRoute } = await import("../../app/api/admin/architecture/route.ts");
const { GET: getRecoveryRoute } = await import("../../app/api/admin/recovery/route.ts");
const { GET: getStockReportRoute } = await import("../../app/api/admin/reports/stock/route.ts");
const { GET: getSalesReportRoute } = await import("../../app/api/admin/reports/sales/route.ts");
const { GET: getExpenseReportRoute } = await import("../../app/api/admin/reports/expenses/route.ts");
const { GET: getDeliveryReportRoute } = await import("../../app/api/admin/reports/home-delivery/route.ts");
const { GET: getStatutoryRegisterRoute } = await import("../../app/api/vendor/statutory-register/route.ts");

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";

const TEST_SECRET = "pg-impl-09-integration-test-auth-secret-32chars";
const SUPABASE_URL = "https://supabase.pg-test.invalid";
const SUPABASE_ANON_KEY = "pg-test-supabase-anon-key";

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

test("PG-IMPL-09 Shared Auth, Profile, and Vendor/Admin RBAC on PostgreSQL 16", async (t) => {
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

  // Reset public schema and apply PG-IMPL-02 + PG-IMPL-03 DDL cleanly
  await db.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await pool.query(exportDrizzleSchemaSql());
  await pool.query(readFileSync("db/pg/0001_extensions_and_constraints.sql", "utf8"));
  await pool.query(readFileSync("db/pg/0002_triggers.sql", "utf8"));

  // Poison / remove D1 binding to prove zero D1 fallback during PG execution
  delete globalThis.__URMED_D1__;
  process.env.URMED_USE_POSTGRES = "1";
  process.env.DATABASE_URL = DATABASE_URL;
  globalThis.__URMED_RUNTIME__ = {
    APP_STAGE: "integration",
    INTEGRATION_TEST_AUTH_SECRET: TEST_SECRET,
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

  const passwordHash = await sha256("Urmed@Test2026!");

  // Seed core test fixtures
  await db.execute(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status)
    VALUES
      (1, 'auth-cust-1', 'customer', 'Alice Customer', 'alice@urmed.test', '9876543210', TRUE, TRUE, 'active'),
      (2, 'auth-vendor-owner', 'vendor', 'Bob Owner', 'bob-owner@urmed.test', '9876543211', TRUE, TRUE, 'active'),
      (3, 'auth-vendor-staff', 'vendor', 'Carol Pharmacist', 'carol-staff@urmed.test', '9876543212', TRUE, TRUE, 'active'),
      (4, 'auth-vendor-draft', 'vendor', 'Dave Draft', 'dave-draft@urmed.test', '9876543213', TRUE, TRUE, 'active'),
      (5, 'auth-admin-1', 'admin', 'Eve Admin', 'eve-admin@urmed.test', '9876543214', TRUE, TRUE, 'active'),
      (6, 'auth-admin-inactive', 'admin', 'Inactive Admin', 'inactive-admin@urmed.test', '9876543215', TRUE, TRUE, 'inactive'),
      (7, 'auth-staff-inactive', 'vendor', 'Inactive Staff', 'inactive-staff@urmed.test', '9876543216', TRUE, TRUE, 'active');

    INSERT INTO vendors (id, profile_id, business_name, owner_name, phone, email, registration_status, approval_status, compliance_status)
    VALUES
      (10, 2, 'Operational Meds', 'Bob Owner', '9876543211', 'bob-owner@urmed.test', 'submitted', 'approved', 'verified'),
      (11, 4, 'Draft Meds', 'Dave Draft', '9876543213', 'dave-draft@urmed.test', 'draft', 'testing', 'pending');

    INSERT INTO vendor_staff (vendor_id, profile_id, staff_role, permissions_json, status)
    VALUES
      (10, 3, 'pharmacist', '["accounts.read"]'::jsonb, 'active'),
      (10, 7, 'pharmacist', '[]'::jsonb, 'inactive');
  `);
  await db.execute(
    `
      INSERT INTO test_accounts (id, profile_id, email, phone, email_confirmed, phone_confirmed, password_sha256, active)
      VALUES
        (100, 1, 'alice@urmed.test', '9876543210', TRUE, TRUE, $1, TRUE),
        (101, 2, 'bob-owner@urmed.test', '9876543211', TRUE, TRUE, $1, TRUE),
        (102, 5, 'eve-admin@urmed.test', '9876543214', TRUE, TRUE, $1, TRUE),
        (103, 6, 'inactive-admin@urmed.test', '9876543215', TRUE, TRUE, $1, TRUE)
    `,
    [passwordHash],
  );
  await db.execute(`
    SELECT setval(pg_get_serial_sequence('account_profiles', 'id'), 20, true);
    SELECT setval(pg_get_serial_sequence('vendors', 'id'), 20, true);
    SELECT setval(pg_get_serial_sequence('test_accounts', 'id'), 200, true);
  `);

  // Seed notification prefs & email outbox row for migrated-route auth tests
  await db.execute(`
    INSERT INTO data_consents (profile_id, purpose, policy_version, consent_status)
    VALUES (1, 'health_reminders', 'URMED-DPDP-2026.1', 'granted');

    INSERT INTO notification_preferences (profile_id, category, in_app_enabled, email_enabled, sms_enabled, time_zone, version)
    VALUES
      (1, 'transactional', TRUE, TRUE, FALSE, 'Asia/Kolkata', 0),
      (1, 'safety', TRUE, FALSE, FALSE, 'Asia/Kolkata', 0),
      (1, 'reminder', FALSE, FALSE, FALSE, 'Asia/Kolkata', 0),
      (1, 'marketing', FALSE, FALSE, FALSE, 'Asia/Kolkata', 0);
  `);

  const queuedEmail = await db.transaction((tx) =>
    enqueueTransactionalEmailInTransaction(tx, {
      profileId: 1,
      eventType: "order_placed",
      payload: { orderNumber: "UR-PG09-1", totalPaise: 12500, taxPaise: 595 },
      dedupeKey: "pg-impl-09-outbox-1",
      maxAttempts: 1,
      now: "2026-11-27T01:00:00.000Z",
    }),
  );
  assert.equal(queuedEmail.queued, true);
  assert.ok(queuedEmail.id !== null);
  const outboxItemId = queuedEmail.id;
  const processedOutbox = await processTransactionalEmailOutbox({
    db,
    leaseOwner: "pg-impl-09-worker",
    resendApiKey: "re_test_pg_impl_09",
    fromEmail: "noreply@urmed.test",
    now: "2026-11-27T01:00:05.000Z",
    fetchImpl: async () => new Response(JSON.stringify({ message: "bad recipient" }), { status: 400 }),
  });
  assert.equal(processedOutbox.deadLettered, 1);

  await t.test("1. Existing profile lookup and missing-profile behavior", async () => {
    const cust = await getLocalProfile("auth-cust-1", { db });
    assert.ok(cust);
    assert.equal(cust.id, 1);
    assert.equal(cust.role, "customer");
    assert.equal(cust.emailVerified, true);
    assert.equal(cust.phoneVerified, true);
    assert.equal(cust.vendorId, null);
    assert.equal(cust.vendorAccessStatus, null);

    const owner = await getLocalProfile("auth-vendor-owner", { db });
    assert.ok(owner);
    assert.equal(owner.vendorId, 10);
    assert.equal(owner.vendorAccessStatus, "operational");

    const staff = await getLocalProfile("auth-vendor-staff", { db });
    assert.ok(staff);
    assert.equal(staff.vendorId, 10);
    assert.equal(staff.vendorAccessStatus, "operational");

    const draft = await getLocalProfile("auth-vendor-draft", { db });
    assert.ok(draft);
    assert.equal(draft.vendorAccessStatus, "registration_draft");

    const missing = await getLocalProfile("nonexistent-auth-user", { db });
    assert.equal(missing, null);

    // requireLocalProfile enforces verified customer and active role rules
    const { profile: localCust } = await requireLocalProfile(
      new Request("https://urmed.test/api/any", {
        headers: {
          authorization: `Bearer ${(() => {
            mockUsers.set("supa-cust-check", {
              id: "auth-cust-1",
              email: "alice@urmed.test",
              phone: "+919876543210",
              email_confirmed_at: "2026-09-01T00:00:00.000Z",
              phone_confirmed_at: "2026-09-01T00:00:00.000Z",
            });
            return "supa-cust-check";
          })()}`,
        },
      }),
      ["customer"],
      { db },
    );
    assert.equal(localCust.id, 1);

    await assert.rejects(
      requireLocalProfile(
        new Request("https://urmed.test/api/any", {
          headers: { authorization: "Bearer supa-cust-check" },
        }),
        ["admin"],
        { db },
      ),
      (e) => e instanceof Response && e.status === 403,
    );
  });

  await t.test("2. Provider identity synchronization & duplicate identity handling", async () => {
    const updated = await synchronizeProviderIdentity(
      {
        id: "auth-cust-1",
        email: "ALICE+NEW@URMED.TEST",
        phone: "+919876543210",
        email_confirmed_at: "2026-09-01T00:00:00.000Z",
        phone_confirmed_at: "2026-09-01T00:00:00.000Z",
      },
      { db },
    );
    assert.ok(updated);
    assert.equal(updated.email, "alice+new@urmed.test");

    // Duplicate email triggers PG unique index -> IdentityConflictError -> 409 without DB error leak
    let duplicateError = null;
    try {
      await synchronizeProviderIdentity(
        {
          id: "auth-cust-1",
          email: "bob-owner@urmed.test",
          phone: "+919876543210",
          email_confirmed_at: "2026-09-01T00:00:00.000Z",
          phone_confirmed_at: "2026-09-01T00:00:00.000Z",
        },
        { db },
      );
    } catch (err) {
      duplicateError = err;
    }
    assert.ok(duplicateError);
    const conflictRes = await errorResponse(duplicateError);
    assert.equal(conflictRes.status, 409);
    const conflictBody = await conflictRes.json();
    assert.equal(conflictBody.code, "identity_conflict");
    assert.deepEqual(conflictBody.fields, ["email"]);
    assert.doesNotMatch(JSON.stringify(conflictBody), /bob-owner|23505|account_profiles_normalized_email_uidx/i);

    // Restore email so later test_accounts queries remain consistent with account_profiles
    await synchronizeProviderIdentity(
      {
        id: "auth-cust-1",
        email: "alice@urmed.test",
        phone: "+919876543210",
        email_confirmed_at: "2026-09-01T00:00:00.000Z",
        phone_confirmed_at: "2026-09-01T00:00:00.000Z",
      },
      { db },
    );
  });

  let aliceToken = "";
  let bobToken = "";
  let eveToken = "";

  await t.test("3. Test login/session creation, validation, expiry, and deletion", async () => {
    const missingSecretRes = await postTestLoginRoute(
      new Request("https://urmed.test/api/auth/test-login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "alice@urmed.test", password: "Urmed@Test2026!" }),
      }),
    );
    assert.equal(missingSecretRes.status, 404);

    const wrongPwdRes = await postTestLoginRoute(
      new Request("https://urmed.test/api/auth/test-login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-urmed-integration-key": TEST_SECRET,
        },
        body: JSON.stringify({ email: "alice@urmed.test", password: "wrong" }),
      }),
    );
    assert.equal(wrongPwdRes.status, 401);

    const login = async (email) => {
      const res = await postTestLoginRoute(
        new Request("https://urmed.test/api/auth/test-login", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-urmed-integration-key": TEST_SECRET,
          },
          body: JSON.stringify({ email, password: "Urmed@Test2026!" }),
        }),
      );
      assert.equal(res.status, 200);
      return res.json();
    };

    aliceToken = (await login("alice@urmed.test")).token;
    bobToken = (await login("bob-owner@urmed.test")).token;
    eveToken = (await login("eve-admin@urmed.test")).token;
    assert.ok(aliceToken.startsWith("urmed_test_"));

    // Inactive profile cannot obtain a test session via test-login
    const inactiveLoginRes = await postTestLoginRoute(
      new Request("https://urmed.test/api/auth/test-login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-urmed-integration-key": TEST_SECRET,
        },
        body: JSON.stringify({ email: "inactive-admin@urmed.test", password: "Urmed@Test2026!" }),
      }),
    );
    assert.equal(inactiveLoginRes.status, 401);

    // Valid token resolves AuthUser
    const aliceAuth = await requireAuthUser(
      new Request("https://urmed.test/api/any", {
        headers: { authorization: `Bearer ${aliceToken}` },
      }),
    );
    assert.equal(aliceAuth.id, "auth-cust-1");

    // Pre-existing session for an inactive profile is rejected (401)
    const inactiveProfileToken = "urmed_test_inactive_profile_token";
    await db.execute(
      `INSERT INTO test_sessions (test_account_id, token_hash, expires_at) VALUES (103, $1, NOW() + INTERVAL '1 hour')`,
      [await sha256(inactiveProfileToken)],
    );
    await assert.rejects(
      requireAuthUser(
        new Request("https://urmed.test/api/any", {
          headers: { authorization: `Bearer ${inactiveProfileToken}` },
        }),
      ),
      (e) => e instanceof Response && e.status === 401,
    );

    // Expired session is rejected
    const expiredToken = "urmed_test_expired_pg_token";
    await db.execute(
      `INSERT INTO test_sessions (test_account_id, token_hash, expires_at) VALUES (100, $1, NOW() - INTERVAL '1 minute')`,
      [await sha256(expiredToken)],
    );
    await assert.rejects(
      requireAuthUser(
        new Request("https://urmed.test/api/any", {
          headers: { authorization: `Bearer ${expiredToken}` },
        }),
      ),
      (e) => e instanceof Response && e.status === 401,
    );

    // Sign out deletes session
    const logoutToken = (await login("alice@urmed.test")).token;
    const delRes = await deleteTestLoginRoute(
      new Request("https://urmed.test/api/auth/test-login", {
        method: "DELETE",
        headers: {
          "x-urmed-integration-key": TEST_SECRET,
          authorization: `Bearer ${logoutToken}`,
        },
      }),
    );
    assert.equal(delRes.status, 200);
    await assert.rejects(
      requireAuthUser(
        new Request("https://urmed.test/api/any", {
          headers: { authorization: `Bearer ${logoutToken}` },
        }),
      ),
      (e) => e instanceof Response && e.status === 401,
    );

    // Re-issue fresh aliceToken since login cleared previous sessions
    aliceToken = (await login("alice@urmed.test")).token;
  });

  await t.test("4. Vendor onboarding access & permission checks (including JSONB extra permissions)", async () => {
    mockUsers.set("supa-staff", {
      id: "auth-vendor-staff",
      email: "carol-staff@urmed.test",
      phone: "+919876543212",
      email_confirmed_at: "2026-09-01T00:00:00.000Z",
      phone_confirmed_at: "2026-09-01T00:00:00.000Z",
    });
    mockUsers.set("supa-draft", {
      id: "auth-vendor-draft",
      email: "dave-draft@urmed.test",
      phone: "+919876543213",
      email_confirmed_at: "2026-09-01T00:00:00.000Z",
      phone_confirmed_at: "2026-09-01T00:00:00.000Z",
    });
    mockUsers.set("supa-inactive-staff", {
      id: "auth-staff-inactive",
      email: "inactive-staff@urmed.test",
      phone: "+919876543216",
      email_confirmed_at: "2026-09-01T00:00:00.000Z",
      phone_confirmed_at: "2026-09-01T00:00:00.000Z",
    });

    // Draft owner can access onboarding, denied operational permissions
    const draftReq = new Request("https://urmed.test/api/vendor/setup", {
      headers: { authorization: "Bearer supa-draft" },
    });
    const onboard = await requireVendorOnboardingAccess(draftReq);
    assert.equal(onboard.vendorId, 11);
    await assert.rejects(
      requireVendorPermission(draftReq, "sale.write"),
      (e) => e instanceof Response && e.status === 403,
    );

    // Operational owner has full permissions
    const ownerAccess = await requireVendorPermission(
      new Request("https://urmed.test/api/vendor/gl/journals", {
        headers: { authorization: `Bearer ${bobToken}` },
      }),
      "accounts.write",
    );
    assert.equal(ownerAccess.staffRole, "owner");
    assert.equal(ownerAccess.vendorId, 10);

    // Active staff cannot use onboarding, gets role + JSONB extra permissions
    const staffReq = new Request("https://urmed.test/api/vendor/gl/accounts", {
      headers: { authorization: "Bearer supa-staff" },
    });
    await assert.rejects(
      requireVendorOnboardingAccess(staffReq),
      (e) => e instanceof Response && e.status === 403,
    );
    const staffRx = await requireVendorPermission(staffReq, "prescription.review");
    assert.equal(staffRx.staffRole, "pharmacist");
    const staffExtraJsonb = await requireVendorPermission(staffReq, "accounts.read");
    assert.equal(staffExtraJsonb.staffRole, "pharmacist");
    await assert.rejects(
      requireVendorPermission(staffReq, "accounts.write"),
      (e) => e instanceof Response && e.status === 403,
    );

    // Inactive staff gets 403
    await assert.rejects(
      requireVendorPermission(
        new Request("https://urmed.test/api/inventory", {
          headers: { authorization: "Bearer supa-inactive-staff" },
        }),
        "inventory.read",
      ),
      (e) => e instanceof Response && e.status === 403,
    );
  });

  await t.test("5. Admin authorization", async () => {
    const adminProfile = await requireAdminProfile(
      new Request("https://urmed.test/api/admin/operations", {
        headers: { authorization: `Bearer ${eveToken}` },
      }),
    );
    assert.equal(adminProfile.id, 5);
    assert.equal(adminProfile.role, "admin");

    await assert.rejects(
      requireAdminProfile(
        new Request("https://urmed.test/api/admin/operations", {
          headers: { authorization: `Bearer ${aliceToken}` },
        }),
      ),
      (e) => e instanceof Response && e.status === 403,
    );

    mockUsers.set("supa-inactive-admin", {
      id: "auth-admin-inactive",
      email: "inactive-admin@urmed.test",
      phone: "+919876543215",
      email_confirmed_at: "2026-09-01T00:00:00.000Z",
      phone_confirmed_at: "2026-09-01T00:00:00.000Z",
    });
    await assert.rejects(
      requireAdminProfile(
        new Request("https://urmed.test/api/admin/operations", {
          headers: { authorization: "Bearer supa-inactive-admin" },
        }),
      ),
      (e) => e instanceof Response && e.status === 403,
    );
  });

  await t.test("5a. Admin architecture and recovery routes read PostgreSQL with D1 unavailable", async () => {
    const adminRequest = (path) => new Request(`https://urmed.test${path}`, {
      headers: { authorization: `Bearer ${eveToken}` },
    });
    const architectureResponse = await getArchitectureRoute(adminRequest("/api/admin/architecture"));
    assert.equal(architectureResponse.status, 200, await architectureResponse.clone().text());
    const architecture = await architectureResponse.json();
    assert.ok(architecture.totals.tables > 50);
    assert.ok(architecture.totals.safeguards > 0);
    assert.equal(architecture.preservedData.verifiedCustomers, 1);

    const recoveryResponse = await getRecoveryRoute(adminRequest("/api/admin/recovery?page=1&pageSize=10"));
    assert.equal(recoveryResponse.status, 200, await recoveryResponse.clone().text());
    const recovery = await recoveryResponse.json();
    assert.equal(recovery.counts.customers, 0);
    assert.deepEqual(recovery.customers, []);
    assert.equal(recovery.security.recoveredRecordsCanAuthenticate, false);
  });

  await t.test("5b. Standalone audit helper honors PostgreSQL selector", async () => {
    const hash = await appendAuditEvent({
      vendorId: null, actorProfileId: 5, action: "pg.audit_selector_smoke",
      entityType: "test", entityId: "pg-impl-23",
    });
    const row = await db.queryOne(`SELECT event_hash AS "eventHash" FROM audit_events
      WHERE action='pg.audit_selector_smoke' AND entity_id='pg-impl-23'`);
    assert.equal(row?.eventHash, hash);
  });

  await t.test("5c. Admin reports and vendor statutory route execute on real PostgreSQL schema", async () => {
    for (const [name, route] of [
      ["stock", getStockReportRoute], ["sales", getSalesReportRoute],
      ["expenses", getExpenseReportRoute], ["home-delivery", getDeliveryReportRoute],
    ]) {
      const response = await route(new Request(`https://urmed.test/api/admin/reports/${name}?page=1&pageSize=5`, {
        headers: { authorization: `Bearer ${eveToken}` },
      }));
      assert.equal(response.status, 200, `${name}: ${await response.clone().text()}`);
      const payload = await response.json();
      assert.ok(Array.isArray(payload.rows));
    }
    const statutory = await getStatutoryRegisterRoute(new Request("https://urmed.test/api/vendor/statutory-register", {
      headers: { authorization: `Bearer ${bobToken}` },
    }));
    assert.equal(statutory.status, 200, await statutory.clone().text());
    assert.ok(Array.isArray((await statutory.json()).registers));
  });

  await t.test("6. Profile route GET/POST, concurrent registration race & rollback atomicity", async () => {
    // Seed an unlinked vendor email to verify atomic rollback if vendors INSERT fails after account_profiles INSERT
    await db.execute(
      `INSERT INTO vendors (id, profile_id, business_name, owner_name, phone, email)
       VALUES (12, NULL, 'Unlinked Shop', 'Preexisting', '9999000011', 'unlinked-vendor@urmed.test')`,
    );

    mockUsers.set("supa-vendor-conflict", {
      id: "auth-vendor-conflict",
      email: "unlinked-vendor@urmed.test",
      phone: "+919999000099",
      email_confirmed_at: "2026-09-01T00:00:00.000Z",
      phone_confirmed_at: "2026-09-01T00:00:00.000Z",
    });
    const conflictRes = await postProfileRoute(
      new Request("https://urmed.test/api/auth/profile", {
        method: "POST",
        headers: {
          authorization: "Bearer supa-vendor-conflict",
          "content-type": "application/json",
        },
        body: JSON.stringify({ role: "vendor", name: "Race Owner", businessName: "Race Pharmacy" }),
      }),
    );
    assert.equal(conflictRes.status, 409);
    const conflictBody = await conflictRes.json();
    assert.equal(conflictBody.code, "identity_conflict");
    assert.deepEqual(conflictBody.fields, ["email"]);
    // Ensure zero orphan profile persisted
    assert.equal(await getLocalProfile("auth-vendor-conflict", { db }), null);

    // Concurrent customer profile registrations competing for the same normalized email
    mockUsers.set("supa-race-a", {
      id: "auth-race-a",
      email: "race.shared@urmed.test",
      phone: "+919111111101",
      email_confirmed_at: "2026-09-01T00:00:00.000Z",
      phone_confirmed_at: "2026-09-01T00:00:00.000Z",
    });
    mockUsers.set("supa-race-b", {
      id: "auth-race-b",
      email: "  RACE.SHARED@URMED.TEST  ",
      phone: "+919111111102",
      email_confirmed_at: "2026-09-01T00:00:00.000Z",
      phone_confirmed_at: "2026-09-01T00:00:00.000Z",
    });

    const [resA, resB] = await Promise.all([
      postProfileRoute(
        new Request("https://urmed.test/api/auth/profile", {
          method: "POST",
          headers: { authorization: "Bearer supa-race-a", "content-type": "application/json" },
          body: JSON.stringify({ role: "customer", name: "Race A" }),
        }),
      ),
      postProfileRoute(
        new Request("https://urmed.test/api/auth/profile", {
          method: "POST",
          headers: { authorization: "Bearer supa-race-b", "content-type": "application/json" },
          body: JSON.stringify({ role: "customer", name: "Race B" }),
        }),
      ),
    ]);
    const statuses = [resA.status, resB.status].sort();
    assert.deepEqual(statuses, [200, 409]);

    // Role change attempt blocked with 409
    const roleChangeRes = await postProfileRoute(
      new Request("https://urmed.test/api/auth/profile", {
        method: "POST",
        headers: { authorization: "Bearer supa-race-a", "content-type": "application/json" },
        body: JSON.stringify({ role: "vendor", name: "Switch", businessName: "Switch Shop" }),
      }),
    );
    // One of race-a / race-b succeeded; check whichever succeeded blocks switching to vendor
    const winnerToken = resA.status === 200 ? "supa-race-a" : "supa-race-b";
    const switchRes =
      winnerToken === "supa-race-a"
        ? roleChangeRes
        : await postProfileRoute(
            new Request("https://urmed.test/api/auth/profile", {
              method: "POST",
              headers: { authorization: `Bearer ${winnerToken}`, "content-type": "application/json" },
              body: JSON.stringify({ role: "vendor", name: "Switch", businessName: "Switch Shop" }),
            }),
          );
    assert.equal(switchRes.status, 409);

    // Vendor onboarding creation via POST + GET /api/auth/profile
    mockUsers.set("supa-new-vendor", {
      id: "auth-new-vendor",
      email: "new-vendor@urmed.test",
      phone: "+919111111109",
      email_confirmed_at: "2026-09-01T00:00:00.000Z",
      phone_confirmed_at: "2026-09-01T00:00:00.000Z",
    });
    const newVendorPost = await postProfileRoute(
      new Request("https://urmed.test/api/auth/profile", {
        method: "POST",
        headers: { authorization: "Bearer supa-new-vendor", "content-type": "application/json" },
        body: JSON.stringify({ role: "vendor", name: "New Owner", businessName: "New Pharmacy" }),
      }),
    );
    assert.equal(newVendorPost.status, 200);
    const createdVendorBody = await newVendorPost.json();
    assert.equal(createdVendorBody.profile.role, "vendor");
    assert.equal(createdVendorBody.profile.vendorAccessStatus, "registration_draft");

    const getRes = await getProfileRoute(
      new Request("https://urmed.test/api/auth/profile", {
        headers: { authorization: "Bearer supa-new-vendor" },
      }),
    );
    assert.equal(getRes.status, 200);
    const getBody = await getRes.json();
    assert.equal(getBody.profile.authUserId, "auth-new-vendor");

    // Concurrent test-login calls for the same account run safely inside transactions
    const [login1, login2] = await Promise.all([
      postTestLoginRoute(
        new Request("https://urmed.test/api/auth/test-login", {
          method: "POST",
          headers: { "content-type": "application/json", "x-urmed-integration-key": TEST_SECRET },
          body: JSON.stringify({ email: "alice@urmed.test", password: "Urmed@Test2026!" }),
        }),
      ),
      postTestLoginRoute(
        new Request("https://urmed.test/api/auth/test-login", {
          method: "POST",
          headers: { "content-type": "application/json", "x-urmed-integration-key": TEST_SECRET },
          body: JSON.stringify({ email: "alice@urmed.test", password: "Urmed@Test2026!" }),
        }),
      ),
    ]);
    assert.equal(login1.status, 200);
    assert.equal(login2.status, 200);
    const sessionTokens = await Promise.all([login1.json(), login2.json()]);
    aliceToken = sessionTokens[1].token;
    // Verify requireAuthUser accepts whichever won last without errors or D1 usage
    const latestValid = await requireAuthUser(
      new Request("https://urmed.test/api/any", {
        headers: { authorization: `Bearer ${aliceToken}` },
      }),
    );
    assert.equal(latestValid.id, "auth-cust-1");
  });

  await t.test("7. All three already migrated domain routes authenticate purely on PostgreSQL without D1", async () => {
    assert.equal(globalThis.__URMED_D1__, undefined);

    // (a) /api/notification-preferences GET & POST (customer auth via PG)
    const prefsGet = await getNotificationPrefsRoute(
      new Request("https://urmed.test/api/notification-preferences", {
        headers: { authorization: `Bearer ${aliceToken}` },
      }),
    );
    assert.equal(prefsGet.status, 200);
    const prefsGetJson = await prefsGet.json();
    assert.equal(prefsGetJson.preferences.length, 4);

    const prefsPost = await postNotificationPrefsRoute(
      new Request("https://urmed.test/api/notification-preferences", {
        method: "POST",
        headers: {
          authorization: `Bearer ${aliceToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          category: "reminder",
          inAppEnabled: true,
          emailEnabled: true,
          smsEnabled: false,
          timeZone: "Asia/Kolkata",
          version: 0,
        }),
      }),
    );
    assert.equal(prefsPost.status, 200);

    // (b) /api/admin/email-outbox GET & POST (admin auth via PG; customer denied 403)
    const outboxForbidden = await getEmailOutboxRoute(
      new Request("https://urmed.test/api/admin/email-outbox", {
        headers: { authorization: `Bearer ${aliceToken}` },
      }),
    );
    assert.equal(outboxForbidden.status, 403);

    const outboxGet = await getEmailOutboxRoute(
      new Request("https://urmed.test/api/admin/email-outbox", {
        headers: { authorization: `Bearer ${eveToken}` },
      }),
    );
    assert.equal(outboxGet.status, 200);
    const outboxJson = await outboxGet.json();
    assert.equal(outboxJson.items.length, 1);

    const outboxPost = await postEmailOutboxRoute(
      new Request("https://urmed.test/api/admin/email-outbox", {
        method: "POST",
        headers: {
          authorization: `Bearer ${eveToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ action: "retry_dead_letter", id: outboxItemId }),
      }),
    );
    const outboxPostBody = await outboxPost.json();
    assert.equal(outboxPost.status, 200, JSON.stringify(outboxPostBody));

    // (c) /api/admin/reminders/process GET & POST (admin auth via PG; customer denied 403)
    const remForbidden = await getRemindersProcessRoute(
      new Request("https://urmed.test/api/admin/reminders/process", {
        headers: { authorization: `Bearer ${aliceToken}` },
      }),
    );
    assert.equal(remForbidden.status, 403);

    const remGet = await getRemindersProcessRoute(
      new Request("https://urmed.test/api/admin/reminders/process", {
        headers: { authorization: `Bearer ${eveToken}` },
      }),
    );
    assert.equal(remGet.status, 200);

    const remPost = await postRemindersProcessRoute(
      new Request("https://urmed.test/api/admin/reminders/process", {
        method: "POST",
        headers: { authorization: `Bearer ${eveToken}` },
      }),
    );
    assert.equal(remPost.status, 200);
  });
});
