import { withDomainDb } from "../../../../db/runtime";
import { requireAdminProfile } from "../../../../lib/admin-access";
import { errorResponse } from "../../../../lib/auth-server";
import { GlDomainError } from "../../../../lib/gl-shared";
import {
  getAdminRazorpaySettlementOverview,
  ingestRazorpaySettlementBatch,
  parseRazorpaySettlementCsv,
  syncRazorpaySettlementsFromApi,
} from "../../../../lib/razorpay-settlement";
import { RazorpayProviderError } from "../../../../lib/razorpay";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  try {
    const admin = await requireAdminProfile(request);
    const url = new URL(request.url);
    const status = url.searchParams.get("status")?.trim() || undefined;
    const limitParam = url.searchParams.get("limit")?.trim();
    const overview = await withDomainDb((conn) =>
      getAdminRazorpaySettlementOverview(conn, {
        status,
        limit: limitParam ? Number(limitParam) : undefined,
      }),
    );
    return Response.json({ ...overview, viewerProfileId: admin.id }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof GlDomainError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE });
    }
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const admin = await requireAdminProfile(request);
    const body = (await request.json()) as Record<string, unknown>;
    const action = String(body.action ?? "").trim();
    const requestId = request.headers.get("cf-ray") ?? "";

    if (action === "api_sync") {
      const result = await withDomainDb((conn) =>
        syncRazorpaySettlementsFromApi({
          db: conn,
          actorProfileId: admin.id,
          settlementId: body.settlementId ? String(body.settlementId) : undefined,
          settlementDate: body.settlementDate ? String(body.settlementDate) : undefined,
          supplierGstin: body.supplierGstin ? String(body.supplierGstin) : undefined,
          taxInvoiceNumber: body.taxInvoiceNumber ? String(body.taxInvoiceNumber) : undefined,
          taxInvoiceDate: body.taxInvoiceDate ? String(body.taxInvoiceDate) : undefined,
          requestId,
        }),
      );
      return Response.json(result, { status: 201, headers: NO_STORE });
    }

    if (action === "manual_json") {
      const result = await withDomainDb((conn) =>
        ingestRazorpaySettlementBatch({
          db: conn,
          actorProfileId: admin.id,
          source: "manual_json",
          idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : undefined,
          providerSettlementId: String(body.providerSettlementId ?? ""),
          utr: body.utr ? String(body.utr) : "",
          settlementDate: String(body.settlementDate ?? ""),
          grossCapturePaise: Number(body.grossCapturePaise),
          refundDeductionPaise: Number(body.refundDeductionPaise ?? 0),
          adjustmentPaise: Number(body.adjustmentPaise ?? 0),
          feePaise: Number(body.feePaise ?? 0),
          feeTaxPaise: Number(body.feeTaxPaise ?? 0),
          cgstFeePaise: body.cgstFeePaise !== undefined && body.cgstFeePaise !== null && body.cgstFeePaise !== ""
            ? Number(body.cgstFeePaise) : undefined,
          sgstFeePaise: body.sgstFeePaise !== undefined && body.sgstFeePaise !== null && body.sgstFeePaise !== ""
            ? Number(body.sgstFeePaise) : undefined,
          igstFeePaise: body.igstFeePaise !== undefined && body.igstFeePaise !== null && body.igstFeePaise !== ""
            ? Number(body.igstFeePaise) : undefined,
          netSettlementPaise: body.netSettlementPaise !== undefined && body.netSettlementPaise !== null && body.netSettlementPaise !== ""
            ? Number(body.netSettlementPaise) : undefined,
          supplierGstin: body.supplierGstin ? String(body.supplierGstin) : undefined,
          taxInvoiceNumber: body.taxInvoiceNumber ? String(body.taxInvoiceNumber) : undefined,
          taxInvoiceDate: body.taxInvoiceDate ? String(body.taxInvoiceDate) : undefined,
          notes: body.notes ? String(body.notes) : undefined,
          items: Array.isArray(body.items) ? (body.items as never[]) : [],
          requestId,
        }),
      );
      return Response.json(result, { status: result.duplicate ? 200 : 201, headers: NO_STORE });
    }

    if (action === "manual_csv") {
      const batches = parseRazorpaySettlementCsv(String(body.csvText ?? ""));
      const imported = await withDomainDb(async (conn) => {
        const rows = [];
        for (const batch of batches) {
          const res = await ingestRazorpaySettlementBatch({
            db: conn,
            actorProfileId: admin.id,
            source: "manual_csv",
            idempotencyKey: body.idempotencyKey
              ? `${String(body.idempotencyKey)}:${batch.providerSettlementId}`
              : undefined,
            ...batch,
            supplierGstin: body.supplierGstin ? String(body.supplierGstin) : batch.supplierGstin,
            taxInvoiceNumber: body.taxInvoiceNumber ? String(body.taxInvoiceNumber) : batch.taxInvoiceNumber,
            taxInvoiceDate: body.taxInvoiceDate ? String(body.taxInvoiceDate) : batch.taxInvoiceDate,
            requestId,
          });
          rows.push(res);
        }
        return rows;
      });
      return Response.json({ imported }, { status: 201, headers: NO_STORE });
    }

    return Response.json({ error: "Unsupported settlement ingestion action", code: "invalid_action" }, { status: 400, headers: NO_STORE });
  } catch (error) {
    if (error instanceof GlDomainError || error instanceof RazorpayProviderError) {
      const code = error instanceof GlDomainError ? error.code : "razorpay_provider_error";
      return Response.json({ error: error.message, code }, { status: error.status, headers: NO_STORE });
    }
    return errorResponse(error);
  }
}
