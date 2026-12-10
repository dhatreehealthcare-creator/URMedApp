/**
 * On-screen bill preview for the counter sale. The server (lib/offline-pos.ts) remains the authority:
 * it re-allocates stock, recalculates every amount and rejects anything that no longer matches.
 * This mirrors its rules (FEFO batches, bill-level discount spread by line value, GST added on the
 * discounted value) and tests/vendor-pos-cart.test.mjs checks the two stay identical.
 */
import { allocateFefo, calculateGst } from "./order-controls.ts";

export type PosBatch = {
  inventoryId: number;
  batchNumber: string;
  expiryDate: string;
  availableQuantity: number;
  unitPricePaise: number;
  gstPercent: number;
};

export type PosBillItem = { productId: number; quantity: number; batches: PosBatch[] };

export type PosBillLine = PosBatch & { productId: number; quantity: number; grossPaise: number; discountPaise: number; taxPaise: number; totalPaise: number };

export type PosBill = {
  lines: PosBillLine[];
  grossPaise: number;
  discountPaise: number;
  taxPaise: number;
  totalPaise: number;
  /** Set when the bill cannot be completed as entered. */
  problem: string;
};

export function posDiscountPaise(grossPaise: number, type: string, value: string): { paise: number; problem: string } {
  if (type === "none" || !value.trim() || grossPaise === 0) return { paise: 0, problem: "" };
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return { paise: 0, problem: "Discount is invalid." };
  if (type === "percent" && amount > 100) return { paise: 0, problem: "Percentage discount must be between 0 and 100." };
  const paise = type === "fixed"
    ? Math.round(amount * 100)
    : Number((BigInt(grossPaise) * BigInt(Math.round(amount * 100)) + BigInt(5_000)) / BigInt(10_000));
  if (paise >= grossPaise) return { paise: 0, problem: "Discount must be less than the bill amount." };
  return { paise, problem: "" };
}

function spread(grossAmounts: number[], total: number) {
  const gross = grossAmounts.reduce((sum, value) => sum + value, 0);
  if (!total || !gross) return grossAmounts.map(() => 0);
  const shares = grossAmounts.map((value, index) => {
    const numerator = BigInt(total) * BigInt(value);
    return { index, amount: Number(numerator / BigInt(gross)), remainder: numerator % BigInt(gross) };
  });
  let left = total - shares.reduce((sum, share) => sum + share.amount, 0);
  for (const share of shares.toSorted((a, b) => (a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1))) {
    if (!left) break;
    share.amount += 1;
    left -= 1;
  }
  return shares.toSorted((a, b) => a.index - b.index).map((share) => share.amount);
}

export function calculatePosBill(items: PosBillItem[], discountType: string, discountValue: string): PosBill {
  let problem = "";
  const allocated: Array<PosBatch & { productId: number; quantity: number }> = [];
  for (const item of items) {
    if (!Number.isInteger(item.quantity) || item.quantity < 1) {
      problem ||= "Every item needs a quantity of at least 1.";
      continue;
    }
    try {
      for (const { allocatedQuantity, ...batch } of allocateFefo(item.quantity, item.batches)) {
        allocated.push({ ...batch, productId: item.productId, quantity: allocatedQuantity });
      }
    } catch {
      problem ||= "A quantity is higher than the stock available.";
    }
  }
  const gross = allocated.map((line) => line.unitPricePaise * line.quantity);
  const grossPaise = gross.reduce((sum, value) => sum + value, 0);
  const discount = posDiscountPaise(grossPaise, discountType, discountValue);
  problem ||= discount.problem;
  const discounts = spread(gross, discount.paise);
  const lines = allocated.map((line, index) => {
    const taxable = gross[index] - discounts[index];
    // The tax amount does not depend on the state codes; they only decide the CGST/SGST/IGST split.
    const { taxPaise } = calculateGst(taxable, line.gstPercent, "36", "36");
    return { ...line, grossPaise: gross[index], discountPaise: discounts[index], taxPaise, totalPaise: taxable + taxPaise };
  });
  return {
    lines,
    grossPaise,
    discountPaise: discount.paise,
    taxPaise: lines.reduce((sum, line) => sum + line.taxPaise, 0),
    totalPaise: lines.reduce((sum, line) => sum + line.totalPaise, 0),
    problem,
  };
}

/** Change to hand back for a cash payment. The amount received is not stored with the sale. */
export function posCashChange(totalPaise: number, received: string): { changePaise: number; problem: string } {
  if (!received.trim()) return { changePaise: 0, problem: "" };
  const amount = Number(received);
  if (!Number.isFinite(amount) || amount < 0) return { changePaise: 0, problem: "Amount received is invalid." };
  const paise = Math.round(amount * 100);
  if (paise < totalPaise) return { changePaise: 0, problem: "Amount received is less than the total." };
  return { changePaise: paise - totalPaise, problem: "" };
}
