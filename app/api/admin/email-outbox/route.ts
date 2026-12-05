import { withDomainDb } from "../../../../db/runtime";
import { requireAdminProfile } from "../../../../lib/admin-access";
import { errorResponse } from "../../../../lib/auth-server";
import {
  listTransactionalEmailOutbox,
  retryDeadLetterEmail,
  TransactionalEmailOutboxError,
} from "../../../../lib/transactional-email-outbox";

const ALLOWED_STATUSES = new Set(["queued", "processing", "sent", "retry_wait", "dead_letter", "cancelled"]);
const privateResponseHeaders = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  try {
    await requireAdminProfile(request);
    const statusParam = new URL(request.url).searchParams.get("status")?.trim() ?? "";
    if (statusParam && !ALLOWED_STATUSES.has(statusParam)) {
      return Response.json({ error: "Outbox status filter is invalid" }, { status: 400, headers: privateResponseHeaders });
    }
    const payload = await withDomainDb((db) =>
      listTransactionalEmailOutbox(db, statusParam || undefined),
    );
    return Response.json(payload, { headers: privateResponseHeaders });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const profile = await requireAdminProfile(request);
    const body = await request.json() as Record<string, unknown>;
    const action = String(body.action ?? "").trim();
    if (action !== "retry_dead_letter") {
      return Response.json({ error: "Outbox action is invalid" }, { status: 400, headers: privateResponseHeaders });
    }
    const id = Number(body.id);
    if (!Number.isInteger(id) || id < 1) {
      return Response.json({ error: "Email outbox item is invalid" }, { status: 400, headers: privateResponseHeaders });
    }
    const result = await withDomainDb((db) =>
      retryDeadLetterEmail({
        db,
        id,
        actorProfileId: profile.id,
        requestId: request.headers.get("cf-ray") ?? "",
      }),
    );
    return Response.json(result, { headers: privateResponseHeaders });
  } catch (error) {
    if (error instanceof TransactionalEmailOutboxError) {
      return Response.json({ error: error.message }, { status: error.status, headers: privateResponseHeaders });
    }
    return errorResponse(error);
  }
}
