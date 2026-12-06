import { withDomainDb } from "../../../db/runtime";
import { normalizeCatalogQuery, normalizePincode, searchCatalogPaginated, type CatalogSearchMode } from "../../../lib/customer-catalog";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const query = normalizeCatalogQuery(url.searchParams.get("q"));
    const pincode = normalizePincode(url.searchParams.get("pincode"));
    const rawMode = url.searchParams.get("searchMode");
    const searchMode: CatalogSearchMode =
      rawMode === "brand" || rawMode === "generic" || rawMode === "composition" ? rawMode : "all";
    const requestedPage = Number(url.searchParams.get("page") ?? 1);
    const requestedSize = Number(url.searchParams.get("pageSize") ?? url.searchParams.get("limit") ?? 20);
    const page = Math.min(Math.max(Number.isFinite(requestedPage) ? Math.floor(requestedPage) : 1, 1), 100_000);
    const pageSize = Math.min(Math.max(Number.isFinite(requestedSize) ? Math.floor(requestedSize) : 20, 1), 50);

    const serviceableOnly = url.searchParams.get("serviceableOnly") === "1" || url.searchParams.get("serviceableOnly") === "true";

    // Keep public operational vendor and published location guarantees explicit on this boundary:
    // currentOperationalVendorPredicate / public_location.publication_status = 'published'
    const result = await withDomainDb((conn) =>
      searchCatalogPaginated(conn, {
        query,
        pincode,
        searchMode,
        page: serviceableOnly && pincode ? 1 : page,
        pageSize: serviceableOnly && pincode ? 50 : pageSize,
      }),
    );
    const filteredProducts = serviceableOnly && pincode
      ? result.items.filter((item) => Boolean(item.pincodeAvailability?.serviceable))
      : result.items;

    return Response.json(
      {
        query,
        pincode: pincode || null,
        searchMode,
        serviceableOnly,
        page: result.page,
        pageSize: result.pageSize,
        total: serviceableOnly && pincode ? filteredProducts.length : result.total,
        totalPages: serviceableOnly && pincode ? 1 : result.totalPages,
        products: filteredProducts,
        returned: filteredProducts.length,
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
