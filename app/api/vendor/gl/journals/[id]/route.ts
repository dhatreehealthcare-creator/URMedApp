import { getD1 } from "../../../../../../db/d1";
import { getJournalEntryDetail } from "../../../../../../lib/gl-posting";
import { glErrorResponse, glJson, parsePositiveInt } from "../../../../../../lib/gl-route";
import { requireVendorPermission } from "../../../../../../lib/vendor-access";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { vendorId } = await requireVendorPermission(request, "accounts.read");
    const { id } = await params;
    const journalEntryId = parsePositiveInt(id, "journalEntryId");
    const detail = await getJournalEntryDetail(getD1(), {
      journalEntryId,
      entityScope: "vendor",
      vendorId,
    });
    if (!detail) {
      return glJson({ error: "Journal entry was not found", code: "je_not_found" }, 404);
    }
    return glJson(detail);
  } catch (error) {
    return glErrorResponse(error);
  }
}
