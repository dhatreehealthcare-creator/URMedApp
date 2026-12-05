import type { DbQueryable } from "../../../../db/client";
import { withDomainDb } from "../../../../db/runtime";
import { getR2 } from "../../../../db/storage";
import { appendAuditEvent } from "../../../../lib/audit";
import { errorResponse, requireLocalProfile } from "../../../../lib/auth-server";
import { canDownloadStoredDocument } from "../../../../lib/document-access";

type DocumentRow = {
  id: number; ownerProfileId: number | null; vendorId: number | null; objectKey: string;
  purpose: string; originalFilename: string; mimeType: string; status: string;
};

function isPgQueryable(db: D1Database | DbQueryable): db is DbQueryable {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { profile } = await requireLocalProfile(request, ["customer", "vendor", "admin", "delivery"], { allowIncompleteVendor: true });
    const id = Number((await context.params).id);
    if (!Number.isInteger(id) || id < 1) return Response.json({ error: "Document is invalid" }, { status: 400 });

    const authorizedRow = await withDomainDb(async (conn) => {
      const row = isPgQueryable(conn)
        ? await conn.queryOne<DocumentRow>(
            `
              SELECT id, owner_profile_id AS "ownerProfileId", vendor_id AS "vendorId", object_key AS "objectKey",
                purpose, original_filename AS "originalFilename", mime_type AS "mimeType", status
              FROM stored_documents
              WHERE id = $1
              LIMIT 1
            `,
            [id],
          )
        : await (conn as D1Database).prepare(`
            SELECT id, owner_profile_id AS ownerProfileId, vendor_id AS vendorId, object_key AS objectKey,
              purpose, original_filename AS originalFilename, mime_type AS mimeType, status
            FROM stored_documents WHERE id = ? LIMIT 1
          `).bind(id).first<DocumentRow>();

      if (!row || row.status !== "active") return null;
      const allowed = await canDownloadStoredDocument({ request, profile, document: row, database: conn });
      if (!allowed) return null;
      return row;
    });

    if (!authorizedRow) return Response.json({ error: "Document not found" }, { status: 404 });
    const object = await getR2().get(authorizedRow.objectKey);
    if (!object) return Response.json({ error: "Document bytes are unavailable" }, { status: 404 });

    await withDomainDb((conn) =>
      appendAuditEvent({
        vendorId: authorizedRow.vendorId,
        actorProfileId: profile.id,
        action: "document.downloaded",
        entityType: "stored_document",
        entityId: authorizedRow.id,
        after: { purpose: authorizedRow.purpose, filename: authorizedRow.originalFilename },
        requestId: request.headers.get("cf-ray") ?? "",
      }, conn),
    );

    return new Response(object.body, { headers: {
      "Content-Type": authorizedRow.mimeType,
      "Content-Disposition": `inline; filename="${authorizedRow.originalFilename.replaceAll('"', "")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    } });
  } catch (error) {
    return errorResponse(error);
  }
}
