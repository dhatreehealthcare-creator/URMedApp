export const STOREFRONT_POPULAR_SEARCHES = [
  "Paracetamol",
  "Diabetes care",
  "BP monitors",
] as const;

export const STOREFRONT_CATEGORY_QUERIES: Record<string, string> = {
  Medicines: "",
  Wellness: "vitamin",
  "Baby care": "baby",
  "Baby Care": "baby",
  Devices: "monitor",
  "Health Devices": "monitor",
  "Personal Care": "care",
  "Hospital Essentials": "surgical",
};

export const CUSTOMER_ACCOUNT_SECTIONS = ["account", "history", "addresses", "reminders", "changePassword"] as const;
export type CustomerAccountSection = typeof CUSTOMER_ACCOUNT_SECTIONS[number];

/**
 * What `/customer?...` should show. Shopping and prescriptions have their own
 * pages, so old links to them are redirected.
 */
export function customerAccountIntent(search: string): { section: CustomerAccountSection | null; redirect: string | null } {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const section = params.get("section");
  if (section === "orders" || params.has("addInventoryId")) return { section: null, redirect: "/cart" };
  if (section === "prescriptions") return { section: null, redirect: "/prescription-status" };
  return { section: (CUSTOMER_ACCOUNT_SECTIONS as readonly string[]).includes(section ?? "") ? section as CustomerAccountSection : null, redirect: null };
}

export function medicineDetailUrl(productId: number, pincode = ""): string {
  const cleanPin = /^\d{6}$/.test(pincode.trim()) ? pincode.trim() : "";
  return cleanPin ? `/medicines/${productId}?pincode=${cleanPin}` : `/medicines/${productId}`;
}
