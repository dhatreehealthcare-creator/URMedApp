import { withDomainDb } from "../../../../../db/runtime";
import { getProductCatalogDetail, normalizePincode } from "../../../../../lib/customer-catalog";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const productLookupId = Number((await context.params).id);
    if (!Number.isInteger(productLookupId) || productLookupId < 1) {
      return Response.json({ error: "Medicine id is invalid" }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }
    const pincode = normalizePincode(new URL(request.url).searchParams.get("pincode"));
    const detail = await withDomainDb((conn) => getProductCatalogDetail(conn, productLookupId, pincode));
    if (!detail) {
      return Response.json({ error: "Medicine not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    return Response.json(
      {
        medicineId: detail.product.id,
        name: detail.product.name,
        packInfo: detail.packInfo,
        pricing: {
          referenceMrpPaise: detail.packInfo.referenceMrpPaise,
          referenceSalePricePaise: detail.packInfo.referenceSalePricePaise,
          referenceUnitPricePaise: detail.packInfo.referenceUnitPricePaise,
          offerMrpPaise: detail.packInfo.mrpPaise,
          offerSalePricePaise: detail.packInfo.salePricePaise,
          offerUnitPricePaise: detail.packInfo.unitPricePaise,
          pricingSeparationNote: "Catalogue reference pricing is kept separate from branch-specific inventory selling prices.",
        },
      },
      { headers: { "Cache-Control": pincode ? "public, max-age=30" : "public, max-age=60" } },
    );
  } catch (error) {
    console.error("Medicine pack lookup failed", error);
    return Response.json(
      { error: "Medicine pack information is temporarily unavailable" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
