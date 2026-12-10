import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { parseProductMasterQuery, parseStructuredProductInput } from "../lib/product-master.ts";

// The exact body the Add Product drawer sends (all values are strings).
const drawerBody = {
  dosageFormId: "24", genericName: "Amoxicillin", tradeName: "Amoxil Test", productInformation: "", strengthValue: "500", strengthUnit: "mg",
  manufacturerId: "1", packType: "strip", packSizeValue: "10", packSizeUnit: "tablet", dispensingUom: "tablet", prescriptionRequired: "true",
  gstPercent: "12", hsnCode: "", drugSchedule: "UNCLASSIFIED", coldChainRequired: "false",
};

test("the server parser accepts the Add Product drawer body", () => {
  const input = parseStructuredProductInput(drawerBody);
  assert.equal(input.prescriptionRequired, true);
  assert.equal(input.gstPercent, 12);
  assert.equal(input.manufacturerId, 1);
  assert.equal(input.dosageFormId, 24);
});

test("category and manufacturer filters are parsed only when valid", () => {
  const q = parseProductMasterQuery(new URLSearchParams("dosageFormId=24&manufacturerId=1"));
  assert.deepEqual([q.dosageFormId, q.manufacturerId], [24, 1]);
  const none = parseProductMasterQuery(new URLSearchParams("dosageFormId=abc&manufacturerId=-2"));
  assert.equal("dosageFormId" in none, false);
  assert.equal("manufacturerId" in none, false);
});

test("the screen never sends price or batch fields to the product catalogue", async () => {
  const source = await readFile(new URL("../app/vendor-product-master-screen.tsx", import.meta.url), "utf8");
  const form = source.slice(source.indexOf("const emptyForm"), source.indexOf("type Form"));
  assert.doesNotMatch(form, /purchasePrice|salePrice|batchNumber/);
});
