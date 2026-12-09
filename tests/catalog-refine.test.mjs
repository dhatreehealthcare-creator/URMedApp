import assert from "node:assert/strict";
import test from "node:test";
import { buildFacets, hasActiveRefinement, matchesRefinement, parseRefineOptions, sortCatalogItems } from "../lib/catalog-refine.ts";

const item = (o) => ({ name: "X", dosageForm: "Tablet", manufacturer: "Cipla", marketer: "", inventoryId: 1, prescriptionRequired: false, salePricePaise: 3000, mrpPaise: 4000, referenceSalePricePaise: null, ...o });
const items = [
  item({ name: "B", salePricePaise: 3000 }),
  item({ name: "A", dosageForm: "Syrup", manufacturer: "GSK", salePricePaise: 1000, mrpPaise: 2000, prescriptionRequired: true }),
  item({ name: "C", inventoryId: null, salePricePaise: null, mrpPaise: null }),
];

test("parses and detects refinement", () => {
  const o = parseRefineOptions(new URLSearchParams("dosageForm=Tablet|Syrup&availability=in_stock&sort=price_asc&minPricePaise=500"));
  assert.deepEqual(o.dosageForms, ["Tablet", "Syrup"]);
  assert.equal(o.sort, "price_asc");
  assert.equal(hasActiveRefinement(o), true);
  assert.equal(hasActiveRefinement(parseRefineOptions(new URLSearchParams("sort=bogus"))), false);
});

test("filters combine with AND across groups", () => {
  const o = parseRefineOptions(new URLSearchParams("dosageForm=Syrup&prescription=rx&availability=in_stock"));
  assert.deepEqual(items.filter((i) => matchesRefinement(i, o)).map((i) => i.name), ["A"]);
  const out = parseRefineOptions(new URLSearchParams("availability=out_of_stock"));
  assert.deepEqual(items.filter((i) => matchesRefinement(i, out)).map((i) => i.name), ["C"]);
});

test("price range excludes unpriced items", () => {
  const o = parseRefineOptions(new URLSearchParams("minPricePaise=2000&maxPricePaise=5000"));
  assert.deepEqual(items.filter((i) => matchesRefinement(i, o)).map((i) => i.name), ["B"]);
});

test("sorting is stable and puts unpriced last for price_asc", () => {
  assert.deepEqual(sortCatalogItems(items, "price_asc").map((i) => i.name), ["A", "B", "C"]);
  assert.deepEqual(sortCatalogItems(items, "price_desc").map((i) => i.name), ["B", "A", "C"]);
  assert.deepEqual(sortCatalogItems(items, "name_asc").map((i) => i.name), ["A", "B", "C"]);
  assert.deepEqual(sortCatalogItems(items, "relevance").map((i) => i.name), ["B", "A", "C"]);
});

test("facets count real data", () => {
  const f = buildFacets(items);
  assert.equal(f.inStock, 2); assert.equal(f.outOfStock, 1); assert.equal(f.rx, 1); assert.equal(f.otc, 2);
  assert.equal(f.priceMinPaise, 1000); assert.equal(f.priceMaxPaise, 3000);
  assert.deepEqual(f.dosageForms.find((d) => d.value === "Tablet"), { value: "Tablet", count: 2 });
});
