import type { DbClient } from "../../../../../db/client";
import { withDomainDb } from "../../../../../db/runtime";
import { errorResponse } from "../../../../../lib/auth-server";
import { normalizePosLookup, OfflinePosError } from "../../../../../lib/offline-pos";
import { requireVendorPermission } from "../../../../../lib/vendor-access";

function isPgClient(value: D1Database | DbClient): value is DbClient {
  return Boolean(value && typeof value === "object" && "engine" in value && value.engine === "postgres");
}

type CustomerRow = {
  id: number;
  name: string;
  email: string;
  phone: string;
};

export async function GET(request: Request) {
  try {
    await requireVendorPermission(request, "sale.write");
    const lookup = normalizePosLookup(new URL(request.url).searchParams.get("q"));
    const customer = await withDomainDb(async (conn) => {
      if (isPgClient(conn)) {
        const pgPredicate = lookup.kind === "phone" ? "phone = $1" : "LOWER(TRIM(email)) = $1";
        return conn.queryOne<CustomerRow>(
          `
            SELECT id, name, email, phone FROM account_profiles
            WHERE role = 'customer' AND status = 'active'
              AND email_verified = TRUE AND phone_verified = TRUE AND ${pgPredicate}
            LIMIT 1
          `,
          [lookup.value],
        );
      }

      const predicate = lookup.kind === "phone" ? "phone = ?" : "lower(trim(email)) = ?";
      return conn.prepare(`
        SELECT id, name, email, phone FROM account_profiles
        WHERE role = 'customer' AND status = 'active'
          AND email_verified = 1 AND phone_verified = 1 AND ${predicate}
        LIMIT 1
      `).bind(lookup.value).first<CustomerRow>();
    });

    return Response.json({ customer: customer ?? null }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    if (error instanceof OfflinePosError) {
      return Response.json({ error: error.message }, { status: error.status, headers: { "Cache-Control": "no-store" } });
    }
    return errorResponse(error);
  }
}
