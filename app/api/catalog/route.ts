import { withDomainDb } from "../../../db/runtime";
import { buildFacets, hasActiveRefinement, matchesRefinement, parseRefineOptions, sortCatalogItems } from "../../../lib/catalog-refine";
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

    // Refined mode (filters / sort / facets): rank with the existing relevance search, then refine a bounded
    // candidate set (REFINE_CANDIDATE_PAGES x 50 best matches) without altering the search algorithm.
    const refine = parseRefineOptions(url.searchParams);
    const wantFacets = url.searchParams.get("facets") === "1";
    if (wantFacets || hasActiveRefinement(refine) || refine.sort !== "relevance") {
      const REFINE_CANDIDATE_PAGES = 4;
      const first = await withDomainDb((conn) =>
        searchCatalogPaginated(conn, { query, pincode, searchMode, page: 1, pageSize: 50 }),
      );
      let candidates = first.items;
      const lastPage = Math.min(first.totalPages, REFINE_CANDIDATE_PAGES);
      for (let p = 2; p <= lastPage; p += 1) {
        const next = await withDomainDb((conn) =>
          searchCatalogPaginated(conn, { query, pincode, searchMode, page: p, pageSize: 50 }),
        );
        candidates = candidates.concat(next.items);
      }
      const truncated = first.total > candidates.length;
      if (serviceableOnly && pincode) candidates = candidates.filter((item) => Boolean(item.pincodeAvailability?.serviceable));
      const facets = buildFacets(candidates);
      const refined = sortCatalogItems(candidates.filter((item) => matchesRefinement(item, refine)), refine.sort);
      const total = refined.length;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const safePage = Math.min(page, totalPages);
      const products = refined.slice((safePage - 1) * pageSize, safePage * pageSize);
      return Response.json(
        {
          query, pincode: pincode || null, searchMode, serviceableOnly, sort: refine.sort,
          page: safePage, pageSize, total, totalPages, products, returned: products.length,
          catalogueTotal: first.total, candidateCount: candidates.length, truncated, facets,
        },
        { headers: { "Cache-Control": pincode ? "public, max-age=30" : "public, max-age=60" } },
      );
    }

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
