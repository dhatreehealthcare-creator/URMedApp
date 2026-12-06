import type { DbClient } from "../../../../db/client";
import { withDomainDb } from "../../../../db/runtime";
import { getR2 } from "../../../../db/storage";
import { appendAuditEvent } from "../../../../lib/audit";
import { errorResponse } from "../../../../lib/auth-server";
import {
  enrichOcrWithCatalogAndSupplierMatches,
  inspectPdfDocumentBytes,
  parsePurchaseOrderText,
  type PurchaseDocumentType,
} from "../../../../lib/purchase-ocr";
import { requireVendorPermission } from "../../../../lib/vendor-access";

const privateHeaders = { "Cache-Control": "private, no-store" };

function isPgClient(db: D1Database | DbClient): db is DbClient {
  return "engine" in db && db.engine === "postgres";
}

type StoredPoDoc = { id: number; objectKey: string; mimeType: string; originalFilename: string };

export async function POST(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "purchase.write");
    const body = (await request.json()) as Record<string, unknown>;
    const rawIds: number[] = Array.isArray(body.documentIds)
      ? body.documentIds.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0).slice(0, 10)
      : [];
    const singleDocumentId = body.documentId ? Number(body.documentId) : 0;
    if (singleDocumentId > 0 && !rawIds.includes(singleDocumentId)) {
      rawIds.unshift(singleDocumentId);
    }

    const documentTypeOverride: PurchaseDocumentType | undefined =
      body.documentType === "purchase_order" || body.documentType === "supplier_invoice"
        ? body.documentType
        : undefined;

    let extractedText = typeof body.extractedText === "string" ? body.extractedText.trim() : "";
    let totalPageCount = 0;

    const documentRecords: StoredPoDoc[] = [];
    if (rawIds.length > 0) {
      const found = await withDomainDb(async (conn) => {
        const docs: StoredPoDoc[] = [];
        for (const docId of rawIds) {
          const row = isPgClient(conn)
            ? await conn.queryOne<StoredPoDoc>(
                `
                  SELECT id, object_key AS "objectKey", mime_type AS "mimeType", original_filename AS "originalFilename"
                  FROM stored_documents
                  WHERE id = $1 AND vendor_id = $2 AND purpose = 'purchase_order_document'
                    AND status = 'active' AND malware_status = 'content_validated'
                  LIMIT 1
                `,
                [docId, vendorId],
              )
            : await (conn as D1Database)
                .prepare(
                  `
                    SELECT id, object_key AS objectKey, mime_type AS mimeType, original_filename AS originalFilename
                    FROM stored_documents
                    WHERE id = ? AND vendor_id = ? AND purpose = 'purchase_order_document'
                      AND status = 'active' AND malware_status = 'content_validated'
                    LIMIT 1
                  `,
                )
                .bind(docId, vendorId)
                .first<StoredPoDoc>();
          if (!row) return null;
          docs.push(row);
        }
        return docs;
      });
      if (!found || found.length !== rawIds.length) {
        return Response.json({ error: "Purchase order document was not found for this pharmacy" }, { status: 404 });
      }
      documentRecords.push(...found);

      const extractedPages: string[] = [];
      for (const doc of documentRecords) {
        if (doc.mimeType === "application/pdf") {
          const stored = await getR2().get(doc.objectKey);
          if (stored) {
            const buf = new Uint8Array(await new Response(stored.body).arrayBuffer());
            const inspected = inspectPdfDocumentBytes(buf);
            totalPageCount += inspected.pageCount;
            if (!extractedText && inspected.text) extractedPages.push(inspected.text);
          } else {
            totalPageCount += 1;
          }
        } else {
          totalPageCount += 1;
        }
      }
      if (!extractedText && extractedPages.length > 0) {
        extractedText = extractedPages.join("\n");
      }
    }

    const parsed = parsePurchaseOrderText(extractedText, {
      documentTypeOverride,
      pageCount: Math.max(1, totalPageCount || documentRecords.length || 1),
    });
    const enriched = await withDomainDb((conn) =>
      enrichOcrWithCatalogAndSupplierMatches(conn, vendorId, parsed),
    );

    const primaryDoc = documentRecords[0] ?? null;
    if (primaryDoc) {
      await appendAuditEvent({
        vendorId,
        actorProfileId: profile.id,
        action: "purchase_order.ocr_parsed",
        entityType: "stored_document",
        entityId: primaryDoc.id,
        after: {
          filename: primaryDoc.originalFilename,
          documentCount: documentRecords.length,
          documentType: enriched.documentType,
          invoiceNumber: enriched.invoiceNumber,
          lineCount: enriched.lines.length,
          requiresReview: enriched.requiresReview,
        },
        requestId: request.headers.get("cf-ray") ?? "",
      });
    }

    return Response.json(
      {
        document: primaryDoc
          ? { id: primaryDoc.id, filename: primaryDoc.originalFilename, mimeType: primaryDoc.mimeType }
          : null,
        documents: documentRecords.map((doc) => ({
          id: doc.id,
          filename: doc.originalFilename,
          mimeType: doc.mimeType,
        })),
        ocrProcessedAt: new Date().toISOString(),
        ocr: enriched,
      },
      { headers: privateHeaders },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
