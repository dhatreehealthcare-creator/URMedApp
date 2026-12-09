import type { DeliveryMethod } from "./delivery-fees";

export const CHECKOUT_PREFS_KEY = "medby_checkout_prefs_v1";
export type CheckoutPrefs = { addressId: number; deliveryMethod: DeliveryMethod; vendorId: number; paymentMethod?: "online" | "cod"; rxId?: number; stateCode?: string };

/** Delivery step choices carried to the existing payment/place-order step. Convenience only: the order API re-validates everything. */
export function loadCheckoutPrefs(): CheckoutPrefs | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = JSON.parse(window.localStorage.getItem(CHECKOUT_PREFS_KEY) ?? "null") as Partial<CheckoutPrefs> | null;
    if (!raw || !Number.isInteger(raw.addressId) || !["pickup", "pharmacy", "urmed"].includes(String(raw.deliveryMethod))) return null;
    return {
      addressId: Number(raw.addressId), deliveryMethod: raw.deliveryMethod as DeliveryMethod, vendorId: Number(raw.vendorId) || 0,
      paymentMethod: raw.paymentMethod === "online" || raw.paymentMethod === "cod" ? raw.paymentMethod : undefined,
      rxId: Number.isInteger(raw.rxId) ? Number(raw.rxId) : undefined,
      stateCode: typeof raw.stateCode === "string" && /^[0-9]{2}$/.test(raw.stateCode) ? raw.stateCode : undefined,
    };
  } catch { return null; }
}
export function saveCheckoutPrefs(prefs: CheckoutPrefs) {
  if (typeof window === "undefined") return;
  try { window.localStorage.setItem(CHECKOUT_PREFS_KEY, JSON.stringify(prefs)); } catch { /* storage unavailable */ }
}
