import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { medicinePrefill, referenceWarning } from "../lib/medicine-prefill.ts";

const row = {
  id: 1, name: "Dolo 650 Tablet", brand: "Dolo", brandFamily: "Dolo", manufacturerName: "Micro Labs Ltd",
  composition: "Paracetamol(650mg)", category: "Allopathic (Rx/OTC)", packType: "strip", packaging: "Strip of 15 Tablet",
  schedule: "H", mrpPaise: 3000, gstPercent: 12, hsnCode: "30049099", indiaStatus: "Available", statusDetail: "", isAvailable: true,
};

test("a picked medicine fills the product form", () => {
  assert.deepEqual(medicinePrefill(row), {
    tradeName: "Dolo 650 Tablet", genericName: "Paracetamol", strengthValue: "650", strengthUnit: "mg",
    packType: "strip", hsnCode: "30049099", gstPercent: "12", drugSchedule: "H",
  });
  assert.equal(referenceWarning(row), "");
});

test("a strength written with spaces is still split from the drug name", () => {
  const filled = medicinePrefill({ ...row, composition: "Choline Salicylate(8.7% w/w), Lidocaine(2% w/w)" });
  assert.deepEqual([filled.genericName, filled.strengthValue, filled.strengthUnit], ["Choline Salicylate", "8.7", "% w/w"]);
});

test("missing reference values never blank what was already typed", () => {
  const filled = medicinePrefill({ ...row, composition: "", packType: "", hsnCode: "", gstPercent: null, schedule: "" });
  assert.deepEqual(filled, { tradeName: "Dolo 650 Tablet" });
});

test("an unavailable medicine is flagged", () => {
  assert.match(referenceWarning({ ...row, isAvailable: false, indiaStatus: "Banned" }), /"Banned"/);
});

test("the vendor, admin and prescription forms use the medicine database", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  for (const file of ["../app/vendor-product-master-screen.tsx", "../app/product-master.tsx", "../app/vendor-prescription-dashboard.tsx"]) {
    assert.match(read(file), /<MedicineNameAutocomplete/, file);
  }
  assert.match(read("../app/vendor-manufacturers-screen.tsx"), /<ManufacturerNameAutocomplete/);
});
