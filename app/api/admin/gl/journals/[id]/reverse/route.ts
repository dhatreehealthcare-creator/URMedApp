import { getD1 } from "../../../../../../../db/d1";
import { requireAdminProfile } from "../../../../../../../lib/admin-access";
import { reverseJournalEntry } from "../../../../../../../lib/gl-posting";
import {
  glErrorResponse,
  glJson,
  parsePositiveInt,
  resolveAdminScopeFromBody,
} from "../../../../../../../lib/gl-route";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const profile = await requireAdminProfile(request);
    const { id } = await params;
    const journalEntryId = parsePositiveInt(id, "journalEntryId");
    const body = (await request.json()) as Record<string, unknown>;
    const scope = resolveAdminScopeFromBody(body);

    const result = await reverseJournalEntry({
      db: getD1(),
      journalEntryId,
      entityScope: scope.entityScope,
      vendorId: scope.vendorId,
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
