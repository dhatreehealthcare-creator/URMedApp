import { getD1 } from "../../../../../db/d1";
import {
  commitDraftJournalEntry,
  createDraftJournalEntry,
  type JournalEntryStatus,
  type JournalLineInput,
  type JournalSourceReferenceInput,
  listJournalEntries,
  postBalancedJournalEntry,
} from "../../../../../lib/gl-posting";
import { glErrorResponse, glJson, parsePositiveInt } from "../../../../../lib/gl-route";
import { requireVendorPermission } from "../../../../../lib/vendor-access";

export async function GET(request: Request) {
  try {
    const { vendorId } = await requireVendorPermission(request, "accounts.read");
    const url = new URL(request.url);
    const periodParam = url.searchParams.get("periodId");
    const statusParam = url.searchParams.get("status")?.trim();
    const fromDate = url.searchParams.get("fromDate")?.trim() || undefined;
    const toDate = url.searchParams.get("toDate")?.trim() || undefined;
    const limitParam = url.searchParams.get("limit");

    const journals = await listJournalEntries(getD1(), {
      entityScope: "vendor",
      vendorId,
      periodId: periodParam ? parsePositiveInt(periodParam, "periodId") : undefined,
      status: statusParam ? (statusParam as JournalEntryStatus) : undefined,
      fromDate,
      toDate,
      limit: limitParam ? Number(limitParam) : undefined,
    });
    return glJson({ vendorId, journals });
  } catch (error) {
    return glErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "accounts.write");
    const body = (await request.json()) as Record<string, unknown>;
    if (body.entityScope && body.entityScope !== "vendor") {
      throw new Response("Vendor endpoints can only post vendor-scope journals", { status: 403 });
    }
    if (body.vendorId !== undefined && body.vendorId !== null && Number(body.vendorId) !== vendorId) {
      throw new Response("Cross-tenant vendorId is forbidden", { status: 403 });
    }

    const action = String(body.action ?? "post").trim();
    const requestId = request.headers.get("cf-ray") ?? "";
    const db = getD1();

    if (action === "post_draft") {
      const journalEntryId = parsePositiveInt(String(body.journalEntryId ?? ""), "journalEntryId");
      const result = await commitDraftJournalEntry({
        db,
        journalEntryId,
        entityScope: "vendor",
        vendorId,
        actorProfileId: profile.id,
        requestId,
      });
      return glJson(result);
    }

    if (action !== "post" && action !== "draft") {
      return glJson({ error: "Journal action must be post, draft, or post_draft" }, 400);
    }

    const input = {
      db,
      entityScope: "vendor" as const,
      vendorId,
      entryDate: String(body.entryDate ?? ""),
      entryType: String(body.entryType ?? "manual_adjustment") as
        | "system_posting"
        | "opening_balance"
        | "manual_adjustment"
        | "period_close",
      idempotencyKey: String(body.idempotencyKey ?? ""),
      narration: String(body.narration ?? ""),
      actorProfileId: profile.id,
      lines: (Array.isArray(body.lines) ? body.lines : []) as JournalLineInput[],
      source: body.source as JournalSourceReferenceInput,
      requestId,
    };

    if (action === "draft") {
      const result = await createDraftJournalEntry(input);
      return glJson(result, 201);
    }
    const result = await postBalancedJournalEntry(input);
    return glJson(result, result.replayed ? 200 : 201);
  } catch (error) {
    return glErrorResponse(error);
  }
}
