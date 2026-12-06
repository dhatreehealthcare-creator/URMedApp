import { withDomainDb } from "../../../../db/runtime";
import { normalizePincode, suggestCatalogMedicines } from "../../../../lib/customer-catalog";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const query = url.searchParams.get("q") ?? "";
    const pincode = normalizePincode(url.searchParams.get("pincode"));
    const requestedLimit = Number(url.searchParams.get("limit") ?? 8);
    const result = await withDomainDb((conn) => suggestCatalogMedicines(conn, query, pincode, requestedLimit));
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
