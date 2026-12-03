import { getD1 } from "../../../../../../db/d1";
import { requireAdminProfile } from "../../../../../../lib/admin-access";
import { getJournalEntryDetail } from "../../../../../../lib/gl-posting";
import { glErrorResponse, glJson, parsePositiveInt } from "../../../../../../lib/gl-route";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdminProfile(request);
    const { id } = await params;
    const journalEntryId = parsePositiveInt(id, "journalEntryId");
    const detail = await getJournalEntryDetail(getD1(), { journalEntryId });
    if (!detail) {
      return glJson({ error: "Journal entry was not found", code: "je_not_found" }, 404);
    }
    return glJson(detail);
  } catch (error) {
    return glErrorResponse(error);
  }
}
