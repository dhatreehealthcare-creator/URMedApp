export type DeliveryMethod = "pickup" | "pharmacy" | "urmed";

/**
 * Single source of truth for delivery charges (paise). The order API charges these amounts;
 * checkout screens read the same function so displayed and charged fees cannot drift apart.
 */
export function deliveryFeePaiseFor(method: DeliveryMethod): number {
  return method === "pickup" ? 0 : method === "pharmacy" ? 2500 : 3900;
}
