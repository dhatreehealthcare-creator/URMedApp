import { errorResponse } from "./auth-server";
import { GlDomainError, type GlEntityScope } from "./gl-shared";

export const PRIVATE_GL_HEADERS = { "Cache-Control": "private, no-store" } as const;

export function glJson(payload: unknown, status = 200) {
  return Response.json(payload, { status, headers: PRIVATE_GL_HEADERS });
}

export async function glErrorResponse(error: unknown) {
  if (error instanceof GlDomainError) {
    return Response.json(
      { error: error.message, code: error.code },
      { status: error.status, headers: PRIVATE_GL_HEADERS },
    );
  }
  return errorResponse(error);
}

export function parsePositiveInt(raw: string | null | undefined, label: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new GlDomainError(`${label} is invalid`, 400, "invalid_identifier");
  }
  return value;
}

export function resolveAdminScopeFromQuery(url: URL): { entityScope: GlEntityScope; vendorId: number | null } {
  const vendorParam = url.searchParams.get("vendorId");
  const scopeParam = url.searchParams.get("entityScope")?.trim();
  if (scopeParam === "vendor" || (vendorParam !== null && vendorParam !== "")) {
    return { entityScope: "vendor", vendorId: parsePositiveInt(vendorParam, "vendorId") };
  }
  return { entityScope: "platform", vendorId: null };
}

export function resolveAdminScopeFromBody(body: Record<string, unknown>): {
  entityScope: GlEntityScope;
  vendorId: number | null;
} {
  const scopeParam = String(body.entityScope ?? "").trim();
  if (scopeParam === "vendor" || (scopeParam === "" && body.vendorId !== undefined && body.vendorId !== null && body.vendorId !== "")) {
    return { entityScope: "vendor", vendorId: parsePositiveInt(String(body.vendorId), "vendorId") };
  }
  if (scopeParam && scopeParam !== "platform") {
    throw new GlDomainError("entityScope must be platform or vendor", 400, "invalid_entity_scope");
  }
  if (body.vendorId !== undefined && body.vendorId !== null && body.vendorId !== "") {
    throw new GlDomainError("Platform scope cannot include vendorId", 400, "invalid_platform_scope");
  }
  return { entityScope: "platform", vendorId: null };
}
