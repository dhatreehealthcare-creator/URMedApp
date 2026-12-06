import { withDomainDb } from "../../../../db/runtime";
import { normalizePincode, suggestCatalogMedicines, type CatalogSearchMode } from "../../../../lib/customer-catalog";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const query = url.searchParams.get("q") ?? "";
    const pincode = normalizePincode(url.searchParams.get("pincode"));
    const rawMode = url.searchParams.get("searchMode");
    const searchMode: CatalogSearchMode =
      rawMode === "brand" || rawMode === "generic" || rawMode === "composition" ? rawMode : "all";
    const requestedLimit = Number(url.searchParams.get("limit") ?? 8);
    const result = await withDomainDb((conn) => suggestCatalogMedicines(conn, query, pincode, requestedLimit, searchMode));
    return Response.json(result, {
      headers: { "Cache-Control": "public, max-age=30" },
    });
  } catch (error) {
    console.error("Public catalogue suggestion failed", error);
    return Response.json(
      { error: "Suggestions are temporarily unavailable", suggestions: [] },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
