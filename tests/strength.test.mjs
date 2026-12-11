import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { combineStrength, compositionText, splitStrength } from "../lib/strength.ts";
import { parseStructuredProductInput, structuredLegacyFields } from "../lib/product-master.ts";
import { parseStructuredIngredients } from "../lib/medicine-matching.ts";

const body = { genericName: "Metformin + Glimepiride", tradeName: "Gemer 2", dosageFormId: 1, manufacturerId: 1, strengthValue: "1000/2", strengthUnit: "mg", packType: "strip", packSizeValue: "10", packSizeUnit: "tablet", dispensingUom: "tablet", prescriptionRequired: "true", gstPercent: "12", hsnCode: "", drugSchedule: "H" };

test("1000/2 is accepted and reads as 1000mg/2mg", () => {
  const input = parseStructuredProductInput(body);
  assert.deepEqual([input.strengthValue, input.strengthUnit], ["1000", "mg/2mg"]);
  assert.equal(structuredLegacyFields(input, { dosageFormName: "Tablet", manufacturerName: "X" }).composition, "Metformin(1000mg) + Glimepiride(2mg)");
});

test("each ingredient of the saved composition keeps its own strength", () => {
  const found = parseStructuredIngredients("Metformin(1000mg) + Glimepiride(2mg)").map((item) => [item.name, item.strengthValue, item.strengthUnit]);
  assert.deepEqual(found, [["Metformin", "1000", "mg"], ["Glimepiride", "2", "mg"]]);
});

test("a saved combination shows as typed when edited again", () => {
  for (const typed of ["1000/2", "500/125/50", "125/5ml"]) {
    const saved = combineStrength(typed, "mg");
    assert.deepEqual(splitStrength(saved.strengthValue, saved.strengthUnit), { strengthValue: typed, strengthUnit: "mg" });
  }
});

test("single strengths and liquid concentrations are unchanged", () => {
  assert.deepEqual(combineStrength("500", "mg"), { strengthValue: "500", strengthUnit: "mg" });
  assert.deepEqual(splitStrength("250", "mg/5ml"), { strengthValue: "250/5ml", strengthUnit: "mg" });
  assert.equal(compositionText("Paracetamol", "500", "mg"), "Paracetamol(500mg)");
  assert.equal(compositionText("Amoxicillin + Clavulanate", "125", "mg/5ml"), "Amoxicillin + Clavulanate(125mg/5ml)");
});

test("nonsense is still rejected", () => {
  for (const strengthValue of ["1000/", "/2", "1000/0", "abc/2", "-5"]) {
    assert.throws(() => parseStructuredProductInput({ ...body, strengthValue }), undefined, strengthValue);
  }
});

test("phones get a keyboard with a slash on the strength field", () => {
  const form = readFileSync(new URL("../app/vendor-product-master-screen.tsx", import.meta.url), "utf8");
  assert.match(form, /<input maxLength=\{30\} .{0,60}set\("strengthValue"\).{0,40}placeholder="500 or 1000\/2"/);
});
