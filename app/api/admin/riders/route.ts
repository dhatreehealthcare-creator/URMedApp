import { withDomainDb } from "../../../../db/runtime";
import { errorResponse, requireLocalProfile } from "../../../../lib/auth-server";
import { createRider, listRiders, RiderError, setRiderActive } from "../../../../lib/riders";

const privateJson = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const failure = (error: unknown) => (error instanceof RiderError ? privateJson({ error: error.message }, error.status) : errorResponse(error));

export async function GET(request: Request) {
  try {
    await requireLocalProfile(request, ["admin"]);
    return privateJson({ riders: await withDomainDb((db) => listRiders(db)) });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    const { profile } = await requireLocalProfile(request, ["admin"]);
    const body = await request.json() as Record<string, unknown>;
    const created = await withDomainDb((db) => createRider(db, body, profile.id, request.headers.get("cf-ray") ?? ""));
    return privateJson(created, 201);
  } catch (error) {
    return failure(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const { profile } = await requireLocalProfile(request, ["admin"]);
    const body = await request.json() as Record<string, unknown>;
    const agentId = Number(body.agentId);
    if (!Number.isInteger(agentId) || agentId < 1 || typeof body.active !== "boolean") return privateJson({ error: "Rider is invalid" }, 400);
    await withDomainDb((db) => setRiderActive(db, agentId, body.active as boolean, profile.id, request.headers.get("cf-ray") ?? ""));
    return privateJson({ updated: true });
  } catch (error) {
    return failure(error);
  }
}
