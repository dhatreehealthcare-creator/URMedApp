import type { DbClient } from "../../../../db/client";
import { withDomainDb } from "../../../../db/runtime";
import { getR2 } from "../../../../db/storage";
import { appendAuditEvent } from "../../../../lib/audit";
import { errorResponse } from "../../../../lib/auth-server";
import {
  enrichOcrWithCatalogAndSupplierMatches,
  extractTextFromPdfBytes,
  parsePurchaseOrderText,
} from "../../../../lib/purchase-ocr";
import { requireVendorPermission } from "../../../../lib/vendor-access";

const privateHeaders = { "Cache-Control": "private, no-store" };

function isPgClient(db: D1Database | DbClient): db is DbClient {
  return "engine" in db && db.engine === "postgres";
}

export async function POST(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "purchase.write");
    const body = (await request.json()) as Record<string, unknown>;
    const documentId = body.documentId ? Number(body.documentId) : 0;
    let extractedText = typeof body.extractedText === "string" ? body.extractedText.trim() : "";

    let documentRecord: { id: number; objectKey: string; mimeType: string; originalFilename: string } | null = null;
    if (documentId > 0) {
      documentRecord = await withDomainDb(async (conn) => {
        if (isPgClient(conn)) {
          return conn.queryOne<{ id: number; objectKey: string; mimeType: string; originalFilename: string }>(
            `
              SELECT id, object_key AS "objectKey", mime_type AS "mimeType", original_filename AS "originalFilename"
              FROM stored_documents
              WHERE id = $1 AND vendor_id = $2 AND purpose = 'purchase_order_document'
                AND status = 'active' AND malware_status = 'content_validated'
              LIMIT 1
            `,
            [documentId, vendorId],
          );
        }
        return (conn as D1Database)
          .prepare(
            `
              SELECT id, object_key AS objectKey, mime_type AS mimeType, original_filename AS originalFilename
              FROM stored_documents
              WHERE id = ? AND vendor_id = ? AND purpose = 'purchase_order_document'
                AND status = 'active' AND malware_status = 'content_validated'
              LIMIT 1
            `,
          )
          .bind(documentId, vendorId)
          .first<{ id: number; objectKey: string; mimeType: string; originalFilename: string }>();
      });
      if (!documentRecord) {
        return Response.json({ error: "Purchase order document was not found for this pharmacy" }, { status: 404 });
      }
      if (!extractedText && documentRecord.mimeType === "application/pdf") {
        const stored = await getR2().get(documentRecord.objectKey);
        if (stored) {
          const buf = new Uint8Array(await new Response(stored.body).arrayBuffer());
          extractedText = extractTextFromPdfBytes(buf);
        }
      }
    }

    const parsed = parsePurchaseOrderText(extractedText);
    const enriched = await withDomainDb((conn) =>
      enrichOcrWithCatalogAndSupplierMatches(conn, vendorId, parsed),
    );

    if (documentRecord) {
      await appendAuditEvent({
        vendorId,
        actorProfileId: profile.id,
        action: "purchase_order.ocr_parsed",
        entityType: "stored_document",
        entityId: documentRecord.id,
        after: {
          filename: documentRecord.originalFilename,
          invoiceNumber: enriched.invoiceNumber,
          lineCount: enriched.lines.length,
        },
        requestId: request.headers.get("cf-ray") ?? "",
      });
    }

    return Response.json(
      {
        document: documentRecord
          ? { id: documentRecord.id, filename: documentRecord.originalFilename, mimeType: documentRecord.mimeType }
          : null,
        ocr: enriched,
      },
      { headers: privateHeaders },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
