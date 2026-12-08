import { withDomainDb } from "../../../../../db/runtime";
import { searchCatalogMedicines } from "../../../../../lib/medicine-catalog-search";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const query = url.searchParams.get("q") ?? "";
    const limit = Number(url.searchParams.get("limit") ?? 12);
    const suggestions = await withDomainDb((conn) => searchCatalogMedicines(conn, query, limit));
    return Response.json(
      { query, suggestions },
      { headers: { "Cache-Control": "private, max-age=30" } },
    );
  } catch (error) {
    console.error("Catalog reference medicine search failed", error);
    return Response.json(
      { error: "Suggestions are temporarily unavailable", suggestions: [] },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
