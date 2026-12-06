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
        baseline: {
          id: detail.product.id,
          name: detail.product.name,
          composition: detail.product.composition,
          dosageForm: detail.product.dosageForm,
          routeOfAdministration: detail.product.routeOfAdministration,
          releaseType: detail.product.releaseType,
          isExtendedRelease: detail.product.isExtendedRelease,
          unitPricePaise: detail.product.unitPricePaise,
          referenceUnitPricePaise: detail.product.referenceUnitPricePaise,
        },
        alternatives: detail.alternatives,
        verifiedAlternatives: detail.verifiedAlternatives,
        unverifiedAlternatives: detail.unverifiedAlternatives,
        similarNonEquivalent: detail.similarNonEquivalent,
        emptyMessage: detail.emptyMessage,
        verifiedEmptyMessage: detail.verifiedEmptyMessage,
        policy: detail.policy,
      },
      { headers: { "Cache-Control": pincode ? "public, max-age=30" : "public, max-age=60" } },
    );
  } catch (error) {
    console.error("Medicine alternatives lookup failed", error);
    return Response.json(
      { error: "Medicine alternatives are temporarily unavailable" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
