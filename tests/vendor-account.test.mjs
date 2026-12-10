import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bankErrors, passwordErrors, profileErrors } from "../lib/vendor-account-form.ts";

const profile = {
  businessName: "Sri Sai Medicals", ownerName: "Ramesh Kumar", phone: "9876543210", landline: "", gstNumber: "36ABCDE1234F1Z5",
  address: "H.No. 12-3-45, Hyderabad", latitude: "17.4123", longitude: "78.4482", homeDelivery: true, deliveryRadiusKm: "5",
};

test("a complete profile passes; optional landline and GST may be empty", () => {
  assert.deepEqual(profileErrors(profile, true), {});
  assert.deepEqual(profileErrors({ ...profile, gstNumber: "", homeDelivery: false, deliveryRadiusKm: "" }, true), {});
});

test("required profile fields, formats and coordinate ranges are checked", () => {
  const bad = profileErrors({ ...profile, businessName: " ", ownerName: "", phone: "98765", landline: "123", gstNumber: "ABC", address: "", latitude: "91", longitude: "-181", deliveryRadiusKm: "80" }, true);
  assert.deepEqual(Object.keys(bad).sort(), ["address", "businessName", "deliveryRadiusKm", "gstNumber", "landline", "latitude", "longitude", "ownerName", "phone"]);
  assert.ok(profileErrors({ ...profile, latitude: "", longitude: "" }, true).latitude, "blank is not 0,0");
});

test("an unverified phone number cannot be saved", () => {
  assert.match(profileErrors(profile, false).phone, /Verify/);
});

test("bank details need all four fields in the right format", () => {
  assert.deepEqual(bankErrors({ bankName: "Test Bank", accountName: "Owner", accountNumber: "1234 5678 9012", ifscCode: "HDFC0001234" }), {});
  assert.deepEqual(Object.keys(bankErrors({ bankName: "", accountName: "", accountNumber: "1234", ifscCode: "HDFC1001234" })).sort(), ["accountName", "accountNumber", "bankName", "ifscCode"]);
});

test("password change follows the existing policy", () => {
  const ok = { current: "Old-Password-123", next: "New-Password-456!", confirm: "New-Password-456!", code: "123456" };
  assert.deepEqual(passwordErrors(ok), {});
  assert.ok(passwordErrors({ ...ok, next: "short", confirm: "short" }).next);
  assert.ok(passwordErrors({ ...ok, next: ok.current, confirm: ok.current }).next);
  assert.ok(passwordErrors({ ...ok, confirm: "different" }).confirm);
  assert.ok(passwordErrors({ ...ok, current: "" }).current);
  assert.ok(passwordErrors({ ...ok, code: "12" }).code);
});

test("the screen never logs, stores or sends passwords and account numbers elsewhere", () => {
  const screen = readFileSync(new URL("../app/vendor-account-screen.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(screen, /console\.|localStorage|sessionStorage|vendorId/);
  // Passwords only ever go to the sign-in provider.
  assert.doesNotMatch(screen, /post\([^)]*password/i);
  assert.match(screen, /signInWithPassword\(\{ email: data\.user\.email, password: form\.current \}\)/);
  assert.match(screen, /updateUser\(\{ password: form\.next, nonce: form\.code \}\)/);
});
