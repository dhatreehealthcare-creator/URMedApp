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

export function storefrontAddToCartUrl(inventoryId: number): string {
  if (!Number.isInteger(inventoryId) || inventoryId < 1) return "/customer?section=orders";
  return `/customer?section=orders&addInventoryId=${inventoryId}`;
}

export type CustomerPortalIntent = {
  openOrders: boolean;
  addInventoryId: number | null;
};

export function parseCustomerPortalIntent(search: string): CustomerPortalIntent {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const rawInventoryId = Number(params.get("addInventoryId"));
  const addInventoryId = Number.isInteger(rawInventoryId) && rawInventoryId >= 1 ? rawInventoryId : null;
  const openOrders = addInventoryId !== null || params.get("section") === "orders";
  return { openOrders, addInventoryId };
}

export function parseCustomerPrescriptionIntent(search: string): boolean {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  return params.get("section") === "prescriptions";
}

export function medicineDetailUrl(productId: number, pincode = ""): string {
  const cleanPin = /^\d{6}$/.test(pincode.trim()) ? pincode.trim() : "";
  return cleanPin ? `/medicines/${productId}?pincode=${cleanPin}` : `/medicines/${productId}`;
}
