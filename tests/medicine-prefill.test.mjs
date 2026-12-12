import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { medicinePrefill, referenceDosageFormId, referenceWarning } from "../lib/medicine-prefill.ts";
import { uniqueMedicines } from "../lib/medicine-catalog-search.ts";

const row = {
  id: 1, name: "Dolo 650 Tablet", brand: "Dolo", brandFamily: "Dolo", manufacturerName: "Micro Labs Ltd",
  composition: "Paracetamol(650mg)", category: "Allopathic (Rx/OTC)", packType: "strip", packaging: "Strip of 15 Tablet",
  schedule: "H", mrpPaise: 3000, gstPercent: 12, hsnCode: "30049099", indiaStatus: "Available", statusDetail: "", isAvailable: true,
};

test("a picked medicine fills the product form", () => {
  assert.deepEqual(medicinePrefill(row), {
    tradeName: "Dolo 650 Tablet", genericName: "Paracetamol", strengthValue: "650", strengthUnit: "mg",
    packType: "strip", hsnCode: "30049099", gstPercent: "12", drugSchedule: "H",
    packSizeValue: "15", packSizeUnit: "tablet", dispensingUom: "tablet", prescriptionRequired: "true",
  });
  assert.equal(referenceWarning(row), "");
});

test("a strength written with spaces is still split from the drug name", () => {
  const filled = medicinePrefill({ ...row, composition: "Choline Salicylate(8.7% w/w), Lidocaine(2% w/w)" });
  assert.deepEqual([filled.genericName, filled.strengthValue, filled.strengthUnit], ["Choline Salicylate + Lidocaine", "8.7", "% w/w"]);
});

test("missing reference values never blank what was already typed", () => {
  const filled = medicinePrefill({ ...row, composition: "", packaging: "", packType: "", hsnCode: "", gstPercent: null, schedule: "" });
  assert.deepEqual(filled, { tradeName: "Dolo 650 Tablet" });
});

test("prescription schedules switch Prescription Mandatory on; OTC switches it off", () => {
  for (const schedule of ["H", "H1", "X"]) assert.equal(medicinePrefill({ ...row, schedule }).prescriptionRequired, "true");
  assert.equal(medicinePrefill({ ...row, schedule: "OTC" }).prescriptionRequired, "false");
  assert.equal(medicinePrefill({ ...row, schedule: "NS" }).prescriptionRequired, undefined);
});

test("a liquid's pack size and the product category come from the packaging", () => {
  const syrup = { ...row, name: "Benadryl Syrup", packType: "bottle", packaging: "Bottle of 100ml Syrup" };
  const filled = medicinePrefill(syrup);
  assert.deepEqual([filled.packSizeValue, filled.packSizeUnit, filled.dispensingUom], ["100", "ml", "bottle"]);
  const forms = [{ id: 1, name: "Tablet" }, { id: 8, name: "Syrup" }];
  assert.equal(referenceDosageFormId(syrup, forms), "8");
  assert.equal(referenceDosageFormId(row, forms), "1");
  assert.equal(referenceDosageFormId({ ...row, name: "Face wash", packaging: "Tube of 100gm Face Wash" }, forms), "");
});

test("an unavailable medicine is flagged", () => {
  assert.match(referenceWarning({ ...row, isAvailable: false, indiaStatus: "Banned" }), /"Banned"/);
});

test("the vendor, admin and prescription forms use the medicine database", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  for (const file of ["../app/vendor-product-master-screen.tsx", "../app/admin-medicine-approvals.tsx", "../app/vendor-prescription-dashboard.tsx"]) {
    assert.match(read(file), /<MedicineNameAutocomplete/, file);
  }
  assert.match(read("../app/vendor-manufacturers-screen.tsx"), /<ManufacturerNameAutocomplete/);
});

test("a combination medicine keeps every ingredient and says so", () => {
  const combo = { ...row, composition: "Aceclofenac(100mg), Paracetamol(325mg), Vitamin D3(1,000IU)" };
  const filled = medicinePrefill(combo);
  assert.deepEqual([filled.genericName, filled.strengthValue, filled.strengthUnit], ["Aceclofenac + Paracetamol + Vitamin D3", "100", "mg"]);
  assert.match(referenceWarning(combo), /Combination medicine: Aceclofenac\(100mg\), Paracetamol\(325mg\)/);
});

test("a product repeated in the source list is suggested once", () => {
  const repeats = [row, { ...row, id: 2, name: "DOLO 650  Tablet", mrpPaise: 2900 }, { ...row, id: 3, manufacturerName: "Another Maker" }, { ...row, id: 4, packaging: "Strip of 10 Tablet" }];
  assert.deepEqual(uniqueMedicines(repeats).map((item) => item.id), [1, 3, 4]);
});

test("a picked combination fills every strength when all are weights", () => {
  const combo = { ...row, composition: "Aceclofenac(100mg), Paracetamol(325mg), Chlorzoxazone(500mg)" };
  assert.equal(medicinePrefill(combo).strengthValue, "100/325/500");
  assert.doesNotMatch(referenceWarning(combo), /first ingredient only/);
});
