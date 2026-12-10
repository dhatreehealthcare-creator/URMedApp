import { withDomainDb } from "../../../../db/runtime";
import { requireAdminProfile } from "../../../../lib/admin-access";
import { errorResponse } from "../../../../lib/auth-server";
import { cleanCategoryName, cleanCategoryStatus, listProductCategories, ProductCategoryError, saveProductCategoryForm } from "../../../../lib/dosage-form-governance";

const noStore = { "Cache-Control": "private, no-store" };

function failure(error: unknown) {
  if (error instanceof ProductCategoryError) return Response.json({ error: error.message }, { status: error.status, headers: noStore });
  return errorResponse(error);
}

async function readBody(request: Request) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") throw new ProductCategoryError("Send the category details", 400);
  return body as Record<string, unknown>;
}

export async function GET(request: Request) {
  try {
    await requireAdminProfile(request);
    const result = await withDomainDb((db) => listProductCategories(db, new URL(request.url)));
    return Response.json(result, { headers: noStore });
  } catch (error) {
    return failure(error);
  }
}

/** Adds a category. New categories start active. */
export async function POST(request: Request) {
  try {
    const profile = await requireAdminProfile(request);
    const name = cleanCategoryName((await readBody(request)).name);
    const category = await withDomainDb((db) => saveProductCategoryForm({ db, name, actorProfileId: profile.id, requestId: request.headers.get("cf-ray") ?? "" }));
    return Response.json({ category }, { status: 201, headers: noStore });
  } catch (error) {
    return failure(error);
  }
}

/** Renames a category, switches it on or off, or both. */
export async function PATCH(request: Request) {
  try {
    const profile = await requireAdminProfile(request);
    const body = await readBody(request);
    const id = Number(body.id);
    if (!Number.isInteger(id) || id < 1) throw new ProductCategoryError("Choose a valid category", 400);
    if (body.name === undefined && body.status === undefined) throw new ProductCategoryError("Nothing to change", 400);
    const name = body.name === undefined ? undefined : cleanCategoryName(body.name);
    const status = body.status === undefined ? undefined : cleanCategoryStatus(body.status);
    const category = await withDomainDb((db) => saveProductCategoryForm({ db, id, name, status, actorProfileId: profile.id, requestId: request.headers.get("cf-ray") ?? "" }));
    return Response.json({ category }, { headers: noStore });
  } catch (error) {
    return failure(error);
  }
}
