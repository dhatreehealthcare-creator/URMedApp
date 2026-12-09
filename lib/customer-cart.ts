export type CustomerCartLine = {
  inventoryId: number;
  vendorId: number;
  productId: number;
  businessName: string;
  productName: string;
  branchId?: number | null;
  branchName?: string | null;
  branchPincode?: string;
  dosageForm?: string;
  packLabel?: string;
  unitsPerPack?: number;
  mrpPaise?: number | null;
  unitPricePaise?: number | null;
  salePricePaise: number;
  gstPercent: number;
  availableQuantity: number;
  prescriptionRequired: boolean;
  quantity: number;
  refillReminderId?: number;
  /** Display-only fields (added for the cart screen); absent on older stored lines. */
  imageUrl?: string;
  manufacturer?: string;
  composition?: string;
  homeDelivery: boolean;
  publicLocation: null | {
    label: string;
    address: string;
    latitude: string;
    longitude: string;
    pickupEnabled: boolean;
    serviceEnabled: boolean;
    serviceRadiusKm: number;
  };
};

export type CustomerCartGroup = {
  vendorId: number;
  businessName: string;
  branchName: string | null;
  lines: CustomerCartLine[];
  unitCount: number;
  estimatedSubtotalPaise: number;
  estimatedTaxPaise: number;
  requiresPrescription: boolean;
};

export type LiveInventoryOfferForCart = {
  id: number;
  vendorId: number;
  productId: number;
  branchId?: number | null;
  branchName?: string | null;
  branchPincode?: string;
  businessName: string;
  productName: string;
  dosageForm?: string;
  packLabel?: string;
  unitsPerPack?: number;
  mrpPaise?: number | null;
  salePricePaise: number;
  gstPercent: number;
  quantity: number;
  prescriptionRequired: number | boolean;
  homeDelivery: number | boolean;
  publicLocation: CustomerCartLine["publicLocation"];
};

export const CUSTOMER_CART_STORAGE_KEY = "medby_customer_cart_v1";
export const CUSTOMER_PINCODE_STORAGE_KEY = "medby_customer_pincode_v1";

function boundedQuantity(value: number, availableQuantity: number) {
  const available = Math.max(1, Math.min(100, Math.trunc(availableQuantity)));
  return Math.max(1, Math.min(available, Number.isFinite(value) ? Math.trunc(value) : 1));
}

export function addCustomerCartLine(
  current: CustomerCartLine[],
  offer: Omit<CustomerCartLine, "quantity">,
  quantity: number,
) {
  const existing = current.find((line) => line.inventoryId === offer.inventoryId);
  const nextQuantity = boundedQuantity((existing?.quantity ?? 0) + quantity, offer.availableQuantity);
  if (existing) {
    return current.map((line) => (line.inventoryId === offer.inventoryId
      ? { ...offer, quantity: nextQuantity }
      : line));
  }
  return [...current, { ...offer, quantity: boundedQuantity(quantity, offer.availableQuantity) }];
}

export function updateCustomerCartQuantity(current: CustomerCartLine[], inventoryId: number, quantity: number) {
  if (quantity <= 0) return current.filter((line) => line.inventoryId !== inventoryId);
  return current.map((line) => (line.inventoryId === inventoryId
    ? { ...line, quantity: boundedQuantity(quantity, line.availableQuantity) }
    : line));
}

export function groupCustomerCart(current: CustomerCartLine[]): CustomerCartGroup[] {
  const groups = new Map<number, CustomerCartLine[]>();
  for (const line of current) groups.set(line.vendorId, [...(groups.get(line.vendorId) ?? []), line]);
  return [...groups.entries()].map(([vendorId, lines]) => ({
    vendorId,
    businessName: lines[0]?.businessName ?? "Pharmacy",
    branchName: lines.find((line) => line.branchName)?.branchName ?? null,
    lines,
    unitCount: lines.reduce((total, line) => total + line.quantity, 0),
    estimatedSubtotalPaise: lines.reduce((total, line) => total + line.salePricePaise * line.quantity, 0),
    estimatedTaxPaise: lines.reduce((total, line) => total + Math.round(line.salePricePaise * line.quantity * line.gstPercent / 100), 0),
    requiresPrescription: lines.some((line) => line.prescriptionRequired),
  }));
}

