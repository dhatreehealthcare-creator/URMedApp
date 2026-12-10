import test from "node:test";
import assert from "node:assert/strict";
import { calculatePosBill, posCashChange } from "../lib/vendor-pos-cart.ts";
import { allocatePosProducts, calculatePosTotals, parsePosDiscount } from "../lib/offline-pos.ts";

const batch = (inventoryId, productId, expiryDate, availableQuantity, unitPricePaise, gstPercent) => ({
  inventoryId, productId, productName: `P${productId}`, batchNumber: `B${inventoryId}`, expiryDate, availableQuantity,
  unitPricePaise, gstPercent, hsnCode: "3004", mrpPaise: null, prescriptionRequired: false, drugSchedule: "OTC",
  expectedQuantity: availableQuantity, reservedQuantity: 0,
});
const stock = [
  batch(1, 7, "2027-03-31", 100, 7200, 12),
  batch(2, 7, "2027-01-31", 3, 7000, 12),
  batch(3, 8, "2027-02-28", 150, 9799, 5),
  batch(4, 9, "2027-02-28", 50, 333, 18),
];
const items = (...wanted) => wanted.map(([productId, quantity]) => ({ productId, quantity, batches: stock.filter((row) => row.productId === productId) }));

test("the earliest expiring batch is used first and the rest comes from the next one", () => {
  const bill = calculatePosBill(items([7, 5]), "none", "");
  assert.deepEqual(bill.lines.map((line) => [line.batchNumber, line.quantity]), [["B2", 3], ["B1", 2]]);
  assert.equal(bill.problem, "");
});

test("the on-screen bill equals the server calculation for mixed GST rates and discounts", () => {
  const wanted = [[7, 5], [8, 10], [9, 7]];
  for (const [type, value] of [["none", ""], ["percent", "5"], ["percent", "12.5"], ["fixed", "49"], ["fixed", "0.01"]]) {
    const bill = calculatePosBill(items(...wanted), type, value);
    const server = calculatePosTotals(
      allocatePosProducts(wanted.map(([productId, quantity]) => ({ productId, quantity })), stock),
      parsePosDiscount({ discountType: type, discountValue: value || 0 }),
      "36", "36",
    );
    assert.deepEqual(
      [bill.grossPaise, bill.discountPaise, bill.taxPaise, bill.totalPaise],
      [server.grossPaise, server.discountPaise, server.taxPaise, server.totalPaise],
      `${type} ${value}`,
    );
    assert.deepEqual(bill.lines.map((line) => line.totalPaise), server.lines.map((line) => line.lineTotalPaise));
  }
});

test("zero quantity, excess quantity and a discount as large as the bill are blocked", () => {
  assert.match(calculatePosBill(items([8, 0]), "none", "").problem, /at least 1/);
  assert.match(calculatePosBill(items([9, 51]), "none", "").problem, /higher than the stock/);
  assert.match(calculatePosBill(items([9, 1]), "percent", "100").problem, /less than the bill/);
  assert.match(calculatePosBill(items([9, 1]), "percent", "101").problem, /between 0 and 100/);
  assert.match(calculatePosBill(items([9, 1]), "fixed", "-1").problem, /invalid/);
});

test("cash change is worked out in paise and short payment is blocked", () => {
  assert.deepEqual(posCashChange(130060, ""), { changePaise: 0, problem: "" });
  assert.deepEqual(posCashChange(130060, "1500"), { changePaise: 19940, problem: "" });
  assert.deepEqual(posCashChange(130060, "1300.60"), { changePaise: 0, problem: "" });
  assert.match(posCashChange(130060, "1300").problem, /less than the total/);
  assert.match(posCashChange(130060, "abc").problem, /invalid/);
});
