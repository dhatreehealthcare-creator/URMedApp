import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  emailInboxUrl,
  LICENCE_MAX_BYTES,
  licenceFileError,
  maskEmail,
  validateVendorSignup,
  vendorSignupMetadata,
} from "../lib/vendor-auth-form.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

const valid = {
  businessName: "Sample Medicals", ownerName: "Sample Owner", phone: "9876543210", landline: "",
  email: "owner@example.com", password: "Sample-Only-Pass-1!", gstNumber: "",
};

test("a complete signup passes; landline and GST are optional", () => {
  assert.deepEqual(validateVendorSignup(valid), {});
  assert.deepEqual(validateVendorSignup({ ...valid, landline: "0402345678", gstNumber: "36ABCDE1234F1Z5" }), {});
});

test("each required signup field is rejected when missing or malformed", () => {
  for (const [field, value] of [
    ["businessName", "  "], ["ownerName", ""], ["phone", "12345"], ["phone", "1234567890"], ["landline", "123"],
    ["email", "not-an-email"], ["password", "short1!"], ["password", "alllowercase-123"], ["gstNumber", "BADGST"],
  ]) {
    assert.deepEqual(Object.keys(validateVendorSignup({ ...valid, [field]: value })), [field], `${field}=${value}`);
  }
});

test("signup metadata never carries the password or a verification flag", () => {
  const metadata = vendorSignupMetadata({ ...valid, gstNumber: "36abcde1234f1z5" });
  assert.equal(metadata.role, "vendor");
  assert.equal(metadata.gst_number, "36ABCDE1234F1Z5");
  assert.ok(!JSON.stringify(metadata).includes(valid.password));
  assert.ok(!Object.keys(metadata).some((key) => /verified|confirmed|password|vendor_?id/i.test(key)));
});

test("emails are masked and only known providers get a webmail link", () => {
  assert.equal(maskEmail("ramesh@pharmacy.example"), "ra••••@pharmacy.example");
  assert.equal(maskEmail("nonsense"), "");
  assert.equal(emailInboxUrl("a@gmail.com"), "https://mail.google.com/");
  assert.equal(emailInboxUrl("a@gmail.com.attacker.example"), "mailto:");
});

test("licence files are limited to the approved types and 8 MB", () => {
  for (const name of ["a.jpg", "a.JPEG", "a.png", "a.pdf", "a.doc", "a.docx"]) assert.equal(licenceFileError({ name, size: 10 }), null);
  assert.match(licenceFileError({ name: "a.exe", size: 10 }), /JPG/);
  assert.match(licenceFileError({ name: "a.pdf.html", size: 10 }), /JPG/);
  assert.match(licenceFileError({ name: "a.pdf", size: 0 }), /empty/);
  assert.match(licenceFileError({ name: "a.pdf", size: LICENCE_MAX_BYTES + 1 }), /8 MB/);
});

test("registration uses the identity provider and sends nothing sensitive elsewhere", () => {
  const source = read("../app/vendor-register.tsx");
  assert.match(source, /auth\.signUp\(/);
  assert.match(source, /vendorVerificationReturnUrl/);
  assert.match(source, /isProviderIdentityConflict/);
  assert.doesNotMatch(source, /console\.|localStorage|emailVerified|phoneVerified|vendorId/);
  // Only the email is remembered between screens.
  assert.deepEqual(source.match(/sessionStorage\.setItem\([^)]*\)/g), ['sessionStorage.setItem("urmed_pending_verification_vendor", email)']);
});

test("an unverified vendor login sends a new link and never keeps a session", () => {
  const source = read("../app/account-access.tsx");
  const login = source.slice(source.indexOf("const submitLogin"), source.indexOf("const resendVerification"));
  assert.match(login, /email not confirmed/);
  assert.match(login, /auth\.resend\(\{ type: "signup"/);
  assert.match(login, /paths\.verificationPending/);
  assert.match(login, /if \(!profile\?\.emailVerified\) \{[\s\S]*auth\.signOut\(\)/);
});

test("vendors reach the standalone screens from every entry point", () => {
  assert.match(read("../app/auth-panel.tsx"), /role === "vendor" && !config\?\.localTestAuth[\s\S]{0,220}<AccountAccessPage embedded mode="login" role="vendor"/);
  assert.match(read("../app/vendor/register/page.tsx"), /<VendorRegister \/>/);
  assert.match(read("../app/account-access.tsx"), /href="\/vendor\/register"/);
});
