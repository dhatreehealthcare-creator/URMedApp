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

const { GET: getAddressesRoute, POST: postAddressesRoute } = await import(
  "../../app/api/customer/addresses/route.ts"
);
const { GET: getSafetyRoute, POST: postSafetyRoute } = await import(
  "../../app/api/customer/safety/route.ts"
);

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";

const SUPABASE_URL = "https://supabase.cust-addr-safety-pg.invalid";
const SUPABASE_ANON_KEY = "cust-addr-safety-anon-key";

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

function jsonPost(url, token, body) {
  return new Request(url, {
    method: "POST",
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      "content-type": "application/json",
      "cf-connecting-ip": "203.0.113.55",
      "cf-ray": "ray-pg-impl-12",
    },
    body: JSON.stringify(body),
  });
}

function authedGet(url, token) {
  return new Request(url, {
    method: "GET",
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

test("PG-IMPL-12 Customer Addresses and Safety Workflows on PostgreSQL 16", async (t) => {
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
      (1, 'auth-cust-1', 'customer', 'Cust One', 'cust1@urmed.test', '9000000001', TRUE, TRUE, 'active'),
      (2, 'auth-cust-2', 'customer', 'Cust Two', 'cust2@urmed.test', '9000000002', TRUE, TRUE, 'active'),
      (3, 'auth-vendor-1', 'vendor', 'Vendor One', 'vendor1@urmed.test', '9000000003', TRUE, TRUE, 'active'),
      (4, 'auth-cust-race', 'customer', 'Cust Race', 'race@urmed.test', '9000000004', TRUE, TRUE, 'active');

    INSERT INTO notifications (id, profile_id, notification_type, severity, title, message, reference_type, reference_id, read_at)
    VALUES
      (10, 1, 'order_status', 'info', 'Read alert', 'Already read', 'order', 1, '2026-09-01T08:00:00Z'),
      (11, 1, 'pill_reminder', 'warning', 'Unread alert', 'Time for medicine', 'pill_reminder', 1, NULL),
      (12, 2, 'pill_reminder', 'info', 'Other customer alert', 'Should not leak', 'pill_reminder', 2, NULL);
  `);
  await db.execute(`
    SELECT setval(pg_get_serial_sequence('account_profiles', 'id'), 20, true);
    SELECT setval(pg_get_serial_sequence('notifications', 'id'), 30, true);
  `);

  for (const [tok, id, email, phone] of [
    ["tok-cust1", "auth-cust-1", "cust1@urmed.test", "+919000000001"],
    ["tok-cust2", "auth-cust-2", "cust2@urmed.test", "+919000000002"],
    ["tok-vendor1", "auth-vendor-1", "vendor1@urmed.test", "+919000000003"],
    ["tok-race", "auth-cust-race", "race@urmed.test", "+919000000004"],
  ]) {
    mockUsers.set(tok, {
      id,
      email,
      phone,
      email_confirmed_at: "2026-09-01T00:00:00.000Z",
      phone_confirmed_at: "2026-09-01T00:00:00.000Z",
    });
  }

  let firstAddrId = 0;
  let secondAddrId = 0;

  await t.test("1. Customer addresses CRUD, auto-defaulting, set_default, and audit logging", async () => {
    const initialRes = await getAddressesRoute(
      authedGet("https://urmed.test/api/customer/addresses", "tok-cust1"),
    );
    assert.equal(initialRes.status, 200);
    assert.equal(initialRes.headers.get("cache-control"), "private, no-store");
    const initialJson = await initialRes.json();
    assert.deepEqual(initialJson.identity, {
      name: "Cust One",
      email: "cust1@urmed.test",
      phone: "9000000001",
    });
    assert.deepEqual(initialJson.addresses, []);

    const create1 = await postAddressesRoute(
      jsonPost("https://urmed.test/api/customer/addresses", "tok-cust1", {
        action: "save",
        label: " Home ",
        address: "101 Jubilee Hills Road Hyderabad",
        latitude: 17.4318,
        longitude: 78.4073,
        isDefault: false,
      }),
    );
    assert.equal(create1.status, 201);
    const json1 = await create1.json();
    firstAddrId = json1.selectedAddressId;
    assert.ok(Number.isInteger(firstAddrId) && firstAddrId >= 1);
    assert.equal(json1.addresses.length, 1);
    assert.equal(json1.addresses[0].isDefault, true);
    assert.equal(json1.addresses[0].latitude, "17.431800");

    const create2 = await postAddressesRoute(
      jsonPost("https://urmed.test/api/customer/addresses", "tok-cust1", {
        action: "save",
        label: "Office",
        address: "42 HITEC City Main Road Hyderabad",
        latitude: "17.4435",
        longitude: "78.3772",
        isDefault: false,
      }),
    );
    assert.equal(create2.status, 201);
    const json2 = await create2.json();
    secondAddrId = json2.selectedAddressId;
    assert.equal(json2.addresses.filter((a) => a.isDefault).length, 1);
    assert.equal(json2.addresses.find((a) => a.id === firstAddrId)?.isDefault, true);
    assert.equal(json2.addresses.find((a) => a.id === secondAddrId)?.isDefault, false);

    // Updating the current default address with isDefault:false must keep it default
    const update1 = await postAddressesRoute(
      jsonPost("https://urmed.test/api/customer/addresses", "tok-cust1", {
        action: "save",
        id: firstAddrId,
        label: "Home Updated",
        address: "101 Jubilee Hills Road Updated Hyderabad",
        latitude: "17.4319",
        longitude: "78.4074",
        isDefault: false,
      }),
    );
    assert.equal(update1.status, 200);
    const update1Json = await update1.json();
    assert.equal(update1Json.addresses.find((a) => a.id === firstAddrId)?.label, "Home Updated");
    assert.equal(update1Json.addresses.find((a) => a.id === firstAddrId)?.isDefault, true);

    const setDefaultRes = await postAddressesRoute(
      jsonPost("https://urmed.test/api/customer/addresses", "tok-cust1", {
        action: "set_default",
        id: secondAddrId,
      }),
    );
    assert.equal(setDefaultRes.status, 200);
    const setDefaultJson = await setDefaultRes.json();
    assert.equal(setDefaultJson.selectedAddressId, secondAddrId);
    assert.equal(setDefaultJson.addresses.filter((a) => a.isDefault).length, 1);
    assert.equal(setDefaultJson.addresses.find((a) => a.id === secondAddrId)?.isDefault, true);
    assert.equal(setDefaultJson.addresses.find((a) => a.id === firstAddrId)?.isDefault, false);

    const audits = await db.query(
      `SELECT action FROM audit_events WHERE entity_type = 'customer_address' ORDER BY id`,
    );
    assert.deepEqual(
      audits.rows.map((r) => r.action),
      [
        "customer.address.created",
        "customer.address.created",
        "customer.address.updated",
        "customer.address.default_changed",
      ],
    );
  });

  await t.test("2. Customer address ownership, auth, validation, and concurrency serialization", async () => {
    assert.equal(
      (await getAddressesRoute(authedGet("https://urmed.test/api/customer/addresses", ""))).status,
      401,
    );
    assert.equal(
      (await getAddressesRoute(authedGet("https://urmed.test/api/customer/addresses", "tok-vendor1"))).status,
      403,
    );

    // Cross-customer save and set_default fail cleanly with 404
    assert.equal(
      (await postAddressesRoute(
        jsonPost("https://urmed.test/api/customer/addresses", "tok-cust2", {
          action: "save",
          id: firstAddrId,
          label: "Hijack",
          address: "Cross customer attempt address line",
          latitude: 17.4,
          longitude: 78.4,
        }),
      )).status,
      404,
    );
    assert.equal(
      (await postAddressesRoute(
        jsonPost("https://urmed.test/api/customer/addresses", "tok-cust2", {
          action: "set_default",
          id: firstAddrId,
        }),
      )).status,
      404,
    );

    // Validation & bad ID failures
    assert.equal(
      (await postAddressesRoute(
        jsonPost("https://urmed.test/api/customer/addresses", "tok-cust1", { action: "unknown" }),
      )).status,
      400,
    );
    assert.equal(
      (await postAddressesRoute(
        jsonPost("https://urmed.test/api/customer/addresses", "tok-cust1", {
          action: "save",
          address: "short",
          latitude: 17.4,
          longitude: 78.4,
        }),
      )).status,
      400,
    );
    assert.equal(
      (await postAddressesRoute(
        jsonPost("https://urmed.test/api/customer/addresses", "tok-cust1", {
          action: "set_default",
          id: 0,
        }),
      )).status,
      400,
    );

    // Concurrent creates claiming isDefault:true serialize via advisory lock so exactly 1 default remains
    const concurrentSaves = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        postAddressesRoute(
          jsonPost("https://urmed.test/api/customer/addresses", "tok-race", {
            action: "save",
            label: `Race-${idx}`,
            address: `Parallel Road Number ${idx} Hyderabad`,
            latitude: "17.450000",
            longitude: "78.390000",
            isDefault: true,
          }),
        ),
      ),
    );
    for (const res of concurrentSaves) {
      assert.equal(res.status, 201);
    }
    const defaultsCount = await db.queryOne(
      `SELECT COUNT(*) AS "defaults" FROM customer_addresses WHERE profile_id = 4 AND is_default = TRUE`,
    );
    assert.equal(defaultsCount?.defaults, 1);
  });

  await t.test("3. Customer safety CRUD: pill reminders, consents, notifications, and audit records", async () => {
    const initRes = await getSafetyRoute(authedGet("https://urmed.test/api/customer/safety", "tok-cust1"));
    assert.equal(initRes.status, 200);
    assert.equal(initRes.headers.get("cache-control"), "private, no-store");
    const initJson = await initRes.json();
    assert.equal(initJson.policyVersion, "URMED-DPDP-2026.1");
    assert.equal(initJson.notifications.length, 2);
    // Unread notification (id 11) must be ordered ahead of already-read notification (id 10)
    assert.equal(initJson.notifications[0].id, 11);

    const createRem = await postSafetyRoute(
      jsonPost("https://urmed.test/api/customer/safety", "tok-cust1", {
        action: "create_reminder",
        medicineName: "Metformin 500",
        dosageInstructions: "After breakfast",
        reminderTime: "08:30",
        startDate: "2026-09-01",
        endDate: "2026-09-30",
        recurrenceRule: "daily",
      }),
    );
    assert.equal(createRem.status, 201);
    assert.equal(createRem.headers.get("cache-control"), "private, no-store");

    const afterCreate = await (
      await getSafetyRoute(authedGet("https://urmed.test/api/customer/safety", "tok-cust1"))
    ).json();
    assert.equal(afterCreate.reminders.length, 1);
    const remId = afterCreate.reminders[0].id;
    assert.equal(afterCreate.reminders[0].startDate, "2026-09-01");
    assert.equal(afterCreate.reminders[0].endDate, "2026-09-30");
    assert.equal(afterCreate.reminders[0].active, true);

    const updateRem = await postSafetyRoute(
      jsonPost("https://urmed.test/api/customer/safety", "tok-cust1", {
        action: "update_reminder",
        id: remId,
        medicineName: "Metformin XR 500",
        dosageInstructions: "After dinner",
        reminderTime: "20:00",
        startDate: "2026-09-01",
        endDate: "2026-10-15",
        recurrenceRule: "weekdays",
      }),
    );
    assert.equal(updateRem.status, 200);

    const toggleOff = await postSafetyRoute(
      jsonPost("https://urmed.test/api/customer/safety", "tok-cust1", {
        action: "toggle_reminder",
        id: remId,
        active: false,
      }),
    );
    assert.equal(toggleOff.status, 200);

    const afterToggle = await (
      await getSafetyRoute(authedGet("https://urmed.test/api/customer/safety", "tok-cust1"))
    ).json();
    assert.equal(afterToggle.reminders[0].medicineName, "Metformin XR 500");
    assert.equal(afterToggle.reminders[0].active, false);

    // Grant then withdraw consent (tests PG boolean CASE + latest per-purpose query)
    assert.equal(
      (await postSafetyRoute(
        jsonPost("https://urmed.test/api/customer/safety", "tok-cust1", {
          action: "consent",
          purpose: "health_reminders",
          granted: true,
        }),
      )).status,
      200,
    );
    assert.equal(
      (await postSafetyRoute(
        jsonPost("https://urmed.test/api/customer/safety", "tok-cust1", {
          action: "consent",
          purpose: "health_reminders",
          granted: false,
        }),
      )).status,
      200,
    );

    // Read unread notification
    assert.equal(
      (await postSafetyRoute(
        jsonPost("https://urmed.test/api/customer/safety", "tok-cust1", {
          action: "read_notification",
          id: 11,
        }),
      )).status,
      200,
    );

    const afterSafety = await (
      await getSafetyRoute(authedGet("https://urmed.test/api/customer/safety", "tok-cust1"))
    ).json();
    assert.equal(afterSafety.consents.length, 1);
    assert.equal(afterSafety.consents[0].consentStatus, "withdrawn");
    assert.equal(afterSafety.consents[0].grantedAt, null);
    assert.ok(afterSafety.consents[0].withdrawnAt);
    assert.ok(afterSafety.notifications.find((n) => n.id === 11)?.readAt);

    // Delete reminder + repeated delete -> 404
    assert.equal(
      (await postSafetyRoute(
        jsonPost("https://urmed.test/api/customer/safety", "tok-cust1", {
          action: "delete_reminder",
          id: remId,
        }),
      )).status,
      200,
    );
    assert.equal(
      (await postSafetyRoute(
        jsonPost("https://urmed.test/api/customer/safety", "tok-cust1", {
          action: "delete_reminder",
          id: remId,
        }),
      )).status,
      404,
    );
  });

  await t.test("4. Customer safety authorization, cross-customer isolation, and validation errors", async () => {
    assert.equal(
      (await getSafetyRoute(authedGet("https://urmed.test/api/customer/safety", ""))).status,
      401,
    );
    assert.equal(
      (await getSafetyRoute(authedGet("https://urmed.test/api/customer/safety", "tok-vendor1"))).status,
      403,
    );

    // Create a reminder on cust1 so cust2 can attempt cross-customer access
    await postSafetyRoute(
      jsonPost("https://urmed.test/api/customer/safety", "tok-cust1", {
        action: "create_reminder",
        medicineName: "Vitamin D3",
        dosageInstructions: "Once daily",
        reminderTime: "09:00",
        startDate: "2026-09-05",
        recurrenceRule: "daily",
      }),
    );
    const listCust1 = await (
      await getSafetyRoute(authedGet("https://urmed.test/api/customer/safety", "tok-cust1"))
    ).json();
    const remId = listCust1.reminders[0].id;

    assert.equal(
      (await postSafetyRoute(
        jsonPost("https://urmed.test/api/customer/safety", "tok-cust2", {
          action: "update_reminder",
          id: remId,
          medicineName: "Tampered",
          dosageInstructions: "X",
          reminderTime: "10:00",
          startDate: "2026-09-05",
          recurrenceRule: "daily",
        }),
      )).status,
      404,
    );
    assert.equal(
      (await postSafetyRoute(
        jsonPost("https://urmed.test/api/customer/safety", "tok-cust2", {
          action: "toggle_reminder",
          id: remId,
          active: false,
        }),
      )).status,
      404,
    );
    assert.equal(
      (await postSafetyRoute(
        jsonPost("https://urmed.test/api/customer/safety", "tok-cust2", {
          action: "delete_reminder",
          id: remId,
        }),
      )).status,
      404,
    );
    assert.equal(
      (await postSafetyRoute(
        jsonPost("https://urmed.test/api/customer/safety", "tok-cust2", {
          action: "read_notification",
          id: 10,
        }),
      )).status,
      404,
    );

    // Validation rejections
    for (const badBody of [
      { action: "unknown" },
      { action: "create_reminder", medicineName: "Med", reminderTime: "25:00", startDate: "2026-09-01", recurrenceRule: "daily" },
      { action: "create_reminder", medicineName: "Med", reminderTime: "09:00", startDate: "not-a-date", recurrenceRule: "daily" },
      { action: "create_reminder", medicineName: "Med", reminderTime: "09:00", startDate: "2026-09-10", endDate: "2026-09-01", recurrenceRule: "daily" },
      { action: "create_reminder", medicineName: "Med", reminderTime: "09:00", startDate: "2026-09-01", recurrenceRule: "hourly" },
      { action: "consent", purpose: "illegal_purpose", granted: true },
      { action: "read_notification", id: "abc" },
    ]) {
      const res = await postSafetyRoute(
        jsonPost("https://urmed.test/api/customer/safety", "tok-cust1", badBody),
      );
      assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(badBody)}`);
    }
  });

  await t.test("5. Audit trigger failures roll back address and safety transactions atomically", async () => {
    const beforeAddrs = await db.query(
      `SELECT id, label, is_default AS "isDefault" FROM customer_addresses WHERE profile_id = 1 ORDER BY id`,
    );
    const beforeReminders = await db.query(
      `SELECT id, medicine_name AS "medicineName", active FROM pill_reminders WHERE customer_profile_id = 1 ORDER BY id`,
    );
    const beforeConsentsCount = (
      await db.queryOne(`SELECT COUNT(*) AS "c" FROM data_consents WHERE profile_id = 1`)
    )?.c;

    await db.execute(`
      CREATE OR REPLACE FUNCTION public.abort_impl12_audit() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'forced_impl12_audit_failure';
      END;
      $$ LANGUAGE plpgsql;
    `);
    await db.execute(`
      CREATE TRIGGER trg_abort_impl12_audit BEFORE INSERT ON audit_events
      FOR EACH ROW EXECUTE FUNCTION public.abort_impl12_audit();
    `);

    const addrFailCreate = await postAddressesRoute(
      jsonPost("https://urmed.test/api/customer/addresses", "tok-cust1", {
        action: "save",
        label: "Rollback Address",
        address: "Should Rollback Complete Street",
        latitude: 17.44,
        longitude: 78.38,
        isDefault: true,
      }),
    );
    assert.equal(addrFailCreate.status, 500);

    const addrFailDefault = await postAddressesRoute(
      jsonPost("https://urmed.test/api/customer/addresses", "tok-cust1", {
        action: "set_default",
        id: firstAddrId,
      }),
    );
    assert.equal(addrFailDefault.status, 500);

    const remFailCreate = await postSafetyRoute(
      jsonPost("https://urmed.test/api/customer/safety", "tok-cust1", {
        action: "create_reminder",
        medicineName: "Rollback Pill",
        dosageInstructions: "None",
        reminderTime: "10:00",
        startDate: "2026-09-01",
        recurrenceRule: "daily",
      }),
    );
    assert.equal(remFailCreate.status, 500);

    const existingRemId = Number(beforeReminders.rows[0].id);
    const remFailUpdate = await postSafetyRoute(
      jsonPost("https://urmed.test/api/customer/safety", "tok-cust1", {
        action: "update_reminder",
        id: existingRemId,
        medicineName: "Should Rollback",
        dosageInstructions: "None",
        reminderTime: "11:00",
        startDate: "2026-09-05",
        recurrenceRule: "weekly",
      }),
    );
    assert.equal(remFailUpdate.status, 500);

    const remFailDelete = await postSafetyRoute(
      jsonPost("https://urmed.test/api/customer/safety", "tok-cust1", {
        action: "delete_reminder",
        id: existingRemId,
      }),
    );
    assert.equal(remFailDelete.status, 500);

    const consentFail = await postSafetyRoute(
      jsonPost("https://urmed.test/api/customer/safety", "tok-cust1", {
        action: "consent",
        purpose: "marketing",
        granted: true,
      }),
    );
    assert.equal(consentFail.status, 500);

    await db.execute(
      `DROP TRIGGER trg_abort_impl12_audit ON audit_events; DROP FUNCTION public.abort_impl12_audit();`,
    );

    const afterAddrs = await db.query(
      `SELECT id, label, is_default AS "isDefault" FROM customer_addresses WHERE profile_id = 1 ORDER BY id`,
    );
    const afterReminders = await db.query(
      `SELECT id, medicine_name AS "medicineName", active FROM pill_reminders WHERE customer_profile_id = 1 ORDER BY id`,
    );
    const afterConsentsCount = (
      await db.queryOne(`SELECT COUNT(*) AS "c" FROM data_consents WHERE profile_id = 1`)
    )?.c;

    assert.deepEqual(afterAddrs.rows, beforeAddrs.rows);
    assert.deepEqual(afterReminders.rows, beforeReminders.rows);
    assert.equal(afterConsentsCount, beforeConsentsCount);

    // Verify platform audit hash chain remains unbroken
    const auditChain = await db.query(
      `SELECT previous_event_hash AS "prev", event_hash AS "curr" FROM audit_events WHERE vendor_id IS NULL ORDER BY id`,
    );
    assert.ok(auditChain.rows.length >= 10);
    for (let i = 1; i < auditChain.rows.length; i += 1) {
      assert.equal(auditChain.rows[i].prev, auditChain.rows[i - 1].curr);
    }
  });
});
