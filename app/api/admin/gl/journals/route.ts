import { getD1 } from "../../../../../db/d1";
import { requireAdminProfile } from "../../../../../lib/admin-access";
import {
  commitDraftJournalEntry,
  createDraftJournalEntry,
  type JournalEntryStatus,
  type JournalLineInput,
  type JournalSourceReferenceInput,
  listJournalEntries,
  postBalancedJournalEntry,
} from "../../../../../lib/gl-posting";
import {
  glErrorResponse,
  glJson,
  parsePositiveInt,
  resolveAdminScopeFromBody,
  resolveAdminScopeFromQuery,
} from "../../../../../lib/gl-route";

export async function GET(request: Request) {
  try {
    await requireAdminProfile(request);
    const url = new URL(request.url);
    const scope = resolveAdminScopeFromQuery(url);
    const periodParam = url.searchParams.get("periodId");
    const statusParam = url.searchParams.get("status")?.trim();
    const fromDate = url.searchParams.get("fromDate")?.trim() || undefined;
    const toDate = url.searchParams.get("toDate")?.trim() || undefined;
    const limitParam = url.searchParams.get("limit");

    const journals = await listJournalEntries(getD1(), {
      entityScope: scope.entityScope,
      vendorId: scope.vendorId,
      periodId: periodParam ? parsePositiveInt(periodParam, "periodId") : undefined,
      status: statusParam ? (statusParam as JournalEntryStatus) : undefined,
      fromDate,
      toDate,
      limit: limitParam ? Number(limitParam) : undefined,
    });
    return glJson({ ...scope, journals });
  } catch (error) {
    return glErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const profile = await requireAdminProfile(request);
    const body = (await request.json()) as Record<string, unknown>;
    const action = String(body.action ?? "post").trim();
    const scope = resolveAdminScopeFromBody(body);
    const requestId = request.headers.get("cf-ray") ?? "";
    const db = getD1();

    if (action === "post_draft") {
      const journalEntryId = parsePositiveInt(String(body.journalEntryId ?? ""), "journalEntryId");
      const result = await commitDraftJournalEntry({
        db,
        journalEntryId,
        entityScope: scope.entityScope,
        vendorId: scope.vendorId,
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
      entityScope: scope.entityScope,
      vendorId: scope.vendorId,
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
