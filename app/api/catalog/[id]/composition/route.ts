import { withDomainDb } from "../../../../../db/runtime";
import { getProductCatalogDetail } from "../../../../../lib/customer-catalog";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const productLookupId = Number((await context.params).id);
    if (!Number.isInteger(productLookupId) || productLookupId < 1) {
      return Response.json({ error: "Medicine id is invalid" }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }
    const detail = await withDomainDb((conn) => getProductCatalogDetail(conn, productLookupId));
    if (!detail) {
      return Response.json({ error: "Medicine not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    return Response.json(
      {
        medicineId: detail.product.id,
        name: detail.product.name,
        tradeName: detail.product.tradeName,
        ...detail.composition,
        regulatory: {
          prescriptionRequired: detail.product.prescriptionRequired,
          drugSchedule: detail.product.drugSchedule,
          coldChainRequired: detail.product.coldChainRequired,
        },
        clinicalInfo: detail.clinicalInfo,
      },
      { headers: { "Cache-Control": "public, max-age=60" } },
    );
  } catch (error) {
    console.error("Medicine composition lookup failed", error);
    return Response.json(
      { error: "Medicine composition is temporarily unavailable" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
