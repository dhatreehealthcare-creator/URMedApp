import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

const razorpaySecret = process.env.URMED_INTEGRATION_RAZORPAY_SECRET;
const webhookSecret = process.env.URMED_INTEGRATION_WEBHOOK_SECRET;
const inactiveToken = process.env.URMED_INTEGRATION_INACTIVE_TOKEN;
const integrationTestAuthSecret = process.env.URMED_INTEGRATION_TEST_AUTH_SECRET;
const migrationCount = Number(process.env.URMED_INTEGRATION_MIGRATION_COUNT);
const inspectPersistence = globalThis.__URMED_INTEGRATION_INSPECT__;
const triggerScheduled = globalThis.__URMED_INTEGRATION_SCHEDULED__;
const setTestClaims = globalThis.__URMED_INTEGRATION_SET_TEST_CLAIMS__;
const expireOrder = globalThis.__URMED_INTEGRATION_EXPIRE_ORDER__;
const orderEvidence = globalThis.__URMED_INTEGRATION_ORDER_EVIDENCE__;
const deliveryEvidence = globalThis.__URMED_INTEGRATION_DELIVERY_EVIDENCE__;
const outboxHarness = globalThis.__URMED_INTEGRATION_OUTBOX__;
const setupStage2c2b = globalThis.__URMED_INTEGRATION_SETUP_STAGE2C2B__;
const setRazorpaySettlementMock = globalThis.__URMED_INTEGRATION_SET_RAZORPAY_SETTLEMENT__;
for (const [name, value] of Object.entries({
  baseUrl: process.env.URMED_INTEGRATION_BASE_URL,
  inspectPersistence,
  triggerScheduled,
  setTestClaims,
  expireOrder,
  orderEvidence,
  deliveryEvidence,
  outboxHarness,
  setupStage2c2b,
  setRazorpaySettlementMock,
  razorpaySecret,
  webhookSecret,
  inactiveToken,
  integrationTestAuthSecret,
  migrationCount,
})) {
  if (!value) throw new Error(`${name} is required; run this file through npm run test:integration`);
}

const context = {
  tokens: {},
  vendorId: 0,
  customerAddressId: 0,
  inventoryId: 0,
  invoiceOrderId: 0,
  invoiceId: 0,
  multiLineOrderId: 0,
  multiRxOrderId: 0,
  legacyId: 0,
  purchaseItemId: 0,
  successfulOrderId: 0,
  failedOrderId: 0,
  cancelledOrderId: 0,
  rejectedOrderId: 0,
  expiredOrderId: 0,
  abandonedOrderId: 0,
  documentId: 0,
  supplierReturnNumber: "",
  inventoryAdjustmentNumber: "",
  inventoryCountSessionNumber: "",
  firstReturnReleasedAt: "",
  abandonedReleasedAt: "",
  objectsBefore: 0,
  identityRaceWinners: [],
  manufacturerRequestId: 0,
  manufacturerId: 0,
  manufacturerTargetId: 0,
  manufacturerProductId: 0,
  manufacturerInventoryId: 0,
  offlineSaleId: 0,
  offlineRxSaleId: 0,
  offlinePrescriptionId: 0,
  offlinePrescriptionDocumentId: 0,
  vendorNotificationId: 0,
  vendorNotificationReplacementId: 0,
};

async function api(pathname, options = {}) {
  const headers = new Headers(options.headers ?? {});
  if (options.token) headers.set("authorization", `Bearer ${options.token}`);
  let body = options.body;
  if (options.json !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(options.json);
  }
  const method = options.method ?? (body ? "POST" : "GET");
  let response;
  try {
    response = await fetch(`${process.env.URMED_INTEGRATION_BASE_URL}${pathname}`, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    throw new Error(`${method} ${pathname} failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  const text = new TextDecoder().decode(bytes);
  const payload = response.headers.get("content-type")?.includes("application/json") && text ? JSON.parse(text) : null;
  return { response, status: response.status, payload, text, bytes };
}

async function expectStatus(resultPromise, status, label) {
  const result = await resultPromise;
  assert.equal(result.status, status, `${label}: ${result.text}`);
  return result;
}

async function login(email) {
  const result = await expectStatus(api("/api/auth/test-login", {
    headers: { "x-urmed-integration-key": integrationTestAuthSecret },
    json: { email, password: "Urmed@Test2026!" },
  }), 200, `login ${email}`);
  assert.equal(typeof result.payload?.token, "string");
  return result.payload.token;
}

function isoDate(offsetDays = 0) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

function signed(secret, value) {
  return createHmac("sha256", secret).update(value).digest("hex");
}

async function createOnlineOrder(quantity, inventoryId = context.inventoryId, prescriptionId) {
  return expectStatus(api("/api/orders", {
    token: context.tokens.customer,
    json: {
      items: [{ inventoryId, quantity }],
      paymentMethod: "online",
      deliveryMethod: "pickup",
      placeOfSupplyStateCode: "36",
      customerAddressId: context.customerAddressId,
      ...(prescriptionId ? { prescriptionId } : {}),
    },
  }), 201, "create online order");
}

async function inventoryMine(token = context.tokens.vendor) {
  return expectStatus(api("/api/inventory?scope=mine", { token }), 200, "vendor inventory");
}

function inventoryRow(payload, id) {
  return payload.inventory.find((row) => row.id === id);
}

async function scenario(name, callback) {
  const started = Date.now();
  try {
    await callback();
    console.log(`[integration] ✓ ${name} (${Date.now() - started}ms)`);
  } catch (error) {
    throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

function assertPrivateReport(result, report) {
  assert.equal(result.payload?.report, report);
  assert.match(result.response.headers.get("cache-control") ?? "", /private.*no-store/i);
  assert.equal(result.response.headers.get("content-type")?.includes("application/json"), true);
}

function assertReportCsv(result, filename, header) {
  assert.equal(result.response.headers.get("content-type"), "text/csv; charset=utf-8");
  assert.equal(result.response.headers.get("content-disposition"), `attachment; filename="${filename}"`);
  assert.match(result.response.headers.get("cache-control") ?? "", /private.*no-store/i);
  assert.equal(result.response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(result.text.split(/\r?\n/)[0], header);
}

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

export async function runPhase0IntegrationSuite() {
  await scenario("test identities enforce role, status, archive, and admin boundaries", async () => {
    context.tokens.customer = await login("customer@urmed.test");
    context.tokens.vendor = await login("vendor@urmed.test");
    context.tokens.admin = await login("admin@urmed.test");
    context.tokens.customerTwo = await login("customer-two@urmed.test");
    context.tokens.vendorTwo = await login("vendor-two@urmed.test");
    context.tokens.vendorOperationalTwo = await login("vendor-operational-two@urmed.test");
    context.tokens.customerPhonePending = await login("customer-phone-pending@urmed.test");
    context.tokens.vendorInventoryStaff = await login("vendor-inventory-staff@urmed.test");
    context.tokens.vendorDeliveryCoordinator = await login("vendor-delivery-coordinator@urmed.test");
    context.tokens.vendorCounterStaff = await login("vendor-counter-staff@urmed.test");
    context.tokens.vendorExpiredPos = await login("vendor-expired-pos@urmed.test");
    context.tokens.delivery = await login("delivery@urmed.test");
    context.tokens.deliveryTwo = await login("delivery-two@urmed.test");

    const verificationReturnPage = await expectStatus(api("/vendor/verification-return?type=signup&token=must-not-render"), 200, "vendor verification return page");
    assert.match(verificationReturnPage.text, /Verifying your email/);
    assert.doesNotMatch(verificationReturnPage.text, /must-not-render/);
    const verificationProblemPage = await expectStatus(api("/vendor/verification-return?error=access_denied&error_description=must-not-render"), 200, "vendor verification problem page");
    assert.match(verificationProblemPage.text, /Verification needs attention/);
    assert.doesNotMatch(verificationProblemPage.text, /must-not-render/);
    const registrationStatusPage = await expectStatus(api("/vendor/registration/status"), 200, "vendor registration status page");
    assert.match(registrationStatusPage.text, /Loading your registration status/);
    await expectStatus(api("/api/vendor/registration/status"), 401, "unauthenticated registration status API");
    await expectStatus(api("/api/orders"), 401, "unauthenticated order list");
    await expectStatus(api("/api/admin/operations", { token: context.tokens.customer }), 403, "customer admin access");
    await expectStatus(api("/api/admin/operations", { token: context.tokens.vendor }), 403, "vendor admin access");
    await expectStatus(api("/api/admin/operations", { token: context.tokens.admin }), 200, "administrator access");
    await expectStatus(api("/api/auth/profile", { token: inactiveToken }), 401, "inactive session");
    await expectStatus(api("/api/auth/test-login", {
      headers: { "x-urmed-integration-key": integrationTestAuthSecret },
      json: { email: "inactive@urmed.test", password: "Urmed@Test2026!" },
    }), 401, "inactive account login");

    const recoveredLogin = await expectStatus(api("/api/auth/test-login", {
      headers: { "x-urmed-integration-key": integrationTestAuthSecret },
      json: { email: "recovered-only@urmed.test", password: "Urmed@Test2026!" },
    }), 401, "recovered archive login");
    assert.match(recoveredLogin.payload.error, /incorrect/i);
    await expectStatus(api("/api/auth/profile", {
      method: "POST",
      token: "urmed_test_recovered_archive_has_no_session",
      json: { role: "customer", name: "Recovered" },
    }), 401, "recovered archive profile creation");
    const recovery = await expectStatus(api("/api/admin/recovery", { token: context.tokens.admin }), 200, "admin recovery archive");
    assert.ok(recovery.payload.customers.some((customer) => customer.email === "recovered-only@urmed.test"));
    assert.equal(recovery.payload.security.recoveredRecordsCanAuthenticate, false);
    await expectStatus(api("/api/admin/recovery", { token: context.tokens.customer }), 403, "customer recovery archive access");

    const inventory = await inventoryMine();
    const stock = inventory.payload.inventory.find((row) => row.batchNumber === "TEST-URMED-001");
    assert.ok(stock, "seeded vendor stock must be visible");
    context.inventoryId = stock.id;
    context.legacyId = stock.legacyId;
    await expectStatus(api("/api/vendor/operations", { token: context.tokens.vendor }), 200, "vendor operations");
    const vendorProfile = await expectStatus(api("/api/auth/profile", { token: context.tokens.vendor }), 200, "vendor tenant identity");
    context.vendorId = vendorProfile.payload.profile.vendorId;
    assert.ok(context.vendorId > 0);
  });

  await scenario("vendor notification inbox is private, tenant-scoped, versioned, audited, and re-alertable", async () => {
    await expectStatus(api("/api/vendor/notifications"), 401, "unauthenticated vendor notification inbox");
    await expectStatus(api("/api/vendor/notifications", { token: context.tokens.customer }), 403, "customer vendor notification inbox");
    await expectStatus(api("/api/vendor/notifications", { token: context.tokens.vendorDeliveryCoordinator }), 403, "delivery coordinator notification inbox");

    const initialScheduled = await triggerScheduled("30 0 * * *");
    if (initialScheduled.status !== 200) throw new Error(`scheduled vendor inventory alerts: ${initialScheduled.text}`);
    const deduplicatedScheduled = await triggerScheduled("30 0 * * *");
    if (deduplicatedScheduled.status !== 200) throw new Error(`repeated scheduled vendor inventory alerts: ${deduplicatedScheduled.text}`);

    const ownerInbox = await expectStatus(api("/api/vendor/notifications?includeResolved=true&limit=100", {
      token: context.tokens.vendor,
    }), 200, "vendor owner notification inbox");
    assert.match(ownerInbox.response.headers.get("cache-control") ?? "", /private.*no-store/i);
    assert.equal(ownerInbox.payload.canManage, true);
    const target = ownerInbox.payload.notifications.find((notification) =>
      notification.notificationType === "inventory_near_expiry"
        && notification.referenceType === "inventory_batch"
        && notification.referenceId === 900042);
    assert.ok(target, "the scheduled handler must create the primary vendor near-expiry alert");
    assert.equal(ownerInbox.payload.notifications.filter((notification) =>
      notification.notificationType === "inventory_near_expiry"
        && notification.referenceType === "inventory_batch"
        && notification.referenceId === 900042).length, 1, "scheduled retries must keep one active occurrence");
    assert.equal(ownerInbox.payload.notifications.some((notification) => notification.referenceId === 900043), false,
      "the primary vendor inbox must not expose the other vendor fixture");
    context.vendorNotificationId = target.id;

    const otherVendorInbox = await expectStatus(api("/api/vendor/notifications?includeResolved=true&limit=100", {
      token: context.tokens.vendorOperationalTwo,
    }), 200, "other vendor notification inbox");
    assert.ok(otherVendorInbox.payload.notifications.some((notification) => notification.referenceId === 900043));
    assert.equal(otherVendorInbox.payload.notifications.some((notification) => notification.referenceId === 900042), false);
    await expectStatus(api("/api/vendor/notifications", {
      token: context.tokens.vendorOperationalTwo,
      json: { id: target.id, version: target.version, action: "read" },
    }), 404, "cross-vendor notification transition");

    const counterInbox = await expectStatus(api("/api/vendor/notifications?limit=100", {
      token: context.tokens.vendorCounterStaff,
    }), 200, "read-only counter notification inbox");
    assert.equal(counterInbox.payload.canManage, false);
    assert.ok(counterInbox.payload.notifications.some((notification) => notification.id === target.id));
    const counterReadable = counterInbox.payload.notifications.find((notification) =>
      notification.notificationType === "inventory_zero_stock"
        && notification.message.includes("P503 Primary Vendor Alert Fixture"));
    assert.ok(counterReadable);
    const counterRead = await expectStatus(api("/api/vendor/notifications", {
      token: context.tokens.vendorCounterStaff,
      json: { id: counterReadable.id, version: counterReadable.version, action: "read" },
    }), 200, "counter staff can mark an inventory alert read");
    assert.equal(counterRead.payload.notification.lifecycleStatus, "read");
    await expectStatus(api("/api/vendor/notifications", {
      token: context.tokens.vendorCounterStaff,
      json: { id: target.id, version: target.version, action: "acknowledge" },
    }), 403, "counter staff cannot acknowledge inventory alert");
    const inventoryManagerInbox = await expectStatus(api("/api/vendor/notifications?limit=100", {
      token: context.tokens.vendorInventoryStaff,
    }), 200, "inventory manager notification inbox");
    assert.equal(inventoryManagerInbox.payload.canManage, true);

    const read = await expectStatus(api("/api/vendor/notifications", {
      token: context.tokens.vendor,
      json: { id: target.id, version: 0, action: "read" },
    }), 200, "read vendor inventory alert");
    assert.equal(read.payload.updated, true);
    assert.equal(read.payload.notification.lifecycleStatus, "read");
    assert.equal(read.payload.notification.version, 1);
    assert.ok(read.payload.notification.readAt);
    const repeatedRead = await expectStatus(api("/api/vendor/notifications", {
      token: context.tokens.vendor,
      json: { id: target.id, version: 0, action: "read" },
    }), 200, "idempotent read retry");
    assert.equal(repeatedRead.payload.updated, false);
    assert.equal(repeatedRead.payload.unchanged, true);
    assert.equal(repeatedRead.payload.notification.version, 1);

    const acknowledged = await expectStatus(api("/api/vendor/notifications", {
      token: context.tokens.vendorInventoryStaff,
      json: { id: target.id, version: 1, action: "acknowledge" },
    }), 200, "inventory manager acknowledges alert");
    assert.equal(acknowledged.payload.notification.lifecycleStatus, "acknowledged");
    assert.equal(acknowledged.payload.notification.version, 2);
    assert.ok(acknowledged.payload.notification.acknowledgedAt);

    const snoozedUntil = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    await expectStatus(api("/api/vendor/notifications", {
      token: context.tokens.vendor,
      json: { id: target.id, version: 1, action: "snooze", snoozedUntil },
    }), 409, "stale notification version is rejected");
    const snoozed = await expectStatus(api("/api/vendor/notifications", {
      token: context.tokens.vendorInventoryStaff,
      json: { id: target.id, version: 2, action: "snooze", snoozedUntil },
    }), 200, "snooze vendor inventory alert");
    assert.equal(snoozed.payload.notification.lifecycleStatus, "snoozed");
    assert.equal(snoozed.payload.notification.version, 3);
    assert.equal(snoozed.payload.notification.snoozedUntil, snoozedUntil);

    const resolved = await expectStatus(api("/api/vendor/notifications", {
      token: context.tokens.vendor,
      json: { id: target.id, version: 3, action: "resolve", reason: "P503 replacement stock ordered" },
    }), 200, "resolve vendor inventory alert");
    assert.equal(resolved.payload.notification.lifecycleStatus, "resolved");
    assert.equal(resolved.payload.notification.version, 4);
    assert.equal(resolved.payload.notification.resolutionReason, "P503 replacement stock ordered");
    const activeAfterResolution = await expectStatus(api("/api/vendor/notifications?limit=100", {
      token: context.tokens.vendor,
    }), 200, "active notification inbox after resolution");
    assert.equal(activeAfterResolution.payload.notifications.some((notification) => notification.id === target.id), false);

    const reAlertScheduled = await triggerScheduled("30 0 * * *");
    if (reAlertScheduled.status !== 200) throw new Error(`resolved-condition vendor re-alert: ${reAlertScheduled.text}`);
    const withResolved = await expectStatus(api("/api/vendor/notifications?includeResolved=true&limit=100", {
      token: context.tokens.vendor,
    }), 200, "resolved and re-alerted notification history");
    const occurrences = withResolved.payload.notifications.filter((notification) =>
      notification.notificationType === "inventory_near_expiry"
        && notification.referenceType === "inventory_batch"
        && notification.referenceId === 900042);
    assert.equal(occurrences.length, 2);
    assert.equal(occurrences.filter((notification) => notification.lifecycleStatus === "resolved").length, 1);
    const replacement = occurrences.find((notification) => notification.lifecycleStatus !== "resolved");
    assert.ok(replacement);
    assert.notEqual(replacement.id, target.id);
    context.vendorNotificationReplacementId = replacement.id;
    const repeatedReAlert = await triggerScheduled("30 0 * * *");
    if (repeatedReAlert.status !== 200) throw new Error(`repeated resolved-condition vendor re-alert: ${repeatedReAlert.text}`);
    const afterRepeatedReAlert = await expectStatus(api("/api/vendor/notifications?includeResolved=true&limit=100", {
      token: context.tokens.vendor,
    }), 200, "deduplicated replacement notification history");
    assert.equal(afterRepeatedReAlert.payload.notifications.filter((notification) =>
      notification.notificationType === "inventory_near_expiry"
        && notification.referenceType === "inventory_batch"
        && notification.referenceId === 900042).length, 2);
  });

  await scenario("saved customer addresses are verified, editable, defaulted, and tenant scoped", async () => {
    const initial = await expectStatus(api("/api/customer/addresses", { token: context.tokens.customer }), 200, "customer address book");
    assert.deepEqual(initial.payload.identity, {
      name: "URMED Test Customer",
      email: "customer@urmed.test",
      phone: "0000000001",
    });
    assert.equal(initial.payload.addresses.length, 1);
    assert.equal(initial.payload.addresses[0].id, 900010);
    assert.equal(initial.payload.addresses[0].isDefault, true);
    const otherCustomer = await expectStatus(api("/api/customer/addresses", { token: context.tokens.customerTwo }), 200, "other customer address book");
    assert.deepEqual(otherCustomer.payload.addresses.map((address) => address.id), [900011]);

    const created = await expectStatus(api("/api/customer/addresses", {
      token: context.tokens.customer,
      json: {
        action: "save",
        label: "P4 Work",
        address: "P4 customer work address",
        latitude: "17.432000",
        longitude: "78.407500",
        isDefault: false,
      },
    }), 201, "create owned customer address");
    const createdId = created.payload.selectedAddressId;
    assert.ok(createdId > 0);
    await expectStatus(api("/api/customer/addresses", {
      token: context.tokens.customerTwo,
      json: {
        action: "save",
        id: createdId,
        label: "Cross tenant edit",
        address: "Cross tenant address must not save",
        latitude: "17.432000",
        longitude: "78.407500",
      },
    }), 404, "cross-customer address edit");
    const edited = await expectStatus(api("/api/customer/addresses", {
      token: context.tokens.customer,
      json: {
        action: "save",
        id: createdId,
        label: "P4 Office",
        address: "P4 edited customer office address",
        latitude: "17.432100",
        longitude: "78.407600",
        isDefault: false,
      },
    }), 200, "edit owned customer address");
    assert.equal(edited.payload.addresses.find((address) => address.id === createdId).label, "P4 Office");
    const defaulted = await expectStatus(api("/api/customer/addresses", {
      token: context.tokens.customer,
      json: { action: "set_default", id: createdId },
    }), 200, "set customer default address");
    assert.equal(defaulted.payload.addresses.filter((address) => address.isDefault).length, 1);
    assert.equal(defaulted.payload.addresses.find((address) => address.isDefault).id, createdId);
    context.customerAddressId = createdId;

    await expectStatus(api("/api/orders", {
      token: context.tokens.customer,
      json: {
        items: [{ inventoryId: context.inventoryId, quantity: 1 }],
        customerAddressId: 900011,
        paymentMethod: "online",
        deliveryMethod: "pickup",
        placeOfSupplyStateCode: "36",
      },
    }), 404, "cross-customer checkout address");
    const phoneMismatch = await expectStatus(api("/api/orders", {
      token: context.tokens.customer,
      json: {
        items: [{ inventoryId: context.inventoryId, quantity: 1 }],
        customerAddressId: createdId,
        customerPhone: "9999999999",
        paymentMethod: "online",
        deliveryMethod: "pickup",
        placeOfSupplyStateCode: "36",
      },
    }), 409, "checkout phone cannot override verified profile");
    assert.match(phoneMismatch.payload.error, /re-verify.*mobile number/i);
  });

  await scenario("vendor order workflow requires sale.write without unauthorized side effects", async () => {
    const created = await expectStatus(api("/api/orders", {
      token: context.tokens.customer,
      json: {
        items: [{ inventoryId: context.inventoryId, quantity: 1 }],
        customerAddressId: context.customerAddressId,
        paymentMethod: "cod",
        deliveryMethod: "pickup",
        placeOfSupplyStateCode: "36",
      },
    }), 201, "create guarded staff-permission order");
    const orderId = created.payload.order.id;

    for (const [token, label] of [
      [context.tokens.vendorInventoryStaff, "inventory manager"],
      [context.tokens.vendorDeliveryCoordinator, "delivery coordinator"],
    ]) {
      const listDenied = await expectStatus(api("/api/orders", { token }), 403, `${label} generic order list denied`);
      assert.match(listDenied.response.headers.get("cache-control") ?? "", /no-store/i);
      const trackingDenied = await expectStatus(api(`/api/orders/${orderId}/tracking`, { token }), 403, `${label} tracking read denied`);
      assert.match(trackingDenied.response.headers.get("cache-control") ?? "", /no-store/i);
    }

    const counterList = await expectStatus(api("/api/orders", {
      token: context.tokens.vendorCounterStaff,
    }), 200, "counter staff sale.write order list");
    assert.equal(counterList.payload.orders.some((order) => order.id === orderId), true);
    assert.match(counterList.response.headers.get("cache-control") ?? "", /private.*no-store/i);
    const counterTracking = await expectStatus(api(`/api/orders/${orderId}/tracking`, {
      token: context.tokens.vendorCounterStaff,
    }), 200, "counter staff sale.write tracking read");
    assert.match(counterTracking.response.headers.get("cache-control") ?? "", /private.*no-store/i);

    const before = await orderEvidence(orderId);
    for (const [token, label] of [
      [context.tokens.vendorInventoryStaff, "inventory manager"],
      [context.tokens.vendorDeliveryCoordinator, "delivery coordinator"],
    ]) {
      await expectStatus(api(`/api/orders/${orderId}/tracking`, {
        token,
        json: { status: "cancelled", note: `${label} must not mutate this order` },
      }), 403, `${label} tracking mutation denied`);
    }
    assert.deepEqual(await orderEvidence(orderId), before,
      "denied staff requests must not change order, inventory, stock/accounting ledgers, events, or audit evidence");

    await expectStatus(api(`/api/orders/${orderId}/tracking`, {
      token: context.tokens.vendorCounterStaff,
      json: { status: "cancelled", note: "Authorized counter cancellation fixture" },
    }), 200, "counter staff sale.write tracking mutation");
    const after = await orderEvidence(orderId);
    assert.equal(after.order.orderStatus, "cancelled");
    assert.equal(after.order.inventoryStatus, "released");
    assert.equal(after.inventory[0].quantity, before.inventory[0].quantity + 1);
    assert.equal(after.stockLedgerCount, before.stockLedgerCount + 1);
  });

  await scenario("delivery locations require fresh proof and expose only published operational coordinates", async () => {
    const initial = await expectStatus(api("/api/delivery", { token: context.tokens.delivery }), 200, "delivery workspace");
    assert.match(initial.response.headers.get("cache-control") ?? "", /private.*no-store/i);
    assert.doesNotMatch(initial.text, /Test location, Hyderabad, Telangana/);
    assert.doesNotMatch(initial.text, /17\.4318|78\.4073/);

    const missing = await expectStatus(api("/api/delivery", {
      token: context.tokens.delivery,
      json: { availabilityStatus: "online", latitude: "17.432200", longitude: "78.407700", accuracy: 10 },
    }), 400, "missing browser location timestamp");
    assert.match(missing.payload.error, /timestamp/i);
    await expectStatus(api("/api/delivery", {
      token: context.tokens.delivery,
      json: { availabilityStatus: "online", latitude: "17.432200", longitude: "78.407700", accuracy: 10, capturedAt: new Date(Date.now() - 60_000).toISOString() },
    }), 400, "stale browser location");
    await expectStatus(api("/api/delivery", {
      token: context.tokens.delivery,
      json: { availabilityStatus: "online", latitude: "17.432200", longitude: "78.407700", accuracy: 250, capturedAt: new Date().toISOString() },
    }), 400, "inaccurate browser location");

    const capturedAt = new Date().toISOString();
    const proof = { availabilityStatus: "online", latitude: "17.432200", longitude: "78.407700", accuracy: 12, capturedAt, source: "gps_watch" };
    await expectStatus(api("/api/delivery", { token: context.tokens.delivery, json: proof }), 200, "fresh browser location");
    const afterFresh = await deliveryEvidence();
    assert.equal(afterFresh.agent.availabilityStatus, "online");
    assert.equal(afterFresh.availabilityAuditCount, 1);
    assert.equal(afterFresh.locationPingAuditCount, 0);
    await expectStatus(api("/api/delivery", { token: context.tokens.delivery, json: proof }), 409, "replayed browser location");
    await expectStatus(api("/api/delivery", {
      token: context.tokens.delivery,
      json: { ...proof, latitude: "17.432210", capturedAt: new Date(Date.parse(capturedAt) + 1_000).toISOString() },
    }), 429, "throttled live location update");
    const afterRejectedUpdates = await deliveryEvidence();
    assert.deepEqual(afterRejectedUpdates, afterFresh, "rejected GPS updates must not change location state or amplify audit events");

    const order = await expectStatus(api("/api/orders", {
      token: context.tokens.customer,
      json: {
        items: [{ inventoryId: context.inventoryId, quantity: 1 }],
        customerAddressId: context.customerAddressId,
        paymentMethod: "cod",
        deliveryMethod: "urmed",
        placeOfSupplyStateCode: "36",
      },
    }), 201, "create assigned delivery privacy order");
    const orderId = order.payload.order.id;
    await expectStatus(api(`/api/orders/${orderId}/tracking`, {
      token: context.tokens.vendor,
      json: { status: "confirmed", note: "Delivery privacy order confirmed" },
    }), 200, "confirm delivery privacy order");
    await expectStatus(api(`/api/orders/${orderId}/tracking`, {
      token: context.tokens.vendor,
      json: { status: "packed", note: "Delivery privacy order packed" },
    }), 200, "pack delivery privacy order");
    await expectStatus(api(`/api/orders/${orderId}/tracking`, {
      token: context.tokens.vendor,
      json: { status: "ready_for_pickup", note: "Delivery privacy order ready" },
    }), 200, "ready delivery privacy order");
    const agents = await expectStatus(api("/api/admin/operations", { token: context.tokens.admin }), 200, "dispatch delivery agent list");
    const deliveryAgentId = agents.payload.deliveryAgents.find((agent) => agent.name === "URMED Test Rider")?.id;
    assert.ok(deliveryAgentId, "delivery agent fixture must be dispatchable");
    await expectStatus(api("/api/admin/operations", {
      token: context.tokens.admin,
      json: { action: "assign_delivery", orderId, agentId: deliveryAgentId },
    }), 200, "assign delivery privacy order");
    const assigned = await expectStatus(api("/api/delivery", { token: context.tokens.delivery }), 200, "assigned delivery workspace");
    const assignment = assigned.payload.assignments.find((row) => row.orderId === orderId);
    assert.ok(assignment);
    assert.equal(assignment.pickupAddress, "P009 explicitly public pickup point");
    assert.equal(assignment.pickupLatitude, "17.432100");
    assert.equal(assignment.pickupLongitude, "78.407600");
    assert.doesNotMatch(assigned.text, /Test location, Hyderabad, Telangana|17\.4318|78\.4073/);
    await expectStatus(api("/api/delivery", { token: context.tokens.deliveryTwo }), 200, "unassigned rider workspace");
    await expectStatus(api(`/api/orders/${orderId}/tracking`, { token: context.tokens.deliveryTwo }), 404, "unassigned rider tracking isolation");

    await expectStatus(api(`/api/orders/${orderId}/tracking`, {
      token: context.tokens.delivery,
      json: { status: "picked_up", latitude: "17.432100", longitude: "78.407600", accuracy: 8 },
    }), 400, "delivery transition missing proof timestamp");
    await expectStatus(api(`/api/orders/${orderId}/tracking`, {
      token: context.tokens.delivery,
      json: { status: "picked_up", latitude: "17.432100", longitude: "78.407600", accuracy: 8, capturedAt: new Date(Date.now() - 60_000).toISOString() },
    }), 400, "delivery transition stale proof");
    await expectStatus(api(`/api/orders/${orderId}/tracking`, {
      token: context.tokens.delivery,
      json: { status: "picked_up", latitude: "17.432100", longitude: "78.407600", accuracy: 250, capturedAt: new Date().toISOString() },
    }), 400, "delivery transition inaccurate proof");
    const pickedUpAt = new Date(Date.now() + 1_000).toISOString();
    const pickupProof = { status: "picked_up", latitude: "17.432100", longitude: "78.407600", accuracy: 8, capturedAt: pickedUpAt };
    await expectStatus(api(`/api/orders/${orderId}/tracking`, { token: context.tokens.delivery, json: pickupProof }), 200, "fresh pickup proof");
    await expectStatus(api(`/api/orders/${orderId}/tracking`, { token: context.tokens.delivery, json: { ...pickupProof, status: "out_for_delivery" } }), 409, "replayed transition proof");
    await expectStatus(api(`/api/orders/${orderId}/tracking`, { token: context.tokens.delivery, json: {
      ...pickupProof, status: "out_for_delivery", capturedAt: new Date(Date.parse(pickedUpAt) + 1_000).toISOString(),
    } }), 200, "fresh out-for-delivery proof");
    await expectStatus(api(`/api/orders/${orderId}/tracking`, { token: context.tokens.delivery, json: {
      ...pickupProof, status: "delivered", capturedAt: new Date(Date.parse(pickedUpAt) + 2_000).toISOString(),
    } }), 200, "fresh delivered proof issues paid GST invoice");

    context.invoiceOrderId = orderId;
    const deliveredDetail = await expectStatus(api(`/api/customer/orders/${orderId}`, { token: context.tokens.customer }), 200, "delivered customer invoice metadata");
    context.invoiceId = deliveredDetail.payload.order.invoice.id;
    assert.ok(context.invoiceId);
    assert.equal(deliveredDetail.payload.order.invoice.downloadImplemented, true);
    assert.match(deliveredDetail.payload.order.invoice.number, /^GST-/);

    const customerPdf = await expectStatus(api(`/api/customer/invoices/${context.invoiceId}?format=pdf`, { token: context.tokens.customer }), 200, "customer GST invoice PDF");
    const repeatedPdf = await expectStatus(api(`/api/customer/invoices/${context.invoiceId}?format=pdf`, { token: context.tokens.customer }), 200, "stable repeated GST invoice PDF");
    assert.equal(customerPdf.response.headers.get("content-type"), "application/pdf");
    assert.match(customerPdf.response.headers.get("cache-control") ?? "", /private.*no-store/i);
    assert.equal(customerPdf.response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(customerPdf.text.slice(0, 8), "%PDF-1.7");
    assert.deepEqual(customerPdf.bytes, repeatedPdf.bytes);
    const customerHtml = await expectStatus(api(`/api/customer/invoices/${context.invoiceId}?format=html`, { token: context.tokens.customer }), 200, "customer printable GST invoice");
    assert.match(customerHtml.text, /GST tax invoice/);
    assert.doesNotMatch(customerHtml.text, /latitude|longitude|17\.4318|78\.4073/i);
    assert.match(customerHtml.response.headers.get("content-security-policy") ?? "", /default-src 'none'/);
    await expectStatus(api(`/api/customer/invoices/${context.invoiceId}`, { token: context.tokens.customerTwo }), 404, "cross-customer GST invoice isolation");
    await expectStatus(api(`/api/vendor/invoices/${context.invoiceId}`, { token: context.tokens.vendorOperationalTwo }), 404, "cross-vendor GST invoice isolation");
    await expectStatus(api(`/api/vendor/invoices/${context.invoiceId}`, { token: context.tokens.vendorInventoryStaff }), 403, "vendor staff without sale.write cannot download invoice");
    await expectStatus(api(`/api/vendor/invoices/${context.invoiceId}?format=html`, { token: context.tokens.vendor }), 200, "issuing vendor printable GST invoice");
  });

  await scenario("manufacturer proposals, concurrency, tenant isolation, rename aliases, and merge governance use real HTTP and D1", async () => {
    const initial = await expectStatus(api("/api/vendor/manufacturers?status=all&pageSize=50", { token: context.tokens.vendor }), 200, "vendor manufacturer master");
    assert.ok(initial.payload.manufacturers.length > 1, "recovered canonical manufacturers must be backfilled");
    const target = initial.payload.manufacturers[0];
    await expectStatus(api("/api/vendor/manufacturers", {
      token: context.tokens.customer,
      json: { requestType: "new", proposedName: "P205 Forbidden Manufacturer" },
    }), 403, "customer cannot propose manufacturer");

    const proposedName = "P205 Integration Manufacturer";
    const concurrent = await Promise.all([
      api("/api/vendor/manufacturers", { token: context.tokens.vendor, json: { requestType: "new", proposedName } }),
      api("/api/vendor/manufacturers", { token: context.tokens.vendor, json: { requestType: "new", proposedName } }),
    ]);
    assert.deepEqual(concurrent.map((result) => result.status).sort((a, b) => a - b), [201, 409]);
    const requestId = concurrent.find((result) => result.status === 201).payload.request.id;

    const otherTenant = await expectStatus(api("/api/vendor/manufacturers?status=pending&q=P205", { token: context.tokens.vendorOperationalTwo }), 200, "other vendor manufacturer queue");
    assert.equal(otherTenant.payload.requests.some((request) => request.id === requestId), false);
    await expectStatus(api(`/api/vendor/manufacturers?id=${requestId}`, { method: "DELETE", token: context.tokens.vendorOperationalTwo }), 404, "cross-vendor manufacturer withdrawal");
    await expectStatus(api("/api/admin/manufacturers", {
      method: "PATCH", token: context.tokens.vendor,
      json: { id: requestId, action: "approve", reason: "Wrong role attempt" },
    }), 403, "vendor cannot govern manufacturer");

    const approvals = await Promise.all([
      api("/api/admin/manufacturers", { method: "PATCH", token: context.tokens.admin, json: { id: requestId, action: "approve", reason: "Verified manufacturer identity" } }),
      api("/api/admin/manufacturers", { method: "PATCH", token: context.tokens.admin, json: { id: requestId, action: "approve", reason: "Repeated concurrent approval" } }),
    ]);
    assert.deepEqual(approvals.map((result) => result.status).sort((a, b) => a - b), [200, 409]);
    const createdManufacturerId = approvals.find((result) => result.status === 200).payload.manufacturer.manufacturerId;
    context.manufacturerRequestId = requestId;
    context.manufacturerId = createdManufacturerId;
    context.manufacturerTargetId = target.id;

    const productReferences = await expectStatus(api("/api/vendor/products?status=all&pageSize=5", { token: context.tokens.vendor }), 200, "manufacturer product references");
    const dosageFormId = productReferences.payload.dosageForms[0].id;
    const productSubmission = await expectStatus(api("/api/vendor/products", {
      token: context.tokens.vendor,
      json: {
        genericName: "P205 Test Compound", tradeName: "P205 Manufacturer Link Tablet",
        dosageFormId, manufacturerId: createdManufacturerId, strengthValue: "10", strengthUnit: "mg",
        packType: "strip", packSizeValue: "10", packSizeUnit: "tablet", dispensingUom: "tablet",
        prescriptionRequired: false, gstPercent: 5, hsnCode: "300490", drugSchedule: "OTC",
        productInformation: "Manufacturer governance linkage integration fixture", coldChainRequired: false,
      },
    }), 201, "submit product linked to governed manufacturer");
    context.manufacturerProductId = productSubmission.payload.product.id;
    await expectStatus(api("/api/admin/products", {
      method: "PATCH", token: context.tokens.admin,
      json: { id: context.manufacturerProductId, action: "approve", reason: "Verified structured integration product" },
    }), 200, "approve manufacturer-linked product");
    await expectStatus(api("/api/inventory", {
      token: context.tokens.vendor,
      json: { legacyId: productSubmission.payload.product.compatibilityId, batchNumber: "P205-MFG-LINK", expiryDate: isoDate(365), manufacturingDate: isoDate(-30), purchasePrice: "10", salePrice: "15", quantity: 5, gstPercent: 5, dosage: "10mg" },
    }), 201, "create manufacturer-linked inventory");
    const linkedInventory = await expectStatus(api("/api/inventory?scope=mine&q=P205%20Manufacturer%20Link", { token: context.tokens.vendor }), 200, "load manufacturer-linked inventory");
    context.manufacturerInventoryId = linkedInventory.payload.inventory.find((row) => row.batchNumber === "P205-MFG-LINK").id;

    const rename = await expectStatus(api("/api/vendor/manufacturers", {
      token: context.tokens.vendor,
      json: { requestType: "rename", manufacturerId: createdManufacturerId, proposedName: "P205 Renamed Manufacturer" },
    }), 201, "propose manufacturer rename");
    await expectStatus(api("/api/admin/manufacturers", {
      method: "PATCH", token: context.tokens.admin,
      json: { id: rename.payload.request.id, action: "approve", reason: "Confirmed legal-name change" },
    }), 200, "approve manufacturer rename");
    const oldAliasSearch = await expectStatus(api("/api/vendor/manufacturers?status=all&q=P205%20Integration", { token: context.tokens.vendor }), 200, "search old manufacturer alias");
    const renamed = oldAliasSearch.payload.manufacturers.find((manufacturer) => manufacturer.id === createdManufacturerId);
    assert.equal(renamed.name, "P205 Renamed Manufacturer");
    assert.match(renamed.aliases, /P205 Integration Manufacturer/);
    const renamedCatalog = await expectStatus(api("/api/catalog?q=P205%20Manufacturer%20Link"), 200, "catalog after manufacturer rename");
    assert.equal(renamedCatalog.payload.products.find((product) => product.name === "P205 Manufacturer Link Tablet").manufacturer, "P205 Renamed Manufacturer");
    const oldAliasInventory = await expectStatus(api("/api/inventory?q=P205%20Integration%20Manufacturer"), 200, "inventory search by old manufacturer alias");
    assert.ok(oldAliasInventory.payload.inventory.some((row) => row.id === context.manufacturerInventoryId));

    const merge = await expectStatus(api("/api/vendor/manufacturers", {
      token: context.tokens.vendor,
      json: { requestType: "merge", manufacturerId: createdManufacturerId, targetManufacturerId: target.id },
    }), 201, "propose manufacturer merge");
    await expectStatus(api("/api/admin/manufacturers", {
      method: "PATCH", token: context.tokens.admin,
      json: { id: merge.payload.request.id, action: "approve", reason: "Confirmed duplicate manufacturer" },
    }), 200, "approve manufacturer merge");
    const mergedAliasSearch = await expectStatus(api("/api/vendor/manufacturers?status=all&q=P205%20Renamed", { token: context.tokens.vendor }), 200, "search merged manufacturer alias");
    const canonicalTarget = mergedAliasSearch.payload.manufacturers.find((manufacturer) => manufacturer.id === target.id);
    assert.ok(canonicalTarget);
    assert.match(canonicalTarget.aliases, /P205 Renamed Manufacturer/);
    const mergedCatalog = await expectStatus(api("/api/catalog?q=P205%20Manufacturer%20Link"), 200, "catalog after manufacturer merge");
    assert.equal(mergedCatalog.payload.products.find((product) => product.name === "P205 Manufacturer Link Tablet").manufacturer, target.name);
    const mergedAliasInventory = await expectStatus(api("/api/inventory?q=P205%20Renamed%20Manufacturer"), 200, "inventory search by merged manufacturer alias");
    assert.ok(mergedAliasInventory.payload.inventory.some((row) => row.id === context.manufacturerInventoryId));
  });

  await scenario("public marketplace protects the vendor registered location", async () => {
    const mine = inventoryRow((await inventoryMine()).payload, context.inventoryId);
    const publicInventory = await expectStatus(api(`/api/inventory?q=${encodeURIComponent(mine.productName)}`), 200, "public inventory privacy");
    const publicStock = inventoryRow(publicInventory.payload, context.inventoryId);
    assert.ok(publicStock, "seeded stock must be discoverable without its private vendor location");
    for (const key of ["reservedQuantity", "reorderLevel", "damagedQuantity", "expiredQuantity", "quarantineStatus"]) {
      assert.equal(Object.hasOwn(publicStock, key), false, `public inventory must not contain ${key}`);
    }
    assert.ok(Object.hasOwn(mine, "reorderLevel"), "the pharmacy still sees its own figures");
    for (const key of ["address", "latitude", "longitude", "vendorAddress", "vendorLatitude", "vendorLongitude", "pickupAddress", "pickupLatitude", "pickupLongitude", "deliveryRadiusKm"]) {
      assert.equal(Object.hasOwn(publicStock, key), false, `public inventory must not contain ${key}`);
    }
    assert.deepEqual(publicStock.publicLocation, {
      label: "P009 Customer Pickup",
      address: "P009 explicitly public pickup point",
      latitude: "17.432100",
      longitude: "78.407600",
      pickupEnabled: true,
      serviceEnabled: true,
      serviceRadiusKm: 10,
    });
    for (const inventoryId of [900020, 900021, 900022, 900023]) {
      assert.equal(inventoryRow(publicInventory.payload, inventoryId), undefined, `non-operational inventory ${inventoryId} must not be public`);
      await expectStatus(api("/api/orders", {
        token: context.tokens.customer,
        json: {
          items: [{ inventoryId, quantity: 1 }],
          paymentMethod: "online",
          deliveryMethod: "pickup",
          placeOfSupplyStateCode: "36",
          customerAddressId: context.customerAddressId,
        },
      }), 409, `non-operational vendor inventory ${inventoryId} checkout`);
    }

    const catalog = await expectStatus(api(`/api/catalog?q=${encodeURIComponent(mine.productName)}`), 200, "public catalog privacy");
    assert.ok(catalog.payload.products.length > 0);
    for (const product of catalog.payload.products) {
      for (const key of ["address", "latitude", "longitude", "vendorAddress", "vendorLatitude", "vendorLongitude", "pickupAddress", "pickupLatitude", "pickupLongitude"]) {
        assert.equal(Object.hasOwn(product, key), false, `public catalog must not contain ${key}`);
      }
    }
    assert.ok(catalog.payload.products.some((product) => product.publicLocation?.address === "P009 explicitly public pickup point"));

    await expectStatus(api("/api/vendor/public-location", { token: context.tokens.customer }), 403, "customer cannot manage vendor public location");
    const ownerLocation = await expectStatus(api("/api/vendor/public-location", { token: context.tokens.vendor }), 200, "vendor owner public location");
    assert.equal(ownerLocation.payload.publicLocation.publicationStatus, "published");
    const publicLocationUpdate = {
      label: "P009 Published Customer Entrance",
      address: "P009 public entrance, Integration Road",
      latitude: "17.431900",
      longitude: "78.407400",
      pickupEnabled: true,
      serviceEnabled: true,
      serviceRadiusKm: 10,
    };
    await expectStatus(api("/api/vendor/public-location", {
      token: context.tokens.vendor,
      json: { action: "publish", ...publicLocationUpdate },
    }), 400, "publication requires explicit consent");
    await expectStatus(api("/api/vendor/public-location", {
      token: context.tokens.vendorTwo,
      json: { action: "publish", ...publicLocationUpdate, publicationConsent: true },
    }), 403, "incomplete vendor cannot publish a customer location");
    await expectStatus(api("/api/vendor/public-location", {
      token: context.tokens.vendor,
      json: { action: "unpublish" },
    }), 200, "vendor unpublishes customer location");
    const hiddenInventory = await expectStatus(api(`/api/inventory?q=${encodeURIComponent(mine.productName)}`), 200, "unpublished public location");
    assert.equal(inventoryRow(hiddenInventory.payload, context.inventoryId).publicLocation, null);
    const unpublishedDelivery = await expectStatus(api("/api/orders", {
      token: context.tokens.customer,
      json: {
        items: [{ inventoryId: context.inventoryId, quantity: 1 }],
        paymentMethod: "online",
        deliveryMethod: "urmed",
        placeOfSupplyStateCode: "36",
        customerAddressId: context.customerAddressId,
      },
    }), 409, "delivery without a published service point");
    assert.match(unpublishedDelivery.payload.error, /publishes a customer service point/i);
    await expectStatus(api("/api/vendor/public-location", {
      token: context.tokens.vendor,
      json: { action: "publish", ...publicLocationUpdate, publicationConsent: true },
    }), 200, "vendor explicitly republishes customer location");
    const republishedInventory = await expectStatus(api(`/api/inventory?q=${encodeURIComponent(mine.productName)}`), 200, "republished public location");
    assert.equal(inventoryRow(republishedInventory.payload, context.inventoryId).publicLocation.address, publicLocationUpdate.address);

    const outsideAddress = await expectStatus(api("/api/customer/addresses", {
      token: context.tokens.customer,
      json: {
        action: "save",
        label: "Outside service area",
        address: "Outside serviceability probe",
        latitude: "0",
        longitude: "0",
        isDefault: false,
      },
    }), 201, "save outside-service address");
    const outside = await expectStatus(api("/api/orders", {
      token: context.tokens.customer,
      json: {
        items: [{ inventoryId: context.inventoryId, quantity: 1 }],
        paymentMethod: "online",
        deliveryMethod: "urmed",
        placeOfSupplyStateCode: "36",
        customerAddressId: outsideAddress.payload.selectedAddressId,
      },
    }), 409, "private serviceability rejection");
    assert.equal(outside.payload.error, "This delivery address is outside the pharmacy service area. Choose pickup or another pharmacy.");
    assert.doesNotMatch(outside.text, /\d+(?:\.\d+)?\s*km/i);
  });

  await scenario("provider claims gate vendor onboarding and synchronize idempotently", async () => {
    const emailPending = await login("vendor-email-pending@urmed.test");
    const phonePending = await login("vendor-phone-pending@urmed.test");
    const bothPending = await login("vendor-both-pending@urmed.test");
    const emailPendingProfile = await expectStatus(api("/api/auth/profile", { token: emailPending }), 200, "email pending profile");
    assert.equal(emailPendingProfile.payload.profile.identityVerificationStatus, "email_pending");
    assert.equal(emailPendingProfile.payload.profile.vendorAccessStatus, "email_pending");
    const phonePendingProfile = await expectStatus(api("/api/auth/profile", { token: phonePending }), 200, "phone pending profile");
    assert.equal(phonePendingProfile.payload.profile.identityVerificationStatus, "phone_pending");
    assert.equal(phonePendingProfile.payload.profile.vendorAccessStatus, "phone_pending");
    const bothPendingProfile = await expectStatus(api("/api/auth/profile", { token: bothPending }), 200, "both pending profile");
    assert.equal(bothPendingProfile.payload.profile.identityVerificationStatus, "email_and_phone_pending");
    assert.equal((await expectStatus(api("/api/vendor/registration/status", { token: emailPending }), 200, "email pending registration status")).payload.registration.nextAction, "verify_email");
    assert.equal((await expectStatus(api("/api/vendor/registration/status", { token: phonePending }), 200, "phone pending registration status")).payload.registration.nextAction, "verify_phone");
    assert.equal((await expectStatus(api("/api/vendor/registration/status", { token: bothPending }), 200, "both pending registration status")).payload.registration.nextAction, "verify_email");
    assert.equal((await expectStatus(api("/api/vendor/registration/status", { token: context.tokens.vendorTwo }), 200, "draft registration status")).payload.registration.nextAction, "complete_registration");
    await expectStatus(api("/api/vendor/operations", { token: emailPending }), 403, "unverified email operations");
    await expectStatus(api("/api/vendor/operations", { token: phonePending }), 403, "unverified phone operations");
    await expectStatus(api("/api/vendor/operations", { token: context.tokens.vendorTwo }), 403, "draft vendor operations");

    for (const [token, label] of [[emailPending, "email"], [phonePending, "phone"], [bothPending, "both"]]) {
      const setup = await expectStatus(api("/api/vendor/setup", { token }), 200, `${label} pending onboarding`);
      await expectStatus(api("/api/vendor/setup", {
        token,
        json: {
          action: "registration",
          businessName: "Verification Gate Pharmacy",
          ownerName: "Verification Gate Owner",
          phone: setup.payload.vendor.phone,
          address: "Private verification gate address",
          latitude: "17.4318",
          longitude: "78.4073",
          licenceNumber: "P102-GATE",
          formType: "20B",
          issuingAuthority: "Drugs Control Administration",
          validFrom: isoDate(-1),
          validUntil: isoDate(365),
          documentId: 900009,
          emailVerified: true,
          phoneVerified: true,
        },
      }), 400, `${label} pending registration rejection`);
    }

    const firstSync = await expectStatus(api("/api/auth/profile", { token: context.tokens.vendorTwo }), 200, "first verified state sync");
    const secondSync = await expectStatus(api("/api/auth/profile", { token: context.tokens.vendorTwo }), 200, "second verified state sync");
    assert.deepEqual(firstSync.payload.profile, secondSync.payload.profile);
    assert.equal(secondSync.payload.profile.identityVerificationStatus, "verified");
    assert.equal(secondSync.payload.profile.vendorAccessStatus, "registration_draft");
  });

  await scenario("interrupted customer verification resumes from provider-backed state", async () => {
    const interrupted = await expectStatus(api("/api/auth/profile", { token: context.tokens.customerPhonePending }), 200, "interrupted customer onboarding");
    assert.equal(interrupted.payload.profile.identityVerificationStatus, "phone_pending");
    assert.deepEqual(interrupted.payload.onboarding, {
      status: "phone_pending",
      nextAction: "verify_phone",
      verificationComplete: false,
      resumable: true,
    });
    await expectStatus(api("/api/orders", { token: context.tokens.customerPhonePending }), 403, "interrupted customer operations");

    const resumed = await expectStatus(api("/api/auth/profile", { token: context.tokens.customerPhonePending }), 200, "resumed customer onboarding");
    assert.deepEqual(resumed.payload.onboarding, interrupted.payload.onboarding);
    await setTestClaims("customer-phone-pending@urmed.test", { emailConfirmed: true, phoneConfirmed: true });

    const completed = await expectStatus(api("/api/auth/profile", { token: context.tokens.customerPhonePending }), 200, "completed customer verification sync");
    assert.equal(completed.payload.profile.identityVerificationStatus, "verified");
    assert.deepEqual(completed.payload.onboarding, {
      status: "operational",
      nextAction: "open_workspace",
      verificationComplete: true,
      resumable: true,
    });
    const repeated = await expectStatus(api("/api/auth/profile", { token: context.tokens.customerPhonePending }), 200, "idempotent customer verification sync");
    assert.deepEqual(repeated.payload.profile, completed.payload.profile);
    assert.deepEqual(repeated.payload.onboarding, completed.payload.onboarding);
    await expectStatus(api("/api/orders", { token: context.tokens.customerPhonePending }), 200, "verified customer operations");
  });

  await scenario("vendor registration draft survives interruption without trusting contact fields", async () => {
    const before = await expectStatus(api("/api/vendor/setup", { token: context.tokens.vendorTwo }), 200, "initial vendor draft");
    const originalPhone = before.payload.vendor.phone;
    const originalEmail = before.payload.vendor.email;
    const firstDraft = await expectStatus(api("/api/vendor/setup", {
      token: context.tokens.vendorTwo,
      json: {
        action: "registration_draft",
        businessName: "P110 Resumable Pharmacy",
        ownerName: "P110 Resumable Owner",
        landline: "0401234567",
        gstNumber: "",
        homeDelivery: false,
        deliveryRadiusKm: 5,
        phone: "9999999999",
        email: "spoofed@example.test",
      },
    }), 200, "save first vendor draft step");
    assert.equal(firstDraft.payload.vendor.phone, originalPhone);
    assert.equal(firstDraft.payload.vendor.email, originalEmail);
    assert.equal(firstDraft.payload.registrationDraft.businessName, "P110 Resumable Pharmacy");
    assert.equal(firstDraft.payload.registrationDraft.phone, undefined);
    assert.equal(firstDraft.payload.registrationDraft.email, undefined);

    const resumed = await expectStatus(api("/api/vendor/setup", { token: context.tokens.vendorTwo }), 200, "reload vendor draft after interruption");
    assert.equal(resumed.payload.registrationDraft.businessName, "P110 Resumable Pharmacy");
    assert.equal(resumed.payload.registrationDraft.ownerName, "P110 Resumable Owner");
    assert.ok(resumed.payload.registrationDraft.savedAt);
    await expectStatus(api("/api/vendor/setup", {
      token: context.tokens.customer,
      json: { action: "registration_draft", businessName: "Cross role", ownerName: "Customer" },
    }), 403, "customer cannot persist vendor draft");

    const secondDraft = await expectStatus(api("/api/vendor/setup", {
      token: context.tokens.vendorTwo,
      json: {
        action: "registration_draft",
        businessName: "P110 Resumable Pharmacy",
        ownerName: "P110 Resumable Owner",
        landline: "0401234567",
        gstNumber: "",
        address: "P110 private draft location",
        latitude: "17.431800",
        longitude: "78.407300",
        homeDelivery: true,
        deliveryRadiusKm: 9,
        licenceNumber: "P110-DRAFT-LICENCE",
      },
    }), 200, "save later vendor draft step");
    assert.equal(secondDraft.payload.registrationDraft.address, "P110 private draft location");
    assert.equal(secondDraft.payload.registrationDraft.latitude, "17.431800");
    assert.equal(secondDraft.payload.registrationDraft.longitude, "78.407300");
    assert.equal(secondDraft.payload.registrationDraft.licenceNumber, "P110-DRAFT-LICENCE");
    const isolated = await expectStatus(api("/api/vendor/setup", { token: context.tokens.vendorOperationalTwo }), 200, "other vendor setup remains isolated");
    assert.notEqual(isolated.payload.vendor.businessName, secondDraft.payload.vendor.businessName);
  });

  await scenario("normalized email and phone claims are race-safe without account enumeration", async () => {
    const createVendor = (token, suffix) => api("/api/auth/profile", {
      token,
      json: {
        role: "vendor",
        name: `P103 ${suffix} Owner`,
        businessName: `P103 ${suffix} Pharmacy`,
        email: `spoofed-${suffix}@example.test`,
        phone: "9999999999",
      },
    });
    const assertRace = async (tokens, field) => {
      const results = await Promise.all(tokens.map((token, index) => createVendor(token, `${field}-${index + 1}`)));
      assert.deepEqual(results.map((result) => result.status).sort((left, right) => left - right), [200, 409]);
      const winnerIndex = results.findIndex((result) => result.status === 200);
      const winner = results[winnerIndex];
      const conflict = results.find((result) => result.status === 409);
      assert.equal(conflict.payload.code, "identity_conflict");
      assert.deepEqual(conflict.payload.fields, [field]);
      assert.doesNotMatch(conflict.text, /integration:p103|P103 .* Owner|auth_user_id/i);
      assert.equal(winner.payload.profile.email, winner.payload.profile.email.toLowerCase());
      assert.equal(winner.payload.profile.vendorAccessStatus, "registration_draft");
      context.identityRaceWinners.push(winner.payload.profile.authUserId);

      await expectStatus(createVendor(tokens[winnerIndex], `${field}-winner-retry`), 200, `${field} winner idempotent retry`);
      const loserIndex = winnerIndex === 0 ? 1 : 0;
      const repeatedConflict = await expectStatus(createVendor(tokens[loserIndex], `${field}-loser-retry`), 409, `${field} loser conflict retry`);
      assert.equal(repeatedConflict.payload.code, "identity_conflict");
      assert.deepEqual(repeatedConflict.payload.fields, [field]);
    };

    await assertRace(["p103-email-race-a", "p103-email-race-b"], "email");
    await assertRace(["p103-phone-race-a", "p103-phone-race-b"], "phone");
  });

  await scenario("vendor registration submits business, private location, and licence as one review package", async () => {
    const setupBefore = await expectStatus(api("/api/vendor/setup", { token: context.tokens.vendorTwo }), 200, "load vendor registration");
    const licence = new FormData();
    licence.set("purpose", "drug_licence");
    licence.set("file", new File([png], "p1-vendor-licence.png", { type: "image/png" }));
    const uploaded = await expectStatus(api("/api/documents", { token: context.tokens.vendorTwo, body: licence }), 201, "upload vendor licence");
    context.vendorRegistrationDocumentId = uploaded.payload.document.id;
    const registration = {
      action: "registration",
      businessName: "P1 Integration Pharmacy",
      ownerName: "P1 Integration Owner",
      phone: setupBefore.payload.vendor.phone,
      landline: "",
      gstNumber: "",
      address: "P1 private legal location",
      latitude: "17.431800",
      longitude: "78.407300",
      homeDelivery: true,
      deliveryRadiusKm: 8,
      licenceNumber: "DL-P1-INTEGRATION",
      formType: "20B",
      issuingAuthority: "P1 Drugs Control Administration",
      issuedOn: isoDate(-30),
      validFrom: isoDate(-30),
      validUntil: isoDate(730),
      documentId: context.vendorRegistrationDocumentId,
    };
    await expectStatus(api("/api/vendor/setup", {
      token: context.tokens.vendorTwo,
      json: { ...registration, latitude: "91" },
    }), 400, "invalid private vendor location");
    await expectStatus(api("/api/vendor/setup", {
      token: context.tokens.vendorTwo,
      json: { ...registration, phone: "9999999999" },
    }), 400, "mismatched provider-confirmed phone");
    const saved = await expectStatus(api("/api/vendor/setup", { token: context.tokens.vendorTwo, json: registration }), 200, "submit vendor registration");
    assert.equal(saved.payload.saved, true);
    assert.equal(saved.payload.vendor.businessName, registration.businessName);
    assert.equal(saved.payload.vendor.address, registration.address);
    assert.equal(saved.payload.vendor.latitude, registration.latitude);
    assert.equal(saved.payload.vendor.longitude, registration.longitude);
    assert.equal(saved.payload.vendor.homeDelivery, 1);
    assert.equal(saved.payload.vendor.registrationStatus, "submitted");
    assert.ok(saved.payload.licences.some((row) => row.licenceNumber === registration.licenceNumber && row.verificationStatus === "pending"));
    const pendingReview = await expectStatus(api("/api/auth/profile", { token: context.tokens.vendorTwo }), 200, "submitted vendor review state");
    assert.equal(pendingReview.payload.profile.vendorAccessStatus, "review_pending");
    await expectStatus(api("/api/vendor/operations", { token: context.tokens.vendorTwo }), 403, "pending-review vendor operations");
    const statusBeforePharmacist = await expectStatus(api("/api/vendor/registration/status", { token: context.tokens.vendorTwo }), 200, "submitted vendor registration status");
    assert.equal(statusBeforePharmacist.payload.identity.emailVerified, true);
    assert.equal(statusBeforePharmacist.payload.identity.phoneVerified, true);
    assert.equal(statusBeforePharmacist.payload.registration.nextAction, "add_pharmacist");
    assert.equal(statusBeforePharmacist.payload.registration.registrationStatus, "submitted");
    assert.equal(statusBeforePharmacist.payload.registration.currentLicenceCount, 1);
    assert.equal(statusBeforePharmacist.payload.registration.verifiedLicenceCount, 0);
    assert.equal(statusBeforePharmacist.payload.registration.address, undefined);
    assert.equal(statusBeforePharmacist.payload.registration.latitude, undefined);
    assert.equal(statusBeforePharmacist.payload.registration.longitude, undefined);
    await expectStatus(api("/api/vendor/registration/status", { token: context.tokens.customer }), 403, "customer registration status access");
    const otherVendorStatus = await expectStatus(api("/api/vendor/registration/status", { token: context.tokens.vendorOperationalTwo }), 200, "other vendor own registration status");
    assert.equal(otherVendorStatus.payload.registration.businessName, "P009 Other Operational Pharmacy");
    assert.notEqual(otherVendorStatus.payload.registration.businessName, registration.businessName);

    const pharmacistForm = new FormData();
    pharmacistForm.set("purpose", "pharmacist_registration");
    pharmacistForm.set("file", new File([png], "p1-vendor-pharmacist.png", { type: "image/png" }));
    const pharmacistUpload = await expectStatus(api("/api/documents", { token: context.tokens.vendorTwo, body: pharmacistForm }), 201, "pending vendor pharmacist upload");
    await expectStatus(api("/api/vendor/setup", {
      token: context.tokens.vendorTwo,
      json: {
        action: "pharmacist",
        fullName: "P104 Integration Pharmacist",
        councilName: "Telangana State Pharmacy Council",
        registrationNumber: "P104-PHARMACIST",
        validFrom: isoDate(-30),
        validUntil: isoDate(730),
        documentId: pharmacistUpload.payload.document.id,
      },
    }), 200, "pending vendor pharmacist submission");
    const statusAfterPharmacist = await expectStatus(api("/api/vendor/registration/status", { token: context.tokens.vendorTwo }), 200, "review status after pharmacist submission");
    assert.equal(statusAfterPharmacist.payload.registration.nextAction, "awaiting_review");
    assert.equal(statusAfterPharmacist.payload.registration.pharmacistCount, 1);
    assert.equal(statusAfterPharmacist.payload.registration.verifiedPharmacistCount, 0);
    const downloaded = await expectStatus(api(`/api/documents/${context.vendorRegistrationDocumentId}`, { token: context.tokens.vendorTwo }), 200, "download submitted vendor licence");
    assert.deepEqual(Buffer.from(downloaded.bytes), png);
  });

  await scenario("received purchases are tenant-scoped and supplier returns reject invalid reuse", async () => {
    await expectStatus(api("/api/vendor/suppliers"), 401, "unauthenticated supplier directory");
    await expectStatus(api("/api/vendor/suppliers", { token: context.tokens.customer }), 403, "customer supplier directory");
    await expectStatus(api("/api/vendor/suppliers/900009", { token: context.tokens.vendorOperationalTwo }), 404, "cross-vendor supplier detail");
    const purchase = await expectStatus(api("/api/purchases", {
      token: context.tokens.vendor,
      json: {
        supplierId: 900009,
        invoiceNumber: "P009-INVOICE-001",
        invoiceDate: isoDate(),
        items: [{
          legacyId: context.legacyId,
          batchNumber: "P009-PURCHASE-BATCH",
          expiryDate: isoDate(720),
          manufacturingDate: isoDate(-180),
          dosage: "Integration stock",
          quantity: 5,
          freeQuantity: 0,
          purchasePrice: "10.00",
          salePrice: "12.00",
          mrp: "15.00",
          gstPercent: 5,
        }],
      },
    }), 201, "purchase receiving");
    assert.ok(purchase.payload.purchaseNumber);
    const supplierDirectory = await expectStatus(api(`/api/vendor/suppliers?q=${encodeURIComponent("P009 Integration Supplier")}&status=active&sort=payable_high&page=1&pageSize=5`, {
      token: context.tokens.vendor,
    }), 200, "tenant supplier directory");
    assert.equal(supplierDirectory.payload.pagination.total, 1);
    assert.equal(supplierDirectory.payload.suppliers[0].id, 900009);
    assert.equal(supplierDirectory.payload.suppliers[0].purchaseCount, 1);
    assert.equal(supplierDirectory.payload.suppliers[0].grossPurchasePaise, 5_250);
    assert.equal(supplierDirectory.payload.suppliers[0].payablePaise, 5_250);
    const otherSupplierDirectory = await expectStatus(api(`/api/vendor/suppliers?q=${encodeURIComponent("P009 Integration Supplier")}`, {
      token: context.tokens.vendorOperationalTwo,
    }), 200, "other vendor isolated supplier directory");
    assert.equal(otherSupplierDirectory.payload.pagination.total, 0);
    assert.deepEqual(otherSupplierDirectory.payload.suppliers, []);
    const supplierDetail = await expectStatus(api("/api/vendor/suppliers/900009?page=1&pageSize=5", {
      token: context.tokens.vendor,
    }), 200, "tenant supplier detail");
    assert.equal(supplierDetail.payload.summary.grossPurchasePaise, 5_250);
    assert.equal(supplierDetail.payload.summary.payablePaise, 5_250);
    assert.equal(supplierDetail.payload.purchases[0].purchaseNumber, purchase.payload.purchaseNumber);
    assert.equal(supplierDetail.payload.purchases[0].unitCount, 5);
    const operations = await expectStatus(api("/api/vendor/operations", { token: context.tokens.vendor }), 200, "return selector");
    const returnable = operations.payload.returnablePurchases.find((row) => row.batchNumber === "P009-PURCHASE-BATCH");
    assert.ok(returnable, "received purchase must appear in supplier-return selector");
    assert.equal(returnable.purchasedQuantity, 5);
    context.purchaseItemId = returnable.purchaseOrderItemId;

    await expectStatus(api("/api/vendor/operations", {
      token: context.tokens.vendorOperationalTwo,
      json: { action: "supplier_return", purchaseOrderItemId: context.purchaseItemId, quantity: 1, reason: "Cross tenant return attempt" },
    }), 404, "cross-vendor supplier return");
    await expectStatus(api("/api/vendor/operations", {
      token: context.tokens.vendor,
      json: { action: "supplier_return", purchaseOrderItemId: context.purchaseItemId, quantity: 6, reason: "Excess quantity attempt" },
    }), 409, "excess supplier return");
    const completed = await expectStatus(api("/api/vendor/operations", {
      token: context.tokens.vendor,
      json: { action: "supplier_return", purchaseOrderItemId: context.purchaseItemId, quantity: 2, reason: "Damaged supplier packaging" },
    }), 201, "supplier return completion");
    context.supplierReturnNumber = completed.payload.returnNumber;
    assert.ok(completed.payload.debitNoteNumber);
    await expectStatus(api("/api/vendor/operations", {
      token: context.tokens.vendor,
      json: { action: "supplier_return", purchaseOrderItemId: context.purchaseItemId, quantity: 4, reason: "Return more than remainder" },
    }), 409, "return above remaining quantity");
    await expectStatus(api("/api/vendor/operations", {
      token: context.tokens.vendor,
      json: { action: "supplier_return", purchaseOrderItemId: context.purchaseItemId, quantity: 3, reason: "Return final received units" },
    }), 201, "return final quantity");
    await expectStatus(api("/api/vendor/operations", {
      token: context.tokens.vendor,
      json: { action: "supplier_return", purchaseOrderItemId: context.purchaseItemId, quantity: 1, reason: "Attempt double return" },
    }), 409, "double supplier return");
    const supplierAfterReturns = await expectStatus(api("/api/vendor/suppliers/900009", {
      token: context.tokens.vendor,
    }), 200, "supplier balance after completed returns");
    assert.equal(supplierAfterReturns.payload.summary.returnCount, 2);
    assert.equal(supplierAfterReturns.payload.summary.returnPaise, 5_250);
    assert.equal(supplierAfterReturns.payload.summary.payablePaise, 0);
    assert.equal(supplierAfterReturns.payload.ledger.some((entry) => entry.accountCode === "ACCOUNTS_PAYABLE"), true);
    assert.equal(supplierAfterReturns.payload.ledger.some((entry) => entry.accountCode === "GST_INPUT"), true);
    assert.equal(supplierAfterReturns.payload.ledger.some((entry) => entry.accountCode === "SUPPLIER_PAYABLE"), false);
  });

  await scenario("inventory adjustments and cycle counts are guarded, tenant-scoped, and idempotent", async () => {
    await expectStatus(api("/api/vendor/inventory-reconciliation"), 401, "unauthenticated inventory reconciliation");
    await expectStatus(api("/api/vendor/inventory-reconciliation", { token: context.tokens.customer }), 403, "customer inventory reconciliation");
    const before = await expectStatus(api("/api/vendor/inventory-reconciliation", { token: context.tokens.vendor }), 200, "vendor inventory reconciliation");
    const countedBatch = before.payload.inventory.find((row) => row.id === 900012);
    assert.ok(countedBatch, "vendor-owned OTC batch must be available to count");
    assert.equal(countedBatch.quantity, 50);
    assert.equal(before.payload.canAdjust, true);
    assert.ok(before.payload.reasons.some((reason) => reason.code === "found_stock"));

    const adjustmentRequest = {
      action: "adjust",
      idempotencyKey: "p208-integration-manual-900012",
      inventoryId: 900012,
      expectedQuantity: 50,
      quantityDelta: 2,
      reasonCode: "found_stock",
      notes: "Integration shelf recount found two units",
    };
    const adjusted = await expectStatus(api("/api/vendor/inventory-reconciliation", {
      token: context.tokens.vendor,
      json: adjustmentRequest,
    }), 201, "authorized manual inventory adjustment");
    context.inventoryAdjustmentNumber = adjusted.payload.adjustmentNumber;
    assert.equal(adjusted.payload.duplicate, false);
    assert.equal(adjusted.payload.balanceAfter, 52);
    const duplicateAdjustment = await expectStatus(api("/api/vendor/inventory-reconciliation", {
      token: context.tokens.vendor,
      json: adjustmentRequest,
    }), 200, "idempotent manual inventory adjustment");
    assert.equal(duplicateAdjustment.payload.duplicate, true);
    assert.equal(duplicateAdjustment.payload.adjustmentNumber, context.inventoryAdjustmentNumber);

    await expectStatus(api("/api/vendor/inventory-reconciliation", {
      token: context.tokens.vendorOperationalTwo,
      json: { ...adjustmentRequest, idempotencyKey: "p208-cross-tenant-900012", expectedQuantity: 52 },
    }), 404, "cross-vendor inventory adjustment");
    await expectStatus(api("/api/vendor/inventory-reconciliation", {
      token: context.tokens.customer,
      json: { ...adjustmentRequest, idempotencyKey: "p208-wrong-role-900012", expectedQuantity: 52 },
    }), 403, "wrong-role inventory adjustment");

    const countRequest = {
      action: "count",
      idempotencyKey: "p208-integration-count-900012",
      scopeLabel: "Integration OTC shelf",
      notes: "Witnessed packaged-worker count",
      lines: [{ inventoryId: 900012, expectedQuantity: 52, countedQuantity: 51 }],
    };
    const counted = await expectStatus(api("/api/vendor/inventory-reconciliation", {
      token: context.tokens.vendor,
      json: countRequest,
    }), 201, "authorized inventory cycle count");
    context.inventoryCountSessionNumber = counted.payload.sessionNumber;
    assert.equal(counted.payload.duplicate, false);
    assert.equal(counted.payload.varianceLineCount, 1);
    assert.equal(counted.payload.netVarianceQuantity, -1);
    const duplicateCount = await expectStatus(api("/api/vendor/inventory-reconciliation", {
      token: context.tokens.vendor,
      json: countRequest,
    }), 200, "idempotent inventory cycle count");
    assert.equal(duplicateCount.payload.duplicate, true);
    assert.equal(duplicateCount.payload.sessionNumber, context.inventoryCountSessionNumber);

    const held = await createOnlineOrder(2, 900012);
    const reservationFloor = await expectStatus(api("/api/vendor/inventory-reconciliation", {
      token: context.tokens.vendor,
      json: {
        action: "adjust", idempotencyKey: "p208-reservation-floor-900012",
        inventoryId: 900012, expectedQuantity: 51, quantityDelta: -50,
        reasonCode: "damage", notes: "Attempt below customer reservation",
      },
    }), 409, "reservation floor inventory adjustment");
    assert.match(reservationFloor.payload.error, /below 2 reserved units/i);
    await expectStatus(api(`/api/orders/${held.payload.order.id}/tracking`, {
      token: context.tokens.customer,
      json: { status: "cancelled", note: "Release P2-08 reservation test" },
    }), 200, "release inventory reconciliation reservation");
    const after = await expectStatus(api("/api/vendor/inventory-reconciliation", { token: context.tokens.vendor }), 200, "reconciled inventory after count");
    assert.equal(after.payload.inventory.find((row) => row.id === 900012).quantity, 51);
    assert.equal(after.payload.inventory.find((row) => row.id === 900012).reservedQuantity, 0);
  });

  await scenario("online reservations commit or release exactly once across terminal paths", async () => {
    const initial = inventoryRow((await inventoryMine()).payload, context.inventoryId);
    const multiLine = await expectStatus(api("/api/orders", {
      token: context.tokens.customer,
      json: {
        items: [
          { inventoryId: context.inventoryId, quantity: 1 },
          { inventoryId: 900012, quantity: 2 },
        ],
        paymentMethod: "online", deliveryMethod: "pickup", placeOfSupplyStateCode: "36",
        customerAddressId: context.customerAddressId,
      },
    }), 201, "multi-line pharmacy order");
    context.multiLineOrderId = multiLine.payload.order.id;
    const multiLineDetail = await expectStatus(api(`/api/customer/orders/${context.multiLineOrderId}`, {
      token: context.tokens.customer,
    }), 200, "merged multi-line pharmacy order detail");
    assert.equal(multiLineDetail.payload.order.items.length, 2);
    assert.equal(multiLineDetail.payload.order.items.reduce((sum, item) => sum + item.quantity, 0), 3);
    await expectStatus(api(`/api/orders/${context.multiLineOrderId}/tracking`, {
      token: context.tokens.customer,
      json: { status: "cancelled", note: "Release multi-line cart fixture" },
    }), 200, "release multi-line pharmacy order");
    await expectStatus(api("/api/orders", {
      token: context.tokens.customer,
      json: {
        items: [
          { inventoryId: context.inventoryId, quantity: 1 },
          { inventoryId: 900011, quantity: 1 },
        ],
        paymentMethod: "online", deliveryMethod: "pickup", placeOfSupplyStateCode: "36",
        customerAddressId: context.customerAddressId,
      },
    }), 400, "mixed pharmacy cart rejected");

    const successful = await createOnlineOrder(2);
    context.successfulOrderId = successful.payload.order.id;
    const reserved = inventoryRow((await inventoryMine()).payload, context.inventoryId);
    assert.equal(reserved.quantity, initial.quantity);
    assert.equal(reserved.reservedQuantity, initial.reservedQuantity + 2);
    const providerOrder = await expectStatus(api("/api/payments/razorpay/order", {
      token: context.tokens.customer, json: { orderId: context.successfulOrderId },
    }), 200, "create Razorpay payment order through local provider");
    const successfulProviderOrderId = providerOrder.payload.id;
    assert.equal(successfulProviderOrderId, `order_local_${context.successfulOrderId}`);
    assert.equal(providerOrder.payload.amount, successful.payload.order.totalPaise);
    const successfulPaymentId = `pay_p009_refundretry_${context.successfulOrderId}_${successful.payload.order.totalPaise}`;
    const verification = {
      razorpay_order_id: successfulProviderOrderId,
      razorpay_payment_id: successfulPaymentId,
      razorpay_signature: signed(razorpaySecret, `${successfulProviderOrderId}|${successfulPaymentId}`),
    };
    const captureWebhookBody = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: {
      id: successfulPaymentId, order_id: successfulProviderOrderId, amount: successful.payload.order.totalPaise,
      currency: "INR", status: "captured",
    } } } });
    const captureWebhookHeaders = { "content-type": "application/json", "x-razorpay-signature": signed(webhookSecret, captureWebhookBody) };
    const captureRace = await Promise.all([
      api("/api/payments/razorpay/verify", { token: context.tokens.customer, json: verification }),
      api("/api/webhooks/razorpay", { body: captureWebhookBody, headers: captureWebhookHeaders }),
    ]);
    assert.deepEqual(captureRace.map((result) => result.status), [200, 200], "checkout and signed webhook race is idempotent");
    assert.equal((await expectStatus(api("/api/payments/razorpay/verify", { token: context.tokens.customer, json: verification }), 200, "duplicate payment verification")).payload.duplicate, true);
    assert.equal((await expectStatus(api("/api/webhooks/razorpay", { body: captureWebhookBody, headers: captureWebhookHeaders }), 200, "duplicate captured webhook")).payload.duplicate, true);
    const committed = inventoryRow((await inventoryMine()).payload, context.inventoryId);
    assert.equal(committed.quantity, initial.quantity - 2);
    assert.equal(committed.reservedQuantity, initial.reservedQuantity);

    await expectStatus(api("/api/customer/orders"), 401, "unauthenticated customer history");
    await expectStatus(api("/api/customer/orders", { token: context.tokens.vendor }), 403, "vendor customer history");
    const customerHistory = await expectStatus(api(`/api/customer/orders?q=${encodeURIComponent(successful.payload.order.orderNumber)}&status=active&payment=paid&delivery=pickup&sort=newest&page=1&pageSize=5`, {
      token: context.tokens.customer,
    }), 200, "customer history search and filters");
    assert.equal(customerHistory.payload.pagination.total, 1);
    assert.equal(customerHistory.payload.orders[0].id, context.successfulOrderId);
    assert.equal(customerHistory.payload.orders[0].canCancel, false);
    assert.equal(customerHistory.payload.orders[0].invoiceAvailable, false);
    const otherCustomerHistory = await expectStatus(api(`/api/customer/orders?q=${encodeURIComponent(successful.payload.order.orderNumber)}`, {
      token: context.tokens.customerTwo,
    }), 200, "other customer isolated history");
    assert.equal(otherCustomerHistory.payload.pagination.total, 0);
    const customerDetail = await expectStatus(api(`/api/customer/orders/${context.successfulOrderId}`, {
      token: context.tokens.customer,
    }), 200, "customer order detail and timeline");
    assert.equal(customerDetail.payload.order.id, context.successfulOrderId);
    assert.equal(customerDetail.payload.order.items.length, 1);
    assert.equal(customerDetail.payload.order.items[0].reorderInventoryId, context.inventoryId);
    assert.equal(customerDetail.payload.order.trackingEvents.some((event) => event.status === "payment_confirmed"), true);
    assert.deepEqual(customerDetail.payload.order.invoice, { id: null, available: false, number: null, downloadImplemented: true });
    await expectStatus(api(`/api/customer/orders/${context.successfulOrderId}`, { token: context.tokens.customerTwo }), 404, "cross-customer history detail");

    await expectStatus(api("/api/vendor/orders"), 401, "unauthenticated vendor order queue");
    await expectStatus(api("/api/vendor/orders", { token: context.tokens.customer }), 403, "customer vendor order queue");
    const vendorQueue = await expectStatus(api(`/api/vendor/orders?q=${encodeURIComponent(successful.payload.order.orderNumber)}&status=action_required&payment=paid&delivery=pickup&page=1&pageSize=5`, {
      token: context.tokens.vendor,
    }), 200, "tenant vendor order queue");
    assert.equal(vendorQueue.payload.pagination.total, 1);
    assert.equal(vendorQueue.payload.orders[0].id, context.successfulOrderId);
    assert.equal(vendorQueue.payload.orders[0].nextStatuses.includes("confirmed"), true);
    const otherVendorQueue = await expectStatus(api(`/api/vendor/orders?q=${encodeURIComponent(successful.payload.order.orderNumber)}`, {
      token: context.tokens.vendorOperationalTwo,
    }), 200, "other vendor isolated order queue");
    assert.equal(otherVendorQueue.payload.pagination.total, 0);
    assert.deepEqual(otherVendorQueue.payload.orders, []);
    const vendorOrderDetail = await expectStatus(api(`/api/vendor/orders/${context.successfulOrderId}`, {
      token: context.tokens.vendor,
    }), 200, "tenant vendor order detail");
    assert.equal(vendorOrderDetail.payload.order.id, context.successfulOrderId);
    assert.equal(vendorOrderDetail.payload.order.items.length, 1);
    assert.equal(vendorOrderDetail.payload.order.customerName, "URMED Test Customer");
    assert.equal(vendorOrderDetail.payload.order.trackingEvents.length > 0, true);
    await expectStatus(api(`/api/vendor/orders/${context.successfulOrderId}`, {
      token: context.tokens.vendorOperationalTwo,
    }), 404, "cross-vendor order detail");
    await expectStatus(api(`/api/vendor/orders/${context.successfulOrderId}`, {
      token: context.tokens.customer,
    }), 403, "customer vendor order detail");

    const failed = await createOnlineOrder(3);
    context.failedOrderId = failed.payload.order.id;
    const failedProviderOrderId = (await expectStatus(api("/api/payments/razorpay/order", {
      token: context.tokens.customer, json: { orderId: context.failedOrderId },
    }), 200, "create payment order before failed webhook")).payload.id;
    const webhookBody = JSON.stringify({ event: "payment.failed", payload: { payment: { entity: {
      id: "pay_p009_failed", order_id: failedProviderOrderId, amount: failed.payload.order.totalPaise,
      currency: "INR", status: "failed", error_description: "Local bank declined the payment",
    } } } });
    const webhookHeaders = { "content-type": "application/json", "x-razorpay-signature": signed(webhookSecret, webhookBody) };
    await expectStatus(api("/api/webhooks/razorpay", { body: webhookBody, headers: webhookHeaders }), 200, "failed payment webhook");
    assert.equal((await expectStatus(api("/api/webhooks/razorpay", { body: webhookBody, headers: webhookHeaders }), 200, "duplicate failed webhook")).payload.duplicate, true);
    assert.equal(inventoryRow((await inventoryMine()).payload, context.inventoryId).reservedQuantity, 0);

    const cancelled = await createOnlineOrder(4);
    context.cancelledOrderId = cancelled.payload.order.id;
    await expectStatus(api(`/api/orders/${context.cancelledOrderId}/tracking`, {
      token: context.tokens.customer,
      json: { status: "cancelled", note: "Customer requested cancellation" },
    }), 200, "customer order cancellation");
    assert.equal((await expectStatus(api(`/api/orders/${context.cancelledOrderId}/tracking`, {
      token: context.tokens.customer,
      json: { status: "cancelled", note: "Customer requested cancellation" },
    }), 200, "repeated customer cancellation")).payload.unchanged, true);
    assert.equal(inventoryRow((await inventoryMine()).payload, context.inventoryId).reservedQuantity, 0);
    const cancelledDetail = await expectStatus(api(`/api/customer/orders/${context.cancelledOrderId}`, { token: context.tokens.customer }), 200, "cancelled customer order detail");
    assert.equal(cancelledDetail.payload.order.orderStatus, "cancelled");
    assert.equal(cancelledDetail.payload.order.canCancel, false);
    await expectStatus(api(`/api/orders/${context.successfulOrderId}/tracking`, {
      token: context.tokens.customer,
      json: { status: "cancelled", note: "Paid order should not cancel" },
    }), 409, "customer cannot cancel paid order");
    await expectStatus(api(`/api/orders/${context.successfulOrderId}/tracking`, { token: context.tokens.vendorOperationalTwo }), 404, "cross-vendor order access");
    await expectStatus(api(`/api/orders/${context.successfulOrderId}/tracking`, { token: context.tokens.customerTwo }), 404, "cross-customer order access");

    await expectStatus(api("/api/payments/razorpay/refund", {
      token: context.tokens.customerTwo,
      json: { orderId: context.successfulOrderId, reason: "Wrong customer refund attempt" },
    }), 404, "cross-customer refund isolation");
    await expectStatus(api("/api/payments/razorpay/refund", {
      token: context.tokens.vendorOperationalTwo,
      json: { orderId: context.successfulOrderId, reason: "Wrong pharmacy refund attempt" },
    }), 404, "cross-vendor refund isolation");
    await expectStatus(api("/api/payments/razorpay/refund", {
      token: context.tokens.customer,
      json: { orderId: context.successfulOrderId, reason: "Customer cancelled before pharmacy acceptance" },
    }), 502, "deterministic Razorpay refund failure");
    const failedRefundDetail = await expectStatus(api(`/api/customer/orders/${context.successfulOrderId}`, {
      token: context.tokens.customer,
    }), 200, "failed refund remains visible");
    assert.equal(failedRefundDetail.payload.order.orderStatus, "cancelled");
    assert.equal(failedRefundDetail.payload.order.refund.status, "failed");
    assert.equal(failedRefundDetail.payload.order.canRefund, false);
    assert.equal(inventoryRow((await inventoryMine()).payload, context.inventoryId).quantity, initial.quantity);

    const refundId = `rfnd_p009_${context.successfulOrderId}`;
    const refundEntity = {
      id: refundId, payment_id: successfulPaymentId, amount: successful.payload.order.totalPaise,
      currency: "INR", status: "pending", notes: { urmed_order_id: String(context.successfulOrderId) },
    };
    const originalPaymentEntity = {
      id: successfulPaymentId, order_id: successfulProviderOrderId, amount: successful.payload.order.totalPaise,
      currency: "INR", status: "captured",
    };
    const outOfOrderCreatedBody = JSON.stringify({ event: "refund.created", payload: {
      payment: { entity: originalPaymentEntity }, refund: { entity: refundEntity },
    } });
    const outOfOrderCreatedHeaders = { "content-type": "application/json", "x-razorpay-signature": signed(webhookSecret, outOfOrderCreatedBody) };
    await expectStatus(api("/api/webhooks/razorpay", { body: outOfOrderCreatedBody, headers: outOfOrderCreatedHeaders }), 200, "refund.created after local failure");
    assert.equal((await expectStatus(api(`/api/customer/orders/${context.successfulOrderId}`, {
      token: context.tokens.customer,
    }), 200, "created-after-failed persisted state")).payload.order.refund.status, "failed");

    const refundRetry = await expectStatus(api("/api/payments/razorpay/refund", {
      token: context.tokens.customer,
      json: { orderId: context.successfulOrderId, reason: "Customer cancelled before pharmacy acceptance" },
    }), 202, "retry failed refund with identical idempotency body");
    assert.equal(refundRetry.payload.refund.status, "pending");
    assert.equal(refundRetry.payload.refund.providerRefundId, refundId);

    const processedBody = JSON.stringify({ event: "refund.processed", payload: {
      payment: { entity: originalPaymentEntity }, refund: { entity: { ...refundEntity, status: "processed" } },
    } });
    const processedHeaders = { "content-type": "application/json", "x-razorpay-signature": signed(webhookSecret, processedBody) };
    await expectStatus(api("/api/webhooks/razorpay", { body: processedBody, headers: processedHeaders }), 200, "signed refund processed webhook");
    assert.equal((await expectStatus(api("/api/webhooks/razorpay", { body: processedBody, headers: processedHeaders }), 200, "replayed refund processed webhook")).payload.duplicate, true);
    const lateFailedBody = JSON.stringify({ event: "refund.failed", payload: {
      payment: { entity: originalPaymentEntity }, refund: { entity: { ...refundEntity, status: "failed" } },
    } });
    await expectStatus(api("/api/webhooks/razorpay", {
      body: lateFailedBody,
      headers: { "content-type": "application/json", "x-razorpay-signature": signed(webhookSecret, lateFailedBody) },
    }), 200, "late failed webhook cannot reverse processed refund");
    const processedRefundDetail = await expectStatus(api(`/api/customer/orders/${context.successfulOrderId}`, {
      token: context.tokens.customer,
    }), 200, "processed refund detail");
    assert.equal(processedRefundDetail.payload.order.paymentStatus, "refunded");
    assert.equal(processedRefundDetail.payload.order.refund.status, "processed");
    assert.equal(processedRefundDetail.payload.order.paymentReceiptAvailable, true);
    const duplicateRefunds = await Promise.all([
      api("/api/payments/razorpay/refund", { token: context.tokens.customer, json: { orderId: context.successfulOrderId, reason: "Customer cancelled before pharmacy acceptance" } }),
      api("/api/payments/razorpay/refund", { token: context.tokens.customer, json: { orderId: context.successfulOrderId, reason: "Customer cancelled before pharmacy acceptance" } }),
    ]);
    assert.deepEqual(duplicateRefunds.map((result) => result.status), [200, 200], "concurrent processed refund requests remain idempotent");
    const receipt = await expectStatus(api(`/api/customer/orders/${context.successfulOrderId}/receipt`, {
      token: context.tokens.customer,
    }), 200, "customer payment receipt");
    assert.match(receipt.text, /Payment evidence only/);
    assert.match(receipt.text, new RegExp(successfulPaymentId));
    await expectStatus(api(`/api/customer/orders/${context.successfulOrderId}/receipt`, {
      token: context.tokens.customerTwo,
    }), 404, "cross-customer payment receipt isolation");

    const multipleRx = await expectStatus(api("/api/orders", {
      token: context.tokens.customer,
      json: {
        items: [
          { inventoryId: 900009, quantity: 1 },
          { inventoryId: 900010, quantity: 2 },
        ],
        prescriptionId: 900009,
        paymentMethod: "online", deliveryMethod: "pickup", placeOfSupplyStateCode: "36",
        customerAddressId: context.customerAddressId,
      },
    }), 201, "multiple Rx lines use one owned pharmacy prescription");
    context.multiRxOrderId = multipleRx.payload.order.id;
    const multipleRxDetail = await expectStatus(api(`/api/customer/orders/${context.multiRxOrderId}`, {
      token: context.tokens.customer,
    }), 200, "multiple Rx line detail");
    assert.equal(multipleRxDetail.payload.order.items.length, 2);
    assert.equal(multipleRxDetail.payload.order.prescriptionId, 900009);
    await expectStatus(api("/api/orders", {
      token: context.tokens.customer,
      json: {
        items: [{ inventoryId: 900009, quantity: 1 }], prescriptionId: 900009,
        paymentMethod: "online", deliveryMethod: "pickup", placeOfSupplyStateCode: "36",
        customerAddressId: context.customerAddressId,
      },
    }), 409, "used prescription cannot be reused");

    const prescriptionRacePayload = {
      items: [{ inventoryId: 900010, quantity: 1 }], prescriptionId: 900010,
      paymentMethod: "online", deliveryMethod: "pickup", placeOfSupplyStateCode: "36",
      customerAddressId: context.customerAddressId,
    };
    const prescriptionRace = await Promise.all([
      api("/api/orders", { token: context.tokens.customer, json: prescriptionRacePayload }),
      api("/api/orders", { token: context.tokens.customer, json: prescriptionRacePayload }),
    ]);
    assert.deepEqual(prescriptionRace.map((result) => result.status).sort(), [201, 409], "concurrent prescription reuse is rejected atomically");
    const raceWinner = prescriptionRace.find((result) => result.status === 201);
    await expectStatus(api(`/api/orders/${raceWinner.payload.order.id}/tracking`, {
      token: context.tokens.customer,
      json: { status: "cancelled", note: "Release prescription race fixture" },
    }), 200, "release prescription race winner");

    context.rejectedOrderId = context.multiRxOrderId;
    await expectStatus(api("/api/prescriptions/900009/review", {
      token: context.tokens.vendor,
      json: { decision: "rejected", notes: "Prescription details cannot be verified" },
    }), 200, "prescription rejection");
    await expectStatus(api("/api/prescriptions/900009/review", {
      token: context.tokens.vendor,
      json: { decision: "rejected", notes: "Prescription details cannot be verified" },
    }), 409, "repeated prescription rejection");
    assert.equal(inventoryRow((await inventoryMine()).payload, 900009).reservedQuantity, 0);
  });

  await scenario("expired reservations cannot pay and scheduled recovery is idempotent without traffic", async () => {
    const expired = await createOnlineOrder(6);
    context.expiredOrderId = expired.payload.order.id;
    await expireOrder(context.expiredOrderId);
    await expectStatus(api("/api/payments/razorpay/order", {
      token: context.tokens.customer, json: { orderId: context.expiredOrderId },
    }), 409, "expired reservation cannot create payment order");
    await expectStatus(api("/api/payments/razorpay/order", {
      token: context.tokens.customer, json: { orderId: context.expiredOrderId },
    }), 409, "repeated expired payment-order attempt");
    assert.equal(inventoryRow((await inventoryMine()).payload, context.inventoryId).reservedQuantity, 0);

    const abandoned = await createOnlineOrder(6);
    context.abandonedOrderId = abandoned.payload.order.id;
    await expireOrder(context.abandonedOrderId);
    await expectStatus(api("/api/catalog?q=dolo"), 200, "side-effect-free public catalogue read");
    await expectStatus(api("/api/inventory"), 200, "side-effect-free public inventory read");
    const beforeScheduledRecovery = await orderEvidence(context.abandonedOrderId);
    assert.equal(beforeScheduledRecovery.order.inventoryStatus, "reserved");
    assert.ok(beforeScheduledRecovery.inventory.some((row) => row.reservedQuantity > 0));
    const scheduled = await triggerScheduled();
    if (scheduled.status !== 200) throw new Error(`scheduled reservation recovery: ${scheduled.text}`);
    const repeatedScheduled = await triggerScheduled();
    if (repeatedScheduled.status !== 200) throw new Error(`repeated scheduled recovery: ${repeatedScheduled.text}`);
    assert.equal(inventoryRow((await inventoryMine()).payload, context.inventoryId).reservedQuantity, 0);
  });

  await scenario("offline POS is FEFO, idempotent, tenant-scoped, prescription-gated, and atomically evidenced", async () => {
    await expectStatus(api("/api/vendor/pos/catalog"), 401, "unauthenticated counter catalog");
    await expectStatus(api("/api/vendor/pos/catalog", { token: context.tokens.customer }), 403, "customer counter catalog");
    await expectStatus(api("/api/vendor/statutory-register", { token: context.tokens.vendorCounterStaff }), 403, "counter statutory register privacy");
    await expectStatus(api("/api/vendor/statutory-register", { token: context.tokens.vendorInventoryStaff }), 403, "inventory manager statutory register privacy");

    const catalog = await expectStatus(api("/api/vendor/pos/catalog?q=P304&pageSize=20", { token: context.tokens.vendor }), 200, "tenant counter catalog");
    const otc = catalog.payload.products.find((product) => product.productName === "P304 Counter OTC Fixture");
    const secondOtc = catalog.payload.products.find((product) => product.productName === "P304 Counter Second OTC");
    const rx = catalog.payload.products.find((product) => product.productName === "P304 Counter Rx Fixture");
    assert.ok(otc && secondOtc && rx, "counter fixtures must be discoverable");
    assert.equal(otc.availableQuantity, 38, "reserved stock is excluded from POS availability");

    const liveCustomer = await expectStatus(api("/api/vendor/pos/customers?q=customer%40urmed.test", { token: context.tokens.vendor }), 200, "exact live POS customer");
    assert.equal(liveCustomer.payload.customer.email, "customer@urmed.test");
    const recovered = await expectStatus(api("/api/vendor/pos/customers?q=recovered-only%40urmed.test", { token: context.tokens.vendor }), 200, "recovered archive is not live POS identity");
    assert.equal(recovered.payload.customer, null);

    const otcRequest = {
      idempotencyKey: "p304:offline:multi:001",
      customerProfileId: liveCustomer.payload.customer.id,
      customerName: "Browser supplied name is ignored",
      customerPhone: "9999999999",
      buyerGstin: "",
      placeOfSupplyStateCode: "36",
      paymentMode: "cash",
      discountType: "fixed",
      discountValue: 1,
      items: [{ productId: otc.productId, quantity: 19 }, { productId: secondOtc.productId, quantity: 2 }],
    };
    await expectStatus(api("/api/vendor/pos/sales", { token: context.tokens.vendorInventoryStaff, json: otcRequest }), 403, "inventory staff cannot post counter sale");
    await expectStatus(api("/api/vendor/pos/sales", { token: context.tokens.vendorOperationalTwo, json: otcRequest }), 409, "other tenant cannot sell pharmacy stock");
    await expectStatus(api("/api/vendor/pos/sales", { token: context.tokens.vendorExpiredPos, json: otcRequest }), 409, "expired-licence vendor counter sale");
    const completed = await expectStatus(api("/api/vendor/pos/sales", { token: context.tokens.vendor, json: otcRequest }), 201, "atomic multi-line counter sale");
    context.offlineSaleId = completed.payload.receipt.id;
    assert.equal(completed.payload.replayed, false);
    assert.equal(completed.payload.receipt.customerName, "URMED Test Customer");
    assert.deepEqual(completed.payload.receipt.lines.map((line) => [line.batchNumber, line.quantity]), [
      ["P304-OTC-EARLY", 18], ["P304-OTC-LATE", 1], ["P304-OTC-SECOND", 2],
    ]);
    const counterPdf = await expectStatus(api(`/api/vendor/invoices/${completed.payload.receipt.invoiceId}?format=pdf`, { token: context.tokens.vendor }), 200, "counter GST invoice PDF");
    assert.equal(counterPdf.text.slice(0, 8), "%PDF-1.7");
    await expectStatus(api(`/api/customer/invoices/${completed.payload.receipt.invoiceId}`, { token: context.tokens.customer }), 200, "linked live customer counter invoice");
    await expectStatus(api(`/api/customer/invoices/${completed.payload.receipt.invoiceId}`, { token: context.tokens.customerTwo }), 404, "counter invoice customer isolation");
    const replayed = await expectStatus(api("/api/vendor/pos/sales", { token: context.tokens.vendor, json: otcRequest }), 200, "idempotent counter replay");
    assert.equal(replayed.payload.replayed, true);
    assert.equal(replayed.payload.receipt.id, context.offlineSaleId);
    await expectStatus(api("/api/vendor/pos/sales", {
      token: context.tokens.vendor,
      json: { ...otcRequest, items: [{ productId: otc.productId, quantity: 1 }] },
    }), 409, "counter idempotency fingerprint conflict");
    await expectStatus(api(`/api/vendor/pos/sales/${context.offlineSaleId}`, { token: context.tokens.vendorOperationalTwo }), 404, "cross-tenant counter receipt");

    const failedAuditUpload = new FormData();
    failedAuditUpload.set("purpose", "offline_prescription");
    failedAuditUpload.set("file", new File([png], "p304-audit-failure.png", { type: "image/png" }));
    const failedAuditDocument = await expectStatus(api("/api/documents", { token: context.tokens.vendor, body: failedAuditUpload }), 201, "offline prescription upload for rollback");
    const captureBody = {
      customerProfileId: liveCustomer.payload.customer.id,
      patientName: "URMED Test Customer",
      patientAddress: "P304 Patient Address",
      prescriberName: "P304 Test Doctor",
      prescriberAddress: "P304 Test Clinic",
      prescribedOn: isoDate(),
      serialNumber: "P304-RX-001",
      items: [{ productId: rx.productId, medicineText: rx.productName, quantityRequested: 2 }],
    };
    await expectStatus(api("/api/vendor/pos/prescriptions", {
      token: context.tokens.vendor,
      headers: { "cf-ray": "p304-fail-audit" },
      json: { ...captureBody, documentId: failedAuditDocument.payload.document.id, patientName: "P304 Audit Rollback" },
    }), 500, "capture audit failure rolls back domain mutation");

    const rxUpload = new FormData();
    rxUpload.set("purpose", "offline_prescription");
    rxUpload.set("file", new File([png], "p304-counter-prescription.png", { type: "image/png" }));
    const uploaded = await expectStatus(api("/api/documents", { token: context.tokens.vendor, body: rxUpload }), 201, "counter prescription R2 upload");
    context.offlinePrescriptionDocumentId = uploaded.payload.document.id;
    const captured = await expectStatus(api("/api/vendor/pos/prescriptions", {
      token: context.tokens.vendor,
      json: { ...captureBody, documentId: context.offlinePrescriptionDocumentId },
    }), 201, "counter prescription capture");
    context.offlinePrescriptionId = captured.payload.prescription.id;
    const ownerDownload = await expectStatus(api(`/api/documents/${context.offlinePrescriptionDocumentId}`, { token: context.tokens.vendor }), 200, "capturing owner downloads counter prescription");
    assert.deepEqual(Buffer.from(ownerDownload.bytes), png);
    await expectStatus(api(`/api/documents/${context.offlinePrescriptionDocumentId}`, { token: context.tokens.vendorCounterStaff }), 403, "counter cannot browse another actor prescription");
    await expectStatus(api(`/api/documents/${context.offlinePrescriptionDocumentId}`, { token: context.tokens.vendorOperationalTwo }), 404, "other pharmacy counter prescription bytes");
    const counterQueue = await expectStatus(api("/api/vendor/pos/prescriptions", { token: context.tokens.vendorCounterStaff }), 200, "counter-owned prescription queue");
    assert.equal(counterQueue.payload.prescriptions.some((capture) => capture.id === context.offlinePrescriptionId), false);
    await expectStatus(api(`/api/vendor/pos/prescriptions/${context.offlinePrescriptionId}/review`, {
      token: context.tokens.vendorCounterStaff, json: { decision: "approved", notes: "", items: [{ productId: rx.productId, quantityApproved: 2 }] },
    }), 403, "counter cannot review prescription");
    await expectStatus(api(`/api/vendor/pos/prescriptions/${context.offlinePrescriptionId}/review`, {
      token: context.tokens.vendor,
      headers: { "cf-ray": "p304-fail-audit" },
      json: { decision: "approved", notes: "", items: [{ productId: rx.productId, quantityApproved: 2 }] },
    }), 500, "review audit failure rolls back approval");
    const afterFailedReview = await expectStatus(api("/api/vendor/pos/prescriptions", { token: context.tokens.vendor }), 200, "review rollback state");
    assert.equal(afterFailedReview.payload.prescriptions.find((capture) => capture.id === context.offlinePrescriptionId).status, "uploaded");
    await expectStatus(api(`/api/vendor/pos/prescriptions/${context.offlinePrescriptionId}/review`, {
      token: context.tokens.vendor,
      json: { decision: "approved", notes: "", items: [{ productId: rx.productId, quantityApproved: 2 }] },
    }), 200, "verified pharmacist approval");

    const rxSale = {
      idempotencyKey: "p304:offline:rx:001",
      customerProfileId: liveCustomer.payload.customer.id,
      customerName: liveCustomer.payload.customer.name,
      customerPhone: liveCustomer.payload.customer.phone,
      buyerGstin: "",
      placeOfSupplyStateCode: "29",
      paymentMode: "card",
      discountType: "percent",
      discountValue: 5,
      prescriptionCaptureId: context.offlinePrescriptionId,
      items: [{ productId: rx.productId, quantity: 3 }],
    };
    await expectStatus(api("/api/vendor/pos/sales", { token: context.tokens.vendor, json: rxSale }), 409, "prescription quantity coverage");
    const rxCompleted = await expectStatus(api("/api/vendor/pos/sales", {
      token: context.tokens.vendor, json: { ...rxSale, items: [{ productId: rx.productId, quantity: 2 }] },
    }), 201, "approved prescription counter sale");
    context.offlineRxSaleId = rxCompleted.payload.receipt.id;
    assert.equal(rxCompleted.payload.receipt.igstPaise > 0, true);
    assert.equal(rxCompleted.payload.receipt.cgstPaise, 0);
    await expectStatus(api("/api/vendor/pos/sales", {
      token: context.tokens.vendor,
      json: { ...rxSale, idempotencyKey: "p304:offline:rx:reuse", items: [{ productId: rx.productId, quantity: 1 }] },
    }), 409, "one-time counter prescription use");
  });

  await scenario("admin operational reports enforce authorization, bounded filters, store scope, stable totals, CSV, and delivery privacy", async () => {
    const reports = ["stock", "sales", "expenses", "home-delivery"];
    const deniedRoles = [
      [context.tokens.customer, "customer"],
      [context.tokens.vendor, "vendor"],
      [context.tokens.delivery, "delivery"],
    ];
    for (const report of reports) {
      await expectStatus(api(`/api/admin/reports/${report}?page=1&pageSize=5`), 401, `unauthenticated ${report} report`);
      for (const [token, role] of deniedRoles) {
        await expectStatus(api(`/api/admin/reports/${report}?page=1&pageSize=5`, { token }), 403, `${role} ${report} report`);
      }
      const allowed = await expectStatus(api(`/api/admin/reports/${report}?page=1&pageSize=5`, {
        token: context.tokens.admin,
      }), 200, `administrator ${report} report`);
      assertPrivateReport(allowed, report === "home-delivery" ? "home_delivery" : report);
      assert.equal(allowed.payload.pagination.page, 1);
      assert.equal(allowed.payload.pagination.pageSize, 5);
      assert.ok(allowed.payload.rows.length <= 5);
    }

    await expectStatus(api("/api/admin/reports/stock?sort=DROP%20TABLE", { token: context.tokens.admin }), 400, "stock sort allowlist");
    await expectStatus(api("/api/admin/reports/stock?pageSize=101", { token: context.tokens.admin }), 400, "stock bounded page size");
    await expectStatus(api("/api/admin/reports/sales?channel=retail", { token: context.tokens.admin }), 400, "sales channel allowlist");
    await expectStatus(api("/api/admin/reports/expenses?payment=crypto", { token: context.tokens.admin }), 400, "expense payment allowlist");
    await expectStatus(api("/api/admin/reports/home-delivery?status=private", { token: context.tokens.admin }), 400, "delivery status allowlist");
    await expectStatus(api("/api/admin/reports/home-delivery?minDistanceKm=10&maxDistanceKm=1", {
      token: context.tokens.admin,
    }), 400, "delivery distance bounds");

    const [primaryProfile, otherProfile] = await Promise.all([
      expectStatus(api("/api/auth/profile", { token: context.tokens.vendor }), 200, "primary vendor report scope"),
      expectStatus(api("/api/auth/profile", { token: context.tokens.vendorOperationalTwo }), 200, "other vendor report scope"),
    ]);
    const primaryVendorId = primaryProfile.payload.profile.vendorId;
    const otherVendorId = otherProfile.payload.profile.vendorId;
    assert.ok(primaryVendorId && otherVendorId && primaryVendorId !== otherVendorId);
    assert.equal(primaryVendorId, context.vendorId);
    const dateFrom = isoDate(-1);
    const dateTo = isoDate(1);

    const stockQuery = `vendorId=${primaryVendorId}&groupBy=medicine&stockState=zero&q=${encodeURIComponent("P503 Primary Vendor Alert Fixture")}&page=1&pageSize=5&sort=medicine&direction=asc`;
    const stock = await expectStatus(api(`/api/admin/reports/stock?${stockQuery}`, {
      token: context.tokens.admin,
    }), 200, "primary store zero-stock report");
    assertPrivateReport(stock, "stock");
    assert.deepEqual(stock.payload.pagination, { page: 1, pageSize: 5, total: 1, totalPages: 1 });
    assert.equal(stock.payload.rows.length, 1);
    assert.equal(stock.payload.rows[0].medicineName, "P503 Primary Vendor Alert Fixture");
    assert.deepEqual({
      physicalQuantity: stock.payload.rows[0].physicalQuantity,
      reservedQuantity: stock.payload.rows[0].reservedQuantity,
      availableQuantity: stock.payload.rows[0].availableQuantity,
      storeCount: stock.payload.rows[0].storeCount,
    }, { physicalQuantity: 0, reservedQuantity: 0, availableQuantity: 0, storeCount: 1 });
    const repeatedStock = await expectStatus(api(`/api/admin/reports/stock?${stockQuery}`, {
      token: context.tokens.admin,
    }), 200, "stable primary stock totals");
    assert.deepEqual(repeatedStock.payload.summary, stock.payload.summary);
    const crossStoreStock = await expectStatus(api(`/api/admin/reports/stock?vendorId=${otherVendorId}&groupBy=medicine&stockState=zero&q=${encodeURIComponent("P503 Primary Vendor Alert Fixture")}&page=1&pageSize=5`, {
      token: context.tokens.admin,
    }), 200, "stock report other-store scope");
    assert.equal(crossStoreStock.payload.pagination.total, 0);

    const salesQuery = `dateFrom=${dateFrom}&dateTo=${dateTo}&vendorId=${primaryVendorId}&groupBy=medicine&channel=offline&q=${encodeURIComponent("P304 Counter OTC Fixture")}&page=1&pageSize=5&sort=medicine&direction=asc`;
    const sales = await expectStatus(api(`/api/admin/reports/sales?${salesQuery}`, {
      token: context.tokens.admin,
    }), 200, "primary store offline medicine sales report");
    assertPrivateReport(sales, "sales");
    assert.equal(sales.payload.recognition, "completed_sales_and_completed_returns");
    assert.deepEqual(sales.payload.pagination, { page: 1, pageSize: 5, total: 1, totalPages: 1 });
    assert.equal(sales.payload.rows[0].medicineName, "P304 Counter OTC Fixture");
    assert.equal(sales.payload.summary.transactions, 1);
    assert.equal(sales.payload.summary.soldQuantity, 19);
    assert.equal(sales.payload.summary.returnTransactions, 0);
    assert.equal(sales.payload.summary.returnedQuantity, 0);
    assert.equal(sales.payload.summary.netSalesPaise, sales.payload.summary.grossSalesPaise);
    const repeatedSales = await expectStatus(api(`/api/admin/reports/sales?${salesQuery}`, {
      token: context.tokens.admin,
    }), 200, "stable primary sales totals");
    assert.deepEqual(repeatedSales.payload.summary, sales.payload.summary);
    const crossStoreSales = await expectStatus(api(`/api/admin/reports/sales?dateFrom=${dateFrom}&dateTo=${dateTo}&vendorId=${otherVendorId}&groupBy=medicine&channel=offline&q=${encodeURIComponent("P304 Counter OTC Fixture")}&page=1&pageSize=5`, {
      token: context.tokens.admin,
    }), 200, "sales report other-store scope");
    assert.equal(crossStoreSales.payload.pagination.total, 0);

    const expenseQuery = `dateFrom=${dateFrom}&dateTo=${dateTo}&vendorId=${primaryVendorId}&scope=store&groupBy=entry&q=P611&page=1&pageSize=5&sort=date&direction=asc`;
    const expenses = await expectStatus(api(`/api/admin/reports/expenses?${expenseQuery}`, {
      token: context.tokens.admin,
    }), 200, "primary store expense report");
    assertPrivateReport(expenses, "expenses");
    assert.deepEqual(expenses.payload.pagination, { page: 1, pageSize: 5, total: 1, totalPages: 1 });
    assert.equal(expenses.payload.rows[0].businessName, "URMED Test Pharmacy");
    assert.equal(expenses.payload.summary.entryCount, 1);
    assert.equal(expenses.payload.summary.amountPaise, 12345);
    const repeatedExpenses = await expectStatus(api(`/api/admin/reports/expenses?${expenseQuery}`, {
      token: context.tokens.admin,
    }), 200, "stable primary expense totals");
    assert.deepEqual(repeatedExpenses.payload.summary, expenses.payload.summary);
    const otherExpenses = await expectStatus(api(`/api/admin/reports/expenses?dateFrom=${dateFrom}&dateTo=${dateTo}&vendorId=${otherVendorId}&scope=store&groupBy=entry&q=P611&page=1&pageSize=5`, {
      token: context.tokens.admin,
    }), 200, "other-store expense scope");
    assert.equal(otherExpenses.payload.summary.entryCount, 1);
    assert.equal(otherExpenses.payload.summary.amountPaise, 23456);
    assert.equal(otherExpenses.payload.rows[0].businessName, "P009 Other Operational Pharmacy");
    const platformExpenses = await expectStatus(api(`/api/admin/reports/expenses?dateFrom=${dateFrom}&dateTo=${dateTo}&scope=platform&groupBy=entry&q=P611&page=1&pageSize=5`, {
      token: context.tokens.admin,
    }), 200, "platform expense scope");
    assert.equal(platformExpenses.payload.summary.entryCount, 1);
    assert.equal(platformExpenses.payload.summary.amountPaise, 34567);
    assert.equal(platformExpenses.payload.rows[0].businessName, "Platform / unallocated");

    const deliveryQuery = `dateFrom=${dateFrom}&dateTo=${dateTo}&vendorId=${primaryVendorId}&method=urmed&status=delivered&cod=paid&page=1&pageSize=5&sort=date&direction=asc&slaTargetMinutes=120`;
    const delivery = await expectStatus(api(`/api/admin/reports/home-delivery?${deliveryQuery}`, {
      token: context.tokens.admin,
    }), 200, "delivered URMED report");
    assertPrivateReport(delivery, "home_delivery");
    assert.deepEqual(delivery.payload.pagination, { page: 1, pageSize: 5, total: 1, totalPages: 1 });
    assert.equal(delivery.payload.rows[0].orderId, context.invoiceOrderId);
    assert.equal(delivery.payload.rows[0].paymentMethod, "cod");
    assert.equal(delivery.payload.rows[0].paymentStatus, "paid");
    for (const privateKey of [
      "customerName", "customerPhone", "deliveryAddress", "latitude", "longitude",
      "originLatitude", "originLongitude", "destinationLatitude", "destinationLongitude",
    ]) assert.equal(Object.hasOwn(delivery.payload.rows[0], privateKey), false, `delivery report must omit ${privateKey}`);
    for (const privateValue of [
      "URMED Test Customer", "0000000001", "P4 edited customer office address",
      "17.4318", "78.4073", "17.4321", "78.4076",
    ]) assert.equal(delivery.text.includes(privateValue), false, `delivery report must not expose ${privateValue}`);
    const repeatedDelivery = await expectStatus(api(`/api/admin/reports/home-delivery?${deliveryQuery}`, {
      token: context.tokens.admin,
    }), 200, "stable delivery totals");
    assert.deepEqual(repeatedDelivery.payload.summary, delivery.payload.summary);

    // Home Delivery screen on D1: the cards, the trend and any cash record load, and add up.
    const screen = await expectStatus(api(`/api/admin/reports/home-delivery?dateFrom=${dateFrom}&dateTo=${dateTo}&details=1&pageSize=100`, { token: context.tokens.admin }), 200, "delivery screen data");
    assert.equal(Object.values(screen.payload.groups).reduce((sum, value) => sum + value, 0), screen.payload.summary.total);
    assert.equal(screen.payload.trend.reduce((sum, point) => sum + point.delivered, 0), screen.payload.groups.delivered);
    assert.ok(screen.payload.stores.length);
    assert.ok(screen.payload.rows.filter((row) => row.paymentMethod === "cod").every((row) => Object.hasOwn(row, "codCollection")));
    const crossStoreDelivery = await expectStatus(api(`/api/admin/reports/home-delivery?dateFrom=${dateFrom}&dateTo=${dateTo}&vendorId=${otherVendorId}&method=urmed&status=delivered&page=1&pageSize=5`, {
      token: context.tokens.admin,
    }), 200, "delivery report other-store scope");
    assert.equal(crossStoreDelivery.payload.pagination.total, 0);

    // The dashboard runs its own SQL on D1 and must agree with the report pages.
    for (const range of ["7d", "30d", "month"]) {
      const board = await expectStatus(api(`/api/admin/dashboard?range=${range}`, { token: context.tokens.admin }), 200, `admin dashboard ${range}`);
      assert.equal(board.payload.trend.at(-1).day, board.payload.today);
    }
    const dashboard = await expectStatus(api("/api/admin/dashboard", { token: context.tokens.admin }), 200, "admin dashboard");
    const [allStock, allRegistrations, allStores, allDelivery] = await Promise.all([
      "/api/admin/reports/stock", "/api/admin/registrations", "/api/admin/stores/map", "/api/admin/reports/home-delivery",
    ].map((target) => expectStatus(api(target, { token: context.tokens.admin }), 200, target)));
    assert.equal(dashboard.payload.kpis.stockUnits, allStock.payload.summary.physicalQuantity);
    assert.equal(dashboard.payload.kpis.totalRegistrations, allRegistrations.payload.counts.total);
    assert.equal(dashboard.payload.kpis.registeredStores, allStores.payload.counts.total);
    assert.equal(dashboard.payload.kpis.homeDeliveryOrders, allDelivery.payload.summary.total);
    assert.ok(dashboard.payload.recentOrders.length > 0);
    assert.ok(dashboard.payload.recentRegistrations.length > 0);
    await expectStatus(api("/api/admin/dashboard?range=year", { token: context.tokens.admin }), 400, "dashboard range allowlist");
    await expectStatus(api("/api/admin/dashboard"), 401, "dashboard requires sign-in");

    // Registrations runs separate SQL on D1: every filter together, then one record's details.
    const registrationPage = await expectStatus(api("/api/admin/registrations?pageSize=100", { token: context.tokens.admin }), 200, "registration list");
    const vendorRow = registrationPage.payload.registrations.find((row) => row.role === "vendor");
    assert.ok(vendorRow);
    assert.equal(registrationPage.payload.summary.total, registrationPage.payload.pagination.total);
    assert.equal(registrationPage.payload.tabs.all, registrationPage.payload.pagination.total);
    const narrowed = await expectStatus(api(`/api/admin/registrations?role=vendor&state=${vendorRow.state}&q=${encodeURIComponent(vendorRow.name)}&location=${encodeURIComponent(vendorRow.location)}&dateFrom=2000-01-01&dateTo=2100-01-01&pageSize=100`, { token: context.tokens.admin }), 200, "combined registration filters");
    assert.ok(narrowed.payload.registrations.some((row) => row.profileId === vendorRow.profileId));
    const detail = await expectStatus(api(`/api/admin/registrations/${vendorRow.profileId}`, { token: context.tokens.admin }), 200, "registration details");
    assert.equal(detail.payload.registration.profileId, vendorRow.profileId);
    assert.ok(detail.payload.pharmacy);
    await expectStatus(api(`/api/admin/registrations/${vendorRow.profileId}`), 401, "registration details require sign-in");
    await expectStatus(api(`/api/admin/registrations/${vendorRow.profileId}`, { token: context.tokens.customer }), 403, "registration details are admin only");
    await expectStatus(api("/api/admin/registrations/999999", { token: context.tokens.admin }), 404, "unknown registration");

    // Registered stores on D1: list, filters and map markers from the same matches.
    const storePage = await expectStatus(api("/api/admin/stores/map?pageSize=100", { token: context.tokens.admin }), 200, "registered stores");
    assert.equal(storePage.payload.summary.total, storePage.payload.pagination.total);
    assert.equal(storePage.payload.summary.active + storePage.payload.summary.inactive, storePage.payload.summary.total);
    assert.ok(storePage.payload.summary.active >= 1);
    const activeOnly = await expectStatus(api("/api/admin/stores/map?state=active&pageSize=100", { token: context.tokens.admin }), 200, "active stores");
    assert.equal(activeOnly.payload.pagination.total, storePage.payload.summary.active);
    assert.ok(activeOnly.payload.points.every((point) => point.active));
    await expectStatus(api("/api/admin/stores/map", { token: context.tokens.vendor }), 403, "vendors cannot read store locations");

    // Store ledgers on D1: the directory and one store agree, and only admins may read them.
    const books = await expectStatus(api("/api/admin/store-ledgers?pageSize=100", { token: context.tokens.admin }), 200, "store ledgers");
    const active = books.payload.stores.find((row) => row.entries > 0);
    assert.ok(active, "the fixtures post ledger entries");
    const book = await expectStatus(api(`/api/admin/store-ledgers/${active.storeId}`, { token: context.tokens.admin }), 200, "one store ledger");
    assert.equal(book.payload.totals.entries, active.entries);
    assert.equal(book.payload.totals.debitPaise, active.debitPaise);
    const oneAccount = await expectStatus(api(`/api/admin/store-ledgers/${active.storeId}?account=${book.payload.accounts[0].accountCode}`, { token: context.tokens.admin }), 200, "one account with running total");
    assert.equal(oneAccount.payload.entries[0].runningPaise !== null, true);
    await expectStatus(api("/api/admin/store-ledgers", { token: context.tokens.vendor }), 403, "vendors cannot read admin ledgers");

    // Stock report on D1: the screen's extra data loads, both views add up, and the export is complete.
    const byMedicine = await expectStatus(api("/api/admin/reports/stock?details=1&pageSize=100", { token: context.tokens.admin }), 200, "stock by medicine");
    const byMaker = await expectStatus(api("/api/admin/reports/stock?groupBy=manufacturer&details=1&pageSize=100", { token: context.tokens.admin }), 200, "stock by manufacturer");
    assert.equal(byMaker.payload.summary.availableQuantity, byMedicine.payload.summary.availableQuantity);
    assert.equal(byMaker.payload.summary.physicalQuantity, byMedicine.payload.summary.physicalQuantity);
    assert.ok(byMedicine.payload.rows.some((row) => row.batches.length && row.batches[0].batchNumber));
    assert.ok(byMedicine.payload.options.stores.length);
    for (const state of ["low", "near", "out", "expired", "in"]) {
      await expectStatus(api(`/api/admin/reports/stock?stockState=${state}&details=1`, { token: context.tokens.admin }), 200, `stock status ${state}`);
    }
    const wholeExport = await expectStatus(api("/api/admin/reports/stock?format=csv&pageSize=5", { token: context.tokens.admin }), 200, "complete stock export");
    assert.equal(wholeExport.text.split(/\r\n/).length - 1, byMedicine.payload.pagination.total);

    // Sales report on D1: dates, medicines and the trend are the same sales, and the export is complete.
    const range = `dateFrom=${dateFrom}&dateTo=${dateTo}&combine=1`;
    const byDate = await expectStatus(api(`/api/admin/reports/sales?${range}&groupBy=date&details=1&pageSize=100`, { token: context.tokens.admin }), 200, "sales by date");
    const byProduct = await expectStatus(api(`/api/admin/reports/sales?${range}&groupBy=medicine&details=1&pageSize=100`, { token: context.tokens.admin }), 200, "sales by medicine");
    assert.equal(byDate.payload.summary.netSalesPaise, byProduct.payload.summary.netSalesPaise);
    assert.equal(byDate.payload.rows.reduce((sum, row) => sum + row.netSalesPaise, 0), byDate.payload.summary.netSalesPaise);
    assert.ok(byDate.payload.summary.transactions > 0);
    assert.equal(byDate.payload.channels.onlineTransactions + byDate.payload.channels.offlineTransactions, byDate.payload.summary.transactions);
    for (const interval of ["day", "week", "month"]) {
      const trend = await expectStatus(api(`/api/admin/reports/sales?${range}&details=1&interval=${interval}`, { token: context.tokens.admin }), 200, `sales trend ${interval}`);
      assert.equal(trend.payload.trend.reduce((sum, point) => sum + point.netSalesPaise, 0), trend.payload.summary.netSalesPaise);
    }
    const salesExport = await expectStatus(api(`/api/admin/reports/sales?${range}&groupBy=medicine&format=csv&pageSize=5`, { token: context.tokens.admin }), 200, "complete sales export");
    assert.equal(salesExport.text.split(/\r\n/).length - 1, byProduct.payload.pagination.total);

    // Product categories on D1: add, refuse a duplicate, deactivate, and check what a pharmacy can then pick.
    const categories = await expectStatus(api("/api/admin/product-categories", { token: context.tokens.admin }), 200, "product categories");
    assert.ok(categories.payload.categories.some((row) => row.name === "Tablet"));
    const change = (method, body, token = context.tokens.admin) => api("/api/admin/product-categories", { method, token, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const added = await expectStatus(change("POST", { name: "Integration Drops" }), 201, "add product category");
    await expectStatus(change("POST", { name: "integration drops" }), 409, "duplicate product category");
    await expectStatus(change("POST", { name: "Not Allowed" }, context.tokens.vendor), 403, "vendors cannot add categories");
    const pickable = async () => (await expectStatus(api("/api/vendor/products?status=all", { token: context.tokens.vendor }), 200, "vendor product master")).payload.dosageForms.map((row) => row.name);
    assert.ok((await pickable()).includes("Integration Drops"));
    await expectStatus(change("PATCH", { id: added.payload.category.id, status: "inactive" }), 200, "deactivate product category");
    assert.ok(!(await pickable()).includes("Integration Drops"));

    const stockCsv = await expectStatus(api(`/api/admin/reports/stock?${stockQuery}&format=csv`, {
      token: context.tokens.admin,
    }), 200, "stock CSV report");
    assertReportCsv(stockCsv, "medby-stock-report.csv", "Medicine,Manufacturer,Medicines,Stores,Batches,Physical quantity,Reserved quantity,Available quantity,Quarantined quantity,Expired quantity,Low batches,Stock cost paise,Retail value paise,Nearest expiry");
    const salesCsv = await expectStatus(api(`/api/admin/reports/sales?${salesQuery}&format=csv`, {
      token: context.tokens.admin,
    }), 200, "sales CSV report");
    assertReportCsv(salesCsv, "medby-sales-report.csv", "Date,Channel,Medicine,Manufacturer,Sale transactions,Return transactions,Sold quantity,Returned quantity,Gross sales paise,Returns paise,Net sales paise");
    const expensesCsv = await expectStatus(api(`/api/admin/reports/expenses?${expenseQuery}&format=csv`, {
      token: context.tokens.admin,
    }), 200, "expense CSV report");
    assertReportCsv(expensesCsv, "medby-expense-report.csv", "Label,Date,Expense head,Store,Purpose,Payment mode,Entries,Amount paise,Reference");
    const deliveryCsv = await expectStatus(api(`/api/admin/reports/home-delivery?${deliveryQuery}&format=csv`, {
      token: context.tokens.admin,
    }), 200, "home-delivery CSV report");
    assertReportCsv(deliveryCsv, "medby-home-delivery-report.csv", "Order,Store,Method,Status,Status group,Rider,Assignment status,Payment method,Payment status,Delivery fee paise,Order total paise,Created at,Assigned at,Picked up at,Delivered at,Estimated straight-line distance km");
    for (const privateValue of ["URMED Test Customer", "0000000001", "17.4318", "78.4073", "17.4321", "78.4076"]) {
      assert.equal(deliveryCsv.text.includes(privateValue), false, `delivery CSV must not expose ${privateValue}`);
    }
  });

  await scenario("R2 uploads enforce validation, ownership, and metadata failure cleanup", async () => {
    context.objectsBefore = await globalThis.__URMED_INTEGRATION_R2_COUNT__();
    const form = new FormData();
    form.set("purpose", "prescription");
    form.set("file", new File([png], "p009-prescription.png", { type: "image/png" }));
    const uploaded = await expectStatus(api("/api/documents", { token: context.tokens.customer, body: form }), 201, "valid R2 upload");
    context.documentId = uploaded.payload.document.id;
    const downloaded = await expectStatus(api(`/api/documents/${context.documentId}`, { token: context.tokens.customer }), 200, "owner R2 download");
    assert.deepEqual(Buffer.from(downloaded.bytes), png);
    await expectStatus(api(`/api/documents/${context.documentId}`, { token: context.tokens.customerTwo }), 404, "other customer document access");
    await expectStatus(api(`/api/documents/${context.documentId}`, { token: context.tokens.vendor }), 404, "pharmacy cannot read an unlinked customer upload");
    await expectStatus(api(`/api/documents/${context.documentId}`, { token: context.tokens.vendorOperationalTwo }), 404, "other vendor document access");
    for (const [vendorId, label] of [
      [900020, "expired licence"],
      [900021, "noncompliant"],
      [900022, "testing"],
      [900023, "draft"],
    ]) {
      await expectStatus(api("/api/prescriptions", {
        token: context.tokens.customer,
        json: {
          documentId: context.documentId,
          vendorId,
          patientName: "P009 Security Patient",
          patientAddress: "P009 Security Address",
          prescriberName: "P009 Security Doctor",
          prescribedOn: new Date().toISOString().slice(0, 10),
        },
      }), 409, `${label} vendor prescription submission`);
    }
    await expectStatus(api("/api/prescriptions", {
      token: context.tokens.customer,
      json: {
        documentId: context.documentId,
        vendorId: context.vendorId,
        patientName: "P009 Document Access Patient",
        patientAddress: "P009 Document Access Address",
        prescriberName: "P009 Document Access Doctor",
        prescriberAddress: "P009 Document Access Clinic",
        prescribedOn: new Date().toISOString().slice(0, 10),
        serialNumber: "P009-DOCUMENT-ACCESS",
      },
    }), 201, "link uploaded prescription to selected pharmacy");
    const pharmacistDownload = await expectStatus(api(`/api/documents/${context.documentId}`, {
      token: context.tokens.vendor,
    }), 200, "pharmacy owner with prescription review access downloads linked prescription");
    assert.deepEqual(Buffer.from(pharmacistDownload.bytes), png);
    await expectStatus(api(`/api/documents/${context.documentId}`, {
      token: context.tokens.vendorCounterStaff,
    }), 403, "counter staff cannot download linked prescription bytes");
    await expectStatus(api(`/api/documents/${context.documentId}`, {
      token: context.tokens.vendorOperationalTwo,
    }), 404, "other pharmacy cannot download linked prescription bytes");
    for (const [filename, mime, bytes] of [
      ["bad-extension.txt", "text/plain", png],
      ["mime-mismatch.png", "image/jpeg", png],
      ["invalid-signature.png", "image/png", Buffer.from("not a png")],
    ]) {
      const invalid = new FormData();
      invalid.set("purpose", "prescription");
      invalid.set("file", new File([bytes], filename, { type: mime }));
      await expectStatus(api("/api/documents", { token: context.tokens.customer, body: invalid }), 400, filename);
    }
    const failing = new FormData();
    failing.set("purpose", "prescription");
    failing.set("file", new File([png], "metadata-failure.png", { type: "image/png" }));
    await expectStatus(api("/api/documents", { token: context.tokens.customer, body: failing }), 500, "metadata persistence failure");
  });

  await scenario("transactional email outbox delivers via scheduled Worker cron with retries and repeated review support", async () => {
    await expectStatus(api("/api/customer/safety", {
      token: context.tokens.customer,
      json: { action: "consent", purpose: "health_reminders", granted: true },
    }), 200, "grant health_reminders consent for outbox test");
    const prefs = await expectStatus(api("/api/notification-preferences", {
      token: context.tokens.customer,
    }), 200, "load notification preferences");
    for (const category of ["transactional", "safety", "reminder"]) {
      const current = prefs.payload.preferences.find((pref) => pref.category === category);
      await expectStatus(api("/api/notification-preferences", {
        token: context.tokens.customer,
        json: {
          category,
          inAppEnabled: category === "reminder" ? true : current.inAppEnabled,
          emailEnabled: true,
          smsEnabled: false,
          timeZone: current.timeZone || "Asia/Kolkata",
          version: current.version,
        },
      }), 200, `enable ${category} email notifications`);
    }

    await expectStatus(api("/api/customer/safety", {
      token: context.tokens.customer,
      json: {
        action: "create_reminder",
        medicineName: "Stage1A Outbox Pill",
        dosageInstructions: "1 tablet morning",
        reminderTime: "00:00",
        startDate: isoDate(-1),
        recurrenceRule: "daily",
      },
    }), 201, "create due pill reminder for scheduled outbox test");
    const reminderCron = await triggerScheduled("*/15 * * * *");
    if (reminderCron.status !== 200) throw new Error(`scheduled reminder processing: ${reminderCron.text}`);

    const orderForEmail = await createOnlineOrder(1);
    const emailOrderId = orderForEmail.payload.order.id;
    await expectStatus(api(`/api/orders/${emailOrderId}/tracking`, {
      token: context.tokens.customer,
      json: { status: "cancelled", note: "Stage1A cancel to test order_placed + order_status_changed emails" },
    }), 200, "cancel outbox test order");

    const submittedRx = await expectStatus(api("/api/prescriptions", {
      token: context.tokens.customer,
      json: {
        documentId: context.documentId,
        vendorId: context.vendorId,
        patientName: "Stage1A Clarification Patient",
        patientAddress: "Stage1A Test Address",
        prescriberName: "Dr Stage1A",
        prescribedOn: isoDate(0),
        serialNumber: "STAGE1A-RX-01",
      },
    }), 201, "submit prescription for repeated review test");
    const rxId = submittedRx.payload.prescription.id;
    await expectStatus(api(`/api/prescriptions/${rxId}/review`, {
      token: context.tokens.vendor,
      json: { decision: "clarification_required", notes: "Upload clearer dosage line" },
    }), 200, "first clarification_required decision");
    await expectStatus(api("/api/prescriptions", {
      token: context.tokens.customer,
      json: {
        replacePrescriptionId: rxId,
        documentId: context.documentId,
        vendorId: context.vendorId,
        patientName: "Stage1A Clarification Patient",
        patientAddress: "Stage1A Test Address",
        prescriberName: "Dr Stage1A",
        prescribedOn: isoDate(0),
        serialNumber: "STAGE1A-RX-01B",
      },
    }), 200, "resubmit prescription after clarification");
    await expectStatus(api(`/api/prescriptions/${rxId}/review`, {
      token: context.tokens.vendor,
      json: { decision: "clarification_required", notes: "Still missing prescriber stamp" },
    }), 200, "second clarification_required decision on same prescription");

    const beforeOutboxCron = await outboxHarness.inspect();
    assert.equal(beforeOutboxCron.length, 5, `expected 5 queued emails (pill_due, order_placed, order_status_changed, 2x clarification): ${JSON.stringify(beforeOutboxCron)}`);
    assert.ok(beforeOutboxCron.every((row) => row.status === "queued"));
    assert.equal(outboxHarness.resendCalls().length, 0, "unrelated crons and API routes must not call Resend directly");

    outboxHarness.failNextTransient(1);
    const run1At = Date.now();
    const outboxRun1 = await triggerScheduled("7,17,27,37,47,57 * * * *", run1At);
    if (outboxRun1.status !== 200) throw new Error(`first outbox scheduled run: ${outboxRun1.text}`);
    const afterRun1 = await outboxHarness.inspect();
    assert.equal(afterRun1.filter((row) => row.status === "sent").length, 4);
    assert.equal(afterRun1.filter((row) => row.status === "retry_wait").length, 1);
    assert.equal(afterRun1.find((row) => row.status === "retry_wait").attemptCount, 1);
    const callsAfterRun1 = outboxHarness.resendCalls().length;
    assert.equal(callsAfterRun1, 5);

    const outboxRun2 = await triggerScheduled("7,17,27,37,47,57 * * * *", run1At + 120_000);
    if (outboxRun2.status !== 200) throw new Error(`retry outbox scheduled run: ${outboxRun2.text}`);
    const afterRun2 = await outboxHarness.inspect();
    assert.equal(afterRun2.filter((row) => row.status === "sent").length, 5);
    assert.ok(afterRun2.every((row) => Boolean(row.providerMessageId)));
    const callsAfterRun2 = outboxHarness.resendCalls().length;
    assert.equal(callsAfterRun2, 6);

    const outboxNoop = await triggerScheduled("7,17,27,37,47,57 * * * *", run1At + 240_000);
    if (outboxNoop.status !== 200) throw new Error(`noop outbox scheduled run: ${outboxNoop.text}`);
    assert.equal(outboxHarness.resendCalls().length, callsAfterRun2, "completed outbox items must never resend");
  });

  await scenario("Stage 1B proves sales returns with discount/GST, partial Razorpay refunds, RBAC gating, and concurrent IDs", async () => {
    // 1. RBAC guard ordering: auth/permissions before resource lookup or reservation mutations
    await expectStatus(api("/api/documents/999999"), 401, "unauthenticated document metadata probe must return 401 before 404");
    await expectStatus(api("/api/vendor/operations", {
      token: context.tokens.vendorInventoryStaff,
      json: { action: "return", sourceType: "offline", sourceId: 1, inventoryId: 1, quantity: 1, condition: "sealed", reason: "Unauthorized staff return" },
    }), 403, "inventory staff cannot submit sales return");
    await expectStatus(api("/api/vendor/operations", {
      token: context.tokens.vendorDeliveryCoordinator,
      json: { action: "return", sourceType: "offline", sourceId: 1, inventoryId: 1, quantity: 1, condition: "sealed", reason: "Unauthorized delivery staff return" },
    }), 403, "delivery coordinator cannot submit sales return");
    await expectStatus(api("/api/payments/razorpay/refund", {
      token: context.tokens.vendorInventoryStaff,
      json: { orderId: context.successfulOrderId, reason: "Unauthorized refund attempt" },
    }), 403, "inventory staff cannot initiate payment refund");

    // 2. Discounted counter sale (POS) + partial & cumulative returns on dedicated OTC batch (900012)
    const catalog = await expectStatus(api(`/api/vendor/pos/catalog?q=${encodeURIComponent("P4 Second OTC Fixture Medicine")}&pageSize=20`, {
      token: context.tokens.vendor,
    }), 200, "load POS product for Stage 1B sales return");
    const item = catalog.payload.products.find((entry) => entry.productName === "P4 Second OTC Fixture Medicine");
    assert.ok(item, "Stage 1B OTC fixture must exist in POS catalog");
    const posSale = await expectStatus(api("/api/vendor/pos/sales", {
      token: context.tokens.vendor,
      json: {
        idempotencyKey: "stage1b:pos:discount-return:001",
        customerName: "Stage 1B Walk-in",
        customerPhone: "",
        buyerGstin: "",
        placeOfSupplyStateCode: "36",
        paymentMode: "cash",
        discountType: "fixed",
        discountValue: 4,
        items: [{ productId: item.productId, quantity: 4 }],
      },
    }), 201, "create discounted POS sale for return test");
    const receipt = posSale.payload.receipt;
    assert.ok(receipt.discountPaise > 0, "POS discount must apply");
    const soldLine = receipt.lines[0];
    assert.equal(soldLine.quantity, 4);

    // Cross-vendor isolation on return
    await expectStatus(api("/api/vendor/operations", {
      token: context.tokens.vendorOperationalTwo,
      json: { action: "return", sourceType: "offline", sourceId: receipt.id, inventoryId: 900012, quantity: 1, condition: "sealed", reason: "Cross tenant return" },
    }), 404, "other vendor cannot inspect or return another pharmacy's POS sale");

    const posRet1 = await expectStatus(api("/api/vendor/operations", {
      token: context.tokens.vendor,
      json: { action: "return", sourceType: "offline", sourceId: receipt.id, inventoryId: 900012, quantity: 1, condition: "sealed", reason: "Partial POS return 1" },
    }), 201, "partial POS return preserves discount");
    const posRet2 = await expectStatus(api("/api/vendor/operations", {
      token: context.tokens.vendor,
      json: { action: "return", sourceType: "offline", sourceId: receipt.id, inventoryId: 900012, quantity: 3, condition: "sealed", reason: "Final POS return 2" },
    }), 201, "remaining POS return completes");
    assert.equal(posRet1.payload.refundPaise + posRet2.payload.refundPaise, soldLine.lineTotalPaise, "cumulative returns must equal original net line total");
    await expectStatus(api("/api/vendor/operations", {
      token: context.tokens.vendor,
      json: { action: "return", sourceType: "offline", sourceId: receipt.id, inventoryId: 900012, quantity: 1, condition: "sealed", reason: "Excess POS return" },
    }), 409, "excess POS return blocked");

    // 3. Delivered paid online order + partial item return + multi-step Razorpay partial refunds + webhook settlement
    const onlineOrder = await expectStatus(api("/api/orders", {
      token: context.tokens.customer,
      json: {
        items: [{ inventoryId: 900012, quantity: 4 }],
        paymentMethod: "online",
        deliveryMethod: "pickup",
        placeOfSupplyStateCode: "36",
        customerAddressId: context.customerAddressId,
      },
    }), 201, "create Stage 1B online order for partial refunds");
    const partialOrderId = onlineOrder.payload.order.id;
    const partialTotal = onlineOrder.payload.order.totalPaise;
    const rzpOrder = await expectStatus(api("/api/payments/razorpay/order", {
      token: context.tokens.customer,
      json: { orderId: partialOrderId },
    }), 200, "create Razorpay order for Stage 1B");
    const paymentId = `pay_p009_success_${partialOrderId}_${partialTotal}`;
    await expectStatus(api("/api/payments/razorpay/verify", {
      token: context.tokens.customer,
      json: {
        razorpay_order_id: rzpOrder.payload.id,
        razorpay_payment_id: paymentId,
        razorpay_signature: signed(razorpaySecret, `${rzpOrder.payload.id}|${paymentId}`),
      },
    }), 200, "capture Stage 1B online payment");
    for (const nextStatus of ["confirmed", "packed", "ready_for_pickup", "delivered"]) {
      await expectStatus(api(`/api/orders/${partialOrderId}/tracking`, {
        token: context.tokens.vendor,
        json: { status: nextStatus, note: `Advance Stage 1B order to ${nextStatus}` },
      }), 200, `advance Stage 1B order to ${nextStatus}`);
    }

    const onlineRet = await expectStatus(api("/api/vendor/operations", {
      token: context.tokens.vendor,
      json: { action: "return", sourceType: "online", sourceId: partialOrderId, inventoryId: 900012, quantity: 1, condition: "sealed", reason: "Customer returned 1 delivered strip" },
    }), 201, "online delivered item return");
    const refund1Amount = onlineRet.payload.refundPaise;
    assert.ok(refund1Amount > 0 && refund1Amount < partialTotal);

    await expectStatus(api("/api/payments/razorpay/refund", {
      token: context.tokens.customer,
      json: { orderId: partialOrderId, amountPaise: refund1Amount, reason: "Customer cannot initiate partial refund" },
    }), 403, "customer blocked from initiating partial refund");

    const partialRefund1 = await expectStatus(api("/api/payments/razorpay/refund", {
      token: context.tokens.vendor,
      json: {
        orderId: partialOrderId,
        amountPaise: refund1Amount,
        salesReturnId: onlineRet.payload.returnId,
        idempotencyKey: "stage1b-partial-1",
        reason: "Refund for 1 returned item",
      },
    }), 202, "vendor initiates partial Razorpay refund 1");
    assert.equal(partialRefund1.payload.refund.status, "pending");
    assert.equal(partialRefund1.payload.refund.amountPaise, refund1Amount);

    const paymentEntity = {
      id: paymentId,
      order_id: rzpOrder.payload.id,
      amount: partialTotal,
      currency: "INR",
      status: "captured",
    };
    const partialWebhook1Body = JSON.stringify({
      event: "refund.processed",
      payload: {
        payment: { entity: paymentEntity },
        refund: {
          entity: {
            id: partialRefund1.payload.refund.providerRefundId,
            payment_id: paymentId,
            amount: refund1Amount,
            currency: "INR",
            status: "processed",
          },
        },
      },
    });
    await expectStatus(api("/api/webhooks/razorpay", {
      body: partialWebhook1Body,
      headers: { "content-type": "application/json", "x-razorpay-signature": signed(webhookSecret, partialWebhook1Body) },
    }), 200, "settle first partial refund via signed webhook");

    const afterPartial1 = await expectStatus(api(`/api/customer/orders/${partialOrderId}`, {
      token: context.tokens.customer,
    }), 200, "customer order shows partially_refunded after first refund");
    assert.equal(afterPartial1.payload.order.paymentStatus, "partially_refunded");
    assert.equal(afterPartial1.payload.order.totalRefundedPaise, refund1Amount);
    assert.equal(afterPartial1.payload.order.refundableRemainingPaise, partialTotal - refund1Amount);

    const remainingAmount = partialTotal - refund1Amount;
    await expectStatus(api("/api/payments/razorpay/refund", {
      token: context.tokens.vendor,
      json: { orderId: partialOrderId, amountPaise: remainingAmount + 1, idempotencyKey: "stage1b-excess", reason: "Attempt over-balance refund" },
    }), 409, "reject partial refund exceeding remaining refundable balance");

    const partialRefund2 = await expectStatus(api("/api/payments/razorpay/refund", {
      token: context.tokens.vendor,
      json: { orderId: partialOrderId, amountPaise: remainingAmount, idempotencyKey: "stage1b-partial-2", reason: "Refund remaining order balance" },
    }), 202, "vendor initiates second partial refund for remaining balance");
    const partialWebhook2Body = JSON.stringify({
      event: "refund.processed",
      payload: {
        payment: { entity: paymentEntity },
        refund: {
          entity: {
            id: partialRefund2.payload.refund.providerRefundId,
            payment_id: paymentId,
            amount: remainingAmount,
            currency: "INR",
            status: "processed",
          },
        },
      },
    });
    await expectStatus(api("/api/webhooks/razorpay", {
      body: partialWebhook2Body,
      headers: { "content-type": "application/json", "x-razorpay-signature": signed(webhookSecret, partialWebhook2Body) },
    }), 200, "settle second partial refund via signed webhook");

    const afterPartial2 = await expectStatus(api(`/api/customer/orders/${partialOrderId}`, {
      token: context.tokens.customer,
    }), 200, "order transitions to refunded after full balance returned");
    assert.equal(afterPartial2.payload.order.paymentStatus, "refunded");
    assert.equal(afterPartial2.payload.order.totalRefundedPaise, partialTotal);
    assert.equal(afterPartial2.payload.order.refundableRemainingPaise, 0);
    assert.equal(afterPartial2.payload.order.refunds.length, 2);

    // 4. Concurrent admin expense & category operations allocate distinct IDs atomically
    const [expA, expB] = await Promise.all([
      expectStatus(api("/api/admin/operations", {
        token: context.tokens.admin,
        json: { action: "expense", purpose: "Stage 1B concurrent audit A", expenseHead: "Compliance", amount: 15, expenseDate: isoDate(0), paymentMode: "UPI", referenceNumber: "S1B-A" },
      }), 201, "concurrent expense A"),
      expectStatus(api("/api/admin/operations", {
        token: context.tokens.admin,
        json: { action: "expense", purpose: "Stage 1B concurrent audit B", expenseHead: "Compliance", amount: 25, expenseDate: isoDate(0), paymentMode: "UPI", referenceNumber: "S1B-B" },
      }), 201, "concurrent expense B"),
    ]);
    assert.notEqual(expA.payload.expenseId, expB.payload.expenseId);

    // The same expense sent twice, even at the same instant, is saved once.
    const twice = { action: "expense", purpose: "Duplicate guard check", expenseHead: "Compliance", amount: 12, expenseDate: isoDate(0), paymentMode: "UPI", referenceNumber: "DUP-1" };
    const pair = await Promise.all([1, 2].map(() => api("/api/admin/operations", { token: context.tokens.admin, json: twice })));
    assert.deepEqual(pair.map((item) => item.status).sort(), [201, 409], pair.map((item) => item.text).join(" "));
    await expectStatus(api("/api/admin/operations", { token: context.tokens.admin, json: twice }), 409, "a repeat is refused");
    await expectStatus(api("/api/admin/operations", { token: context.tokens.admin, json: { ...twice, referenceNumber: "DUP-2" } }), 201, "a second payment with its own reference is saved");

    const [catA, catB] = await Promise.all([
      expectStatus(api("/api/admin/operations", {
        token: context.tokens.admin,
        json: { action: "category", name: "Stage1B Concurrent Drops", status: "active" },
      }), 201, "concurrent category A"),
      expectStatus(api("/api/admin/operations", {
        token: context.tokens.admin,
        json: { action: "category", name: "Stage1B Concurrent Gels", status: "active" },
      }), 201, "concurrent category B"),
    ]);
    assert.notEqual(catA.payload.id, catB.payload.id);
  });

  await scenario("Stage 1C proves delivery proof R2 lifecycle, admin outbox retry, POS Rx used status, and pill reminder CRUD", async () => {
    // 1. Delivery proof workflow (TF-006)
    const urmedOrder = await expectStatus(api("/api/orders", {
      token: context.tokens.customer,
      json: {
        items: [{ inventoryId: 900012, quantity: 1 }],
        customerAddressId: context.customerAddressId,
        paymentMethod: "cod",
        deliveryMethod: "urmed",
        placeOfSupplyStateCode: "36",
      },
    }), 201, "create Stage 1C URMED delivery order");
    const deliveryOrderId = urmedOrder.payload.order.id;
    for (const status of ["confirmed", "packed", "ready_for_pickup"]) {
      await expectStatus(api(`/api/orders/${deliveryOrderId}/tracking`, {
        token: context.tokens.vendor,
        json: { status, note: `Stage 1C ${status}` },
      }), 200, `advance Stage 1C order to ${status}`);
    }
    const agents = await expectStatus(api("/api/admin/operations", { token: context.tokens.admin }), 200, "load riders for Stage 1C");
    const agentId = agents.payload.deliveryAgents.find((agent) => agent.name === "URMED Test Rider")?.id;
    assert.ok(agentId, "URMED Test Rider must exist");
    await expectStatus(api("/api/admin/operations", {
      token: context.tokens.admin,
      json: { action: "assign_delivery", orderId: deliveryOrderId, agentId },
    }), 200, "assign Stage 1C order to rider");

    const buildProofForm = (fileBytes = png, name = "pod.png", type = "image/png") => {
      const form = new FormData();
      form.set("purpose", "delivery_proof");
      form.set("orderId", String(deliveryOrderId));
      form.set("file", new File([fileBytes], name, { type }));
      return form;
    };
    await expectStatus(api("/api/documents", { token: context.tokens.customer, body: buildProofForm() }), 403, "customer cannot upload delivery proof");
    await expectStatus(api("/api/documents", { token: context.tokens.vendor, body: buildProofForm() }), 403, "vendor cannot upload delivery proof");
    await expectStatus(api("/api/documents", { token: context.tokens.deliveryTwo, body: buildProofForm() }), 403, "unassigned rider cannot upload delivery proof");
    await expectStatus(api("/api/documents", {
      token: context.tokens.delivery,
      body: buildProofForm(new TextEncoder().encode("PK\x03\x04doc"), "pod.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    }), 400, "unsupported docx rejected for delivery proof");

    const proofUpload = await expectStatus(api("/api/documents", {
      token: context.tokens.delivery,
      body: buildProofForm(),
    }), 201, "assigned rider uploads PNG delivery proof");
    context.stage1cR2Objects = 1;
    const proofDocId = proofUpload.payload.document.id;
    assert.equal(proofUpload.payload.document.purpose, "delivery_proof");
    assert.equal(proofUpload.payload.document.status, "content_validated");

    // Replacing attached proof must be rejected
    await expectStatus(api("/api/documents", {
      token: context.tokens.delivery,
      body: buildProofForm(),
    }), 409, "already attached delivery proof cannot be replaced");

    // Advance through picked_up -> out_for_delivery -> delivered with proofDocumentId
    const baseMs = Date.now() + 2_500;
    context.lastDeliveryGpsMs = baseMs + 1_400;
    for (const [offset, nextStatus] of [[0, "picked_up"], [700, "out_for_delivery"], [1_400, "delivered"]]) {
      await expectStatus(api(`/api/orders/${deliveryOrderId}/tracking`, {
        token: context.tokens.delivery,
        json: {
          status: nextStatus,
          latitude: "17.432100",
          longitude: "78.407600",
          accuracy: 8,
          capturedAt: new Date(baseMs + offset).toISOString(),
          ...(nextStatus === "delivered" ? { proofDocumentId: proofDocId } : {}),
        },
      }), 200, `rider marks Stage 1C order ${nextStatus}`);
    }

    // Proof document access isolation
    await expectStatus(api(`/api/documents/${proofDocId}`), 401, "unauthenticated proof download");
    await expectStatus(api(`/api/documents/${proofDocId}`, { token: context.tokens.customerTwo }), 404, "other customer blocked from delivery proof");
    await expectStatus(api(`/api/documents/${proofDocId}`, { token: context.tokens.deliveryTwo }), 404, "unassigned rider blocked from delivery proof");
    await expectStatus(api(`/api/documents/${proofDocId}`, { token: context.tokens.vendorOperationalTwo }), 404, "other vendor blocked from delivery proof");
    await expectStatus(api(`/api/documents/${proofDocId}`, { token: context.tokens.vendorInventoryStaff }), 403, "vendor inventory staff without sale.write blocked from delivery proof");
    const proofForCustomer = await expectStatus(api(`/api/documents/${proofDocId}`, { token: context.tokens.customer }), 200, "order customer downloads delivery proof");
    assert.equal(proofForCustomer.response.headers.get("content-type"), "image/png");
    await expectStatus(api(`/api/documents/${proofDocId}`, { token: context.tokens.delivery }), 200, "assigned rider downloads delivery proof");
    await expectStatus(api(`/api/documents/${proofDocId}`, { token: context.tokens.vendor }), 200, "vendor downloads delivery proof");
    const customerOrderDetail = await expectStatus(api(`/api/customer/orders/${deliveryOrderId}`, { token: context.tokens.customer }), 200, "customer order exposes proofDocumentId");
    assert.equal(customerOrderDetail.payload.order.proofDocumentId, proofDocId);

    // 2. Admin Email Outbox API (TF-019): RBAC + dead_letter + single manual retry + duplicate rejection
    await expectStatus(api("/api/admin/email-outbox"), 401, "unauthenticated admin outbox access");
    await expectStatus(api("/api/admin/email-outbox", { token: context.tokens.customer }), 403, "customer blocked from admin outbox");
    await expectStatus(api("/api/admin/email-outbox", { token: context.tokens.vendor }), 403, "vendor blocked from admin outbox");
    await expectStatus(api("/api/admin/email-outbox", { token: context.tokens.delivery }), 403, "delivery blocked from admin outbox");
    await expectStatus(api("/api/admin/email-outbox?status=invalid", { token: context.tokens.admin }), 400, "invalid outbox status rejected");

    // Note: placing urmedOrder queued an order_placed email in outbox (plus delivered order_status_changed).
    // Fail next cron permanently so queued emails enter dead_letter, then exercise admin retry.
    const outboxHarness = globalThis.__URMED_INTEGRATION_OUTBOX__;
    outboxHarness.setPermanentFailure(true);
    try {
      const deadLetterRun = await triggerScheduled("7,17,27,37,47,57 * * * *", Date.now() + 600_000);
      if (deadLetterRun.status !== 200) throw new Error(`dead-letter cron failed: ${deadLetterRun.text}`);
    } finally {
      outboxHarness.setPermanentFailure(false);
    }

    const deadLetters = await expectStatus(api("/api/admin/email-outbox?status=dead_letter", {
      token: context.tokens.admin,
    }), 200, "admin lists dead-letter outbox items");
    assert.match(deadLetters.response.headers.get("cache-control") ?? "", /private.*no-store/i);
    assert.ok(deadLetters.payload.items.length >= 1, "expected at least one dead_letter row");
    const targetOutboxItem = deadLetters.payload.items[0];
    assert.match(targetOutboxItem.recipient, /\*\*\*@/, "recipient must be masked");
    assert.equal(targetOutboxItem.status, "dead_letter");

    // Non-dead-letter retry check against an already sent email if any
    const sentList = await expectStatus(api("/api/admin/email-outbox?status=sent", { token: context.tokens.admin }), 200, "admin lists sent outbox items");
    if (sentList.payload.items.length > 0) {
      await expectStatus(api("/api/admin/email-outbox", {
        token: context.tokens.admin,
        json: { action: "retry_dead_letter", id: sentList.payload.items[0].id },
      }), 409, "sent email cannot be manually retried");
    }

    await expectStatus(api("/api/admin/email-outbox", {
      token: context.tokens.admin,
      json: { action: "retry_dead_letter", id: targetOutboxItem.id },
    }), 200, "admin manually retries dead-letter email");
    await expectStatus(api("/api/admin/email-outbox", {
      token: context.tokens.admin,
      json: { action: "retry_dead_letter", id: targetOutboxItem.id },
    }), 409, "duplicate retry of queued email is rejected");

    const recoveryRun = await triggerScheduled("7,17,27,37,47,57 * * * *", Date.now() + 720_000);
    if (recoveryRun.status !== 200) throw new Error(`outbox retry cron failed: ${recoveryRun.text}`);
    const afterRecovery = await outboxHarness.inspect();
    assert.equal(afterRecovery.find((row) => row.id === targetOutboxItem.id)?.status, "sent");

    // 3. POS Rx selection usedInSaleId visibility (TF-014)
    const posPrescriptions = await expectStatus(api("/api/vendor/pos/prescriptions", {
      token: context.tokens.vendor,
    }), 200, "POS prescriptions list includes usedInSaleId");
    const usedRx = posPrescriptions.payload.prescriptions.find((rx) => rx.id === context.offlinePrescriptionId);
    assert.ok(usedRx && usedRx.usedInSaleId === context.offlineRxSaleId, "used POS Rx capture must expose usedInSaleId");

    // 4. Pill reminder edit & delete CRUD + cross-customer ownership (TF-014)
    await expectStatus(api("/api/customer/safety", {
      token: context.tokens.customer,
      json: {
        action: "create_reminder",
        medicineName: "Stage 1C Vitamin D",
        dosageInstructions: "1 capsule after breakfast",
        reminderTime: "08:00",
        startDate: isoDate(0),
        recurrenceRule: "daily",
      },
    }), 201, "create customer pill reminder");
    const safetyInitial = await expectStatus(api("/api/customer/safety", { token: context.tokens.customer }), 200, "list customer pill reminders");
    const reminder = safetyInitial.payload.reminders.find((row) => row.medicineName === "Stage 1C Vitamin D");
    assert.ok(reminder, "created pill reminder must appear in list");

    await expectStatus(api("/api/customer/safety", {
      token: context.tokens.customerTwo,
      json: {
        action: "update_reminder",
        id: reminder.id,
        medicineName: "Tampered",
        dosageInstructions: "Hack",
        reminderTime: "10:00",
        startDate: isoDate(0),
        recurrenceRule: "daily",
      },
    }), 404, "cross-customer pill reminder update blocked");
    await expectStatus(api("/api/customer/safety", {
      token: context.tokens.customerTwo,
      json: { action: "delete_reminder", id: reminder.id },
    }), 404, "cross-customer pill reminder delete blocked");

    await expectStatus(api("/api/customer/safety", {
      token: context.tokens.customer,
      json: {
        action: "update_reminder",
        id: reminder.id,
        medicineName: "Stage 1C Vitamin D3",
        dosageInstructions: "1 capsule after lunch",
        reminderTime: "13:15",
        startDate: isoDate(0),
        endDate: isoDate(30),
        recurrenceRule: "weekdays",
      },
    }), 200, "update customer pill reminder");
    const safetyEdited = await expectStatus(api("/api/customer/safety", { token: context.tokens.customer }), 200, "verify updated pill reminder");
    const editedReminder = safetyEdited.payload.reminders.find((row) => row.id === reminder.id);
    assert.equal(editedReminder.medicineName, "Stage 1C Vitamin D3");
    assert.equal(editedReminder.reminderTime, "13:15");
    assert.equal(editedReminder.recurrenceRule, "weekdays");

    await expectStatus(api("/api/customer/safety", {
      token: context.tokens.customer,
      json: { action: "toggle_reminder", id: reminder.id, active: false },
    }), 200, "pause customer pill reminder");
    await expectStatus(api("/api/customer/safety", {
      token: context.tokens.customer,
      json: { action: "delete_reminder", id: reminder.id },
    }), 200, "delete customer pill reminder");
    const safetyAfterDelete = await expectStatus(api("/api/customer/safety", { token: context.tokens.customer }), 200, "verify pill reminder removed");
    assert.equal(safetyAfterDelete.payload.reminders.some((row) => row.id === reminder.id), false);
    await expectStatus(api("/api/customer/safety", {
      token: context.tokens.customer,
      json: { action: "delete_reminder", id: reminder.id },
    }), 404, "repeated pill reminder delete returns 404");
  });

  await scenario("Stage 2B proves supplier payments, customer credit receivables, GST-split procurement, and tax-exclusive reporting", async () => {
    const todayIst = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

    // 1. Purchase with GST + free units, then partial + full supplier payment settlement (TF-022)
    await expectStatus(api("/api/vendor/suppliers/900009/payments"), 401, "unauthenticated supplier payments");
    await expectStatus(api("/api/vendor/suppliers/900009/payments", { token: context.tokens.customer }), 403, "customer forbidden supplier payments");
    await expectStatus(api("/api/vendor/suppliers/900009/payments", { token: context.tokens.vendorOperationalTwo }), 404, "cross-vendor supplier payments");

    const po = await expectStatus(api("/api/purchases", {
      token: context.tokens.vendor,
      json: {
        supplierId: 900009,
        invoiceNumber: "STAGE2B-PO-PAY-001",
        invoiceDate: todayIst,
        items: [{
          legacyId: context.legacyId,
          batchNumber: "STAGE2B-PAY-BATCH",
          expiryDate: isoDate(720),
          manufacturingDate: isoDate(-90),
          dosage: "Stage 2B tablet",
          quantity: 4,
          freeQuantity: 1,
          purchasePrice: "10.00",
          salePrice: "14.00",
          mrp: "16.00",
          gstPercent: 5,
        }],
      },
    }), 201, "create and receive Stage 2B purchase order");
    assert.ok(po.payload.purchaseNumber);

    const beforePayables = await expectStatus(api("/api/vendor/suppliers/900009/payments", {
      token: context.tokens.vendor,
    }), 200, "load open supplier payables");
    const openPo = beforePayables.payload.payables.find((row) => row.purchaseNumber === po.payload.purchaseNumber);
    assert.ok(openPo, "newly received PO must appear in open supplier payables");
    assert.equal(openPo.totalPaise, 4_200);
    assert.equal(openPo.outstandingPaise, 4_200);

    const pay1Body = {
      purchaseOrderId: openPo.purchaseOrderId,
      amountPaise: 2_000,
      paymentMode: "upi",
      referenceNumber: "UTR-STAGE2B-01",
      paymentDate: todayIst,
      notes: "Partial payment",
      idempotencyKey: "stage2b-sp-part-1",
    };
    const pay1 = await expectStatus(api("/api/vendor/suppliers/900009/payments", {
      token: context.tokens.vendor,
      json: pay1Body,
    }), 201, "record partial supplier payment");
    assert.equal(pay1.payload.replayed, false);
    const pay1Replay = await expectStatus(api("/api/vendor/suppliers/900009/payments", {
      token: context.tokens.vendor,
      json: pay1Body,
    }), 200, "idempotent replay of partial supplier payment");
    assert.equal(pay1Replay.payload.replayed, true);

    await expectStatus(api("/api/vendor/suppliers/900009/payments", {
      token: context.tokens.vendor,
      json: {
        purchaseOrderId: openPo.purchaseOrderId,
        amountPaise: 2_201,
        paymentMode: "cash",
        paymentDate: todayIst,
        idempotencyKey: "stage2b-sp-over",
      },
    }), 409, "reject overpayment beyond open supplier payable");

    await expectStatus(api("/api/vendor/suppliers/900009/payments", {
      token: context.tokens.vendor,
      json: {
        purchaseOrderId: openPo.purchaseOrderId,
        amountPaise: 2_200,
        paymentMode: "bank_transfer",
        referenceNumber: "NEFT-STAGE2B-02",
        paymentDate: todayIst,
        idempotencyKey: "stage2b-sp-final-2",
      },
    }), 201, "settle remaining supplier payable");

    const supplierSettled = await expectStatus(api("/api/vendor/suppliers/900009", {
      token: context.tokens.vendor,
    }), 200, "verify settled supplier payable balance and payment ledger entries");
    assert.equal(supplierSettled.payload.summary.payablePaise, 0);
    assert.equal(supplierSettled.payload.ledger.some((entry) => entry.referenceType === "supplier_payment"), true);

    // 2. Customer credit POS sale -> customer & vendor receivables -> partial & full collections (TF-025)
    await expectStatus(api("/api/vendor/pos/receivables"), 401, "unauthenticated POS receivables");
    await expectStatus(api("/api/vendor/pos/receivables", { token: context.tokens.vendorInventoryStaff }), 403, "inventory staff forbidden POS receivables");
    await expectStatus(api("/api/customer/receivables", { token: context.tokens.vendor }), 403, "vendor forbidden customer receivables");

    const [catalog, liveCustomer] = await Promise.all([
      expectStatus(api(`/api/vendor/pos/catalog?q=${encodeURIComponent("P4 Second OTC Fixture Medicine")}&pageSize=20`, { token: context.tokens.vendor }), 200, "catalog for Stage 2B credit POS"),
      expectStatus(api("/api/vendor/pos/customers?q=customer%40urmed.test", { token: context.tokens.vendor }), 200, "lookup live customer for credit POS"),
    ]);
    const stage2bOtc = catalog.payload.products.find((product) => product.productName === "P4 Second OTC Fixture Medicine");
    assert.ok(stage2bOtc && liveCustomer.payload.customer, "Stage 2B credit POS fixtures must resolve");

    const creditSale = await expectStatus(api("/api/vendor/pos/sales", {
      token: context.tokens.vendor,
      json: {
        idempotencyKey: "stage2b:pos:credit:001",
        customerProfileId: liveCustomer.payload.customer.id,
        customerName: liveCustomer.payload.customer.name,
        customerPhone: liveCustomer.payload.customer.phone,
        buyerGstin: "",
        placeOfSupplyStateCode: "36",
        paymentMode: "credit",
        discountType: "none",
        discountValue: 0,
        items: [{ productId: stage2bOtc.productId, quantity: 2 }],
      },
    }), 201, "complete credit POS sale");
    const creditReceipt = creditSale.payload.receipt;
    assert.equal(creditReceipt.paymentMode, "credit");

    const [custRecs, otherCustRecs] = await Promise.all([
      expectStatus(api("/api/customer/receivables", { token: context.tokens.customer }), 200, "customer reads own open receivable"),
      expectStatus(api("/api/customer/receivables", { token: context.tokens.customerTwo }), 200, "other customer cannot see another customer receivable"),
    ]);
    const openCredit = custRecs.payload.receivables.find((row) => row.offlineSaleId === creditReceipt.id);
    assert.ok(openCredit && openCredit.outstandingPaise === creditReceipt.totalPaise);
    assert.equal(otherCustRecs.payload.receivables.some((row) => row.offlineSaleId === creditReceipt.id), false);

    const firstCollectPaise = Math.floor(creditReceipt.totalPaise / 2);
    const secondCollectPaise = creditReceipt.totalPaise - firstCollectPaise;
    await expectStatus(api("/api/vendor/pos/receivables", {
      token: context.tokens.vendor,
      json: {
        offlineSaleId: creditReceipt.id,
        amountPaise: firstCollectPaise,
        paymentMode: "cash",
        collectionDate: todayIst,
        idempotencyKey: "stage2b-ar-part-1",
      },
    }), 201, "record partial cash collection on credit POS sale");

    await expectStatus(api("/api/vendor/pos/receivables", {
      token: context.tokens.vendor,
      json: {
        offlineSaleId: creditReceipt.id,
        amountPaise: secondCollectPaise + 1,
        paymentMode: "upi",
        referenceNumber: "UTR-AR-OVER",
        collectionDate: todayIst,
        idempotencyKey: "stage2b-ar-over",
      },
    }), 409, "reject receivable over-collection");

    await expectStatus(api("/api/vendor/pos/receivables", {
      token: context.tokens.vendor,
      json: {
        offlineSaleId: creditReceipt.id,
        amountPaise: secondCollectPaise,
        paymentMode: "upi",
        referenceNumber: "UTR-AR-STAGE2B-02",
        collectionDate: todayIst,
        idempotencyKey: "stage2b-ar-final-2",
      },
    }), 201, "settle final credit receivable via UPI");

    const custAfterSettled = await expectStatus(api("/api/customer/receivables", { token: context.tokens.customer }), 200, "customer sees settled receivable balance");
    assert.equal(custAfterSettled.payload.totalOutstandingPaise, 0);

    // 3. Tax-exclusive sales report, free-stock exclusion in stock report, and mode-aware admin expense (TF-023 & TF-026)
    await expectStatus(api("/api/admin/operations", {
      token: context.tokens.admin,
      json: {
        action: "expense",
        vendorId: null,
        purpose: "Stage 2B courier cash float",
        expenseHead: "Logistics",
        amount: "15.00",
        expenseDate: todayIst,
        paymentMode: "cash",
        referenceNumber: "",
      },
    }), 201, "post mode-aware cash admin expense");

    // Expenses report on D1: entries, heads and the trend are the same money, and the export is complete.
    const expenseRange = `dateFrom=${todayIst}&dateTo=${todayIst}&details=1`;
    const spentByEntry = await expectStatus(api(`/api/admin/reports/expenses?${expenseRange}&groupBy=entry&pageSize=100`, { token: context.tokens.admin }), 200, "expenses by entry");
    const spentByHead = await expectStatus(api(`/api/admin/reports/expenses?${expenseRange}&groupBy=head&pageSize=100`, { token: context.tokens.admin }), 200, "expenses by head");
    const spent = spentByEntry.payload.summary.amountPaise;
    assert.ok(spent >= 1500);
    assert.equal(spentByEntry.payload.rows.reduce((sum, row) => sum + row.amountPaise, 0), spent);
    assert.equal(spentByHead.payload.rows.reduce((sum, row) => sum + row.amountPaise, 0), spent);
    assert.equal(spentByEntry.payload.trend.reduce((sum, point) => sum + point.amountPaise, 0), spent);
    assert.ok(spentByEntry.payload.months.current.amountPaise >= spent);
    const expenseExport = await expectStatus(api(`/api/admin/reports/expenses?${expenseRange}&groupBy=entry&format=csv&pageSize=5`, { token: context.tokens.admin }), 200, "complete expense export");
    assert.equal(expenseExport.text.split(/\r\n/).length - 1, spentByEntry.payload.pagination.total);

    const [salesReport, stockReport] = await Promise.all([
      expectStatus(api(`/api/admin/reports/sales?dateFrom=${todayIst}&dateTo=${todayIst}&groupBy=date`, {
        token: context.tokens.admin,
      }), 200, "load tax-exclusive admin sales report"),
      expectStatus(api("/api/admin/reports/stock?groupBy=medicine&page=1&pageSize=20", {
        token: context.tokens.admin,
      }), 200, "load free-unit-aware admin stock report"),
    ]);
    assert.equal(
      salesReport.payload.summary.grossTaxablePaise + salesReport.payload.summary.gstCollectedPaise,
      salesReport.payload.summary.grossSalesPaise,
      "tax-exclusive taxable plus GST collected must equal gross invoice total",
    );
    assert.ok(stockReport.payload.summary.freeQuantity >= 1, "free purchase stock must track freeQuantity separately");
  });

  await scenario("Stage 2C.1 General Ledger foundation enforces CoA, periods, balance, immutability, reversal, idempotency, and RBAC", async () => {
    await expectStatus(api("/api/vendor/gl/accounts"), 401, "unauthenticated vendor CoA read");
    await expectStatus(api("/api/vendor/gl/accounts", { token: context.tokens.customer }), 403, "customer CoA read");
    await expectStatus(api("/api/admin/gl/accounts", { token: context.tokens.customer }), 403, "customer admin CoA read");
    await expectStatus(api("/api/admin/gl/accounts", { token: context.tokens.vendor }), 403, "vendor admin CoA read");

    const adminCoa = await expectStatus(api("/api/admin/gl/accounts?scope=all", {
      token: context.tokens.admin,
    }), 200, "admin lists seeded CoA");
    assert.equal(adminCoa.payload.accounts.length, 76);

    const seededReplay = await expectStatus(api("/api/admin/gl/accounts", {
      token: context.tokens.admin,
      json: { action: "seed_defaults" },
    }), 200, "idempotent CoA seed replay");
    assert.equal(seededReplay.payload.total, 76);

    await expectStatus(api("/api/admin/gl/accounts", {
      token: context.tokens.admin,
      json: {
        action: "create",
        code: "1011",
        parentCode: "1010",
        name: "Duplicate Counter Cash",
        subType: "cash",
        entityScope: "vendor",
      },
    }), 409, "duplicate CoA code rejected");

    const customCoa = await expectStatus(api("/api/admin/gl/accounts", {
      token: context.tokens.admin,
      json: {
        action: "create",
        code: "5241",
        parentCode: "5200",
        name: "Integration Cloud CDN Expense",
        subType: "tech_cdn",
        entityScope: "both",
      },
    }), 201, "admin creates custom CoA sub-account");
    context.glCustomAccountId = customCoa.payload.account.id;

    // Platform period + journal posting
    const platformPeriod = await expectStatus(api("/api/admin/gl/periods", {
      token: context.tokens.admin,
      json: { action: "create", entityScope: "platform", periodCode: "2026-11" },
    }), 201, "admin creates platform accounting period");
    assert.equal(platformPeriod.payload.period.fiscalYear, "FY2026-27");

    const platformJournal = await expectStatus(api("/api/admin/gl/journals", {
      token: context.tokens.admin,
      json: {
        action: "post",
        entityScope: "platform",
        entryDate: "2026-11-10",
        entryType: "manual_adjustment",
        idempotencyKey: "int-platform-je-1",
        narration: "Platform infrastructure expense accrual",
        source: { sourceTable: "manual_journals", sourceId: 1001, postingEvent: "integration_post" },
        lines: [
          { accountCode: "5241", debitPaise: 50000 },
          { accountCode: "2012", creditPaise: 50000 },
        ],
      },
    }), 201, "admin posts balanced platform journal");
    context.glPlatformJournalId = platformJournal.payload.journalEntry.id;

    // Vendor period + journal + idempotency + validation + isolation
    const vendorCoa = await expectStatus(api("/api/vendor/gl/accounts", {
      token: context.tokens.vendor,
    }), 200, "vendor reads vendor-scoped active CoA");
    assert.ok(vendorCoa.payload.accounts.some((a) => a.code === "1011"));

    const vendorPeriod = await expectStatus(api("/api/vendor/gl/periods", {
      token: context.tokens.vendor,
      json: { action: "create", periodCode: "2026-11" },
    }), 201, "vendor opens Nov 2026 period");
    context.glVendorPeriodId = vendorPeriod.payload.period.id;

    await expectStatus(api("/api/vendor/gl/periods", {
      token: context.tokens.vendor,
      json: { action: "create", periodCode: "2026-11" },
    }), 409, "duplicate overlapping vendor period rejected");

    // Reject unbalanced & group posting & cross-tenant vendorId override
    await expectStatus(api("/api/vendor/gl/journals", {
      token: context.tokens.vendor,
      json: {
        action: "post",
        entryDate: "2026-11-15",
        entryType: "manual_adjustment",
        idempotencyKey: "int-vendor-unbal-1",
        narration: "Unbalanced vendor entry",
        source: { sourceTable: "manual_journals", sourceId: 2001, postingEvent: "integration_post" },
        lines: [
          { accountCode: "1011", debitPaise: 10000 },
          { accountCode: "3010", creditPaise: 9000 },
        ],
      },
    }), 400, "reject unbalanced vendor journal");

    await expectStatus(api("/api/vendor/gl/journals", {
      token: context.tokens.vendor,
      json: {
        action: "post",
        entryDate: "2026-11-15",
        entryType: "manual_adjustment",
        idempotencyKey: "int-vendor-group-1",
        narration: "Group account attempt",
        source: { sourceTable: "manual_journals", sourceId: 2002, postingEvent: "integration_post" },
        lines: [
          { accountCode: "1010", debitPaise: 10000 },
          { accountCode: "3010", creditPaise: 10000 },
        ],
      },
    }), 409, "reject group header account posting");

    await expectStatus(api("/api/vendor/gl/journals", {
      token: context.tokens.vendor,
      json: {
        action: "post",
        vendorId: 999999,
        entryDate: "2026-11-15",
        entryType: "manual_adjustment",
        idempotencyKey: "int-vendor-cross-tenant-1",
        narration: "Cross tenant payload attempt",
        source: { sourceTable: "manual_journals", sourceId: 2003, postingEvent: "integration_post" },
        lines: [
          { accountCode: "1011", debitPaise: 10000 },
          { accountCode: "3010", creditPaise: 10000 },
        ],
      },
    }), 403, "reject cross-tenant vendorId override");

    const vendorJournalBody = {
      action: "post",
      entryDate: "2026-11-15",
      entryType: "system_posting",
      idempotencyKey: "int-vendor-je-1",
      narration: "Owner capital float cash deposit",
      source: { sourceTable: "manual_journals", sourceId: 2004, postingEvent: "capital_float" },
      lines: [
        { accountCode: "1011", debitPaise: 25000 },
        { accountCode: "3010", creditPaise: 25000 },
      ],
    };
    const postedVendorJe = await expectStatus(api("/api/vendor/gl/journals", {
      token: context.tokens.vendor,
      json: vendorJournalBody,
    }), 201, "vendor posts balanced journal");
    context.glVendorJournalId = postedVendorJe.payload.journalEntry.id;

    const replayVendorJe = await expectStatus(api("/api/vendor/gl/journals", {
      token: context.tokens.vendor,
      json: vendorJournalBody,
    }), 200, "vendor journal idempotency replay");
    assert.equal(replayVendorJe.payload.replayed, true);
    assert.equal(replayVendorJe.payload.journalEntry.id, context.glVendorJournalId);

    // Other operational vendor cannot inspect or reverse another vendor's journal
    await expectStatus(api(`/api/vendor/gl/journals/${context.glVendorJournalId}`, {
      token: context.tokens.vendorOperationalTwo,
    }), 404, "cross-tenant vendor cannot read journal");
    await expectStatus(api(`/api/vendor/gl/journals/${context.glVendorJournalId}/reverse`, {
      token: context.tokens.vendorOperationalTwo,
      json: { reason: "Cross tenant reverse attempt", idempotencyKey: "int-cross-rev-1" },
    }), 404, "cross-tenant vendor cannot reverse journal");

    // Soft-close blocks system_posting while allowing reversal
    await expectStatus(api("/api/vendor/gl/periods", {
      token: context.tokens.vendor,
      json: { action: "soft_close", periodId: context.glVendorPeriodId },
    }), 200, "vendor soft-closes accounting period");

    await expectStatus(api("/api/vendor/gl/journals", {
      token: context.tokens.vendor,
      json: {
        action: "post",
        entryDate: "2026-11-16",
        entryType: "system_posting",
        idempotencyKey: "int-vendor-soft-blocked-1",
        narration: "System posting blocked in soft_closed period",
        source: { sourceTable: "manual_journals", sourceId: 2005, postingEvent: "blocked" },
        lines: [
          { accountCode: "1011", debitPaise: 1000 },
          { accountCode: "3010", creditPaise: 1000 },
        ],
      },
    }), 409, "soft_closed rejects system_posting");

    const reversedVendorJe = await expectStatus(api(`/api/vendor/gl/journals/${context.glVendorJournalId}/reverse`, {
      token: context.tokens.vendor,
      json: {
        reversalDate: "2026-11-28",
        reason: "Correction of duplicate float journal",
        idempotencyKey: "int-vendor-rev-1",
      },
    }), 201, "vendor reverses posted journal inside soft_closed period");
    context.glVendorReversalId = reversedVendorJe.payload.reversal.journalEntry.id;
    assert.equal(reversedVendorJe.payload.reversedJournal.status, "reversed");

    await expectStatus(api(`/api/vendor/gl/journals/${context.glVendorJournalId}/reverse`, {
      token: context.tokens.vendor,
      json: {
        reversalDate: "2026-11-28",
        reason: "Attempt duplicate reversal",
        idempotencyKey: "int-vendor-rev-2",
      },
    }), 409, "double reversal rejected");

    // Close and Stage 2C.2A protected Company Owner/Admin reopen + COD rider control checks
    await expectStatus(api("/api/vendor/gl/periods", {
      token: context.tokens.vendor,
      json: { action: "close", periodId: context.glVendorPeriodId },
    }), 200, "vendor closes accounting period");

    await expectStatus(api("/api/vendor/gl/periods", {
      token: context.tokens.vendor,
      json: {
        action: "reopen",
        periodId: context.glVendorPeriodId,
        reason: "Vendor owner must not reopen closed period",
      },
    }), 403, "vendor owner blocked from reopening closed period");

    await expectStatus(api("/api/vendor/gl/periods", {
      token: context.tokens.vendorInventoryStaff,
      json: {
        action: "reopen",
        periodId: context.glVendorPeriodId,
        reason: "Vendor staff must not reopen closed period",
      },
    }), 403, "vendor staff blocked from reopening closed period");

    await expectStatus(api("/api/admin/gl/periods", {
      token: context.tokens.vendor,
      json: {
        action: "reopen",
        entityScope: "vendor",
        vendorId: context.vendorId,
        periodId: context.glVendorPeriodId,
        reason: "Vendor calling admin route rejected",
      },
    }), 403, "vendor rejected on admin period reopen route");

    await expectStatus(api("/api/admin/gl/periods", {
      token: context.tokens.admin,
      json: {
        action: "reopen",
        entityScope: "vendor",
        vendorId: context.vendorId,
        periodId: context.glVendorPeriodId,
        reason: "bad",
      },
    }), 400, "admin closed period reopen requires meaningful reason");

    const reopenedPeriod = await expectStatus(api("/api/admin/gl/periods", {
      token: context.tokens.admin,
      json: {
        action: "reopen",
        entityScope: "vendor",
        vendorId: context.vendorId,
        periodId: context.glVendorPeriodId,
        reason: "Company Admin reopened after statutory reconciliation",
      },
    }), 200, "company admin reopens closed period with explicit reason");
    assert.equal(reopenedPeriod.payload.period.status, "open");
    assert.equal(reopenedPeriod.payload.period.reopenReason, "Company Admin reopened after statutory reconciliation");

    await expectStatus(api("/api/admin/gl/periods", {
      token: context.tokens.admin,
      json: {
        action: "reopen",
        entityScope: "vendor",
        vendorId: context.vendorId,
        periodId: context.glVendorPeriodId,
        reason: "Reopening already open period",
      },
    }), 409, "reopening already-open period conflicts cleanly");

    // Stage 2C.2A: 1120 COD rider custody control enforces party_type='rider' and party_id
    await expectStatus(api("/api/admin/gl/journals", {
      token: context.tokens.admin,
      json: {
        action: "post",
        entityScope: "platform",
        entryDate: "2026-11-15",
        entryType: "system_posting",
        idempotencyKey: "int-cod-missing-rider-1",
        narration: "COD without rider party fails",
        source: { sourceTable: "orders", sourceId: 9901, postingEvent: "cod_custody_check" },
        lines: [
          { accountCode: "1120", debitPaise: 15000 },
          { accountCode: "2200", creditPaise: 15000 },
        ],
      },
    }), 400, "1120 COD rider account rejects missing rider party");

    const codRiderJe = await expectStatus(api("/api/admin/gl/journals", {
      token: context.tokens.admin,
      json: {
        action: "post",
        entityScope: "platform",
        entryDate: "2026-11-15",
        entryType: "system_posting",
        idempotencyKey: "int-cod-valid-rider-1",
        narration: "COD custody test with delivery agent party",
        source: { sourceTable: "orders", sourceId: 9902, postingEvent: "cod_custody_check" },
        lines: [
          { accountCode: "1120", debitPaise: 15000, partyType: "rider", partyId: 1 },
          { accountCode: "2200", creditPaise: 15000, partyType: "platform" },
        ],
      },
    }), 201, "1120 COD rider account accepts valid rider party");
    assert.equal(codRiderJe.payload.lines[0].partyType, "rider");
    assert.equal(codRiderJe.payload.lines[0].partyId, 1);

    // Reverse synthetic Stage 2C.1 test entry so rider 1 starts Stage 2C.2D with zero 1120 custody balance
    await expectStatus(api(`/api/admin/gl/journals/${codRiderJe.payload.journalEntry.id}/reverse`, {
      token: context.tokens.admin,
      json: {
        reversalDate: "2026-11-15",
        idempotencyKey: "int-cod-valid-rider-rev-1",
        reason: "Clear Stage 2C.1 synthetic 1120 smoke entry before live Stage 2C.2D tests",
      },
    }), 201, "reverse synthetic Stage 2C.1 rider custody journal");

    const vendorAudit = await expectStatus(api("/api/vendor/gl/audit", {
      token: context.tokens.vendor,
    }), 200, "vendor reads accounting audit log");
    assert.ok(vendorAudit.payload.events.some((e) => e.action === "period.reopened"));
    assert.ok(vendorAudit.payload.events.some((e) => e.action === "journal.reversed"));
  });

  await scenario("Stage 2C.2F Phase 0: opening_balance_schedule RBAC and partial-receipt supplier payment cap", async () => {
    const todayIst = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const pdfBytes = new TextEncoder().encode("%PDF-1.7\n%URMed Phase 0 Opening Schedule\n%%EOF\n");
    const buildScheduleForm = () => {
      const form = new FormData();
      form.set("purpose", "opening_balance_schedule");
      form.set("file", new File([pdfBytes], "ca-opening-schedule.pdf", { type: "application/pdf" }));
      return form;
    };

    await expectStatus(api("/api/documents", { token: context.tokens.vendor, body: buildScheduleForm() }), 403, "vendor cannot upload opening_balance_schedule");
    await expectStatus(api("/api/documents", { token: context.tokens.customer, body: buildScheduleForm() }), 403, "customer cannot upload opening_balance_schedule");
    await expectStatus(api("/api/documents", { token: context.tokens.delivery, body: buildScheduleForm() }), 403, "delivery cannot upload opening_balance_schedule");

    const adminUpload = await expectStatus(api("/api/documents", {
      token: context.tokens.admin,
      body: buildScheduleForm(),
    }), 201, "admin uploads valid PDF opening_balance_schedule");
    context.stage1cR2Objects = (context.stage1cR2Objects ?? 0) + 1;
    const obDocId = adminUpload.payload.document.id;

    await expectStatus(api(`/api/documents/${obDocId}`, { token: context.tokens.admin }), 200, "admin downloads opening_balance_schedule");
    await expectStatus(api(`/api/documents/${obDocId}`, { token: context.tokens.vendor }), 404, "vendor cannot download opening_balance_schedule");
    await expectStatus(api(`/api/documents/${obDocId}`, { token: context.tokens.customer }), 404, "customer cannot download opening_balance_schedule");

    const partialPo = await expectStatus(api("/api/purchases", {
      token: context.tokens.vendor,
      json: {
        workflow: "draft",
        supplierId: 900009,
        invoiceNumber: "PHASE0-PARTIAL-001",
        invoiceDate: todayIst,
        items: [{
          legacyId: context.legacyId,
          batchNumber: "PHASE0-PART-B1",
          expiryDate: isoDate(720),
          quantity: 4,
          freeQuantity: 0,
          purchasePrice: "10.00",
          salePrice: "14.00",
          mrp: "16.00",
          gstPercent: 5,
        }],
      },
    }), 201, "create draft PO for partial-receipt payment cap test");
    await expectStatus(api(`/api/purchases/${partialPo.payload.purchaseOrderId}`, {
      token: context.tokens.vendor,
      json: { action: "approve" },
    }), 200, "approve draft PO");
    const poDetail = await expectStatus(api(`/api/purchases/${partialPo.payload.purchaseOrderId}`, {
      token: context.tokens.vendor,
    }), 200, "load PO item for partial receive");
    const itemId = poDetail.payload.purchase.items[0].id;

    await expectStatus(api(`/api/purchases/${partialPo.payload.purchaseOrderId}`, {
      token: context.tokens.vendor,
      json: {
        action: "receive",
        receivedOn: todayIst,
        idempotencyKey: "int-phase0-part-rec-1",
        items: [{ purchaseOrderItemId: itemId, quantity: 2, freeQuantity: 0 }],
      },
    }), 200, "receive 2 of 4 paid units");

    const payables1 = await expectStatus(api("/api/vendor/suppliers/900009/payments", {
      token: context.tokens.vendor,
    }), 200, "list partial receipt payables");
    const partRow = payables1.payload.payables.find((r) => r.purchaseOrderId === partialPo.payload.purchaseOrderId);
    assert.equal(partRow.totalPaise, 4_200);
    assert.equal(partRow.receivedPaise, 2_100);
    assert.equal(partRow.outstandingPaise, 2_100);

    await expectStatus(api("/api/vendor/suppliers/900009/payments", {
      token: context.tokens.vendor,
      json: {
        purchaseOrderId: partialPo.payload.purchaseOrderId,
        amountPaise: 2_101,
        paymentMode: "cash",
        paymentDate: todayIst,
        idempotencyKey: "int-phase0-part-over",
      },
    }), 409, "block supplier payment exceeding received receipt");

    await expectStatus(api("/api/vendor/suppliers/900009/payments", {
      token: context.tokens.vendor,
      json: {
        purchaseOrderId: partialPo.payload.purchaseOrderId,
        amountPaise: 2_100,
        paymentMode: "cash",
        paymentDate: todayIst,
        idempotencyKey: "int-phase0-part-pay-1",
      },
    }), 201, "settle first partial receipt");

    await expectStatus(api(`/api/purchases/${partialPo.payload.purchaseOrderId}`, {
      token: context.tokens.vendor,
      json: {
        action: "receive",
        receivedOn: todayIst,
        idempotencyKey: "int-phase0-part-rec-2",
        items: [{ purchaseOrderItemId: itemId, quantity: 2, freeQuantity: 0 }],
      },
    }), 200, "receive remaining 2 paid units");

    await expectStatus(api("/api/vendor/suppliers/900009/payments", {
      token: context.tokens.vendor,
      json: {
        purchaseOrderId: partialPo.payload.purchaseOrderId,
        amountPaise: 2_100,
        paymentMode: "cash",
        paymentDate: todayIst,
        idempotencyKey: "int-phase0-part-pay-2",
      },
    }), 201, "settle final partial receipt");
  });

  await scenario("Medby Group 2 genuine HTTP Promise.all concurrent stock races: reservations, POS, GRN receipts, cancel & verify", async () => {
    const todayIstLocal = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
    const concBranchRes = await expectStatus(
      api("/api/vendor/branches", {
        method: "POST",
        token: context.tokens.vendor,
        json: { action: "upsert_branch", name: "Medby Conc Branch", branchCode: "MC01", pincode: "500084", address: "Madhapur" },
      }),
      201,
      "create isolated concurrency branch",
    );
    const concBranchId = concBranchRes.payload.activeBranchId;

    // 1. Create & approve PO (qty=5, supplier 900009), then race two simultaneous identical GRN receipt posts + two distinct over-receipts
    const concPoRes = await expectStatus(
      api("/api/purchases", {
        token: context.tokens.vendor,
        json: {
          workflow: "draft",
          branchId: concBranchId,
          supplierId: 900009,
          invoiceNumber: "MEDBY-HTTP-CONC-PO1",
          invoiceDate: todayIstLocal,
          items: [{
            legacyId: context.legacyId,
            batchNumber: "G2-HTTP-CONC-B1",
            expiryDate: isoDate(720),
            quantity: 5,
            freeQuantity: 0,
            purchasePrice: "10.00",
            salePrice: "14.00",
            mrp: "16.00",
            gstPercent: 5,
          }],
        },
      }),
      201,
      "create concurrency PO",
    );
    const concPoId = concPoRes.payload.purchaseOrderId;
    await expectStatus(api(`/api/purchases/${concPoId}`, { token: context.tokens.vendor, json: { action: "approve" } }), 200, "approve concurrency PO");
    const concPoDetail = await expectStatus(api(`/api/purchases/${concPoId}`, { token: context.tokens.vendor }), 200, "load concurrency PO detail");
    const concPoItem = concPoDetail.payload.purchase.items[0];
    const concPoItemId = concPoItem.id;
    const concProductId = concPoItem.productId;

    const sameKeyGrnRace = await Promise.all([
      api(`/api/purchases/${concPoId}`, {
        token: context.tokens.vendor,
        json: {
          action: "receive",
          receivedOn: todayIstLocal,
          idempotencyKey: "int-medby-conc-grn-same",
          items: [{ purchaseOrderItemId: concPoItemId, quantity: 3, freeQuantity: 0 }],
        },
      }),
      api(`/api/purchases/${concPoId}`, {
        token: context.tokens.vendor,
        json: {
          action: "receive",
          receivedOn: todayIstLocal,
          idempotencyKey: "int-medby-conc-grn-same",
          items: [{ purchaseOrderItemId: concPoItemId, quantity: 3, freeQuantity: 0 }],
        },
      }),
    ]);
    assert.ok(sameKeyGrnRace.some((r) => r.status === 200), `Expected at least one 200 on duplicate GRN race: ${sameKeyGrnRace.map((r) => `${r.status}:${r.text}`).join(" | ")}`);
    assert.ok(sameKeyGrnRace.every((r) => [200, 409].includes(r.status)), "Duplicate GRN race must not error 5xx");

    const branchInv = async () =>
      expectStatus(api(`/api/inventory?scope=mine&branchId=${concBranchId}`, { token: context.tokens.vendor }), 200, "branch inventory");

    const invAfterSameGrn = await branchInv();
    const concBatch1 = invAfterSameGrn.payload.inventory.find((r) => r.branchId === concBranchId && r.batchNumber === "G2-HTTP-CONC-B1");
    assert.ok(concBatch1, "Concurrency batch must exist in MC01");
    assert.equal(concBatch1.quantity, 3, "Concurrent duplicate GRN must post 3 units once, not 6");

    // Distinct keys each requesting remaining 2 units simultaneously -> only one succeeds (total 5, never 7)
    const distinctGrnRace = await Promise.all([
      api(`/api/purchases/${concPoId}`, {
        token: context.tokens.vendor,
        json: {
          action: "receive",
          receivedOn: todayIstLocal,
          idempotencyKey: "int-medby-conc-grn-d1",
          items: [{ purchaseOrderItemId: concPoItemId, quantity: 2, freeQuantity: 0 }],
        },
      }),
      api(`/api/purchases/${concPoId}`, {
        token: context.tokens.vendor,
        json: {
          action: "receive",
          receivedOn: todayIstLocal,
          idempotencyKey: "int-medby-conc-grn-d2",
          items: [{ purchaseOrderItemId: concPoItemId, quantity: 2, freeQuantity: 0 }],
        },
      }),
    ]);
    assert.equal(distinctGrnRace.filter((r) => r.status === 200).length, 1, "Only one concurrent remaining receipt succeeds");
    assert.equal(distinctGrnRace.filter((r) => r.status >= 400 && r.status < 500).length, 1, "Over-receiving concurrent receipt rejects 4xx");
    const concBatchAfterFull = inventoryRow((await branchInv()).payload, concBatch1.id);
    assert.equal(concBatchAfterFull.quantity, 5);

    // 2. Sell 4 sequentially, then race 2 simultaneous POS sales on the last 1 available unit
    await expectStatus(
      api("/api/vendor/pos/sales", {
        token: context.tokens.vendor,
        json: {
          branchId: concBranchId,
          idempotencyKey: "int-medby-pos-prep-4",
          customerName: "Conc Walk-in Prep",
          paymentMode: "cash",
          placeOfSupplyStateCode: "36",
          items: [{ productId: concProductId, quantity: 4 }],
        },
      }),
      201,
      "sell 4 units leaving 1 unit",
    );
    const posLastUnitRace = await Promise.all([
      api("/api/vendor/pos/sales", {
        token: context.tokens.vendor,
        json: {
          branchId: concBranchId,
          idempotencyKey: "int-medby-pos-last-1",
          customerName: "POS Racer A",
          paymentMode: "cash",
          placeOfSupplyStateCode: "36",
          items: [{ productId: concProductId, quantity: 1 }],
        },
      }),
      api("/api/vendor/pos/sales", {
        token: context.tokens.vendor,
        json: {
          branchId: concBranchId,
          idempotencyKey: "int-medby-pos-last-2",
          customerName: "POS Racer B",
          paymentMode: "cash",
          placeOfSupplyStateCode: "36",
          items: [{ productId: concProductId, quantity: 1 }],
        },
      }),
    ]);
    assert.deepEqual(
      posLastUnitRace.map((r) => r.status).sort(),
      [201, 409],
      `Concurrent POS sales on last unit must yield [201, 409]: ${posLastUnitRace.map((r) => `${r.status}:${r.text}`).join(" | ")}`,
    );
    const concBatchZero = inventoryRow((await branchInv()).payload, concBatch1.id);
    assert.equal(concBatchZero.quantity, 0);
    assert.equal(concBatchZero.reservedQuantity, 0);

    // 3. Receive 1 fresh unit on batch G2-HTTP-CONC-B2 and race 2 simultaneous online orders for last unit
    const po2Res = await expectStatus(
      api("/api/purchases", {
        token: context.tokens.vendor,
        json: {
          workflow: "draft",
          branchId: concBranchId,
          supplierId: 900009,
          invoiceNumber: "MEDBY-HTTP-CONC-PO2",
          invoiceDate: todayIstLocal,
          items: [{
            legacyId: context.legacyId,
            batchNumber: "G2-HTTP-CONC-B2",
            expiryDate: isoDate(730),
            quantity: 1,
            freeQuantity: 0,
            purchasePrice: "10.00",
            salePrice: "14.00",
            mrp: "16.00",
            gstPercent: 5,
          }],
        },
      }),
      201,
      "create 1-unit online race PO",
    );
    await expectStatus(api(`/api/purchases/${po2Res.payload.purchaseOrderId}`, { token: context.tokens.vendor, json: { action: "approve" } }), 200, "approve 1-unit PO");
    const po2Detail = await expectStatus(api(`/api/purchases/${po2Res.payload.purchaseOrderId}`, { token: context.tokens.vendor }), 200, "load 1-unit PO");
    await expectStatus(
      api(`/api/purchases/${po2Res.payload.purchaseOrderId}`, {
        token: context.tokens.vendor,
        json: {
          action: "receive",
          receivedOn: todayIstLocal,
          idempotencyKey: "int-medby-conc-po2-rec",
          items: [{ purchaseOrderItemId: po2Detail.payload.purchase.items[0].id, quantity: 1, freeQuantity: 0 }],
        },
      }),
      200,
      "receive 1 unit for online order race",
    );
    const concBatch2 = (await branchInv()).payload.inventory.find((r) => r.branchId === concBranchId && r.batchNumber === "G2-HTTP-CONC-B2");
    assert.ok(concBatch2 && concBatch2.quantity === 1);

    const onlineOrderRace = await Promise.all([
      api("/api/orders", {
        token: context.tokens.customer,
        json: {
          branchId: concBranchId,
          items: [{ inventoryId: concBatch2.id, quantity: 1 }],
          paymentMethod: "online",
          deliveryMethod: "pickup",
          placeOfSupplyStateCode: "36",
          customerAddressId: context.customerAddressId,
        },
      }),
      api("/api/orders", {
        token: context.tokens.customer,
        json: {
          branchId: concBranchId,
          items: [{ inventoryId: concBatch2.id, quantity: 1 }],
          paymentMethod: "online",
          deliveryMethod: "pickup",
          placeOfSupplyStateCode: "36",
          customerAddressId: context.customerAddressId,
        },
      }),
    ]);
    assert.deepEqual(
      onlineOrderRace.map((r) => r.status).sort(),
      [201, 409],
      `Concurrent online orders on last unit must yield [201, 409]: ${onlineOrderRace.map((r) => `${r.status}:${r.text}`).join(" | ")}`,
    );
    const winningOnlineOrder = onlineOrderRace.find((r) => r.status === 201).payload.order;
    const concBatch2Reserved = inventoryRow((await branchInv()).payload, concBatch2.id);
    assert.equal(concBatch2Reserved.quantity, 1);
    assert.equal(concBatch2Reserved.reservedQuantity, 1);

    // 4a. Race two simultaneous cancellation requests on winningOnlineOrder -> releases 1 reserved unit once
    const cancelRace = await Promise.all([
      api(`/api/orders/${winningOnlineOrder.id}/tracking`, {
        token: context.tokens.customer,
        json: { status: "cancelled", note: "HTTP concurrent cancel 1" },
      }),
      api(`/api/orders/${winningOnlineOrder.id}/tracking`, {
        token: context.tokens.customer,
        json: { status: "cancelled", note: "HTTP concurrent cancel 2" },
      }),
    ]);
    assert.ok(cancelRace.every((r) => r.status === 200 || r.status === 409));
    assert.ok(cancelRace.some((r) => r.status === 200));
    const concBatch2Released = inventoryRow((await branchInv()).payload, concBatch2.id);
    assert.equal(concBatch2Released.quantity, 1);
    assert.equal(concBatch2Released.reservedQuantity, 0);

    // 4b. Re-reserve the 1 unit, create Razorpay order, and race two simultaneous verify captures
    const reReserveOrder = await expectStatus(
      api("/api/orders", {
        token: context.tokens.customer,
        json: {
          branchId: concBranchId,
          items: [{ inventoryId: concBatch2.id, quantity: 1 }],
          paymentMethod: "online",
          deliveryMethod: "pickup",
          placeOfSupplyStateCode: "36",
          customerAddressId: context.customerAddressId,
        },
      }),
      201,
      "re-reserve released unit for concurrent fulfilment verify race",
    );
    const capOrder = reReserveOrder.payload.order;
    const capRzpOrder = await expectStatus(
      api("/api/payments/razorpay/order", { token: context.tokens.customer, json: { orderId: capOrder.id } }),
      200,
      "create Razorpay order for concurrent verify race",
    );
    const capPayId = `pay_p009_success_${capOrder.id}_${capOrder.totalPaise}`;
    const capVerifyBody = {
      razorpay_order_id: capRzpOrder.payload.id,
      razorpay_payment_id: capPayId,
      razorpay_signature: signed(razorpaySecret, `${capRzpOrder.payload.id}|${capPayId}`),
    };
    const verifyRace = await Promise.all([
      api("/api/payments/razorpay/verify", { token: context.tokens.customer, json: capVerifyBody }),
      api("/api/payments/razorpay/verify", { token: context.tokens.customer, json: capVerifyBody }),
    ]);
    assert.deepEqual(verifyRace.map((r) => r.status), [200, 200], "Concurrent payment verification calls remain idempotent");
    const concBatch2Committed = inventoryRow((await branchInv()).payload, concBatch2.id);
    assert.equal(concBatch2Committed.quantity, 0);
    assert.equal(concBatch2Committed.reservedQuantity, 0);

    // Final ledger verification on concBranchId: all snapshots preserve Available = Physical - Reserved >= 0
    const concLedgerRes = await expectStatus(
      api(`/api/inventory/ledger?branchId=${concBranchId}&limit=50`, { token: context.tokens.vendor }),
      200,
      "load concurrency branch ledger",
    );
    assert.ok(concLedgerRes.payload.ledger.length >= 7);
    for (const entry of concLedgerRes.payload.ledger) {
      assert.equal(entry.availableBefore, entry.physicalBefore - entry.reservedBefore);
      assert.equal(entry.availableAfter, entry.physicalAfter - entry.reservedAfter);
      assert.ok(entry.availableAfter >= 0);
    }
  });

  await scenario("Medby Group 3 Vendor Portal: multi-page PO upload, OCR review, lifecycle transitions, pre-receipt batch edit, history & filters", async () => {
    const todayIstLocal = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
    const g3BranchRes = await expectStatus(
      api("/api/vendor/branches", {
        method: "POST",
        token: context.tokens.vendor,
        json: { action: "upsert_branch", name: "Jubilee G3 Branch", branchCode: "JG03", pincode: "500033", address: "Road 45" },
      }),
      201,
      "create Group 3 vendor branch",
    );
    const g3BranchId = g3BranchRes.payload.activeBranchId;

    const uploadPage = async (name) => {
      const form = new FormData();
      form.set("file", new Blob([png], { type: "image/png" }), name);
      form.set("purpose", "purchase_order_document");
      const res = await expectStatus(api("/api/documents", { method: "POST", token: context.tokens.vendor, body: form }), 201, `upload ${name}`);
      context.medbyR2Objects = (context.medbyR2Objects ?? 0) + 1;
      return res.payload.document.id;
    };
    const docId1 = await uploadPage("g3-po-page1.png");
    const docId2 = await uploadPage("g3-po-page2.png");
    assert.equal((await api(`/api/documents/${docId1}`, { token: context.tokens.vendorOperationalTwo })).response.status, 404);
    assert.equal((await api(`/api/documents/${docId2}`, { token: context.tokens.vendor })).response.status, 200);

    const ocrRes = await expectStatus(
      api("/api/purchases/ocr", {
        method: "POST",
        token: context.tokens.vendor,
        json: {
          documentIds: [docId1, docId2],
          documentType: "purchase_order",
          extractedText: `Purchase Order # PO-G3-REF\nPO Date: ${todayIstLocal}\nInvoice No: G3-HTTP-INV-1\nInvoice Date: ${todayIstLocal}\nBranch: Jubilee G3 Branch\nUnknown MedX Batch X1 Exp 12/2029 2 strips x 10 Rate 20.00 MRP 30.00 GST 12%`,
        },
      }),
      200,
      "multi-page PO OCR extraction",
    );
    assert.equal(ocrRes.payload.documents.length, 2);
    assert.equal(ocrRes.payload.ocr.documentType, "purchase_order");
    assert.equal(ocrRes.payload.ocr.purchaseOrderNumber, "PO-G3-REF");
    assert.equal(ocrRes.payload.ocr.pageCount, 2);
    assert.equal(ocrRes.payload.ocr.matchedBranch?.id, g3BranchId);
    assert.equal(ocrRes.payload.ocr.requiresReview, true);

    // Create draft in review_required stage with multi-page documents and OCR corrections audit
    const g3Po = await expectStatus(
      api("/api/purchases", {
        token: context.tokens.vendor,
        json: {
          workflow: "draft",
          documentType: "purchase_order",
          intakeStage: "review_required",
          poReferenceNumber: "PO-G3-REF",
          poDate: todayIstLocal,
          branchId: g3BranchId,
          supplierId: 900009,
          invoiceNumber: "G3-HTTP-INV-1",
          invoiceDate: todayIstLocal,
          sourceDocumentId: docId1,
          additionalDocumentIds: [docId2],
          ocrCorrections: { correctedHeaderFields: ["supplierId"], confirmedMatches: 1, reviewedLineCount: 1, verifiedAt: new Date().toISOString() },
          ocrProcessedAt: ocrRes.payload.ocrProcessedAt,
          items: [{
            legacyId: context.legacyId,
            batchNumber: "TEMP-G3-BATCH",
            expiryDate: isoDate(500),
            quantity: 6,
            orderedPackCount: 1,
            unitsPerPack: 6,
            packLabel: "strip",
            freeQuantity: 0,
            purchasePrice: "15.00",
            salePrice: "22.00",
            mrp: "25.00",
            gstPercent: 5,
          }],
        },
      }),
      201,
      "create Group 3 multi-doc PO draft",
    );
    const g3PoId = g3Po.payload.purchaseOrderId;

    // Lifecycle: submit -> approve -> partial receipt with batch/expiry update -> remaining receipt
    const subRes = await expectStatus(
      api(`/api/purchases/${g3PoId}`, { token: context.tokens.vendor, json: { action: "submit" } }),
      200,
      "submit Group 3 PO",
    );
    assert.equal(subRes.payload.purchase.workflowStage, "submitted");
    assert.ok(subRes.payload.purchase.submittedAt);

    const appRes = await expectStatus(
      api(`/api/purchases/${g3PoId}`, { token: context.tokens.vendor, json: { action: "approve" } }),
      200,
      "approve Group 3 PO",
    );
    assert.equal(appRes.payload.purchase.workflowStage, "approved");
    const poItemId = appRes.payload.purchase.items[0].id;
    assert.equal(appRes.payload.purchase.documents.length, 2);

    const updatedExpiry = isoDate(740);
    const rec1 = await expectStatus(
      api(`/api/purchases/${g3PoId}`, {
        token: context.tokens.vendor,
        json: {
          action: "receive",
          receivedOn: todayIstLocal,
          idempotencyKey: "int-g3-rec-1",
          items: [{ purchaseOrderItemId: poItemId, quantity: 4, freeQuantity: 0, batchNumber: "FINAL-G3-B1", expiryDate: updatedExpiry }],
        },
      }),
      200,
      "partial receipt #1 with pre-receipt batch update",
    );
    assert.equal(rec1.payload.purchase.workflowStage, "partially_received");
    assert.equal(rec1.payload.purchase.items[0].batchNumber, "FINAL-G3-B1");
    assert.equal(rec1.payload.purchase.stockMovements.length, 1);

    // Changing batch after partial receipt must fail cleanly (409)
    await expectStatus(
      api(`/api/purchases/${g3PoId}`, {
        token: context.tokens.vendor,
        json: {
          action: "receive",
          receivedOn: todayIstLocal,
          idempotencyKey: "int-g3-rec-bad-batch",
          items: [{ purchaseOrderItemId: poItemId, quantity: 2, freeQuantity: 0, batchNumber: "ILLEGAL-CHANGE" }],
        },
      }),
      409,
      "reject batch change after partial stock received",
    );

    const rec2 = await expectStatus(
      api(`/api/purchases/${g3PoId}`, {
        token: context.tokens.vendor,
        json: {
          action: "receive",
          receivedOn: todayIstLocal,
          idempotencyKey: "int-g3-rec-2",
          items: [{ purchaseOrderItemId: poItemId, quantity: 2, freeQuantity: 0 }],
        },
      }),
      200,
      "complete remaining receipt #2",
    );
    assert.equal(rec2.payload.purchase.workflowStage, "received");
    assert.equal(rec2.payload.purchase.receipts.length, 2);
    assert.equal(rec2.payload.purchase.stockMovements.length, 2);

    // Purchase history search & filters + inventory/ledger filters
    const filteredPurchases = await expectStatus(
      api(`/api/purchases?branchId=${g3BranchId}&status=received&documentType=purchase_order&q=${encodeURIComponent("G3-HTTP-INV-1")}`, {
        token: context.tokens.vendor,
      }),
      200,
      "filtered purchase history lookup",
    );
    assert.equal(filteredPurchases.payload.purchases.length, 1);
    assert.equal(filteredPurchases.payload.purchases[0].workflowStage, "received");

    const branchStock = await expectStatus(
      api(`/api/inventory?scope=mine&branchId=${g3BranchId}&expiryFilter=valid&batchNumber=FINAL-G3-B1`, {
        token: context.tokens.vendor,
      }),
      200,
      "filtered Group 3 branch inventory lookup",
    );
    assert.equal(branchStock.payload.inventory.length, 1);
    assert.equal(branchStock.payload.inventory[0].quantity, 6);

    const g3Ledger = await expectStatus(
      api(`/api/inventory/ledger?branchId=${g3BranchId}&q=FINAL-G3-B1`, { token: context.tokens.vendor }),
      200,
      "search stock ledger by batch query",
    );
    assert.equal(g3Ledger.payload.ledger.length, 2);

    // Rejection lifecycle test: draft -> reject -> block subsequent approve (409)
    const rejPo = await expectStatus(
      api("/api/purchases", {
        token: context.tokens.vendor,
        json: {
          workflow: "draft",
          branchId: g3BranchId,
          supplierId: 900009,
          invoiceNumber: "G3-HTTP-REJECT-1",
          invoiceDate: todayIstLocal,
          items: [{ legacyId: context.legacyId, batchNumber: "REJ-G3-1", expiryDate: isoDate(400), quantity: 2, freeQuantity: 0, purchasePrice: "10.00", salePrice: "15.00", mrp: "18.00", gstPercent: 5 }],
        },
      }),
      201,
      "create PO to reject",
    );
    const rejRes = await expectStatus(
      api(`/api/purchases/${rejPo.payload.purchaseOrderId}`, {
        token: context.tokens.vendor,
        json: { action: "reject", reason: "Discrepancy in GSTIN and rate quote" },
      }),
      200,
      "reject PO draft",
    );
    assert.equal(rejRes.payload.purchase.workflowStage, "rejected");
    await expectStatus(
      api(`/api/purchases/${rejPo.payload.purchaseOrderId}`, { token: context.tokens.vendor, json: { action: "approve" } }),
      409,
      "rejected PO cannot be approved",
    );
  });

  await scenario("Stage 2C.2B: HTTP procurement -> GL cutover integration with intrastate/interstate GST, returns, payments & payable reconciliation", async () => {
    const glSetup = await setupStage2c2b(context.vendorId);
    context.stage2c2bLedgerBefore = glSetup.ledgerEntriesBefore;

    // 1. Draft PO & Approval emit 0 GL journals
    const intraPo = await expectStatus(api("/api/purchases", {
      token: context.tokens.vendor,
      json: {
        workflow: "draft",
        supplierId: 900101,
        invoiceNumber: "GL2B-INTRA-001",
        invoiceDate: glSetup.istToday,
        items: [{
          legacyId: context.legacyId,
          batchNumber: "GL2B-INTRA-B1",
          expiryDate: "2029-12-31",
          quantity: 10,
          freeQuantity: 2,
          purchasePrice: "100.00",
          salePrice: "140.00",
          mrp: "150.00",
          gstPercent: 12,
        }],
      },
    }), 201, "create intrastate draft PO in GL cutover mode");
    await expectStatus(api(`/api/purchases/${intraPo.payload.purchaseOrderId}`, {
      token: context.tokens.vendor,
      json: { action: "approve" },
    }), 200, "approve intrastate draft PO");

    const intraPoDetail = await expectStatus(api(`/api/purchases/${intraPo.payload.purchaseOrderId}`, {
      token: context.tokens.vendor,
    }), 200, "load approved intrastate PO");
    const intraItemId = intraPoDetail.payload.purchase.items[0].id;

    // 2. GRN receive with idempotency key + replay
    await expectStatus(api(`/api/purchases/${intraPo.payload.purchaseOrderId}`, {
      token: context.tokens.vendor,
      json: {
        action: "receive",
        receivedOn: glSetup.istToday,
        idempotencyKey: "int-grn-intra-1",
        items: [{ purchaseOrderItemId: intraItemId, quantity: 10, freeQuantity: 2 }],
      },
    }), 200, "receive intrastate GRN to GL");
    await expectStatus(api(`/api/purchases/${intraPo.payload.purchaseOrderId}`, {
      token: context.tokens.vendor,
      json: {
        action: "receive",
        receivedOn: glSetup.istToday,
        idempotencyKey: "int-grn-intra-1",
        items: [{ purchaseOrderItemId: intraItemId, quantity: 10, freeQuantity: 2 }],
      },
    }), 200, "idempotent replay of intrastate GRN");

    // 3. Supplier without GSTIN rejected on taxable immediate_receipt without fabricating GST
    await expectStatus(api("/api/purchases", {
      token: context.tokens.vendor,
      json: {
        workflow: "immediate_receipt",
        supplierId: 900009,
        invoiceNumber: "GL2B-NOGST-001",
        invoiceDate: glSetup.istToday,
        items: [{
          legacyId: context.legacyId,
          batchNumber: "GL2B-NOGST-B1",
          expiryDate: "2029-12-31",
          quantity: 2,
          freeQuantity: 0,
          purchasePrice: "100.00",
          salePrice: "140.00",
          mrp: "150.00",
          gstPercent: 12,
        }],
      },
    }), 409, "missing supplier GSTIN rejected without GST fabrication in GL mode");

    // 4. Interstate immediate_receipt PO -> IGST 1523 (₹40000 taxable + ₹2000 IGST = ₹42000)
    await expectStatus(api("/api/purchases", {
      token: context.tokens.vendor,
      json: {
        workflow: "immediate_receipt",
        supplierId: 900102,
        invoiceNumber: "GL2B-INTER-001",
        invoiceDate: glSetup.istToday,
        items: [{
          legacyId: context.legacyId,
          batchNumber: "GL2B-INTER-B1",
          expiryDate: "2029-12-31",
          quantity: 4,
          freeQuantity: 0,
          purchasePrice: "100.00",
          salePrice: "140.00",
          mrp: "150.00",
          gstPercent: 5,
        }],
      },
    }), 201, "interstate GRN posts IGST 1523 to GL");

    // 5. Partial Supplier Return on intrastate item (2 paid + 1 free = 20000p taxable + 2400p GST = 22400p)
    await expectStatus(api("/api/vendor/operations", {
      token: context.tokens.vendor,
      json: {
        action: "supplier_return",
        purchaseOrderItemId: intraItemId,
        quantity: 2,
        freeQuantity: 1,
        reason: "Stage 2C.2B HTTP supplier return",
        idempotencyKey: "int-sret-intra-1",
      },
    }), 201, "supplier return posts debit note to GL");

    // 6. Supplier Payment on intrastate PO (net payable = 112000 - 22400 = 89600p)
    await expectStatus(api("/api/vendor/suppliers/900101/payments", {
      token: context.tokens.vendor,
      json: {
        purchaseOrderId: intraPo.payload.purchaseOrderId,
        amountPaise: 90000,
        paymentMode: "upi",
        paymentDate: glSetup.istToday,
        referenceNumber: "UPI-OVER",
        idempotencyKey: "int-spay-over-1",
      },
    }), 409, "supplier overpayment blocked in GL mode");
    await expectStatus(api("/api/vendor/suppliers/900101/payments", {
      token: context.tokens.vendor,
      json: {
        purchaseOrderId: intraPo.payload.purchaseOrderId,
        amountPaise: 50000,
        paymentMode: "upi",
        paymentDate: glSetup.istToday,
        referenceNumber: "UPI-GL-500",
        idempotencyKey: "int-spay-intra-1",
      },
    }), 201, "supplier partial payment posts 2011 vs 1013 to GL");

    // 7. /api/vendor/suppliers/[id] reflects net GL payable 89600 - 50000 = 39600p
    const supplierSummary = await expectStatus(api("/api/vendor/suppliers/900101", {
      token: context.tokens.vendor,
    }), 200, "load vendor supplier detail including GL 2011 balance");
    assert.equal(supplierSummary.payload.summary.payablePaise, 39600);
    assert.ok(supplierSummary.payload.ledger.some((row) => row.accountCode === "2011"));
  });

  await scenario("Stage 2C.2C: HTTP POS sale, partial return, counter refund payout, adjustment & opening-stock gate in GL mode", async () => {
    const glToday = new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);

    // 1. Direct POST /api/inventory with quantity > 0 is blocked (409) in GL mode to prevent unledgered 1310 drift
    await expectStatus(api("/api/inventory", {
      token: context.tokens.vendor,
      json: {
        legacyId: context.legacyId,
        batchNumber: "GL2C-BLOCKED-OPEN",
        expiryDate: "2029-12-31",
        purchasePrice: "100.00",
        salePrice: "140.00",
        quantity: 2,
        gstPercent: 12,
      },
    }), 409, "direct opening stock with quantity > 0 rejected in GL mode");

    // Counter POS cash sale on Stage 2C.2B product (2 units)
    const invBeforePos = await inventoryMine();
    const gl2bRow = invBeforePos.payload.inventory.find((r) => r.batchNumber === "GL2B-INTRA-B1");
    assert.ok(gl2bRow, "GL2B-INTRA-B1 batch must exist for Stage 2C.2C POS test");
    const catalogRes = await expectStatus(api(`/api/vendor/pos/catalog?q=${encodeURIComponent(gl2bRow.productName)}&pageSize=20`, {
      token: context.tokens.vendor,
    }), 200, "load POS product for Stage 2C.2C");
    const posProduct = catalogRes.payload.products.find((entry) => entry.productName === gl2bRow.productName);
    assert.ok(posProduct, "Stage 2C.2C POS product must exist in catalog");
    const posRes = await expectStatus(api("/api/vendor/pos/sales", {
      token: context.tokens.vendor,
      json: {
        idempotencyKey: "int-2c2c-pos-1",
        customerName: "Stage 2C.2C Walk-in",
        customerPhone: "",
        buyerGstin: "",
        paymentMode: "cash",
        placeOfSupplyStateCode: "36",
        items: [{ productId: posProduct.productId, quantity: 2 }],
      },
    }), 201, "complete counter POS sale in GL mode");
    const posSaleId = posRes.payload.receipt.id;
    const soldLine = posRes.payload.receipt.lines[0];
    const soldInventory = invBeforePos.payload.inventory.find((r) => r.batchNumber === soldLine.batchNumber);
    assert.ok(posSaleId > 0);
    assert.ok(soldInventory && soldInventory.id > 0);
    const soldInventoryId = soldInventory.id;

    // Partial POS sales return (1 unit sealed) -> 4220 + 2310/2320 Dr / 2120 Cr + 1310 Dr / 5011 Cr
    const retRes = await expectStatus(api("/api/vendor/operations", {
      token: context.tokens.vendor,
      json: {
        action: "return",
        sourceType: "offline",
        sourceId: posSaleId,
        inventoryId: soldInventoryId,
        quantity: 1,
        condition: "sealed",
        reason: "Stage 2C.2C partial return test",
        idempotencyKey: "int-2c2c-ret-1",
      },
    }), 201, "record partial POS sales return to GL");

    // Counter refund payout -> settles 2120 Dr / 1011 Cr
    await expectStatus(api("/api/vendor/operations", {
      token: context.tokens.vendor,
      json: {
        action: "refund_payout",
        salesReturnId: retRes.payload.returnId,
        amountPaise: retRes.payload.refundPaise,
        paymentMode: "cash",
        payoutDate: glToday,
        notes: "Counter cash refund settlement",
        idempotencyKey: "int-2c2c-rpout-1",
      },
    }), 201, "settle counter refund payout in GL mode");

    // Over-payout beyond refundPaise must be rejected (409)
    await expectStatus(api("/api/vendor/operations", {
      token: context.tokens.vendor,
      json: {
        action: "refund_payout",
        salesReturnId: retRes.payload.returnId,
        amountPaise: 1,
        paymentMode: "cash",
        payoutDate: glToday,
        notes: "Duplicate excess payout",
        idempotencyKey: "int-2c2c-rpout-over",
      },
    }), 409, "reject refund payout beyond remaining 2120 balance");

    // Manual inventory shrinkage adjustment on that batch (-1 unit)
    const invNow = await inventoryMine();
    const targetBatch = inventoryRow(invNow.payload, soldInventoryId);
    await expectStatus(api("/api/vendor/inventory-reconciliation", {
      token: context.tokens.vendor,
      json: {
        action: "adjust",
        inventoryId: soldInventoryId,
        expectedQuantity: targetBatch.quantity,
        quantityDelta: -1,
        reasonCode: "damage",
        notes: "Stage 2C.2C damaged strip",
        idempotencyKey: "int-2c2c-adj-1",
      },
    }), 201, "manual shrinkage adjustment posts 5110/1310 to GL");

    // 5. Credit POS sale + Customer Receivable collection via POST /api/vendor/pos/receivables
    const liveCustRes = await expectStatus(api("/api/vendor/pos/customers?q=customer%40urmed.test", {
      token: context.tokens.vendor,
    }), 200, "lookup customer for Stage 2C.2C GL credit POS");
    const glCust = liveCustRes.payload.customer;
    assert.ok(glCust && glCust.id > 0);
    const creditPosRes = await expectStatus(api("/api/vendor/pos/sales", {
      token: context.tokens.vendor,
      json: {
        idempotencyKey: "int-2c2c-credit-pos-1",
        paymentMode: "credit",
        customerProfileId: glCust.id,
        placeOfSupplyStateCode: "36",
        items: [{ productId: posProduct.productId, quantity: 1 }],
      },
    }), 201, "credit counter POS sale posts 1210/4120/23xx/5011/1310 to GL");
    const creditSaleId = creditPosRes.payload.receipt.id;
    const creditTotal = creditPosRes.payload.receipt.totalPaise;
    await expectStatus(api("/api/vendor/pos/receivables", {
      token: context.tokens.vendor,
      json: {
        offlineSaleId: creditSaleId,
        amountPaise: creditTotal,
        paymentMode: "upi",
        referenceNumber: "UTR-2C2C-AR-1",
        collectionDate: glToday,
        idempotencyKey: "int-2c2c-ar-col-1",
      },
    }), 201, "collect customer credit receivable through /api/vendor/pos/receivables in GL mode");

    // 6. Online prepaid order: verify capture (1110/2110) -> deliver (2110/4110/GST/COGS) -> linked return + refund (2120/1110)
    const glOnline1 = await createOnlineOrder(2, soldInventoryId);
    const glOrd1Id = glOnline1.payload.order.id;
    const glOrd1Total = glOnline1.payload.order.totalPaise;
    const glRzp1 = await expectStatus(api("/api/payments/razorpay/order", {
      token: context.tokens.customer,
      json: { orderId: glOrd1Id },
    }), 200, "create Razorpay order for Stage 2C.2C online delivery");
    const glPay1Id = `pay_p009_success_${glOrd1Id}_${glOrd1Total}`;
    await expectStatus(api("/api/payments/razorpay/verify", {
      token: context.tokens.customer,
      json: {
        razorpay_order_id: glRzp1.payload.id,
        razorpay_payment_id: glPay1Id,
        razorpay_signature: signed(razorpaySecret, `${glRzp1.payload.id}|${glPay1Id}`),
      },
    }), 200, "capture online order payment via /api/payments/razorpay/verify in GL mode");

    for (const st of ["confirmed", "packed", "ready_for_pickup", "delivered"]) {
      await expectStatus(api(`/api/orders/${glOrd1Id}/tracking`, {
        token: context.tokens.vendor,
        json: { status: st, note: `Stage 2C.2C prepaid order ${st}` },
      }), 200, `advance Stage 2C.2C prepaid order to ${st}`);
    }

    // Standalone goodwill refund without salesReturnId MUST fail closed (409) in GL mode
    await expectStatus(api("/api/payments/razorpay/refund", {
      token: context.tokens.vendor,
      json: { orderId: glOrd1Id, amountPaise: 500, reason: "Standalone goodwill blocked OD-06" },
    }), 409, "standalone post-delivery goodwill refund blocked in GL mode");

    // Linked online item return + Razorpay refund + signed webhook settlement
    const glOrd1Detail = await expectStatus(api(`/api/customer/orders/${glOrd1Id}`, {
      token: context.tokens.customer,
    }), 200, "load delivered GL online order item");
    const glOrd1InvId = glOrd1Detail.payload.order.items[0]?.inventoryId ?? soldInventoryId;
    const glOnlineRet = await expectStatus(api("/api/vendor/operations", {
      token: context.tokens.vendor,
      json: {
        action: "return",
        sourceType: "online",
        sourceId: glOrd1Id,
        inventoryId: glOrd1InvId,
        quantity: 1,
        condition: "sealed",
        reason: "Stage 2C.2C online linked return",
        idempotencyKey: "int-2c2c-online-ret-1",
      },
    }), 201, "record online sales return in GL mode");
    const glLinkedRf = await expectStatus(api("/api/payments/razorpay/refund", {
      token: context.tokens.vendor,
      json: {
        orderId: glOrd1Id,
        amountPaise: glOnlineRet.payload.refundPaise,
        salesReturnId: glOnlineRet.payload.returnId,
        idempotencyKey: "int-2c2c-linked-rf-1",
        reason: "Linked refund for online return",
      },
    }), 202, "initiate linked Razorpay refund in GL mode");
    const glLinkedWebhook = JSON.stringify({
      event: "refund.processed",
      payload: {
        payment: { entity: { id: glPay1Id, order_id: glRzp1.payload.id, amount: glOrd1Total, currency: "INR", status: "captured" } },
        refund: { entity: { id: glLinkedRf.payload.refund.providerRefundId, payment_id: glPay1Id, amount: glOnlineRet.payload.refundPaise, currency: "INR", status: "processed" } },
      },
    });
    await expectStatus(api("/api/webhooks/razorpay", {
      body: glLinkedWebhook,
      headers: { "content-type": "application/json", "x-razorpay-signature": signed(webhookSecret, glLinkedWebhook) },
    }), 200, "settle linked GL Razorpay refund via webhook (2120 -> 1110)");

    // 7. Pre-delivery online cancellation & provider refund (2110 -> 1110)
    const glOnline2 = await createOnlineOrder(1, soldInventoryId);
    const glOrd2Id = glOnline2.payload.order.id;
    const glOrd2Total = glOnline2.payload.order.totalPaise;
    const glRzp2 = await expectStatus(api("/api/payments/razorpay/order", {
      token: context.tokens.customer,
      json: { orderId: glOrd2Id },
    }), 200, "create Razorpay order for Stage 2C.2C pre-delivery cancel");
    const glPay2Id = `pay_p009_success_${glOrd2Id}_${glOrd2Total}`;
    await expectStatus(api("/api/payments/razorpay/verify", {
      token: context.tokens.customer,
      json: {
        razorpay_order_id: glRzp2.payload.id,
        razorpay_payment_id: glPay2Id,
        razorpay_signature: signed(razorpaySecret, `${glRzp2.payload.id}|${glPay2Id}`),
      },
    }), 200, "capture Stage 2C.2C cancel test order payment");
    const glCancelRf = await expectStatus(api("/api/payments/razorpay/refund", {
      token: context.tokens.customer,
      json: {
        orderId: glOrd2Id,
        reason: "Customer cancelled prepaid order before acceptance",
      },
    }), 202, "initiate pre-delivery cancellation refund in GL mode");
    const glCancelWebhook = JSON.stringify({
      event: "refund.processed",
      payload: {
        payment: { entity: { id: glPay2Id, order_id: glRzp2.payload.id, amount: glOrd2Total, currency: "INR", status: "captured" } },
        refund: { entity: { id: glCancelRf.payload.refund.providerRefundId, payment_id: glPay2Id, amount: glOrd2Total, currency: "INR", status: "processed" } },
      },
    });
    await expectStatus(api("/api/webhooks/razorpay", {
      body: glCancelWebhook,
      headers: { "content-type": "application/json", "x-razorpay-signature": signed(webhookSecret, glCancelWebhook) },
    }), 200, "settle pre-delivery cancellation refund via webhook (2110 -> 1110)");

    // 8. GL-mode COD pickup delivery routes directly to vendor 1011 (`COD-OD-01`) and enforces exact full cash collection (`COD-OD-02`)
    const glCod = await expectStatus(api("/api/orders", {
      token: context.tokens.customer,
      json: {
        items: [{ inventoryId: soldInventoryId, quantity: 1 }],
        paymentMethod: "cod",
        deliveryMethod: "pickup",
        placeOfSupplyStateCode: "36",
        customerAddressId: context.customerAddressId,
      },
    }), 201, "create Stage 2C.2C COD pickup order");
    context.glCodOrderId = glCod.payload.order.id;
    const glCodTotal = glCod.payload.order.totalPaise;
    for (const st of ["confirmed", "packed", "ready_for_pickup"]) {
      await expectStatus(api(`/api/orders/${context.glCodOrderId}/tracking`, {
        token: context.tokens.vendor,
        json: { status: st, note: `Stage 2C.2C COD ${st}` },
      }), 200, `advance COD order to ${st}`);
    }
    await expectStatus(api(`/api/orders/${context.glCodOrderId}/tracking`, {
      token: context.tokens.vendor,
      json: { status: "delivered", note: "Attempt COD delivery without confirmation" },
    }), 400, "GL-mode COD delivery without cash confirmation fails closed with HTTP 400");
    await expectStatus(api(`/api/orders/${context.glCodOrderId}/tracking`, {
      token: context.tokens.vendor,
      json: {
        status: "delivered",
        codConfirmation: { confirmedCollected: true, collectedAmountPaise: glCodTotal - 1 },
        note: "Attempt short COD cash collection",
      },
    }), 409, "GL-mode short COD collection fails closed with HTTP 409 (COD-OD-02)");
    const glCodDeliv = await expectStatus(api(`/api/orders/${context.glCodOrderId}/tracking`, {
      token: context.tokens.vendor,
      json: {
        status: "delivered",
        codConfirmation: { confirmedCollected: true, collectedAmountPaise: glCodTotal },
        note: "Exact COD cash collected at pickup counter",
      },
    }), 200, "GL-mode pickup COD delivery succeeds with exact cash confirmation (Dr 1011, payment_status=paid)");
    assert.equal(glCodDeliv.payload.paymentStatus, "paid");
    assert.equal(glCodDeliv.payload.status, "delivered");
  });

  await scenario("Stage 2C.2C Remediation: HTTP mixed paid/free reservation concurrency & credit return/collection concurrency", async () => {
    const glToday = new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);

    // 1. Create a fresh mixed paid+free batch (2 paid @ ₹100 + 2 free @ ₹0 = 4 units total) on legacyId 900011 via real HTTP procurement
    await expectStatus(api("/api/purchases", {
      token: context.tokens.vendor,
      json: {
        workflow: "immediate_receipt",
        supplierId: 900101,
        invoiceNumber: "GL2C-MIX-PO-1",
        invoiceDate: glToday,
        items: [{
          legacyId: 900011,
          batchNumber: "GL2C-MIX-RACE",
          expiryDate: "2028-06-30",
          quantity: 2,
          freeQuantity: 2,
          purchasePrice: "100.00",
          salePrice: "200.00",
          mrp: "220.00",
          gstPercent: 12,
        }],
      },
    }), 201, "create mixed paid+free GL batch via HTTP immediate_receipt");

    const invAfterMix = await inventoryMine();
    const mixBatch = invAfterMix.payload.inventory.find((r) => r.batchNumber === "GL2C-MIX-RACE");
    assert.ok(mixBatch && mixBatch.id > 0, "GL2C-MIX-RACE batch must exist");
    context.glConMixInvId = mixBatch.id;

    // Submit two concurrent unpaid online order requests of 3 units each against the 4-unit (2 paid + 2 free) batch
    const mixRace = await Promise.allSettled([
      api("/api/orders", {
        token: context.tokens.customer,
        json: {
          items: [{ inventoryId: mixBatch.id, quantity: 3 }],
          paymentMethod: "online",
          deliveryMethod: "pickup",
          placeOfSupplyStateCode: "36",
          customerAddressId: context.customerAddressId,
        },
      }),
      api("/api/orders", {
        token: context.tokens.customerTwo,
        json: {
          items: [{ inventoryId: mixBatch.id, quantity: 3 }],
          paymentMethod: "online",
          deliveryMethod: "pickup",
          placeOfSupplyStateCode: "36",
          customerAddressId: 900011,
        },
      }),
    ]);
    assert.equal(mixRace.every((r) => r.status === "fulfilled"), true);
    const raceResponses = mixRace.map((r) => r.value);
    const winners = raceResponses.filter((r) => r.status === 201);
    const losers = raceResponses.filter((r) => r.status === 409);
    assert.equal(winners.length, 1, `Expected exactly 1 winning concurrent reservation, got statuses: ${raceResponses.map((r) => r.status)}`);
    assert.equal(losers.length, 1, `Expected exactly 1 409 conflict on concurrent reservation, got statuses: ${raceResponses.map((r) => r.status)}`);

    const winningOrder = winners[0].payload.order;
    const winningToken = raceResponses[0].status === 201 ? context.tokens.customer : context.tokens.customerTwo;
    context.glConWinOrderId = winningOrder.id;

    // Subsequent order can cleanly reserve the remaining 1 free unit (0 paid + 1 free)
    const subRes = await expectStatus(api("/api/orders", {
      token: context.tokens.customer,
      json: {
        items: [{ inventoryId: mixBatch.id, quantity: 1 }],
        paymentMethod: "online",
        deliveryMethod: "pickup",
        placeOfSupplyStateCode: "36",
        customerAddressId: context.customerAddressId,
      },
    }), 201, "reserve remaining 1 free unit after concurrent race");
    context.glConSubOrderId = subRes.payload.order.id;

    // No further units can be reserved (all 4 reserved)
    await expectStatus(api("/api/orders", {
      token: context.tokens.customerTwo,
      json: {
        items: [{ inventoryId: mixBatch.id, quantity: 1 }],
        paymentMethod: "online",
        deliveryMethod: "pickup",
        placeOfSupplyStateCode: "36",
        customerAddressId: 900011,
      },
    }), 409, "reject reservation once paid and free capacity are exhausted");

    // Capture payment for winning order + idempotent duplicate verification replay (2 paid + 1 free committed, cost=20000)
    const winRzp = await expectStatus(api("/api/payments/razorpay/order", {
      token: winningToken,
      json: { orderId: winningOrder.id },
    }), 200, "create Razorpay order for winning mixed reservation");
    const winPayId = `pay_p009_success_${winningOrder.id}_${winningOrder.totalPaise}`;
    const winVerifyBody = {
      razorpay_order_id: winRzp.payload.id,
      razorpay_payment_id: winPayId,
      razorpay_signature: signed(razorpaySecret, `${winRzp.payload.id}|${winPayId}`),
    };
    const cap1 = await expectStatus(api("/api/payments/razorpay/verify", {
      token: winningToken,
      json: winVerifyBody,
    }), 200, "capture winning mixed reservation payment");
    assert.equal(cap1.payload.duplicate, false);
    const cap2 = await expectStatus(api("/api/payments/razorpay/verify", {
      token: winningToken,
      json: winVerifyBody,
    }), 200, "idempotent duplicate verify replay does not double-commit stock or journals");
    assert.equal(cap2.payload.duplicate, true);

    // Cancel subsequent unpaid reservation (1 free unit) + duplicate cancel is idempotent without double-releasing stock
    await expectStatus(api(`/api/orders/${context.glConSubOrderId}/tracking`, {
      token: context.tokens.customer,
      json: { status: "cancelled", note: "Release unpaid 1 free unit" },
    }), 200, "cancel unpaid 1-free-unit reservation");
    const dupCancel = await expectStatus(api(`/api/orders/${context.glConSubOrderId}/tracking`, {
      token: context.tokens.customer,
      json: { status: "cancelled", note: "Duplicate cancel release rejected" },
    }), 200, "duplicate cancellation is idempotent without double-releasing free stock");
    assert.equal(dupCancel.payload.updated, false);
    assert.equal(dupCancel.payload.unchanged, true);

    // Deliver winning mixed order -> posts exact 20000 paise COGS (2 paid @ 10000 + 1 free @ 0) to GL 5011/1310
    for (const st of ["confirmed", "packed", "ready_for_pickup", "delivered"]) {
      await expectStatus(api(`/api/orders/${winningOrder.id}/tracking`, {
        token: context.tokens.vendor,
        json: { status: st, note: `Mixed reservation order ${st}` },
      }), 200, `advance mixed reservation order to ${st}`);
    }

    // 2. Concurrent credit POS return vs collection & concurrent returns on different items via HTTP
    await expectStatus(api("/api/purchases", {
      token: context.tokens.vendor,
      json: {
        workflow: "immediate_receipt",
        supplierId: 900101,
        invoiceNumber: "GL2C-AR-PO-1",
        invoiceDate: glToday,
        items: [
          {
            legacyId: 900012,
            batchNumber: "GL2C-AR-A",
            expiryDate: "2027-06-30",
            quantity: 4,
            freeQuantity: 0,
            purchasePrice: "100.00",
            salePrice: "200.00",
            mrp: "220.00",
            gstPercent: 12,
          },
          {
            legacyId: 900032,
            batchNumber: "GL2C-AR-B",
            expiryDate: "2027-06-30",
            quantity: 4,
            freeQuantity: 0,
            purchasePrice: "50.00",
            salePrice: "100.00",
            mrp: "120.00",
            gstPercent: 12,
          },
        ],
      },
    }), 201, "create dedicated AR concurrency inventory batches via HTTP");

    const invAr = await inventoryMine();
    const arBatchA = invAr.payload.inventory.find((r) => r.batchNumber === "GL2C-AR-A");
    const arBatchB = invAr.payload.inventory.find((r) => r.batchNumber === "GL2C-AR-B");
    assert.ok(arBatchA && arBatchB, "AR batches must exist");
    const liveCust = (await expectStatus(api("/api/vendor/pos/customers?q=customer%40urmed.test", {
      token: context.tokens.vendor,
    }), 200, "lookup customer for AR concurrency tests")).payload.customer;

    // 2A: Concurrent full return vs full collection on Credit Sale 1
    const arSale1Res = await expectStatus(api("/api/vendor/pos/sales", {
      token: context.tokens.vendor,
      json: {
        idempotencyKey: "int-2c2c-con-ar-sale-1",
        paymentMode: "credit",
        customerProfileId: liveCust.id,
        placeOfSupplyStateCode: "36",
        items: [{ productId: arBatchA.productId, quantity: 2 }],
      },
    }), 201, "create Credit Sale 1 for HTTP return vs collection concurrency");
    const sale1Id = arSale1Res.payload.receipt.id;
    const sale1Total = arSale1Res.payload.receipt.totalPaise;
    context.glConCreditSale1Id = sale1Id;

    const arRace1 = await Promise.allSettled([
      api("/api/vendor/operations", {
        token: context.tokens.vendor,
        json: {
          action: "return",
          sourceType: "offline",
          sourceId: sale1Id,
          inventoryId: arBatchA.id,
          quantity: 2,
          condition: "sealed",
          reason: "HTTP concurrent full credit return vs collection",
          idempotencyKey: "int-2c2c-con-ret-1",
        },
      }),
      api("/api/vendor/pos/receivables", {
        token: context.tokens.vendor,
        json: {
          offlineSaleId: sale1Id,
          amountPaise: sale1Total,
          paymentMode: "cash",
          collectionDate: glToday,
          idempotencyKey: "int-2c2c-con-col-1",
        },
      }),
    ]);
    assert.equal(arRace1.every((r) => r.status === "fulfilled"), true);
    const [retResp1, colResp1] = arRace1.map((r) => r.value);
    assert.ok(
      (retResp1.status === 201 && colResp1.status === 409)
      || (colResp1.status === 201 && retResp1.status === 409)
      || (colResp1.status === 201 && retResp1.status === 201 && retResp1.payload.receivableOffsetPaise === 0),
      `Unexpected return vs collection outcomes: return=${retResp1.status}, collection=${colResp1.status}`,
    );

    // Retry winner idempotently (no duplicate financial postings) and settle any 2120 refund credit if return ran after collection
    if (retResp1.status === 201) {
      const retReplay = await expectStatus(api("/api/vendor/operations", {
        token: context.tokens.vendor,
        json: {
          action: "return",
          sourceType: "offline",
          sourceId: sale1Id,
          inventoryId: arBatchA.id,
          quantity: 2,
          condition: "sealed",
          reason: "HTTP concurrent full credit return vs collection",
          idempotencyKey: "int-2c2c-con-ret-1",
        },
      }), 201, "idempotent replay of winning credit return");
      assert.equal(retReplay.payload.replayed, true);
      const excessPayable1 = retResp1.payload.refundPaise - Number(retResp1.payload.receivableOffsetPaise ?? 0);
      if (excessPayable1 > 0) {
        await expectStatus(api("/api/vendor/operations", {
          token: context.tokens.vendor,
          json: {
            action: "refund_payout",
            salesReturnId: retResp1.payload.returnId,
            amountPaise: excessPayable1,
            paymentMode: "cash",
            payoutDate: glToday,
            notes: "Settle excess 2120 after concurrent return",
            idempotencyKey: "int-2c2c-con-rpout-1",
          },
        }), 201, "settle 2120 balance created by post-collection credit return");
      }
    }
    if (colResp1.status === 201) {
      const colReplay = await expectStatus(api("/api/vendor/pos/receivables", {
        token: context.tokens.vendor,
        json: {
          offlineSaleId: sale1Id,
          amountPaise: sale1Total,
          paymentMode: "cash",
          collectionDate: glToday,
          idempotencyKey: "int-2c2c-con-col-1",
        },
      }), 200, "idempotent replay of winning credit collection");
      assert.equal(colReplay.payload.replayed, true);
    }

    // 2B: Concurrent returns on two different items of Credit Sale 2 after partial collection
    const arSale2Res = await expectStatus(api("/api/vendor/pos/sales", {
      token: context.tokens.vendor,
      json: {
        idempotencyKey: "int-2c2c-con-ar-sale-2",
        paymentMode: "credit",
        customerProfileId: liveCust.id,
        placeOfSupplyStateCode: "36",
        items: [
          { productId: arBatchA.productId, quantity: 1 },
          { productId: arBatchB.productId, quantity: 1 },
        ],
      },
    }), 201, "create 2-item Credit Sale 2 for different-item concurrent return test");
    const sale2Id = arSale2Res.payload.receipt.id;
    const sale2Total = arSale2Res.payload.receipt.totalPaise;
    context.glConCreditSale2Id = sale2Id;

    // Collect partial amount leaving only 500 paise AR (less than either single item's refund)
    const partialCollection = sale2Total - 500;
    await expectStatus(api("/api/vendor/pos/receivables", {
      token: context.tokens.vendor,
      json: {
        offlineSaleId: sale2Id,
        amountPaise: partialCollection,
        paymentMode: "upi",
        referenceNumber: "UTR-CON-PART-2",
        collectionDate: glToday,
        idempotencyKey: "int-2c2c-con-partcol-2",
      },
    }), 201, "collect partial amount leaving 500p open AR on 2-item Credit Sale 2");

    const diffRace = await Promise.allSettled([
      api("/api/vendor/operations", {
        token: context.tokens.vendor,
        json: {
          action: "return",
          sourceType: "offline",
          sourceId: sale2Id,
          inventoryId: arBatchA.id,
          quantity: 1,
          condition: "sealed",
          reason: "Concurrent return item A",
          idempotencyKey: "int-2c2c-con-diff-A",
        },
      }),
      api("/api/vendor/operations", {
        token: context.tokens.vendor,
        json: {
          action: "return",
          sourceType: "offline",
          sourceId: sale2Id,
          inventoryId: arBatchB.id,
          quantity: 1,
          condition: "sealed",
          reason: "Concurrent return item B",
          idempotencyKey: "int-2c2c-con-diff-B",
        },
      }),
    ]);
    assert.equal(diffRace.every((r) => r.status === "fulfilled"), true);
    const diffResponses = diffRace.map((r) => r.value);
    assert.ok(
      diffResponses.every((r) => r.status === 201 || r.status === 409)
      && diffResponses.some((r) => r.status === 201),
      `Expected valid 201/409 outcomes on different-item concurrent returns, got: ${diffResponses.map((r) => r.status)}`,
    );
    // Settle any 2120 refund payable created by winning return(s) beyond the 500p AR offset
    for (let idx = 0; idx < diffResponses.length; idx += 1) {
      const resp = diffResponses[idx];
      if (resp.status !== 201) continue;
      const excessPayable = resp.payload.refundPaise - Number(resp.payload.receivableOffsetPaise ?? 0);
      if (excessPayable > 0) {
        await expectStatus(api("/api/vendor/operations", {
          token: context.tokens.vendor,
          json: {
            action: "refund_payout",
            salesReturnId: resp.payload.returnId,
            amountPaise: excessPayable,
            paymentMode: "cash",
            payoutDate: glToday,
            notes: `Settle excess 2120 for different-item return ${idx}`,
            idempotencyKey: `int-2c2c-con-diff-rpout-${idx}`,
          },
        }), 201, `settle 2120 excess for winning return ${idx}`);
      }
    }

    // Verify AR listing shows 0 remaining balance on both Credit Sale 1 and Credit Sale 2
    const vendorReceivables = await expectStatus(api("/api/vendor/pos/receivables?includeSettled=1", {
      token: context.tokens.vendor,
    }), 200, "load vendor receivables after concurrent credit returns/collections");
    const proj1 = vendorReceivables.payload.receivables.find((r) => r.offlineSaleId === sale1Id);
    const proj2 = vendorReceivables.payload.receivables.find((r) => r.offlineSaleId === sale2Id);
    assert.equal(proj1.outstandingPaise, 0);
    assert.equal(proj1.returnedPaise + proj1.collectedPaise, sale1Total);
    assert.equal(proj2.outstandingPaise, 0);
    assert.equal(proj2.returnedPaise + proj2.collectedPaise, sale2Total);
  });

  await scenario("Stage 2C.2D: COD Rider Custody, Whole-Order Remittance, Bank/Office Verification, Shortages, Threshold Alerts, Non-Rider Refund Payout & Concurrency Races", async () => {
    let gpsClock = Math.max(Date.now(), (context.lastDeliveryGpsMs ?? 0) + 100);
    const nextGpsProof = () => {
      gpsClock = Math.max(Date.now(), gpsClock + 5);
      return {
        latitude: "17.432100",
        longitude: "78.407600",
        accuracy: 8,
        capturedAt: new Date(gpsClock).toISOString(),
      };
    };

    // 1. Strict RBAC on Stage 2C.2D Admin & Delivery COD routes
    await expectStatus(api("/api/admin/cod-custody", { token: context.tokens.customer }), 403, "customer blocked from admin COD custody");
    await expectStatus(api("/api/admin/cod-custody", { token: context.tokens.delivery }), 403, "delivery blocked from admin COD custody");
    await expectStatus(api("/api/admin/cod-custody", { token: context.tokens.vendor }), 403, "vendor blocked from admin COD custody");
    await expectStatus(api("/api/delivery/cod-custody", { token: context.tokens.vendor }), 403, "vendor blocked from delivery COD custody");
    await expectStatus(api("/api/delivery/cod-custody", { token: context.tokens.customer }), 403, "customer blocked from delivery COD custody");

    // 2. Top up existing isolated batch #900012 via found_stock adjustment so procurementGl & context.inventoryId stay untouched
    const opsBefore = await expectStatus(api("/api/vendor/operations", { token: context.tokens.vendor }), 200, "load vendor inventory for COD batch");
    const codBatch = opsBefore.payload.inventory.find((r) => r.id === 900012);
    assert.ok(codBatch && codBatch.id === 900012, "inventory batch #900012 must exist for Stage 2C.2D");
    await expectStatus(api("/api/vendor/inventory-reconciliation", {
      token: context.tokens.vendor,
      json: {
        action: "adjust",
        inventoryId: codBatch.id,
        expectedQuantity: codBatch.quantity,
        quantityDelta: 10,
        reasonCode: "found_stock",
        notes: "Stage 2C.2D COD stock replenishment",
        idempotencyKey: "int-2c2d-cod-stock-1",
      },
    }), 201, "replenish inventory batch #900012 via found_stock adjustment");

    const adminOps = await expectStatus(api("/api/admin/operations", { token: context.tokens.admin }), 200, "load delivery agent for COD custody");
    const rider = adminOps.payload.deliveryAgents.find((a) => a.name === "URMED Test Rider");
    assert.ok(rider?.id, "URMED Test Rider must exist");

    const createAndAdvanceUrmedCod = async (qty, label) => {
      const created = await expectStatus(api("/api/orders", {
        token: context.tokens.customer,
        json: {
          items: [{ inventoryId: codBatch.id, quantity: qty }],
          paymentMethod: "cod",
          deliveryMethod: "urmed",
          placeOfSupplyStateCode: "36",
          customerAddressId: context.customerAddressId,
        },
      }), 201, `create URMed COD order ${label}`);
      const orderId = created.payload.order.id;
      const totalPaise = created.payload.order.totalPaise;
      for (const st of ["confirmed", "packed", "ready_for_pickup"]) {
        await expectStatus(api(`/api/orders/${orderId}/tracking`, {
          token: context.tokens.vendor,
          json: { status: st, note: `Stage 2C.2D ${label} ${st}` },
        }), 200, `vendor ${label} -> ${st}`);
      }
      await expectStatus(api("/api/admin/operations", {
        token: context.tokens.admin,
        json: { action: "assign_delivery", orderId, agentId: rider.id },
      }), 200, `assign rider to ${label}`);
      await expectStatus(api(`/api/orders/${orderId}/tracking`, {
        token: context.tokens.delivery,
        json: { status: "picked_up", ...nextGpsProof(), note: `${label} picked up` },
      }), 200, `rider picked up ${label}`);
      await expectStatus(api(`/api/orders/${orderId}/tracking`, {
        token: context.tokens.delivery,
        json: { status: "out_for_delivery", ...nextGpsProof(), note: `${label} out for delivery` },
      }), 200, `rider out_for_delivery ${label}`);
      return { orderId, totalPaise };
    };

    const cod1 = await createAndAdvanceUrmedCod(2, "COD-1");
    const cod2 = await createAndAdvanceUrmedCod(1, "COD-2");

    // A cancelled order leaves the rider on D1 too: the job disappears and with it the customer's details.
    const dropped = await expectStatus(api("/api/orders", {
      token: context.tokens.customer,
      json: { items: [{ inventoryId: codBatch.id, quantity: 1 }], paymentMethod: "cod", deliveryMethod: "urmed", placeOfSupplyStateCode: "36", customerAddressId: context.customerAddressId },
    }), 201, "create the order that will be cancelled");
    const droppedId = dropped.payload.order.id;
    for (const status of ["confirmed", "packed", "ready_for_pickup"]) {
      await expectStatus(api(`/api/orders/${droppedId}/tracking`, { token: context.tokens.vendor, json: { status, note: "To be cancelled" } }), 200, `cancelled order -> ${status}`);
    }
    await expectStatus(api("/api/admin/operations", { token: context.tokens.admin, json: { action: "assign_delivery", orderId: droppedId, agentId: rider.id } }), 200, "assign the order that will be cancelled");
    const riderJob = async () => (await expectStatus(api("/api/delivery", { token: context.tokens.delivery }), 200, "rider jobs")).payload.assignments.find((job) => job.orderId === droppedId);
    assert.ok((await riderJob())?.deliveryAddress, "address is visible while the job is live");
    // Delivery Details on D1: the owner gets contact, items and history; another rider gets nothing.
    const detail = (await expectStatus(api(`/api/delivery?orderId=${droppedId}`, { token: context.tokens.delivery }), 200, "rider delivery details")).payload.delivery;
    assert.ok(detail.customerPhone && detail.deliveryAddress && detail.pharmacyPhone !== undefined);
    assert.ok(detail.items.length === 1 && detail.items[0].quantity === 1 && detail.events.some((event) => event.status === "assigned"));
    await expectStatus(api(`/api/delivery?orderId=${droppedId}`, { token: context.tokens.deliveryTwo }), 404, "another rider cannot open it");
    await expectStatus(api(`/api/delivery?orderId=${droppedId}`, { token: context.tokens.customer }), 403, "customers cannot use the rider view");
    await expectStatus(api(`/api/orders/${droppedId}/tracking`, { token: context.tokens.vendor, json: { status: "cancelled", note: "Cancelled after assignment" } }), 200, "pharmacy cancels the assigned order");
    assert.equal(await riderJob(), undefined, "the cancelled job is no longer the rider's");
    await expectStatus(api(`/api/delivery?orderId=${droppedId}`, { token: context.tokens.delivery }), 404, "cancelled delivery details are gone");
    const riderOrders = (await expectStatus(api("/api/orders", { token: context.tokens.delivery }), 200, "rider order list")).payload.orders;
    assert.equal(riderOrders.some((order) => order.id === droppedId), false, "nor in the shared order list");
    assert.ok(riderOrders.some((order) => order.id === cod1.orderId), "live orders are still listed");
    await expectStatus(api(`/api/orders/${droppedId}/tracking`, { token: context.tokens.delivery }), 404, "rider can no longer read the cancelled order");

    // An administrator adds riders; nobody else can, and a busy rider cannot be paused.
    const newRider = { name: "New Rider", email: "new.rider@example.test", phone: "9123456780", vehicleType: "scooter", vehicleNumber: "ts09xy1234" };
    await expectStatus(api("/api/admin/riders", { token: context.tokens.vendor }), 403, "vendors cannot list riders");
    await expectStatus(api("/api/admin/riders", { token: context.tokens.delivery, json: newRider }), 403, "riders cannot add riders");
    await expectStatus(api("/api/admin/riders", { token: context.tokens.admin, json: { ...newRider, phone: "123" } }), 400, "a bad mobile number is refused");
    const added = (await expectStatus(api("/api/admin/riders", { token: context.tokens.admin, json: newRider }), 201, "admin adds a rider")).payload;
    await expectStatus(api("/api/admin/riders", { token: context.tokens.admin, json: { ...newRider, phone: "9123456781" } }), 409, "the same email cannot be added twice");
    const listRiders = async () => (await expectStatus(api("/api/admin/riders", { token: context.tokens.admin }), 200, "rider list")).payload.riders;
    const listed = (await listRiders()).find((item) => item.agentId === added.agentId);
    assert.deepEqual([listed.name, listed.vehicleNumber, listed.active, listed.signedIn], ["New Rider", "TS09XY1234", true, false]);
    await expectStatus(api("/api/admin/riders", { token: context.tokens.admin, method: "PATCH", json: { agentId: added.agentId, active: false } }), 200, "pause the new rider");
    assert.equal((await listRiders()).find((item) => item.agentId === added.agentId).active, false);
    await expectStatus(api("/api/admin/riders", { token: context.tokens.admin, method: "PATCH", json: { agentId: added.agentId, active: true } }), 200, "reactivate the new rider");
    await expectStatus(api("/api/admin/riders", { token: context.tokens.admin, method: "PATCH", json: { agentId: rider.id, active: false } }), 409, "a rider with a delivery in progress cannot be paused");

    // An order not yet picked up can be moved to another rider, or taken back.
    // The second rider may have reported a position less than 15 seconds ago on a fast run; wait out the limit instead of failing.
    let secondOnline = await api("/api/delivery", { token: context.tokens.deliveryTwo, json: { availabilityStatus: "available", ...nextGpsProof() } });
    if (secondOnline.status === 429) {
      await new Promise((resolve) => setTimeout(resolve, (Number(secondOnline.response.headers.get("retry-after")) || 15) * 1000 + 500));
      secondOnline = await api("/api/delivery", { token: context.tokens.deliveryTwo, json: { availabilityStatus: "available", ...nextGpsProof() } });
    }
    await expectStatus(Promise.resolve(secondOnline), 200, "second rider goes online");
    const riderTwo = (await expectStatus(api("/api/admin/operations", { token: context.tokens.admin }), 200, "load both riders")).payload.deliveryAgents.find((a) => a.id !== rider.id && ["available", "online"].includes(a.availabilityStatus));
    assert.ok(riderTwo?.id, "a second rider is online");
    const waiting = (await expectStatus(api("/api/orders", { token: context.tokens.customer, json: { items: [{ inventoryId: codBatch.id, quantity: 1 }], paymentMethod: "cod", deliveryMethod: "urmed", placeOfSupplyStateCode: "36", customerAddressId: context.customerAddressId } }), 201, "create the order that will be moved")).payload.order.id;
    for (const status of ["confirmed", "packed", "ready_for_pickup"]) await expectStatus(api(`/api/orders/${waiting}/tracking`, { token: context.tokens.vendor, json: { status, note: "To be moved" } }), 200, `moved order -> ${status}`);
    const dispatch = (json, status, label, token = context.tokens.admin) => expectStatus(api("/api/admin/operations", { token, json: { orderId: waiting, ...json } }), status, label);
    const sees = (token, status, label) => expectStatus(api(`/api/delivery?orderId=${waiting}`, { token }), status, label);
    await dispatch({ action: "assign_delivery", reassign: true, agentId: rider.id }, 409, "an unassigned order cannot be moved");
    await dispatch({ action: "assign_delivery", agentId: rider.id }, 200, "assign to the first rider");
    await dispatch({ action: "assign_delivery", agentId: riderTwo.id }, 409, "assigning again by accident is still refused");
    await dispatch({ action: "assign_delivery", reassign: true, agentId: rider.id }, 409, "moving to the same rider is refused");
    await dispatch({ action: "unassign_delivery" }, 403, "only an administrator can remove a rider", context.tokens.vendor);
    await dispatch({ action: "assign_delivery", reassign: true, agentId: riderTwo.id }, 200, "move to the second rider");
    await sees(context.tokens.delivery, 404, "the first rider loses the job");
    await sees(context.tokens.deliveryTwo, 200, "the second rider has it");
    await dispatch({ action: "unassign_delivery" }, 200, "take it back");
    await sees(context.tokens.deliveryTwo, 404, "the second rider loses it");
    await dispatch({ action: "unassign_delivery" }, 409, "nothing left to remove");
    await dispatch({ action: "assign_delivery", agentId: rider.id }, 200, "assign it again");
    await expectStatus(api(`/api/orders/${waiting}/tracking`, { token: context.tokens.delivery, json: { status: "picked_up", ...nextGpsProof() } }), 200, "picked up");
    await dispatch({ action: "assign_delivery", reassign: true, agentId: riderTwo.id }, 409, "cannot be moved after pickup");
    await dispatch({ action: "unassign_delivery" }, 409, "cannot be taken back after pickup");
    await sees(context.tokens.delivery, 200, "the rider carrying it keeps it");

    // A delivery that cannot be made: reported by the rider, then sent again or cancelled by the pharmacy.
    const missed = await createAndAdvanceUrmedCod(1, "COD-FAILED");
    const move = (token, json, status, label) => expectStatus(api(`/api/orders/${missed.orderId}/tracking`, { token, json }), status, label);
    await move(context.tokens.delivery, { status: "delivery_failed", ...nextGpsProof() }, 400, "a reason is required");
    await move(context.tokens.delivery, { status: "delivery_failed", ...nextGpsProof(), note: "Could not deliver: Customer not at home" }, 200, "rider reports the failed delivery");
    const returning = (await expectStatus(api(`/api/delivery?orderId=${missed.orderId}`, { token: context.tokens.delivery }), 200, "rider still sees the job")).payload.delivery;
    assert.deepEqual([returning.deliveryStatus, returning.customerName, returning.customerPhone, returning.deliveryAddress, returning.items.length], ["delivery_failed", "", "", "", 0]);
    await move(context.tokens.delivery, { status: "delivered", ...nextGpsProof(), codConfirmation: { confirmedCollected: true, collectedAmountPaise: missed.totalPaise } }, 409, "a failed delivery cannot then be marked delivered");
    await move(context.tokens.vendor, { status: "ready_for_pickup", note: "Parcel received back" }, 200, "pharmacy sends it again");
    await expectStatus(api(`/api/delivery?orderId=${missed.orderId}`, { token: context.tokens.delivery }), 404, "the old job is closed");
    await expectStatus(api("/api/admin/operations", { token: context.tokens.admin, json: { action: "assign_delivery", orderId: missed.orderId, agentId: rider.id } }), 200, "a rider can be assigned again");
    await move(context.tokens.delivery, { status: "picked_up", ...nextGpsProof() }, 200, "second attempt picked up");
    await move(context.tokens.delivery, { status: "delivery_failed", ...nextGpsProof(), note: "Could not deliver: Customer refused the order" }, 200, "second attempt fails after pickup");
    await move(context.tokens.vendor, { status: "cancelled", note: "Customer refused the order" }, 200, "pharmacy cancels once the parcel is back");
    await expectStatus(api(`/api/delivery?orderId=${missed.orderId}`, { token: context.tokens.delivery }), 404, "the cancelled job is gone");
    const afterCancel = (await expectStatus(api("/api/orders", { token: context.tokens.admin }), 200, "admin order list")).payload.orders.find((order) => order.id === missed.orderId);
    assert.deepEqual([afterCancel.deliveryStatus, afterCancel.orderStatus], ["cancelled", "cancelled"]);

    // 3. Enforce COD-OD-02 (reject underpayment / overpayment) & COD-OD-03 (immediate paid)
    await expectStatus(api(`/api/orders/${cod1.orderId}/tracking`, {
      token: context.tokens.delivery,
      json: {
        status: "delivered",
        ...nextGpsProof(),
        codConfirmation: { confirmedCollected: true, collectedAmountPaise: cod1.totalPaise - 100 },
      },
    }), 409, "reject partial doorstep COD collection (COD-OD-02)");
    await expectStatus(api(`/api/orders/${cod1.orderId}/tracking`, {
      token: context.tokens.delivery,
      json: {
        status: "delivered",
        ...nextGpsProof(),
        codConfirmation: { confirmedCollected: true, collectedAmountPaise: cod1.totalPaise + 100 },
      },
    }), 409, "reject excess doorstep COD collection (COD-OD-02)");

    const del1 = await expectStatus(api(`/api/orders/${cod1.orderId}/tracking`, {
      token: context.tokens.delivery,
      json: {
        status: "delivered",
        ...nextGpsProof(),
        codConfirmation: { confirmedCollected: true, collectedAmountPaise: cod1.totalPaise },
        note: "COD-1 delivered & exact cash collected",
      },
    }), 200, "deliver URMed COD-1 with exact cash");
    assert.equal(del1.payload.paymentStatus, "paid");

    // After delivery the rider's other two order APIs give nothing about the customer (D1).
    const delivered = (await expectStatus(api("/api/orders", { token: context.tokens.delivery }), 200, "rider order list after delivery")).payload.orders.find((order) => order.id === cod1.orderId);
    assert.deepEqual([delivered.customerName, delivered.deliveryAddress, delivered.items], ["", "", ""]);
    const deliveredHistory = (await expectStatus(api(`/api/orders/${cod1.orderId}/tracking`, { token: context.tokens.delivery }), 200, "rider history after delivery")).payload.events;
    for (const events of [deliveredHistory, delivered.trackingEvents]) {
      assert.ok(events.filter((event) => event.actorRole === "customer").every((event) => event.actorName === "Customer"));
    }
    const asAdmin = (await expectStatus(api("/api/orders", { token: context.tokens.admin }), 200, "admin order list")).payload.orders.find((order) => order.id === cod1.orderId);
    assert.ok(asAdmin.customerName && asAdmin.deliveryAddress && asAdmin.items, "administrators still see the order in full");

    await expectStatus(api(`/api/orders/${cod2.orderId}/tracking`, {
      token: context.tokens.delivery,
      json: {
        status: "delivered",
        ...nextGpsProof(),
        codConfirmation: { confirmedCollected: true, collectedAmountPaise: cod2.totalPaise },
        note: "COD-2 delivered & exact cash collected",
      },
    }), 200, "deliver URMed COD-2 with exact cash");

    // 4. COD-OD-09 Threshold Breach Alert without auto-blocking dispatch
    await expectStatus(api("/api/admin/cod-custody", {
      token: context.tokens.admin,
      json: {
        agentId: rider.id,
        maxCodCustodyPaise: 100,
        maxRemittanceAgeHours: 48,
        autoBlockDispatch: false,
        reason: "Integration test temporary threshold alert",
      },
    }), 200, "configure low custody threshold without dispatch block");
    const adminAlerts = await expectStatus(api("/api/admin/cod-custody", { token: context.tokens.admin }), 200, "fetch admin COD overview alerts");
    assert.equal(
      adminAlerts.payload.totals.custodyAlertCount >= 1,
      true,
      `custodyAlertCount expected >=1, got totals=${JSON.stringify(adminAlerts.payload.totals)}`,
    );
    assert.equal(
      adminAlerts.payload.totals.clearing2200Reconciled,
      true,
      `clearing2200Reconciled expected true, got totals=${JSON.stringify(adminAlerts.payload.totals)}`,
    );
    assert.equal(
      adminAlerts.payload.totals.allRidersReconciled,
      true,
      `allRidersReconciled expected true, got totals=${JSON.stringify(adminAlerts.payload.totals)}`,
    );

    // Assigning COD-3 MUST still succeed since autoBlockDispatch=false (COD-OD-09)
    const cod3 = await createAndAdvanceUrmedCod(1, "COD-3");
    await expectStatus(api(`/api/orders/${cod3.orderId}/tracking`, {
      token: context.tokens.delivery,
      json: {
        status: "delivered",
        ...nextGpsProof(),
        codConfirmation: { confirmedCollected: true, collectedAmountPaise: cod3.totalPaise },
        note: "COD-3 delivered despite custody alert",
      },
    }), 200, "deliver URMed COD-3 under alert-only threshold");

    // Restore rider threshold to ₹25,000
    await expectStatus(api("/api/admin/cod-custody", {
      token: context.tokens.admin,
      json: {
        agentId: rider.id,
        maxCodCustodyPaise: 2500000,
        maxRemittanceAgeHours: 48,
        autoBlockDispatch: false,
        reason: "Restore default ₹25,000 cap",
      },
    }), 200, "restore ₹25,000 cap");

    // 5. Upload deposit proof & submit whole-order remittance Batch 1 (COD-1, UPI -> 1012)
    const riderSummary1 = await expectStatus(api("/api/delivery/cod-custody", { token: context.tokens.delivery }), 200, "load rider COD custody summary");
    const col1 = riderSummary1.payload.openCollections.find((c) => c.orderId === cod1.orderId);
    const col2 = riderSummary1.payload.openCollections.find((c) => c.orderId === cod2.orderId);
    const col3 = riderSummary1.payload.openCollections.find((c) => c.orderId === cod3.orderId);
    assert.ok(col1 && col2 && col3);
    assert.equal(
      riderSummary1.payload.summary.gl1120BalancePaise,
      riderSummary1.payload.summary.unremittedPaise,
    );

    const proofForm1 = new FormData();
    proofForm1.set("purpose", "cod_deposit_proof");
    proofForm1.set("file", new File([png], "cod-upi-proof.png", { type: "image/png" }));
    const uploadedProof = await expectStatus(api("/api/documents", {
      token: context.tokens.delivery,
      body: proofForm1,
    }), 201, "upload COD deposit proof document");
    context.stage1cR2Objects = (context.stage1cR2Objects ?? 0) + 1;
    const proofDocId = uploadedProof.payload.document.id;

    // Proof upload alone MUST NOT clear 1120; submit remittance Batch 1
    const rem1Res = await expectStatus(api("/api/delivery/cod-remittances", {
      token: context.tokens.delivery,
      json: {
        idempotencyKey: "int-2c2d-rem-batch-1",
        collectionIds: [col1.id],
        claimedAmountPaise: col1.collectedAmountPaise,
        depositMode: "upi_transfer",
        depositReference: "UTR-INT-2C2D-001",
        proofDocumentId: proofDocId,
        notes: "Batch 1 UPI deposit",
      },
    }), 201, "submit COD-1 UPI remittance batch");
    const rem1Id = rem1Res.payload.remittance.id;
    assert.equal(rem1Res.payload.remittance.bankAccountCode, "1012");

    // Duplicate UTR reference blocked (409)
    await expectStatus(api("/api/delivery/cod-remittances", {
      token: context.tokens.delivery,
      json: {
        idempotencyKey: "int-2c2d-rem-dup-ref",
        collectionIds: [col2.id],
        claimedAmountPaise: col2.collectedAmountPaise,
        depositMode: "upi_transfer",
        depositReference: "UTR-INT-2C2D-001",
        proofDocumentId: proofDocId,
      },
    }), 409, "reject duplicate UPI deposit reference");

    // Rider cannot self-verify or call admin verify route (403)
    await expectStatus(api(`/api/admin/cod-remittances/${rem1Id}/verify`, {
      token: context.tokens.delivery,
      json: {
        idempotencyKey: "int-2c2d-rider-ver",
        verifiedAmountPaise: col1.collectedAmountPaise,
        bankStatementRef: "STMT-1",
      },
    }), 403, "delivery role blocked from verify endpoint");

    // COD-OD-05: Excess verification blocked with 409
    await expectStatus(api(`/api/admin/cod-remittances/${rem1Id}/verify`, {
      token: context.tokens.admin,
      json: {
        idempotencyKey: "int-2c2d-ver-excess",
        verifiedAmountPaise: col1.collectedAmountPaise + 500,
        bankStatementRef: "HDFC-EXCESS-1",
      },
    }), 409, "block excess verification (COD-OD-05)");

    // Exact match verify Batch 1 -> Dr 1012 / Cr 1120
    const ver1 = await expectStatus(api(`/api/admin/cod-remittances/${rem1Id}/verify`, {
      token: context.tokens.admin,
      json: {
        idempotencyKey: "int-2c2d-ver-exact-1",
        verifiedAmountPaise: col1.collectedAmountPaise,
        bankStatementRef: "HDFC-STMT-2C2D-1",
        notes: "Confirmed in HDFC bank statement",
      },
    }), 200, "verify COD-1 remittance exact match (1012)");
    assert.equal(ver1.payload.remittance.status, "verified_matched");

    // Duplicate verification blocked (409)
    await expectStatus(api(`/api/admin/cod-remittances/${rem1Id}/verify`, {
      token: context.tokens.admin,
      json: {
        idempotencyKey: "int-2c2d-ver-dup-1",
        verifiedAmountPaise: col1.collectedAmountPaise,
        bankStatementRef: "HDFC-STMT-DUP",
      },
    }), 409, "reject duplicate remittance verification");

    // 6. COD-OD-04 Shortage on Company Cash Office Batch 2 (1011) + Partial Recovery + 5320 Write-off
    const rem2Res = await expectStatus(api("/api/delivery/cod-remittances", {
      token: context.tokens.delivery,
      json: {
        idempotencyKey: "int-2c2d-rem-batch-2",
        collectionIds: [col2.id],
        claimedAmountPaise: col2.collectedAmountPaise,
        depositMode: "company_cash_office",
        depositReference: "OFF-2C2D-2",
        notes: "Company office cash handover",
      },
    }), 201, "submit COD-2 company cash office batch (1011)");
    const rem2Id = rem2Res.payload.remittance.id;
    assert.equal(rem2Res.payload.remittance.bankAccountCode, "1011");

    const shortPaise = 1000;
    const ver2 = await expectStatus(api(`/api/admin/cod-remittances/${rem2Id}/verify`, {
      token: context.tokens.admin,
      json: {
        idempotencyKey: "int-2c2d-ver-short-2",
        verifiedAmountPaise: col2.collectedAmountPaise - shortPaise,
        bankStatementRef: "CASH-RCPT-2C2D-2",
        notes: "Physical count short by ₹10",
      },
    }), 200, "verify COD-2 short retaining ₹10 in 1120");
    assert.equal(ver2.payload.remittance.status, "verified_short");
    const discId = ver2.payload.discrepancies[0]?.id;
    assert.ok(discId);

    // Resolve ₹5 recovered_from_rider + ₹5 approved_shortage_writeoff (5320)
    await expectStatus(api(`/api/admin/cod-discrepancies/${discId}/resolve`, {
      token: context.tokens.admin,
      json: {
        idempotencyKey: "int-2c2d-res-rec-1",
        resolutionType: "recovered_from_rider",
        amountPaise: 500,
        depositMode: "company_cash_office",
        referenceNumber: "REC-OFF-500",
        reason: "Rider repaid ₹5 cash shortage",
      },
    }), 200, "recover ₹5 shortage from rider");
    await expectStatus(api(`/api/admin/cod-discrepancies/${discId}/resolve`, {
      token: context.tokens.admin,
      json: {
        idempotencyKey: "int-2c2d-res-wo-2",
        resolutionType: "approved_shortage_writeoff",
        amountPaise: 500,
        reason: "Admin approved ₹5 rounding write-off",
      },
    }), 200, "write off remaining ₹5 shortage to 5320");

    // 7. Reject Batch 3 (unlocks col3 -> re-submit & verify)
    const rem3Bad = await expectStatus(api("/api/delivery/cod-remittances", {
      token: context.tokens.delivery,
      json: {
        idempotencyKey: "int-2c2d-rem-batch-3-bad",
        collectionIds: [col3.id],
        claimedAmountPaise: col3.collectedAmountPaise,
        depositMode: "company_cash_office",
        depositReference: "TEMP-REJ-3",
      },
    }), 201, "submit COD-3 batch to reject");
    await expectStatus(api(`/api/admin/cod-remittances/${rem3Bad.payload.remittance.id}/reject`, {
      token: context.tokens.admin,
      json: {
        idempotencyKey: "int-2c2d-rej-3",
        reason: "Incorrect office slip reference",
      },
    }), 200, "reject COD-3 batch cleanly without GL");
    const rem3Good = await expectStatus(api("/api/delivery/cod-remittances", {
      token: context.tokens.delivery,
      json: {
        idempotencyKey: "int-2c2d-rem-batch-3-good",
        collectionIds: [col3.id],
        claimedAmountPaise: col3.collectedAmountPaise,
        depositMode: "bank_deposit",
        depositReference: "CDM-INT-2C2D-003",
        proofDocumentId: proofDocId,
      },
    }), 201, "re-submit unlocked COD-3 via CDM bank deposit");

    // "Cash received": an acknowledgement that posts nothing, so formal verification still works afterwards.
    const handIn = rem3Good.payload.remittance.id;
    const receive = (json, status, label, token = context.tokens.admin) => expectStatus(api(`/api/admin/cod-remittances/${handIn}/received`, { token, json }), status, label);
    const journals = async () => (await expectStatus(api(`/api/admin/cod-remittances/${handIn}`, { token: context.tokens.admin }), 200, "hand-in detail")).payload.remittance;
    await receive({ receivedAmountPaise: col3.collectedAmountPaise }, 403, "riders cannot confirm their own cash", context.tokens.delivery);
    await receive({ receivedAmountPaise: col3.collectedAmountPaise + 100 }, 409, "more than handed in is refused");
    await receive({ receivedAmountPaise: col3.collectedAmountPaise - 100 }, 400, "a shortage needs a note");
    await receive({ receivedAmountPaise: col3.collectedAmountPaise - 100, notes: "Rider gave one rupee less" }, 201, "admin confirms the cash");
    await receive({ receivedAmountPaise: col3.collectedAmountPaise }, 409, "it cannot be confirmed twice");
    await expectStatus(api(`/api/admin/cod-remittances/${handIn}/reject`, { token: context.tokens.admin, json: { idempotencyKey: "int-cash-reject-1", reason: "Trying to reject received cash" } }), 409, "received cash cannot be rejected");
    assert.equal((await journals()).status, "submitted", "the accounting record is left as it was");
    for (const [token, path] of [[context.tokens.admin, "/api/admin/cod-custody"], [context.tokens.delivery, "/api/delivery/cod-custody"]]) {
      const receipt = (await expectStatus(api(path, { token }), 200, "list receipts")).payload.receipts.find((item) => item.remittanceId === handIn);
      assert.deepEqual([receipt.receivedPaise, receipt.expectedPaise - receipt.receivedPaise, receipt.notes], [col3.collectedAmountPaise - 100, 100, "Rider gave one rupee less"]);
    }
    assert.equal((await expectStatus(api("/api/delivery/cod-custody", { token: context.tokens.deliveryTwo }), 200, "other rider")).payload.receipts.length, 0);
    await expectStatus(api(`/api/admin/cod-remittances/${rem3Good.payload.remittance.id}/verify`, {
      token: context.tokens.admin,
      json: {
        idempotencyKey: "int-2c2d-ver-3-good",
        verifiedAmountPaise: col3.collectedAmountPaise,
        bankStatementRef: "CDM-STMT-2C2D-3",
      },
    }), 200, "verify COD-3 exact match");

    // 8. COD-OD-08: Delivered COD Sales Return -> Cr 2120 + Non-Rider Payout (Riders blocked 403)
    const cod1VendorDetail = await expectStatus(api(`/api/vendor/orders/${cod1.orderId}`, {
      token: context.tokens.vendor,
    }), 200, "load delivered COD-1 vendor order detail");
    const cod1BatchNumber = cod1VendorDetail.payload.order.items[0]?.batchNumber;
    const cod1InvRow = opsBefore.payload.inventory.find((r) => r.batchNumber === cod1BatchNumber);
    assert.ok(cod1InvRow?.id, `Delivered COD-1 batch ${cod1BatchNumber} must exist in vendor inventory`);
    const codRet = await expectStatus(api("/api/vendor/operations", {
      token: context.tokens.vendor,
      json: {
        action: "return",
        sourceType: "online",
        sourceId: cod1.orderId,
        inventoryId: cod1InvRow.id,
        quantity: 1,
        condition: "sealed",
        reason: "COD-1 post-delivery sealed unit return",
        idempotencyKey: "int-2c2d-cod-ret-1",
      },
    }), 201, "create sales return on delivered COD-1");
    await expectStatus(api(`/api/vendor/sales-returns/${codRet.payload.returnId}/payout`, {
      token: context.tokens.delivery,
      json: {
        idempotencyKey: "int-2c2d-rider-payout-forbidden",
        amountPaise: codRet.payload.refundPaise,
        paymentMode: "cash",
      },
    }), 403, "rider blocked from customer refund payout (COD-OD-08)");
    await expectStatus(api(`/api/vendor/sales-returns/${codRet.payload.returnId}/payout`, {
      token: context.tokens.vendor,
      json: {
        idempotencyKey: "int-2c2d-vendor-payout-1",
        amountPaise: codRet.payload.refundPaise,
        paymentMode: "upi",
        referenceNumber: "UPI-CUST-REFUND-2C2D",
        notes: "Non-rider vendor UPI refund payout (Dr 2120 / Cr 1013)",
      },
    }), 201, "settle COD-1 return via non-rider vendor UPI payout (2120 balanced)");

    // 9. Concurrency Races (`Promise.allSettled`): overlapping remittance & verify-vs-reject
    const codRace = await createAndAdvanceUrmedCod(1, "COD-RACE");
    await expectStatus(api(`/api/orders/${codRace.orderId}/tracking`, {
      token: context.tokens.delivery,
      json: {
        status: "delivered",
        ...nextGpsProof(),
        codConfirmation: { confirmedCollected: true, collectedAmountPaise: codRace.totalPaise },
        note: "COD-RACE delivered",
      },
    }), 200, "deliver COD-RACE order");
    const summaryRace = await expectStatus(api("/api/delivery/cod-custody", { token: context.tokens.delivery }), 200, "load race collection");
    const colRace = summaryRace.payload.openCollections.find((c) => c.orderId === codRace.orderId);
    assert.ok(colRace);

    const remRace = await Promise.allSettled([
      api("/api/delivery/cod-remittances", {
        token: context.tokens.delivery,
        json: {
          idempotencyKey: "int-2c2d-race-rem-A",
          collectionIds: [colRace.id],
          claimedAmountPaise: colRace.collectedAmountPaise,
          depositMode: "upi_transfer",
          depositReference: "UTR-RACE-A",
          proofDocumentId: proofDocId,
        },
      }),
      api("/api/delivery/cod-remittances", {
        token: context.tokens.delivery,
        json: {
          idempotencyKey: "int-2c2d-race-rem-B",
          collectionIds: [colRace.id],
          claimedAmountPaise: colRace.collectedAmountPaise,
          depositMode: "upi_transfer",
          depositReference: "UTR-RACE-B",
          proofDocumentId: proofDocId,
        },
      }),
    ]);
    assert.equal(remRace.every((r) => r.status === "fulfilled"), true);
    const remWins = remRace.map((r) => r.value).filter((r) => r.status === 201);
    const remConflicts = remRace.map((r) => r.value).filter((r) => r.status === 409);
    assert.equal(remWins.length, 1, "exactly one overlapping remittance submission wins");
    assert.equal(remConflicts.length, 1, "overlapping second remittance fails with 409");
    const winningRemId = remWins[0].payload.remittance.id;

    // Parallel verify vs reject race on winningRemId
    const verRejRace = await Promise.allSettled([
      api(`/api/admin/cod-remittances/${winningRemId}/verify`, {
        token: context.tokens.admin,
        json: {
          idempotencyKey: "int-2c2d-vr-verify",
          verifiedAmountPaise: colRace.collectedAmountPaise,
          bankStatementRef: "HDFC-RACE-FINAL",
        },
      }),
      api(`/api/admin/cod-remittances/${winningRemId}/reject`, {
        token: context.tokens.admin,
        json: {
          idempotencyKey: "int-2c2d-vr-reject",
          reason: "Competing concurrent rejection",
        },
      }),
    ]);
    assert.equal(verRejRace.every((r) => r.status === "fulfilled"), true);
    const vrStatuses = verRejRace.map((r) => r.value.status).sort((a, b) => a - b);
    assert.deepEqual(vrStatuses, [200, 409], "concurrent verify vs reject must allow exactly one 200 and one 409");

    // If reject won the race, re-submit & verify cleanly so rider ends cleanly reconciled
    const remRaceDetail = await expectStatus(api(`/api/admin/cod-remittances/${winningRemId}`, { token: context.tokens.admin }), 200, "inspect race outcome");
    if (remRaceDetail.payload.remittance.status === "rejected") {
      const cleanRem = await expectStatus(api("/api/delivery/cod-remittances", {
        token: context.tokens.delivery,
        json: {
          idempotencyKey: "int-2c2d-race-rem-clean",
          collectionIds: [colRace.id],
          claimedAmountPaise: colRace.collectedAmountPaise,
          depositMode: "upi_transfer",
          depositReference: "UTR-RACE-CLEAN",
          proofDocumentId: proofDocId,
        },
      }), 201, "re-submit after reject race win");
      await expectStatus(api(`/api/admin/cod-remittances/${cleanRem.payload.remittance.id}/verify`, {
        token: context.tokens.admin,
        json: {
          idempotencyKey: "int-2c2d-race-ver-clean",
          verifiedAmountPaise: colRace.collectedAmountPaise,
          bankStatementRef: "HDFC-RACE-CLEAN",
        },
      }), 200, "verify clean re-submission");
    }

    const finalRiderCheck = await expectStatus(api("/api/delivery/cod-custody", { token: context.tokens.delivery }), 200, "verify rider ended reconciled at 0");
    assert.equal(finalRiderCheck.payload.summary.gl1120BalancePaise, 0);
    assert.equal(finalRiderCheck.payload.summary.unremittedPaise, 0);
    assert.equal(finalRiderCheck.payload.summary.openShortagePaise, 0);
  });

  await scenario("Stage 2C.2E Razorpay settlement sync, webhook, CSV, Telangana 36 GST & 1110/2200 reconciliation", async () => {
    const todayIst = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());

    // 1. Authorization & default config checks (Telangana 36, autoSyncEnabled=0, blank GSTIN)
    await expectStatus(api("/api/admin/razorpay-settlements", { token: context.tokens.vendor }), 403, "vendor blocked from admin settlement center");
    await expectStatus(api("/api/admin/razorpay-settlements", { token: context.tokens.customer }), 403, "customer blocked from admin settlement center");
    const initOverview = await expectStatus(api("/api/admin/razorpay-settlements", { token: context.tokens.admin }), 200, "load initial Razorpay settlement overview");
    assert.equal(initOverview.payload.config.platformStateCode, "36");
    assert.equal(initOverview.payload.config.razorpaySupplierGstin, "");
    assert.equal(initOverview.payload.config.autoSyncEnabled, 0);
    assert.equal(initOverview.payload.summary.reconciled1110, true);

    // Replenish batch #900012 cleanly for Stage 2C.2E online test orders
    const invBefore = await expectStatus(api("/api/vendor/operations", { token: context.tokens.vendor }), 200, "load batch #900012 for Stage 2C.2E");
    const batch900012 = invBefore.payload.inventory.find((r) => r.id === 900012);
    await expectStatus(api("/api/vendor/inventory-reconciliation", {
      token: context.tokens.vendor,
      json: {
        action: "adjust",
        inventoryId: batch900012.id,
        expectedQuantity: batch900012.quantity,
        quantityDelta: 8,
        reasonCode: "found_stock",
        notes: "Stage 2C.2E Razorpay settlement test stock",
        idempotencyKey: "int-2c2e-stock-1",
      },
    }), 201, "replenish #900012 for Stage 2C.2E");

    const captureOnlineTestOrder = async (qty) => {
      const created = await expectStatus(api("/api/orders", {
        token: context.tokens.customer,
        json: {
          items: [{ inventoryId: 900012, quantity: qty }],
          paymentMethod: "online",
          deliveryMethod: "pickup",
          placeOfSupplyStateCode: "36",
          customerAddressId: context.customerAddressId,
        },
      }), 201, "create Stage 2C.2E online order");
      const orderId = created.payload.order.id;
      const totalPaise = created.payload.order.totalPaise;
      const rzpOrd = await expectStatus(api("/api/payments/razorpay/order", {
        token: context.tokens.customer,
        json: { orderId },
      }), 200, "create Razorpay order for Stage 2C.2E");
      const paymentId = `pay_p009_success_${orderId}_${totalPaise}`;
      await expectStatus(api("/api/payments/razorpay/verify", {
        token: context.tokens.customer,
        json: {
          razorpay_order_id: rzpOrd.payload.id,
          razorpay_payment_id: paymentId,
          razorpay_signature: signed(razorpaySecret, `${rzpOrd.payload.id}|${paymentId}`),
        },
      }), 200, "verify & capture Stage 2C.2E online order");
      return { orderId, totalPaise, paymentId, rzpOrderId: rzpOrd.payload.id };
    };

    const ordA = await captureOnlineTestOrder(2);
    const ordB = await captureOnlineTestOrder(1);
    const ordHold = await captureOnlineTestOrder(1); // Delivered operationally, Razorpay settlement intentionally held back

    for (const o of [ordA, ordB, ordHold]) {
      for (const st of ["confirmed", "packed", "ready_for_pickup", "delivered"]) {
        await expectStatus(api(`/api/orders/${o.orderId}/tracking`, {
          token: context.tokens.vendor,
          json: { status: st, note: `Stage 2C.2E online delivery ${st}` },
        }), 200, `deliver Stage 2C.2E online order ${o.orderId} -> ${st}`);
      }
    }

    // 2. API Sync without supplier GSTIN -> creates missing_gst_evidence exception & blocks verify (409)
    const feeA = 200;
    const taxA = 36;
    const netA = ordA.totalPaise - feeA - taxA;
    setRazorpaySettlementMock({
      settlement: {
        id: "setl_int_api_1",
        entity: "settlement",
        amount: netA,
        status: "processed",
        fees: feeA,
        tax: taxA,
        utr: "UTRINTAPI001",
        created_at: Math.floor(Date.now() / 1000),
      },
      items: [
        {
          entity_id: ordA.paymentId,
          type: "payment",
          debit: 0,
          credit: ordA.totalPaise,
          amount: ordA.totalPaise,
          currency: "INR",
          fee: feeA,
          tax: taxA,
          settled: true,
          created_at: Math.floor(Date.now() / 1000),
          settled_at: Math.floor(Date.now() / 1000),
          settlement_id: "setl_int_api_1",
          order_id: ordA.rzpOrderId,
          settlement_utr: "UTRINTAPI001",
        },
      ],
    });

    const apiSyncRes = await expectStatus(api("/api/admin/razorpay-settlements", {
      token: context.tokens.admin,
      json: { action: "api_sync", settlementId: "setl_int_api_1" },
    }), 201, "sync settlement from Razorpay API");
    const syncedSetl = apiSyncRes.payload.synced[0].settlement;
    assert.equal(syncedSetl.status, "exceptions_open");
    assert.equal(syncedSetl.gstTaxMode, "unknown");
    assert.equal(syncedSetl.platformJournalEntryId, null);

    // Verification blocked until GST evidence is verified
    await expectStatus(api(`/api/admin/razorpay-settlements/${syncedSetl.id}/verify`, {
      token: context.tokens.admin,
      json: { bankStatementRef: "HDFC-BLOCKED", verificationDate: todayIst },
    }), 409, "block verification while GST evidence exception is open");

    const syncedDetail = await expectStatus(api(`/api/admin/razorpay-settlements/${syncedSetl.id}`, {
      token: context.tokens.admin,
    }), 200, "load synced settlement detail");
    const gstExc = syncedDetail.payload.exceptions.find((e) => e.exceptionType === "missing_gst_evidence");
    assert.ok(gstExc, "missing_gst_evidence exception expected");

    // Resolve GST exception with verified Karnataka (29) supplier GSTIN -> provisional IGST 1523
    const resolvedGstRes = await expectStatus(api(`/api/admin/razorpay-settlements/exceptions/${gstExc.id}/resolve`, {
      token: context.tokens.admin,
      json: {
        resolutionAction: "gst_evidence_verified",
        reason: "Verified Razorpay Karnataka GSTIN 29AAHCR1234A1Z5 against B2B tax invoice",
        supplierGstin: "29AAHCR1234A1Z5",
        taxInvoiceNumber: "RZP-INV-INT-01",
        taxInvoiceDate: todayIst,
      },
    }), 200, "verify Karnataka supplier GSTIN on exception");
    assert.equal(resolvedGstRes.payload.settlement.status, "ready_to_verify");
    assert.equal(resolvedGstRes.payload.settlement.gstTaxMode, "provisional_igst_1523");

    // Concurrent verification race -> exactly 1 succeeds (200) and 1 fails (409)
    const [raceVer1, raceVer2] = await Promise.all([
      api(`/api/admin/razorpay-settlements/${syncedSetl.id}/verify`, {
        token: context.tokens.admin,
        json: { idempotencyKey: "int-2c2e-ver-race-1", bankStatementRef: "HDFC-INT-RACE1", verificationDate: todayIst },
      }),
      api(`/api/admin/razorpay-settlements/${syncedSetl.id}/verify`, {
        token: context.tokens.admin,
        json: { idempotencyKey: "int-2c2e-ver-race-2", bankStatementRef: "HDFC-INT-RACE2", verificationDate: todayIst },
      }),
    ]);
    assert.deepEqual([raceVer1.status, raceVer2.status].sort((a, b) => a - b), [200, 409]);

    // Update GSTR-2B status post-verification
    const gstr2bPatch = await expectStatus(api(`/api/admin/razorpay-settlements/${syncedSetl.id}`, {
      token: context.tokens.admin,
      method: "PATCH",
      json: { gstr2bStatus: "matched_gstr2b", taxInvoiceNumber: "RZP-INV-INT-01" },
    }), 200, "update GSTR-2B status after verification");
    assert.equal(gstr2bPatch.payload.settlement.gstr2bStatus, "matched_gstr2b");

    // 3. Signed settlement.processed webhook + replay idempotency + Telangana (36) CSV with explicit 1521/1522 split
    const feeB = 100;
    const cgstB = 9;
    const sgstB = 9;
    const taxB = cgstB + sgstB;
    const netB = ordB.totalPaise - feeB - taxB;
    const setlWebhookBody = JSON.stringify({
      event: "settlement.processed",
      payload: {
        settlement: {
          entity: {
            id: "setl_int_wh_2",
            amount: netB,
            fees: feeB,
            tax: taxB,
            utr: "UTRINTWH002",
            status: "processed",
            created_at: Math.floor(Date.now() / 1000),
            supplier_gstin: "29AAHCR1234A1Z5",
            items: [
              {
                entity_id: ordB.paymentId,
                type: "payment",
                amount: ordB.totalPaise,
                fee: feeB,
                tax: taxB,
                order_id: ordB.rzpOrderId,
              },
            ],
          },
        },
      },
    });
    await expectStatus(api("/api/webhooks/razorpay", {
      body: setlWebhookBody,
      headers: { "content-type": "application/json", "x-razorpay-signature": signed(webhookSecret, setlWebhookBody) },
    }), 200, "ingest settlement.processed signed webhook");
    const whReplay = await expectStatus(api("/api/webhooks/razorpay", {
      body: setlWebhookBody,
      headers: { "content-type": "application/json", "x-razorpay-signature": signed(webhookSecret, setlWebhookBody) },
    }), 200, "replay identical settlement.processed webhook cleanly");
    assert.equal(whReplay.payload.duplicate, true);

    const overviewAfterWh = await expectStatus(api("/api/admin/razorpay-settlements", { token: context.tokens.admin }), 200, "locate webhook batch");
    const whBatch = overviewAfterWh.payload.settlements.find((s) => s.providerSettlementId === "setl_int_wh_2");
    assert.ok(whBatch && whBatch.status === "ready_to_verify" && whBatch.platformJournalEntryId === null);

    await expectStatus(api(`/api/admin/razorpay-settlements/${whBatch.id}/verify`, {
      token: context.tokens.admin,
      json: { idempotencyKey: "int-2c2e-ver-wh2", bankStatementRef: "HDFC-INT-WH2", verificationDate: todayIst },
    }), 200, "verify webhook settlement batch");

    // 4. Reject bad CSV / re-import with Telangana (36) 1521/1522 split on ordC -> refund negative net test via CSV
    const ordC = await captureOnlineTestOrder(1);
    const rfC = await expectStatus(api("/api/payments/razorpay/refund", {
      token: context.tokens.customer,
      json: { orderId: ordC.orderId, reason: "Stage 2C.2E cancel refund settlement test" },
    }), 202, "initiate cancel refund for ordC");
    const rfCWebhook = JSON.stringify({
      event: "refund.processed",
      payload: {
        payment: { entity: { id: ordC.paymentId, order_id: ordC.rzpOrderId, amount: ordC.totalPaise, currency: "INR", status: "captured" } },
        refund: { entity: { id: rfC.payload.refund.providerRefundId, payment_id: ordC.paymentId, amount: ordC.totalPaise, currency: "INR", status: "processed" } },
      },
    });
    await expectStatus(api("/api/webhooks/razorpay", {
      body: rfCWebhook,
      headers: { "content-type": "application/json", "x-razorpay-signature": signed(webhookSecret, rfCWebhook) },
    }), 200, "process ordC refund via webhook");

    const csvText = [
      "settlement_id,settlement_utr,settlement_date,entity_id,type,order_id,amount_paise,fee_paise,tax_paise,supplier_gstin,tax_invoice_number,cgst_paise,sgst_paise",
      `setl_int_csv_3,UTRINTCSV003,${todayIst},${ordC.paymentId},payment,${ordC.rzpOrderId},${ordC.totalPaise},0,0,36AAHCR1234A1Z5,INV-TS-INT-03,0,0`,
      `setl_int_csv_3,UTRINTCSV003,${todayIst},${rfC.payload.refund.providerRefundId},refund,${ordC.rzpOrderId},${ordC.totalPaise},100,18,36AAHCR1234A1Z5,INV-TS-INT-03,9,9`,
    ].join("\n");
    const csvRes = await expectStatus(api("/api/admin/razorpay-settlements", {
      token: context.tokens.admin,
      json: { action: "manual_csv", csvText },
    }), 201, "import manual CSV batch with Telangana 36 CGST/SGST split");
    const csvSetl = csvRes.payload.imported[0].settlement;
    assert.equal(csvSetl.gstTaxMode, "provisional_cgst_sgst_1521_1522");
    assert.equal(csvSetl.netSettlementPaise, -118);

    await expectStatus(api(`/api/admin/razorpay-settlements/${csvSetl.id}/verify`, {
      token: context.tokens.admin,
      json: { idempotencyKey: "int-2c2e-ver-csv3", bankStatementRef: "HDFC-INT-CSV3", verificationDate: todayIst },
    }), 200, "verify negative net CSV batch (1521/1522 + Cr 1012)");

    // Final overview check: ordHold remains open & reconciled1110 === true
    const finalOverview = await expectStatus(api("/api/admin/razorpay-settlements", { token: context.tokens.admin }), 200, "load final Razorpay overview");
    assert.equal(finalOverview.payload.summary.reconciled1110, true);
    assert.ok(finalOverview.payload.summary.gl1110PlatformBalancePaise >= ordHold.totalPaise);
    assert.ok(finalOverview.payload.interEntity2200Summary.platformPayable2200Paise > 0);
  });

  await scenario("Medby Phase 2 & 3 HTTP APIs: catalog detail, suggestions, PIN availability, branch isolation, PO OCR, and ledger", async () => {
    const suggest = await expectStatus(api("/api/catalog/suggest?q=dolo&limit=5"), 200, "catalog suggest");
    assert.ok(Array.isArray(suggest.payload.suggestions));

    const firstCat = await expectStatus(api("/api/catalog?limit=1"), 200, "catalog default");
    const firstProdId = firstCat.payload.products[0]?.id;
    assert.ok(firstProdId > 0);
    assert.equal(firstCat.payload.page, 1);

    const pagedGeneric = await expectStatus(api("/api/catalog?searchMode=generic&q=paracetamol&page=1&pageSize=2"), 200, "catalog generic paginated");
    assert.equal(pagedGeneric.payload.searchMode, "generic");
    assert.equal(pagedGeneric.payload.pageSize, 2);

    const detail = await expectStatus(api(`/api/catalog/${firstProdId}`), 200, "catalog detail");
    assert.equal(detail.payload.policy.automaticSubstitution, false);
    assert.ok("clinicalInfo" in detail.payload);

    const compRes = await expectStatus(api(`/api/catalog/${firstProdId}/composition`), 200, "catalog composition endpoint");
    assert.equal(compRes.payload.medicineId, firstProdId);
    assert.ok(Array.isArray(compRes.payload.ingredients));

    const altRes = await expectStatus(api(`/api/catalog/${firstProdId}/alternatives`), 200, "catalog alternatives endpoint");
    assert.equal(altRes.payload.policy.automaticSubstitution, false);
    assert.ok(Array.isArray(altRes.payload.verifiedAlternatives));
    assert.ok(Array.isArray(altRes.payload.similarNonEquivalent));

    const packRes = await expectStatus(api(`/api/catalog/${firstProdId}/pack`), 200, "catalog pack endpoint");
    assert.equal(packRes.payload.medicineId, firstProdId);
    assert.ok(packRes.payload.packInfo.unitsPerPack >= 1);

    // Vendor catalogue match authorization & validation
    assert.equal((await api("/api/vendor/catalog/match", { method: "POST", token: context.tokens.customer, json: { query: firstCat.payload.products[0].name } })).response.status, 403);
    assert.equal((await api("/api/vendor/catalog/match", { method: "POST", token: context.tokens.vendor, json: {} })).response.status, 400);
    const vendorMatch = await expectStatus(
      api("/api/vendor/catalog/match", {
        method: "POST",
        token: context.tokens.vendor,
        json: { brandName: firstCat.payload.products[0].name, confirmProductId: firstProdId },
      }),
      200,
      "vendor catalog explicit match confirmation",
    );
    assert.equal(vendorMatch.payload.requiresExplicitConfirmation, true);
    assert.equal(vendorMatch.payload.autoPostAllowed, false);
    assert.equal(vendorMatch.payload.confirmedProductId, firstProdId);

    const detailPage = await api(`/medicines/${firstProdId}`);
    assert.equal(detailPage.response.status, 200);
    assert.match(detailPage.response.headers.get("permissions-policy") ?? "", /camera=\(self\)/);

    const branches = await expectStatus(api("/api/vendor/branches", { token: context.tokens.vendor }), 200, "list branches");
    assert.ok(branches.payload.branches.length >= 1);

    const newBranch = await expectStatus(
      api("/api/vendor/branches", {
        method: "POST",
        token: context.tokens.vendor,
        json: { action: "upsert_branch", name: "Hitech Branch", branchCode: "HT02", pincode: "500081", address: "Cyber Towers" },
      }),
      201,
      "create branch",
    );
    const createdBranchId = newBranch.payload.activeBranchId;
    assert.ok(createdBranchId > 0);

    // Rival vendor cannot modify vendor's branch
    await expectStatus(
      api("/api/vendor/branches", {
        method: "POST",
        token: context.tokens.vendorOperationalTwo,
        json: { action: "upsert_pincode", branchId: createdBranchId, pincode: "500082" },
      }),
      404,
      "cross-vendor branch write rejected",
    );

    // PO document upload & security isolation
    const poForm = new FormData();
    poForm.set("file", new Blob([png], { type: "image/png" }), "po-invoice.png");
    poForm.set("purpose", "purchase_order_document");
    const customerDeniedPo = await api("/api/documents", { method: "POST", token: context.tokens.customer, body: poForm });
    assert.equal(customerDeniedPo.response.status, 403);

    const vendorPoDoc = await expectStatus(
      api("/api/documents", { method: "POST", token: context.tokens.vendor, body: poForm }),
      201,
      "vendor upload PO doc",
    );
    const poDocId = vendorPoDoc.payload.document.id;
    context.medbyR2Objects = (context.medbyR2Objects ?? 0) + 1;
    assert.equal((await api(`/api/documents/${poDocId}`, { token: context.tokens.vendorOperationalTwo })).response.status, 404);

    const ocr = await expectStatus(
      api("/api/purchases/ocr", {
        method: "POST",
        token: context.tokens.vendor,
        json: {
          documentId: poDocId,
          extractedText: "Invoice No: MEDBY-OCR-1\nInvoice Date: 2026-12-06\nTest Med Batch MB1 Exp 12/2028 5 strips x 10 Rate 20.00 MRP 30.00 GST 12%",
        },
      }),
      200,
      "parse OCR PO",
    );
    assert.equal(ocr.payload.ocr.invoiceNumber, "MEDBY-OCR-1");
    assert.equal(ocr.payload.ocr.lines[0].totalUnits, 50);

    const ledgerRes = await expectStatus(api("/api/inventory/ledger?limit=20", { token: context.tokens.vendor }), 200, "branch ledger read");
    assert.ok(Array.isArray(ledgerRes.payload.ledger));
  });

  await scenario("Medby Group 4 Customer Website: PIN branch priority, search/suggestions, Rx clarification/resubmit, checkout idempotency, history & cancel guards", async () => {
    // 1. Create PIN-mapped operational branch offer via admin product + vendor inventory/purchase check
    const custAddrRes = await expectStatus(api("/api/customer/addresses", { token: context.tokens.customer }), 200, "load customer addresses for G4");
    const g4AddressId = custAddrRes.payload.addresses[0]?.id;
    assert.ok(g4AddressId > 0);

    // Search catalogue & suggestions (no inactive, exact brand match first, serviceableOnly filter with PIN 500081)
    const g4CatSearch = await expectStatus(api("/api/catalog?q=Synthetic&pincode=500081"), 200, "G4 catalog search with PIN 500081");
    assert.ok(Array.isArray(g4CatSearch.payload.products));
    assert.ok(g4CatSearch.payload.products.every((item) => item.active === true));

    const g4Suggest = await expectStatus(api("/api/catalog/suggest?q=Synthetic&searchMode=all"), 200, "G4 catalog suggestions");
    assert.ok(Array.isArray(g4Suggest.payload.suggestions));

    // Public inventory API now supports PIN code filtering & branch metadata without private location leaks
    const pubInvPin = await expectStatus(api("/api/inventory?pincode=500081"), 200, "G4 public inventory with PIN 500081");
    assert.ok(pubInvPin.payload.inventory.length >= 1);
    assert.equal(pubInvPin.payload.inventory[0].vendorAddress, undefined);
    const offerForOrder = pubInvPin.payload.inventory.find((item) => item.quantity >= 4);
    assert.ok(offerForOrder, "expected live stocked offer for G4 checkout");

    // 2. Customer uploads prescription -> pharmacist requests clearer copy -> customer replaces file -> pharmacist approves
    const rxUploadForm = new FormData();
    rxUploadForm.set("file", new Blob([png], { type: "image/png" }), "g4-blurry-rx.png");
    rxUploadForm.set("purpose", "prescription");
    const docBlurry = await expectStatus(api("/api/documents", { method: "POST", token: context.tokens.customer, body: rxUploadForm }), 201, "G4 upload initial Rx doc");
    context.medbyR2Objects = (context.medbyR2Objects ?? 0) + 1;

    const rxCreated = await expectStatus(
      api("/api/prescriptions", {
        token: context.tokens.customer,
        json: {
          vendorId: offerForOrder.vendorId,
          documentId: docBlurry.payload.document.id,
          patientName: "Group 4 Customer",
          patientAddress: custAddrRes.payload.addresses[0].address,
          prescriberName: "Dr. Meera Nair",
          prescribedOn: "2026-12-05",
        },
      }),
      201,
      "G4 create prescription",
    );
    const g4RxId = rxCreated.payload.prescription.id;
    assert.equal(rxCreated.payload.prescription.statusLabel, "Under Review");

    await expectStatus(
      api(`/api/prescriptions/${g4RxId}/review`, {
        token: context.tokens.vendor,
        json: { decision: "clarification_required", notes: "Signature edge clipped — upload clearer copy" },
      }),
      200,
      "pharmacist requests clearer Rx copy",
    );

    const rxClearForm = new FormData();
    rxClearForm.set("file", new Blob([png], { type: "image/png" }), "g4-clear-rx.png");
    rxClearForm.set("purpose", "prescription");
    const docClear = await expectStatus(api("/api/documents", { method: "POST", token: context.tokens.customer, body: rxClearForm }), 201, "G4 upload clearer Rx doc");
    context.medbyR2Objects = (context.medbyR2Objects ?? 0) + 1;

    const rxReplaced = await expectStatus(
      api("/api/prescriptions", {
        token: context.tokens.customer,
        json: {
          vendorId: offerForOrder.vendorId,
          documentId: docClear.payload.document.id,
          replacePrescriptionId: g4RxId,
          patientName: "Group 4 Customer",
          patientAddress: custAddrRes.payload.addresses[0].address,
          prescriberName: "Dr. Meera Nair",
          prescribedOn: "2026-12-05",
        },
      }),
      200,
      "G4 customer replaces clarified Rx before final review",
    );
    assert.equal(rxReplaced.payload.prescription.status, "uploaded");

    await expectStatus(
      api(`/api/prescriptions/${g4RxId}/review`, {
        token: context.tokens.vendor,
        json: { decision: "approved", notes: "Clear signature verified" },
      }),
      200,
      "pharmacist approves resubmitted Rx",
    );

    // 3. Customer checkout duplicate prevention (idempotencyKey + fingerprint check) & quantity boundary
    await expectStatus(
      api("/api/orders", {
        token: context.tokens.customer,
        json: {
          items: [{ inventoryId: offerForOrder.id, quantity: 9999 }],
          customerAddressId: g4AddressId,
          paymentMethod: "cod",
          deliveryMethod: "pickup",
          placeOfSupplyStateCode: "36",
        },
      }),
      400,
      "excess cart quantity rejected",
    );

    const g4CheckoutKey = `g4-http-idemp-${Date.now()}`;
    const orderPayload = {
      items: [{ inventoryId: offerForOrder.id, quantity: 1 }],
      customerAddressId: g4AddressId,
      ...(offerForOrder.branchId ? { branchId: offerForOrder.branchId } : {}),
      ...(offerForOrder.prescriptionRequired ? { prescriptionId: g4RxId } : {}),
      paymentMethod: "cod",
      deliveryMethod: "pickup",
      placeOfSupplyStateCode: "36",
      idempotencyKey: g4CheckoutKey,
    };
    const firstOrder = await expectStatus(
      api("/api/orders", { token: context.tokens.customer, json: orderPayload }),
      201,
      "G4 initial checkout order",
    );
    const g4OrderId = firstOrder.payload.order.id;

    // Duplicate retry with identical key + identical payload returns 200 duplicate without second deduction!
    const dupRetry = await expectStatus(
      api("/api/orders", { token: context.tokens.customer, json: orderPayload }),
      200,
      "G4 idempotent checkout retry returns existing order",
    );
    assert.equal(dupRetry.payload.duplicate, true);
    assert.equal(dupRetry.payload.order.id, g4OrderId);

    // Reusing same key for a different quantity is blocked with 409
    await expectStatus(
      api("/api/orders", {
        token: context.tokens.customer,
        json: { ...orderPayload, items: [{ inventoryId: offerForOrder.id, quantity: 2 }] },
      }),
      409,
      "mismatched idempotency payload rejected",
    );

    // 4. Customer order history, detail & pre-acceptance cancel transition
    const g4History = await expectStatus(
      api(`/api/customer/orders?q=${encodeURIComponent(firstOrder.payload.order.orderNumber)}`, { token: context.tokens.customer }),
      200,
      "G4 customer order history lookup",
    );
    assert.equal(g4History.payload.orders.length, 1);
    assert.equal(g4History.payload.orders[0].canCancel, true);

    const g4Detail = await expectStatus(api(`/api/customer/orders/${g4OrderId}`, { token: context.tokens.customer }), 200, "G4 customer order detail");
    assert.equal(g4Detail.payload.order.id, g4OrderId);
    assert.ok(g4Detail.payload.order.trackingEvents.length >= 1);

    await expectStatus(
      api(`/api/orders/${g4OrderId}/tracking`, {
        token: context.tokens.customer,
        json: { status: "cancelled", note: "Customer changed delivery schedule cleanly" },
      }),
      200,
      "G4 customer pre-acceptance cancellation releases committed COD stock",
    );
    const g4AfterCancel = await expectStatus(api(`/api/customer/orders/${g4OrderId}`, { token: context.tokens.customer }), 200, "G4 order detail after cancel");
    assert.equal(g4AfterCancel.payload.order.orderStatus, "cancelled");
    assert.equal(g4AfterCancel.payload.order.canCancel, false);
  });

  await scenario("Medby Group 5 Prescription Management: pharmacist review lock, clarification replace, order hold/release, access isolation & rejection stock release", async () => {
    const custAddrRes = await expectStatus(api("/api/customer/addresses", { token: context.tokens.customer }), 200, "G5 customer address lookup");
    const g5AddressId = custAddrRes.payload.addresses[0]?.id;
    assert.ok(g5AddressId > 0);
    const invRes = await expectStatus(api("/api/inventory?pincode=500081"), 200, "G5 public inventory lookup");
    const rxOffer = invRes.payload.inventory.find((item) => item.prescriptionRequired && item.availableQuantity >= 2 && item.vendorId === context.vendorId)
      ?? invRes.payload.inventory.find((item) => item.prescriptionRequired && item.availableQuantity >= 2);
    const otcOffer = invRes.payload.inventory.find((item) => !item.prescriptionRequired && item.availableQuantity >= 2 && item.vendorId === context.vendorId);
    assert.ok(rxOffer, "expected stocked Rx-required offer for Group 5 integration");
    assert.ok(otcOffer, "expected stocked OTC offer for Group 5 integration");
    const targetVendorId = rxOffer.vendorId;

    // 1. Document upload validation: reject spoofed PNG magic bytes / disallowed MIME
    const spoofForm = new FormData();
    spoofForm.set("file", new Blob(["not a real png image"], { type: "image/png" }), "spoof.png");
    spoofForm.set("purpose", "prescription");
    await expectStatus(api("/api/documents", { method: "POST", token: context.tokens.customer, body: spoofForm }), 400, "spoofed magic bytes rejected");

    const badMimeForm = new FormData();
    badMimeForm.set("file", new Blob(["plain text"], { type: "text/plain" }), "rx.txt");
    badMimeForm.set("purpose", "prescription");
    await expectStatus(api("/api/documents", { method: "POST", token: context.tokens.customer, body: badMimeForm }), 400, "disallowed MIME rejected");

    // 2. Clean customer withdrawal before review removes unlinked uploaded Rx and blocks deleted doc access
    const withdrawForm = new FormData();
    withdrawForm.set("file", new Blob([png], { type: "image/png" }), "g5-withdraw.png");
    withdrawForm.set("purpose", "prescription");
    const withdrawDoc = await expectStatus(api("/api/documents", { method: "POST", token: context.tokens.customer, body: withdrawForm }), 201, "upload draft Rx for withdraw");
    context.medbyR2Objects = (context.medbyR2Objects ?? 0) + 1;
    const withdrawRx = await expectStatus(
      api("/api/prescriptions", {
        token: context.tokens.customer,
        json: {
          vendorId: targetVendorId,
          documentId: withdrawDoc.payload.document.id,
          patientName: "G5 Withdraw Test",
          patientAddress: custAddrRes.payload.addresses[0].address,
          prescriberName: "Dr. Rao",
          prescribedOn: "2026-12-06",
        },
      }),
      201,
      "create withdrawable Rx",
    );
    await expectStatus(
      api(`/api/prescriptions?id=${withdrawRx.payload.prescription.id}`, { method: "DELETE", token: context.tokens.customer }),
      200,
      "customer withdraws unreviewed unlinked Rx",
    );
    await expectStatus(
      api(`/api/documents/${withdrawDoc.payload.document.id}`, { token: context.tokens.customer }),
      404,
      "deleted withdrawn doc is no longer served",
    );

    // 3. Upload valid Rx #1 -> submit -> place holding online Rx order -> check holds & isolation
    const f1 = new FormData();
    f1.set("file", new Blob([png], { type: "image/png" }), "g5-initial-rx.png");
    f1.set("purpose", "prescription");
    const doc1 = await expectStatus(api("/api/documents", { method: "POST", token: context.tokens.customer, body: f1 }), 201, "G5 upload initial Rx");
    context.medbyR2Objects = (context.medbyR2Objects ?? 0) + 1;
    const doc1Id = doc1.payload.document.id;

    const rx1Res = await expectStatus(
      api("/api/prescriptions", {
        token: context.tokens.customer,
        json: {
          vendorId: targetVendorId,
          documentId: doc1Id,
          patientName: "Group 5 Patient",
          patientAddress: custAddrRes.payload.addresses[0].address,
          prescriberName: "Dr. Kavya Nair",
          prescribedOn: "2026-12-06",
        },
      }),
      201,
      "G5 submit Rx #1",
    );
    const rx1Id = rx1Res.payload.prescription.id;
    const rx1Number = rx1Res.payload.prescription.prescriptionNumber;

    // Cross-customer, cross-vendor & non-pharmacist isolation
    await expectStatus(api(`/api/documents/${doc1Id}`, { token: context.tokens.customerTwo }), 404, "cross-customer Rx doc denied");
    await expectStatus(api(`/api/documents/${doc1Id}`, { token: context.tokens.vendorTwo }), 403, "unverified second vendor Rx doc denied");
    await expectStatus(api(`/api/documents/${doc1Id}`, { token: context.tokens.vendorOperationalTwo }), 404, "cross-vendor operational pharmacy Rx doc denied");
    await expectStatus(api(`/api/documents/${doc1Id}`, { token: context.tokens.vendorCounterStaff }), 403, "counter staff cannot access clinical Rx doc");
    await expectStatus(
      api(`/api/prescriptions/${rx1Id}/review`, { token: context.tokens.vendorCounterStaff, json: { decision: "approved" } }),
      403,
      "counter staff cannot clinically review Rx",
    );
    await expectStatus(
      api(`/api/prescriptions/${rx1Id}/review`, { token: context.tokens.customer, json: { decision: "approved" } }),
      403,
      "customer cannot self-approve Rx",
    );

    // Place holding online Rx order & OTC control order
    const heldOrderRes = await expectStatus(
      api("/api/orders", {
        token: context.tokens.customer,
        json: {
          items: [{ inventoryId: rxOffer.id, quantity: 1 }],
          customerAddressId: g5AddressId,
          ...(rxOffer.branchId ? { branchId: rxOffer.branchId } : {}),
          prescriptionId: rx1Id,
          paymentMethod: "online",
          deliveryMethod: "pickup",
          placeOfSupplyStateCode: "36",
          idempotencyKey: `g5-hold-${Date.now()}`,
        },
      }),
      201,
      "G5 place online Rx-holding order",
    );
    const heldOrderId = heldOrderRes.payload.order.id;
    assert.equal(heldOrderRes.payload.order.prescriptionStatus, "pending_review");

    // Fulfilment advance must fail with 409 while Rx is pending review
    await expectStatus(
      api(`/api/orders/${heldOrderId}/tracking`, { token: context.tokens.vendor, json: { status: "confirmed", note: "Attempt premature confirm" } }),
      409,
      "Rx hold blocks premature order confirmation",
    );

    // OTC order advances normally unaffected by Group 5 Rx gates
    const otcOrderRes = await expectStatus(
      api("/api/orders", {
        token: context.tokens.customer,
        json: {
          items: [{ inventoryId: otcOffer.id, quantity: 1 }],
          customerAddressId: g5AddressId,
          ...(otcOffer.branchId ? { branchId: otcOffer.branchId } : {}),
          paymentMethod: "cod",
          deliveryMethod: "pickup",
          placeOfSupplyStateCode: "36",
          idempotencyKey: `g5-otc-${Date.now()}`,
        },
      }),
      201,
      "G5 place OTC-only order",
    );
    await expectStatus(
      api(`/api/orders/${otcOrderRes.payload.order.id}/tracking`, { token: context.tokens.vendor, json: { status: "confirmed", note: "OTC unaffected" } }),
      200,
      "OTC order advances normally without Rx",
    );

    // 4. Verified pharmacist starts review -> requests clarification -> customer uploads replacement (old doc marked replaced -> 404) -> concurrent approval race (Promise.all)
    const startRes = await expectStatus(
      api(`/api/prescriptions/${rx1Id}/review`, { token: context.tokens.vendor, json: { action: "start_review" } }),
      200,
      "pharmacist starts clinical review",
    );
    assert.equal(startRes.payload.status, "under_review");

    // Short reason (<5 chars) rejected on clarification
    await expectStatus(
      api(`/api/prescriptions/${rx1Id}/review`, { token: context.tokens.vendor, json: { decision: "clarification_required", notes: "bad" } }),
      400,
      "short clarification reason rejected",
    );
    await expectStatus(
      api(`/api/prescriptions/${rx1Id}/review`, { token: context.tokens.vendor, json: { decision: "clarification_required", notes: "Doctor stamp cropped — please upload complete sheet" } }),
      200,
      "pharmacist requests clarification",
    );
    await expectStatus(
      api(`/api/orders/${heldOrderId}/tracking`, { token: context.tokens.vendor, json: { status: "confirmed", note: "Still under clarification" } }),
      409,
      "clarification keeps order hold enforced",
    );

    // Resubmit replacement document
    const f2 = new FormData();
    f2.set("file", new Blob([png], { type: "image/png" }), "g5-replacement-rx.png");
    f2.set("purpose", "prescription");
    const doc2 = await expectStatus(api("/api/documents", { method: "POST", token: context.tokens.customer, body: f2 }), 201, "G5 upload replacement Rx doc");
    context.medbyR2Objects = (context.medbyR2Objects ?? 0) + 1;
    const doc2Id = doc2.payload.document.id;

    await expectStatus(
      api("/api/prescriptions", {
        token: context.tokens.customer,
        json: {
          vendorId: targetVendorId,
          documentId: doc2Id,
          replacePrescriptionId: rx1Id,
          patientName: "Group 5 Patient",
          patientAddress: custAddrRes.payload.addresses[0].address,
          prescriberName: "Dr. Kavya Nair",
          prescribedOn: "2026-12-06",
        },
      }),
      200,
      "customer replaces clarified Rx",
    );
    // Old superseded doc must return 404 cleanly without breaking audit history
    await expectStatus(api(`/api/documents/${doc1Id}`, { token: context.tokens.customer }), 404, "replaced superseded doc removed from active downloads");

    // Concurrent duplicate review clicks: exactly 1 succeeds (200) and 1 fails (409)
    const [raceA, raceB] = await Promise.all([
      api(`/api/prescriptions/${rx1Id}/review`, { token: context.tokens.vendor, json: { decision: "approved", notes: "Approved first click" } }),
      api(`/api/prescriptions/${rx1Id}/review`, { token: context.tokens.vendor, json: { decision: "approved", notes: "Duplicate concurrent click" } }),
    ]);
    const raceStatuses = [raceA.status, raceB.status].sort((a, b) => a - b);
    assert.deepEqual(raceStatuses, [200, 409], "concurrent review decision must yield exactly one 200 and one 409");

    // Check Vendor Dashboard filtered query verifies summary, reviewHistory, linkedOrders, auditTimeline & replacement chain
    const dashRes = await expectStatus(
      api(`/api/prescriptions?status=approved&q=${encodeURIComponent(rx1Number)}`, { token: context.tokens.vendor }),
      200,
      "G5 vendor dashboard filtered search",
    );
    const listedRx1 = dashRes.payload.prescriptions.find((p) => p.id === rx1Id);
    assert.ok(listedRx1);
    assert.equal(listedRx1.replacedCount, 1);
    assert.ok(listedRx1.previousDocumentIds.includes(doc1Id));
    assert.equal(listedRx1.reviewHistory.length, 2);
    assert.equal(listedRx1.linkedOrders.length, 1);
    assert.equal(listedRx1.linkedOrders[0].prescriptionStatus, "approved");
    assert.ok(listedRx1.auditTimeline.length >= 4);

    // Release online reservation on approved unpaid holding order before checking post-reject inventory baseline
    await expectStatus(
      api(`/api/orders/${heldOrderId}/tracking`, {
        token: context.tokens.vendor,
        json: { status: "cancelled", note: "Release unpaid approved Rx order reservation after G5 check" },
      }),
      200,
      "cancel approved unpaid Rx order",
    );

    // 5. Reject second Rx linked to reserved online order -> order cancelled + stock reservation released!
    const stockBeforeRes = await expectStatus(api("/api/inventory?pincode=500081"), 200, "stock before rejected Rx order");
    const offerBeforeReject = stockBeforeRes.payload.inventory.find((item) => item.id === rxOffer.id);
    const availBeforeReject = offerBeforeReject.availableQuantity;

    const f3 = new FormData();
    f3.set("file", new Blob([png], { type: "image/png" }), "g5-reject-rx.png");
    f3.set("purpose", "prescription");
    const doc3 = await expectStatus(api("/api/documents", { method: "POST", token: context.tokens.customer, body: f3 }), 201, "G5 upload Rx #2");
    context.medbyR2Objects = (context.medbyR2Objects ?? 0) + 1;
    const rx2Res = await expectStatus(
      api("/api/prescriptions", {
        token: context.tokens.customer,
        json: {
          vendorId: targetVendorId,
          documentId: doc3.payload.document.id,
          patientName: "Group 5 Rejected",
          patientAddress: custAddrRes.payload.addresses[0].address,
          prescriberName: "Dr. Unknown",
          prescribedOn: "2026-12-06",
        },
      }),
      201,
      "G5 create Rx #2",
    );
    const rx2Id = rx2Res.payload.prescription.id;
    const rejOrder = await expectStatus(
      api("/api/orders", {
        token: context.tokens.customer,
        json: {
          items: [{ inventoryId: rxOffer.id, quantity: 1 }],
          customerAddressId: g5AddressId,
          ...(rxOffer.branchId ? { branchId: rxOffer.branchId } : {}),
          prescriptionId: rx2Id,
          paymentMethod: "online",
          deliveryMethod: "pickup",
          placeOfSupplyStateCode: "36",
          idempotencyKey: `g5-rej-${Date.now()}`,
        },
      }),
      201,
      "G5 place online Rx order #2",
    );

    await expectStatus(
      api(`/api/prescriptions/${rx2Id}/review`, { token: context.tokens.vendor, json: { decision: "rejected", notes: "Invalid schedule H prescription signature" } }),
      200,
      "pharmacist rejects Rx #2 and releases reserved stock",
    );
    const rejOrderDetail = await expectStatus(
      api(`/api/customer/orders/${rejOrder.payload.order.id}`, { token: context.tokens.customer }),
      200,
      "verify rejected Rx order cancelled",
    );
    assert.equal(rejOrderDetail.payload.order.orderStatus, "cancelled");
    assert.equal(rejOrderDetail.payload.order.prescriptionStatus, "rejected");

    const stockAfterRes = await expectStatus(api("/api/inventory?pincode=500081"), 200, "stock after rejected Rx order");
    const offerAfterReject = stockAfterRes.payload.inventory.find((item) => item.id === rxOffer.id);
    assert.equal(offerAfterReject.availableQuantity, availBeforeReject, "rejected Rx must release reservation back to sellable stock");
  });

  await scenario("Medby Group 6 Staging Readiness & Cross-Module E2E Verification: runtime health, catalog-to-POS/order/Rx-audit parity & gl_enabled=0", async () => {
    const runtimeRes = await expectStatus(api("/api/runtime"), 200, "staging runtime readiness probe");
    assert.equal(runtimeRes.payload.stage, "integration");
    assert.equal(typeof runtimeRes.payload.integrations.payments, "boolean");
    assert.equal(typeof runtimeRes.payload.integrations.paymentWebhooks, "boolean");

    const catCheck = await expectStatus(api("/api/catalog?q=Synthetic&pincode=500081"), 200, "G6 E2E catalog check");
    assert.ok(catCheck.payload.products.length >= 1);

    const ledgerRes = await expectStatus(api("/api/inventory/ledger?limit=15", { token: context.tokens.vendor }), 200, "G6 E2E stock ledger invariants");
    assert.ok(Array.isArray(ledgerRes.payload.ledger));
    for (const entry of ledgerRes.payload.ledger) {
      if (entry.availableAfter !== null && entry.availableAfter !== undefined) {
        assert.equal(entry.availableAfter, entry.physicalAfter - entry.reservedAfter);
        assert.ok(entry.availableAfter >= 0);
      }
    }

    const rxDash = await expectStatus(api("/api/prescriptions", { token: context.tokens.vendor }), 200, "G6 E2E pharmacist dashboard readiness");
    assert.ok(rxDash.payload.summary && typeof rxDash.payload.summary.total === "number");
    assert.equal(rxDash.payload.viewer?.isVerifiedPharmacist, true);
  });

  await scenario("post-run D1 and R2 inspection proves transactional side effects", async () => {
    const evidence = await inspectPersistence(context);
    assert.equal(evidence.migrationCount, migrationCount);
    assert.equal(evidence.recoveredProfileCount, 0);
    assert.equal(evidence.recoveredTestAccountCount, 0);
    assert.equal(evidence.identityRaceProfileCount, 2);
    assert.equal(evidence.identityRaceVendorCount, 2);
    assert.deepEqual(evidence.identityRaceAuthUsers.sort(), context.identityRaceWinners.sort());
    assert.deepEqual({ ...evidence.vendorRegistration }, {
      id: 2,
      businessName: "P1 Integration Pharmacy",
      address: "P1 private legal location",
      latitude: "17.431800",
      longitude: "78.407300",
      approvalStatus: "pending",
      complianceStatus: "pending",
      licenceNumber: "DL-P1-INTEGRATION",
      licenceStatus: "pending",
    });
    assert.equal(evidence.vendorRegistrationAuditCount, 1);
    assert.equal(evidence.vendorDraftAuditCount, 2);
    assert.equal(evidence.returnedInventoryQuantity, 0);
    assert.equal(evidence.supplierReturn.debitNoteNumber.startsWith("DN-"), true);
    assert.equal(evidence.supplierReturn.totalPaise, 2_100);
    assert.deepEqual(evidence.supplierReturnLedgerAccounts, ["ACCOUNTS_PAYABLE", "GST_INPUT", "PURCHASE_RETURNS"]);
    assert.deepEqual(evidence.supplierReturnMovements.map((row) => ({ ...row })), [
      { movementType: "supplier_return", quantityDelta: -2, balanceAfter: 3 },
    ]);
    assert.equal(evidence.supplierReturnAuditCount, 1);
    assert.deepEqual({ ...evidence.purchaseReturnSummary }, {
      returnCount: 2,
      returnedQuantity: 5,
      stockMovementCount: 2,
      ledgerEntryCount: 6,
      auditEventCount: 2,
    });
    assert.deepEqual({ ...evidence.inventoryAdjustment }, {
      id: evidence.inventoryAdjustment.id,
      quantityBefore: 50,
      quantityDelta: 2,
      balanceAfter: 52,
      reasonCode: "found_stock",
      sourceType: "manual",
    });
    assert.deepEqual({ ...evidence.inventoryCount }, {
      id: evidence.inventoryCount.id,
      lineCount: 1,
      varianceLineCount: 1,
      netVarianceQuantity: -1,
      countedQuantity: 51,
      varianceQuantity: -1,
    });
    assert.deepEqual(evidence.inventoryReconciliationMovements.map((row) => ({ ...row })), [
      { movementType: "inventory_adjustment", quantityDelta: 2, balanceAfter: 52 },
      { movementType: "cycle_count_adjustment", quantityDelta: -1, balanceAfter: 51 },
    ]);
    assert.deepEqual(evidence.inventoryReconciliationAuditActions, ["inventory.adjustment.completed", "inventory.count.completed"]);
    assert.deepEqual({ ...evidence.inventoryEvidenceImmutability }, {
      adjustmentUpdateGuard: 1,
      adjustmentDeleteGuard: 1,
      countSessionUpdateGuard: 1,
      countSessionDeleteGuard: 1,
      countLineUpdateGuard: 1,
      countLineDeleteGuard: 1,
    });
    assert.deepEqual(evidence.reservations, {
      [context.successfulOrderId]: "committed",
      [context.failedOrderId]: "released",
      [context.cancelledOrderId]: "released",
      [context.rejectedOrderId]: "released",
      [context.expiredOrderId]: "expired",
      [context.abandonedOrderId]: "expired",
    });
    assert.equal(evidence.onlineSaleLedgerCount, 1);
    assert.deepEqual({ ...evidence.paymentRefund }, {
      id: evidence.paymentRefund.id,
      status: "processed",
      providerPaymentId: `pay_p009_refundretry_${context.successfulOrderId}_${evidence.paymentRefund.amountPaise}`,
      providerRefundId: `rfnd_p009_${context.successfulOrderId}`,
      amountPaise: evidence.paymentRefund.amountPaise,
      salesReturnId: evidence.paymentRefund.salesReturnId,
    });
    assert.deepEqual({ ...evidence.refundGuards }, { mismatchedInsert: true, invalidTransition: true, deleteForbidden: true });
    assert.equal(evidence.refundSalesReturn.status, "completed");
    assert.match(evidence.refundSalesReturn.creditNoteNumber, /^CN-/);
    assert.equal(evidence.refundSalesReturn.refundPaise, evidence.paymentRefund.amountPaise);
    assert.deepEqual({ ...evidence.refundItemSummary }, { lineCount: 1, quantity: 2, amountPaise: evidence.paymentRefund.amountPaise });
    assert.deepEqual(evidence.refundLedgerAccounts.map((row) => ({ ...row })), [
      { accountCode: "CUSTOMER_ADVANCES", debitPaise: evidence.paymentRefund.amountPaise, creditPaise: 0 },
      { accountCode: "RAZORPAY_CLEARING", debitPaise: 0, creditPaise: evidence.paymentRefund.amountPaise },
    ]);
    assert.deepEqual(evidence.refundStockMovements.map((row) => ({ ...row })), [
      { movementType: "payment_refund_restore", quantityDelta: 2 },
    ]);
    assert.deepEqual(evidence.refundDeliveryEvents, ["refund_requested", "refund_failed", "refund_retry", "refund_processed"]);
    assert.equal(evidence.refundAuditActions.filter((action) => action === "payment.refund_requested").length, 1);
    assert.equal(evidence.refundAuditActions.filter((action) => action === "payment.refund_failed").length, 1);
    assert.equal(evidence.refundAuditActions.filter((action) => action === "payment.refund_retried").length, 1);
    assert.equal(evidence.refundAuditActions.filter((action) => action === "payment.refund_processed").length, 1);
    assert.equal(evidence.refundNotificationCount, 1);
    assert.equal(evidence.refundTriggerCount, 3);
    assert.deepEqual({ ...evidence.vendorNotificationLifecycle }, {
      lifecycleStatus: "resolved",
      version: 4,
      readAt: evidence.vendorNotificationLifecycle.readAt,
      acknowledgedAt: evidence.vendorNotificationLifecycle.acknowledgedAt,
      snoozedUntil: null,
      resolvedAt: evidence.vendorNotificationLifecycle.resolvedAt,
      resolutionReason: "P503 replacement stock ordered",
    });
    assert.ok(evidence.vendorNotificationLifecycle.readAt);
    assert.ok(evidence.vendorNotificationLifecycle.acknowledgedAt);
    assert.ok(evidence.vendorNotificationLifecycle.resolvedAt);
    assert.deepEqual({ ...evidence.vendorNotificationReplacement }, {
      totalCount: 2,
      resolvedCount: 1,
      activeCount: 1,
      activeId: context.vendorNotificationReplacementId,
    });
    assert.deepEqual(evidence.vendorNotificationAuditActions, [
      "notification.read",
      "notification.acknowledge",
      "notification.snooze",
      "notification.resolve",
    ]);
    assert.equal(evidence.manufacturerMigrationAudit.sourceRows, evidence.manufacturerMigrationAudit.importedRows);
    assert.equal(evidence.manufacturerMigrationAudit.rejectedRows, 0);
    assert.deepEqual({ ...evidence.manufacturerState }, { status: "merged", mergedIntoManufacturerId: context.manufacturerTargetId });
    assert.equal(evidence.manufacturerProduct.manufacturerId, context.manufacturerTargetId);
    assert.ok(evidence.manufacturerAliases.some((alias) => alias.aliasName === "P205 Integration Manufacturer"));
    assert.ok(evidence.manufacturerAliases.some((alias) => alias.aliasName === "P205 Renamed Manufacturer"));
    assert.deepEqual(evidence.manufacturerRequests.map((request) => request.status), ["approved", "approved", "approved"]);
    assert.equal(evidence.manufacturerEventCount, 3);
    assert.ok(evidence.manufacturerAuditCount >= 6);
    assert.deepEqual({ ...evidence.manufacturerGuards }, { directInsert: true, cyclicState: true, aliasDelete: true, eventUpdate: true });
    assert.deepEqual({ ...evidence.onlineInvoice }, {
      id: context.invoiceId,
      invoiceNumber: evidence.onlineInvoice.invoiceNumber,
      sourceNumber: evidence.onlineInvoice.sourceNumber,
      sourceType: "online_order",
      snapshotVersion: 1,
      grossPaise: evidence.onlineInvoice.grossPaise,
      discountPaise: evidence.onlineInvoice.discountPaise,
      subtotalPaise: evidence.onlineInvoice.subtotalPaise,
      cgstPaise: evidence.onlineInvoice.cgstPaise,
      sgstPaise: evidence.onlineInvoice.sgstPaise,
      igstPaise: evidence.onlineInvoice.igstPaise,
      deliveryFeePaise: evidence.onlineInvoice.deliveryFeePaise,
      totalPaise: evidence.onlineInvoice.totalPaise,
      lineCount: 1,
      lineTaxablePaise: evidence.onlineInvoice.subtotalPaise,
      lineTotalPaise: evidence.onlineInvoice.totalPaise - evidence.onlineInvoice.deliveryFeePaise,
    });
    assert.match(evidence.onlineInvoice.invoiceNumber, /^GST-/);
    assert.deepEqual({ ...evidence.invoiceGuards }, { updateHeader: true, deleteHeader: true, updateLine: true, deleteLine: true, forgedLine: true });
    assert.equal(evidence.offlineSale.id, context.offlineSaleId);
    assert.match(evidence.offlineSale.saleNumber, /^POS-/);
    assert.match(evidence.offlineSale.invoiceNumber, /^GST-POS-/);
    assert.equal(evidence.offlineSale.invoiceLineCount, 3);
    assert.equal(evidence.offlineSale.invoiceLineTotalPaise, evidence.offlineSale.totalPaise);
    assert.equal(evidence.offlineSale.grossPaise - evidence.offlineSale.discountPaise, evidence.offlineSale.subtotalPaise);
    assert.equal(evidence.offlineSale.subtotalPaise + evidence.offlineSale.taxPaise, evidence.offlineSale.totalPaise);
    assert.deepEqual(evidence.offlineSaleItems.map((row) => ({ batchNumber: row.batchNumber, quantity: row.quantity })), [
      { batchNumber: "P304-OTC-EARLY", quantity: 18 },
      { batchNumber: "P304-OTC-LATE", quantity: 1 },
      { batchNumber: "P304-OTC-SECOND", quantity: 2 },
    ]);
    assert.deepEqual(evidence.offlineSaleStock.map((row) => ({ ...row })), [
      { id: 900030, quantity: 2, reservedQuantity: 2 },
      { id: 900031, quantity: 19, reservedQuantity: 0 },
      { id: 900033, quantity: 8, reservedQuantity: 0 },
    ]);
    assert.deepEqual(evidence.offlineSaleMovements.map((row) => ({ ...row })), [
      { inventoryId: 900030, quantityDelta: -18, balanceAfter: 2 },
      { inventoryId: 900031, quantityDelta: -1, balanceAfter: 19 },
      { inventoryId: 900033, quantityDelta: -2, balanceAfter: 8 },
    ]);
    assert.equal(evidence.offlineSaleLedger.reduce((sum, row) => sum + row.debitPaise, 0), evidence.offlineSale.totalPaise);
    assert.equal(evidence.offlineSaleLedger.reduce((sum, row) => sum + row.creditPaise, 0), evidence.offlineSale.totalPaise);
    assert.equal(evidence.offlineSaleEventCount, 1);
    assert.equal(evidence.offlineRxSale.offlinePrescriptionId, context.offlinePrescriptionId);
    assert.equal(evidence.offlineRxSale.igstPaise > 0, true);
    assert.equal(evidence.offlineRxSale.cgstPaise, 0);
    assert.equal(evidence.offlineRxSale.sgstPaise, 0);
    assert.deepEqual({ ...evidence.offlineRxInventory }, { quantity: 8, reservedQuantity: 0 });
    assert.deepEqual({ ...evidence.offlineRxEvidence }, {
      statutoryCount: 1,
      eventCount: 1,
      prescriptionAuditCount: 2,
      failedCaptureCount: 0,
      expiredVendorSaleCount: 0,
    });
    assert.deepEqual({ ...evidence.offlinePrescriptionDocument }, {
      vendorId: context.vendorId,
      purpose: "offline_prescription",
      sizeBytes: png.byteLength,
      status: "active",
    });
    assert.equal(evidence.inventory.quantity, 99, "the delivery-proof COD fixture commits one physical unit");
    assert.equal(evidence.inventory.reservedQuantity, 0);
    assert.equal(evidence.rxInventory.reservedQuantity, 0);
    assert.equal(evidence.recoveryTotals.ordersReleased, 1);
    assert.equal(evidence.recoveryTotals.reservationsReleased, 2);
    assert.equal(evidence.document.sizeBytes, png.byteLength);
    assert.equal(evidence.document.mimeType, "image/png");
    assert.equal(evidence.document.sha256, "431ced6916a2a21a156e38701afe55bbd7f88969fbbfc56d7fe099d47f265460");
    assert.equal(evidence.document.status, "active");
    assert.equal(evidence.documentMetadataFailures, 0);
    assert.equal(evidence.r2PayloadCount, context.objectsBefore + 1 + (context.stage1cR2Objects ?? 0) + (context.medbyR2Objects ?? 0));
    assert.equal(evidence.glFoundation.coaCount, 77);
    assert.equal(evidence.glFoundation.coaGroupCount, 23);
    assert.equal(
      evidence.glFoundation.sequenceLastValue,
      2 + evidence.procurementGl.journalCount + evidence.salesGl.journalCount + evidence.stage2c2dCod.platformJournalCount,
    );
    assert.equal(evidence.procurementGl.journalCount, 6);
    assert.ok(evidence.salesGl.journalCount >= 18);
    assert.equal(evidence.salesGl.refundPayoutImmutable, true);
    assert.ok(evidence.salesGl.gstEvents.some((g) => g.taxEvent === "sale_invoice"));
    assert.ok(evidence.salesGl.gstEvents.some((g) => g.taxEvent === "credit_note_sale"));
    assert.ok(evidence.salesGl.accountSums["2200"]?.debitPaise > 0 && evidence.salesGl.accountSums["2200"]?.creditPaise > 0);
    assert.equal(evidence.salesGl.accountSums["1110"] ?? null, null, "1110 must reside in platform scope per RZP-OD-03");
    assert.ok(evidence.stage2c2eSettlement.platformAccountSums["1110"]?.debitPaise > 0 && evidence.stage2c2eSettlement.platformAccountSums["1110"]?.creditPaise > 0);
    assert.ok(evidence.stage2c2eSettlement.platformAccountSums["1012"]?.debitPaise > 0 && evidence.stage2c2eSettlement.platformAccountSums["1012"]?.creditPaise > 0);
    assert.ok(evidence.stage2c2eSettlement.platformAccountSums["5310"]?.debitPaise > 0);
    assert.ok(evidence.stage2c2eSettlement.platformAccountSums["1521"]?.debitPaise === 9);
    assert.ok(evidence.stage2c2eSettlement.platformAccountSums["1522"]?.debitPaise === 9);
    assert.ok(evidence.stage2c2eSettlement.platformAccountSums["1523"]?.debitPaise > 0);
    assert.equal(evidence.stage2c2eSettlement.verifiedSettlementCount, 3);
    assert.equal(evidence.stage2c2eSettlement.unbalancedPlatformJournals, 0);
    assert.equal(evidence.stage2c2eSettlement.duplicateSettlements, 0);
    assert.equal(evidence.stage2c2eSettlement.duplicateSettledItems, 0);
    assert.ok(evidence.stage2c2eSettlement.gstRows.length === 3);
    assert.ok(evidence.stage2c2eSettlement.gstRows.every((g) => g.direction === "input" && g.taxEvent === "expense_itc" && g.itcEligibility === "provisional"));
    assert.equal(evidence.stage2c2eSettlement.config.platformStateCode, "36");
    assert.equal(evidence.stage2c2eSettlement.config.autoSyncEnabled, 0);
    assert.deepEqual({ ...evidence.stage2c2eSettlement.guards }, {
      directFinalInsertBlocked: true,
      verifiedImmutable: true,
      noDelete: true,
      excNoDelete: true,
    });
    assert.ok(evidence.salesGl.accountSums["2110"]?.debitPaise > 0 && evidence.salesGl.accountSums["2110"]?.creditPaise > 0);
    assert.equal(evidence.salesGl.accountSums["2110"]?.debitPaise, evidence.salesGl.accountSums["2110"]?.creditPaise);
    assert.ok(evidence.salesGl.accountSums["4110"]?.creditPaise > 0);
    assert.ok(evidence.salesGl.accountSums["4120"]?.creditPaise > 0);
    assert.ok(evidence.salesGl.accountSums["1210"]?.debitPaise > 0);
    assert.equal(evidence.salesGl.accountSums["1210"]?.debitPaise, evidence.salesGl.accountSums["1210"]?.creditPaise);
    assert.ok(evidence.salesGl.accountSums["2120"]?.debitPaise > 0);
    assert.equal(evidence.salesGl.accountSums["2120"]?.debitPaise, evidence.salesGl.accountSums["2120"]?.creditPaise);
    assert.ok(evidence.salesGl.accountSums["5011"]?.debitPaise > 0);
    assert.ok(evidence.salesGl.accountSums["5110"]?.debitPaise > 0);
    assert.deepEqual({ ...evidence.salesGl.codOrderStatus }, { deliveryStatus: "delivered", paymentStatus: "paid" });
    assert.equal(evidence.stage2c2dCod.prohibitedCoaCount, 0, "prohibitedCoaCount");
    assert.deepEqual({ ...evidence.stage2c2dCod.defaultPolicy }, {
      maxCodCustodyPaise: 2500000,
      maxRemittanceAgeHours: 48,
      autoBlockDispatch: 0,
    });
    assert.equal(evidence.stage2c2dCod.unbalancedPlatformJournals, 0, "unbalancedPlatformJournals");
    assert.ok(evidence.stage2c2dCod.clearing2200.vendorDebitPaise > 0);
    assert.equal(evidence.stage2c2dCod.clearing2200.vendorDebitPaise, evidence.stage2c2dCod.clearing2200.platformCreditPaise, "clearing2200 balance");
    assert.equal(evidence.stage2c2dCod.uses1013InCodRemittances, 0, "uses1013InCodRemittances");
    assert.equal(evidence.stage2c2dCod.negative1120Riders, 0, "negative1120Riders");
    assert.equal(evidence.stage2c2dCod.unreconciled1120Riders, 0, "unreconciled1120Riders");
    assert.equal(evidence.stage2c2dCod.duplicateCollectionOrders, 0, "duplicateCollectionOrders");
    assert.ok(evidence.stage2c2dCod.excessAuditLogs >= 1);
    assert.deepEqual({ ...evidence.stage2c2dCod.pickupCodCollection }, {
      accountingMode: "gl",
      deliveryMethod: "pickup",
      status: "vendor_self_collected",
      agentId: null,
      platformJournalEntryId: null,
    });
    assert.deepEqual({ ...evidence.stage2c2dCod.guards }, {
      collectionImmutable: true,
      selfVerifyBlocked: true,
      excessVerifyBlocked: true,
      refundRiderBlocked: true,
    });
    assert.deepEqual({ ...evidence.stage2c2cConcurrency.mixInventory }, {
      quantity: 1,
      freeQuantity: 1,
      reservedQuantity: 0,
      reservedFreeQuantity: 0,
    });
    assert.equal(evidence.stage2c2cConcurrency.mixOrderCount, 1);
    assert.equal(evidence.stage2c2cConcurrency.mixTotalOrderCount, 2);
    assert.deepEqual({ ...evidence.stage2c2cConcurrency.mixWinningOrderItem }, {
      quantity: 3,
      paidQuantity: 2,
      freeQuantity: 1,
      costPaise: 20000,
    });
    assert.deepEqual({ ...evidence.stage2c2cConcurrency.mixWinningReservation }, {
      status: "committed",
      quantity: 3,
      paidQuantity: 2,
      freeQuantity: 1,
    });
    assert.deepEqual({ ...evidence.stage2c2cConcurrency.mixSubReservation }, {
      status: "released",
      quantity: 1,
      paidQuantity: 0,
      freeQuantity: 1,
    });
    assert.deepEqual({ ...evidence.stage2c2cConcurrency.mixWinningDeliveryCogs }, {
      cogsDebitPaise: 20000,
      invCreditPaise: 20000,
    });
    assert.equal(
      evidence.stage2c2cConcurrency.creditSale1.collectionsPaise + evidence.stage2c2cConcurrency.creditSale1.returnOffsetPaise,
      evidence.stage2c2cConcurrency.creditSale1.totalPaise,
    );
    assert.ok(
      evidence.stage2c2cConcurrency.creditSale1.collectionCount + evidence.stage2c2cConcurrency.creditSale1.returnCount >= 1,
    );
    assert.equal(
      evidence.stage2c2cConcurrency.creditSale2.collectionsPaise + evidence.stage2c2cConcurrency.creditSale2.returnOffsetPaise,
      evidence.stage2c2cConcurrency.creditSale2.totalPaise,
    );
    assert.equal(evidence.stage2c2cConcurrency.creditSale2.returnOffsetPaise, 500);
    assert.equal(evidence.stage2c2cConcurrency.unbalancedVendorJournals, 0);
    assert.equal(evidence.procurementGl.ledgerEntriesTotal, context.stage2c2bLedgerBefore);
    assert.equal(evidence.procurementGl.cutoverLocked, true);
    assert.equal(evidence.procurementGl.gstImmutable, true);
    assert.deepEqual(evidence.procurementGl.accountSums["1310"], { debitPaise: 220000, creditPaise: 20000 });
    assert.deepEqual(evidence.procurementGl.accountSums["1521"], { debitPaise: 10800, creditPaise: 1200 });
    assert.deepEqual(evidence.procurementGl.accountSums["1522"], { debitPaise: 10800, creditPaise: 1200 });
    assert.deepEqual(evidence.procurementGl.accountSums["1523"], { debitPaise: 2000, creditPaise: 0 });
    assert.deepEqual(evidence.procurementGl.accountSums["2011"], { debitPaise: 72400, creditPaise: 243600 });
    assert.equal(evidence.procurementGl.accountSums["1013"]?.creditPaise, 50000);
    assert.equal(evidence.procurementGl.gstRows.length, 5);
    assert.ok(evidence.procurementGl.gstRows.every((g) => g.direction === "input" && g.itcEligibility === "provisional"));
    assert.deepEqual({ ...evidence.glFoundation.journalGuards }, {
      directPostedBlocked: true,
      headerUpdateBlocked: true,
      lineUpdateBlocked: true,
      auditDeleteBlocked: true,
      openingBalanceDirectPostedBlocked: true,
      gstLateInsertBlocked: true,
    });
    assert.deepEqual({ ...evidence.glFoundation.vendorJournal }, {
      id: context.glVendorJournalId,
      status: "reversed",
      reversedByJournalId: context.glVendorReversalId,
      totalDebitPaise: 25000,
      totalCreditPaise: 25000,
    });
    assert.deepEqual({ ...evidence.glFoundation.vendorReversal }, {
      id: context.glVendorReversalId,
      status: "posted",
      reversesJournalId: context.glVendorJournalId,
      totalDebitPaise: 25000,
      totalCreditPaise: 25000,
    });
  });
}
