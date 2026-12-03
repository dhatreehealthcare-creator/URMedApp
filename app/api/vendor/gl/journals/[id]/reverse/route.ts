import { getD1 } from "../../../../../../../db/d1";
import { reverseJournalEntry } from "../../../../../../../lib/gl-posting";
import { glErrorResponse, glJson, parsePositiveInt } from "../../../../../../../lib/gl-route";
import { requireVendorPermission } from "../../../../../../../lib/vendor-access";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "accounts.reverse");
    const { id } = await params;
    const journalEntryId = parsePositiveInt(id, "journalEntryId");
    const body = (await request.json()) as Record<string, unknown>;
    if (body.entityScope && body.entityScope !== "vendor") {
      throw new Response("Vendor endpoints can only reverse vendor-scope journals", { status: 403 });
    }
    if (body.vendorId !== undefined && body.vendorId !== null && Number(body.vendorId) !== vendorId) {
      throw new Response("Cross-tenant vendorId is forbidden", { status: 403 });
    }

    const result = await reverseJournalEntry({
      db: getD1(),
      journalEntryId,
      entityScope: "vendor",
      vendorId,
      reversalDate: body.reversalDate ? String(body.reversalDate) : undefined,
      reason: String(body.reason ?? ""),
      idempotencyKey: String(body.idempotencyKey ?? ""),
      actorProfileId: profile.id,
      requestId: request.headers.get("cf-ray") ?? "",
    });
    return glJson(result, result.replayed ? 200 : 201);
  } catch (error) {
    return glErrorResponse(error);
  }
}
