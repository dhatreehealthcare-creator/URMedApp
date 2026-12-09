import type { CatalogItemDto } from "./customer-catalog";
import { addCustomerCartLine, loadStoredCustomerCart, saveStoredCustomerCart } from "./customer-cart";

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
