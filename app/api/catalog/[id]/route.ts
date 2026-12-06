import { withDomainDb } from "../../../../db/runtime";
import { getProductCatalogDetail, normalizePincode } from "../../../../lib/customer-catalog";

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
    return Response.json(detail, {
      headers: { "Cache-Control": "public, max-age=60" },
    });
  } catch (error) {
    console.error("Public medicine detail failed", error);
    return Response.json(
      { error: "Medicine details are temporarily unavailable" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