export function customerCartCheckoutItems(group: CustomerCartGroup) {
  return group.lines.map((line) => ({ inventoryId: line.inventoryId, quantity: line.quantity }));
}

export function reconcileCustomerCartWithOffers(
  current: CustomerCartLine[],
  liveOffers: LiveInventoryOfferForCart[],
) {
  if (!current.length) {
    return {
      lines: current,
      unavailableLines: [] as CustomerCartLine[],
      adjustedLines: [] as Array<{ productName: string; previousQty: number; nextQty: number; previousPricePaise: number; nextPricePaise: number }>,
      changed: false,
    };
  }
  const byId = new Map(liveOffers.map((offer) => [offer.id, offer]));
  const lines: CustomerCartLine[] = [];
  const unavailableLines: CustomerCartLine[] = [];
  const adjustedLines: Array<{
    productName: string;
    previousQty: number;
    nextQty: number;
    previousPricePaise: number;
    nextPricePaise: number;
  }> = [];
  let changed = false;

  for (const line of current) {
    const live = byId.get(line.inventoryId);
    if (!live || live.quantity <= 0) {
      unavailableLines.push(line);
      changed = true;
      continue;
    }
    const nextQty = boundedQuantity(line.quantity, live.quantity);
    const unitsPerPack = Math.max(1, Number(live.unitsPerPack ?? line.unitsPerPack ?? 1));
    if (nextQty !== line.quantity || live.salePricePaise !== line.salePricePaise || live.quantity !== line.availableQuantity) {
      changed = true;
      if (nextQty !== line.quantity || live.salePricePaise !== line.salePricePaise) {
        adjustedLines.push({
          productName: live.productName,
          previousQty: line.quantity,
          nextQty,
          previousPricePaise: line.salePricePaise,
          nextPricePaise: live.salePricePaise,
        });
      }
    }
    lines.push({
      ...line,
      branchId: live.branchId ?? line.branchId ?? null,
      branchName: live.branchName ?? line.branchName ?? null,
      branchPincode: live.branchPincode ?? line.branchPincode ?? "",
      dosageForm: live.dosageForm ?? line.dosageForm ?? "",
      packLabel: live.packLabel ?? line.packLabel ?? "",
      unitsPerPack,
      mrpPaise: live.mrpPaise ?? line.mrpPaise ?? null,
      unitPricePaise: Math.round(live.salePricePaise / unitsPerPack),
      salePricePaise: live.salePricePaise,
      gstPercent: live.gstPercent,
      availableQuantity: live.quantity,
      prescriptionRequired: Boolean(live.prescriptionRequired),
      homeDelivery: Boolean(live.homeDelivery),
      publicLocation: live.publicLocation,
      quantity: nextQty,
    });
  }

  return { lines, unavailableLines, adjustedLines, changed };
}

export function loadStoredCustomerCart(): CustomerCartLine[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(CUSTOMER_CART_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (line): line is CustomerCartLine =>
        Boolean(line && typeof line === "object" && Number.isInteger(line.inventoryId) && line.inventoryId > 0 && Number.isInteger(line.vendorId) && line.quantity > 0),
    );
  } catch {
    return [];
  }
}

export function saveStoredCustomerCart(lines: CustomerCartLine[]) {
  if (typeof window === "undefined") return;
  try {
    if (!lines.length) {
      window.localStorage.removeItem(CUSTOMER_CART_STORAGE_KEY);
    } else {
      window.localStorage.setItem(CUSTOMER_CART_STORAGE_KEY, JSON.stringify(lines));
    }
  } catch {
    // Storage quota or private browsing mode fallback.
  }
}

export function loadStoredCustomerPincode(): string {
  if (typeof window === "undefined") return "";
  try {
    const raw = window.localStorage.getItem(CUSTOMER_PINCODE_STORAGE_KEY) ?? "";
    return /^\d{6}$/.test(raw) ? raw : "";
  } catch {
    return "";
  }
}

export function saveStoredCustomerPincode(pincode: string) {
  if (typeof window === "undefined") return;
  try {
    if (/^\d{6}$/.test(pincode)) {
      window.localStorage.setItem(CUSTOMER_PINCODE_STORAGE_KEY, pincode);
    } else {
      window.localStorage.removeItem(CUSTOMER_PINCODE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage restriction.
  }
}
