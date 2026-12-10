import type { CatalogItemDto } from "./customer-catalog";
import { addCustomerCartLine, loadStoredCustomerCart, saveStoredCustomerCart, type LiveInventoryOfferForCart } from "./customer-cart";

/**
 * Adds a catalogue offer to the stored customer cart as its own line (never replaces another product).
 * Returns the new total item count, or null when the item has no live offer (caller should route to the cart flow).
 * Price/stock/Rx validation still happens server-side at checkout, unchanged.
 */
export function addCatalogOfferToCart(item: CatalogItemDto, quantity = 1): number | null {
  if (!item.inventoryId || !item.vendorId || item.salePricePaise === null) return null;
  const next = addCustomerCartLine(loadStoredCustomerCart(), {
    inventoryId: item.inventoryId,
    vendorId: item.vendorId,
    productId: item.id,
    businessName: item.pharmacyName || "Pharmacy",
    productName: item.name,
    branchId: item.branchId ?? null,
    branchName: item.branchName ?? null,
    branchPincode: item.pincodeAvailability?.branchPincode ?? "",
    dosageForm: item.dosageForm,
    packLabel: item.packDescription || item.packaging,
    unitsPerPack: item.unitsPerPack,
    mrpPaise: item.mrpPaise,
    unitPricePaise: item.unitPricePaise,
    salePricePaise: item.salePricePaise,
    gstPercent: item.gstPercent,
    availableQuantity: item.availableQuantity ?? 0,
    prescriptionRequired: item.prescriptionRequired,
    imageUrl: item.imageUrl || undefined,
    manufacturer: item.manufacturer || item.marketer || undefined,
    composition: item.composition || item.genericName || undefined,
    homeDelivery: true,
    publicLocation: item.publicLocation,
  }, quantity);
  saveStoredCustomerCart(next);
  return next.reduce((sum, line) => sum + line.quantity, 0);
}

/**
 * Puts a past purchase back in the cart using today's live offer. Returns false
 * when that stock is no longer offered. Price, stock and prescription rules are
 * checked again by the server at checkout.
 */
export async function reorderIntoCart(request: { inventoryId: number; productName: string; quantity: number }, fetcher: typeof fetch = fetch): Promise<boolean> {
  const response = await fetcher(`/api/inventory?${new URLSearchParams({ q: request.productName })}`, { cache: "no-store" });
  if (!response.ok) return false;
  const offers = ((await response.json()) as { inventory?: LiveInventoryOfferForCart[] }).inventory ?? [];
  const offer = offers.find((item) => item.id === request.inventoryId);
  if (!offer || offer.quantity < 1) return false;
  const unitsPerPack = Math.max(1, Number(offer.unitsPerPack ?? 1));
  saveStoredCustomerCart(addCustomerCartLine(loadStoredCustomerCart(), {
    inventoryId: offer.id, vendorId: offer.vendorId, productId: offer.productId, businessName: offer.businessName, productName: offer.productName,
    branchId: offer.branchId ?? null, branchName: offer.branchName ?? null, branchPincode: offer.branchPincode ?? "",
    dosageForm: offer.dosageForm ?? "", packLabel: offer.packLabel ?? "", unitsPerPack,
    mrpPaise: offer.mrpPaise ?? offer.salePricePaise, unitPricePaise: Math.round(offer.salePricePaise / unitsPerPack),
    salePricePaise: offer.salePricePaise, gstPercent: offer.gstPercent, availableQuantity: offer.quantity,
    prescriptionRequired: Boolean(offer.prescriptionRequired), homeDelivery: Boolean(offer.homeDelivery), publicLocation: offer.publicLocation,
  }, request.quantity));
  return true;
}
