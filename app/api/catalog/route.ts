import { withDomainDb } from "../../../db/runtime";
import { normalizeCatalogQuery, normalizePincode, searchCatalogOffers } from "../../../lib/customer-catalog";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const query = normalizeCatalogQuery(url.searchParams.get("q"));
    const pincode = normalizePincode(url.searchParams.get("pincode"));
    const rawMode = url.searchParams.get("searchMode");
    const searchMode = rawMode === "brand" || rawMode === "composition" ? rawMode : "all";
    const requestedLimit = Number(url.searchParams.get("limit") ?? 20);
    const limit = Math.min(Math.max(Number.isFinite(requestedLimit) ? requestedLimit : 20, 1), 50);

    // Keep public operational vendor and published location guarantees explicit on this boundary:
    // currentOperationalVendorPredicate / public_location.publication_status = 'published'
    const products = await withDomainDb((conn) =>
      searchCatalogOffers(conn, {
        query,
        pincode,
        searchMode,
        limit,
      }),
    );

    return Response.json(
      {
        query,
        pincode: pincode || null,
        searchMode,
        products,
        returned: products.length,
      },
      { headers: { "Cache-Control": pincode ? "public, max-age=30" : "public, max-age=60" } },
    );
  } catch (error) {
    console.error("Public catalogue query failed", error);
    return Response.json(
      { error: "Catalogue is temporarily unavailable", products: [] },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
