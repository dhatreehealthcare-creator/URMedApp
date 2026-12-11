import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isWorkspaceRoleAuthorized } from "../lib/role-access.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("each role has a dedicated route wired to its exact protected workspace", () => {
  for (const role of ["vendor", "customer", "admin", "delivery"]) {
    const page = read(`../app/${role}/page.tsx`);
    assert.match(page, new RegExp(`<ProtectedRoleRoute role=["']${role}["']`));
  }
});

test("workspace authorization requires exact active role and completed vendor onboarding", () => {
  for (const role of ["admin", "delivery"]) {
    assert.equal(isWorkspaceRoleAuthorized({ role, status: "active", emailVerified: true, phoneVerified: true, vendorAccessStatus: null }, role), true);
    assert.equal(isWorkspaceRoleAuthorized({ role, status: "inactive", emailVerified: true, phoneVerified: true, vendorAccessStatus: null }, role), false);
  }
  assert.equal(isWorkspaceRoleAuthorized({ role: "customer", status: "active", emailVerified: true, phoneVerified: true, vendorAccessStatus: null }, "customer"), true);
  assert.equal(isWorkspaceRoleAuthorized({ role: "customer", status: "active", emailVerified: false, phoneVerified: true, vendorAccessStatus: null }, "customer"), false);
  assert.equal(isWorkspaceRoleAuthorized({ role: "customer", status: "active", emailVerified: true, phoneVerified: false, vendorAccessStatus: null }, "customer"), false);
  assert.equal(isWorkspaceRoleAuthorized({ role: "vendor", status: "active", emailVerified: true, phoneVerified: true, vendorAccessStatus: "operational" }, "vendor"), true);
  assert.equal(isWorkspaceRoleAuthorized({ role: "vendor", status: "active", emailVerified: true, phoneVerified: true, vendorAccessStatus: "registration_draft" }, "vendor"), false);
  assert.equal(isWorkspaceRoleAuthorized({ role: "vendor", status: "active", emailVerified: true, phoneVerified: true, vendorAccessStatus: "review_pending" }, "vendor"), false);
  assert.equal(isWorkspaceRoleAuthorized({ role: "customer", status: "active", emailVerified: true, phoneVerified: true, vendorAccessStatus: null }, "admin"), false);
  assert.equal(isWorkspaceRoleAuthorized({ role: "admin", status: "active", emailVerified: true, phoneVerified: true, vendorAccessStatus: null }, "vendor"), false);
  assert.equal(isWorkspaceRoleAuthorized(null, "delivery"), false);
});

test("the shared route gate mounts workspace content only after exact-role authorization", () => {
  const gate = read("../app/protected-role-route.tsx");
  assert.match(gate, /const authorized = isWorkspaceRoleAuthorized\(profile, role\)/);
  assert.match(gate, /setProfile\(isRoleSessionAuthorized\(nextProfile, role\) \? nextProfile : null\)/);
  assert.match(gate, /role === "vendor" && !authorized/);
  assert.match(gate, /role === "customer" && !authorized/);
  assert.match(gate, /<VendorSetup registrationMode/);
  assert.match(gate, /<AuthPanel role=\{role\} onProfileChange=\{updateProfile\}/);
  // Signed-out visitors may browse as a customer guest; nobody else gets a workspace without authorization.
  assert.match(gate, /const guestCustomer = role === "customer" && !sessionAuthorized;/);
  assert.match(gate, /\(authorized \|\| guestCustomer\) && \(role === "delivery"/);
  assert.match(gate, /guestMode=\{guestCustomer\}/);
  assert.match(gate, /<RequirementsPortal\s[^>]*?initialRole=\{role\}/);
  assert.match(gate, /<DeliveryOperationsCenter onViewChange=\{setRiderView\} view=\{riderView\} \/>/);
});

test("admin and delivery are login-only while public profile creation remains customer/vendor only", () => {
  const authPanel = read("../app/auth-panel.tsx");
  const profileRoute = read("../app/api/auth/profile/route.ts");
  assert.match(authPanel, /role === "admin" \|\| role === "delivery"/);
  assert.match(authPanel, /!provisionedRole/);
  assert.match(profileRoute, /new Set\(\["customer", "vendor"\]\)/);
});

test("the production role switch and duplicate delivery login are removed", () => {
  const home = read("../app/page.tsx");
  const portal = read("../app/requirements-portal.tsx");
  const delivery = read("../app/delivery-workspace.tsx");
  const styles = read("../app/globals.css");

  assert.match(home, /href="\/vendor"/);
  assert.match(home, /href="\/customer"/);
  assert.doesNotMatch(home, /setMode|AppMode|RequirementsPortal|DeliveryOperationsCenter/);
  assert.doesNotMatch(portal, /role-switch|setRole/);
  // The only sign-in form inside the portal is the customer guest's account tab; guests cannot open other private tabs.
  assert.deepEqual(portal.match(/<AuthPanel[^>]*>/g), ['<AuthPanel onProfileChange={onProfileChange} role="customer" />']);
  assert.match(portal, /if \(guestMode\) \{\s*return <div[^>]*><AuthPanel/);
  assert.match(portal, /guestMode && customerSection !== "account"/);
  assert.doesNotMatch(portal, /NEW CUSTOMER|CUSTOMER LOGIN/);
  assert.doesNotMatch(styles, /\.role-switch/);
  assert.doesNotMatch(delivery, /setTestAccessToken|clearTestAccessToken|Sign in as test rider/);
});
