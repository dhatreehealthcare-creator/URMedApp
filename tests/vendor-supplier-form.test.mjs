import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { formatSupplierPhone, normalizeSupplierPhone, validateSupplierForm } from "../lib/vendor-supplier-form.ts";

const valid = { businessName: "MedPlus Distributors", contactName: "Srinivas", phone: "9876543210", email: "" };

test("phone numbers are reduced to the 10 digits the API expects", () => {
  assert.equal(normalizeSupplierPhone("+91 98765 43210"), "9876543210");
  assert.equal(normalizeSupplierPhone("09876543210"), "9876543210");
  assert.equal(normalizeSupplierPhone("98765-43210"), "9876543210");
  assert.equal(normalizeSupplierPhone("9187654321"), "9187654321");
});

test("stored phone numbers are shown with the +91 prefix", () => {
  assert.equal(formatSupplierPhone("9876543210"), "+91 98765 43210");
  assert.equal(formatSupplierPhone("12345"), "12345");
});

test("business name, name and phone are required; email is optional but checked", () => {
  assert.equal(validateSupplierForm(valid), "");
  assert.match(validateSupplierForm({ ...valid, businessName: "  " }), /Business name/);
  assert.match(validateSupplierForm({ ...valid, contactName: "" }), /Contact person/);
  assert.match(validateSupplierForm({ ...valid, phone: "12345" }), /10-digit/);
  assert.match(validateSupplierForm({ ...valid, email: "not-an-email" }), /email/);
  assert.equal(validateSupplierForm({ ...valid, email: "a@b.in" }), "");
});

test("editing sends the stored GSTIN and drug licence back so they are not cleared", async () => {
  const source = await readFile(new URL("../app/vendor-suppliers-screen.tsx", import.meta.url), "utf8");
  assert.match(source, /gstNumber: supplier\?\.gstNumber \?\? ""/);
  assert.match(source, /drugLicenceNumber: supplier\?\.drugLicenceNumber \?\? ""/);
});
