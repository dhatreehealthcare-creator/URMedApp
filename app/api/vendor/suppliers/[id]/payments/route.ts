import { withDomainDb } from "../../../../../../db/runtime";
import { errorResponse } from "../../../../../../lib/auth-server";
import {
  listSupplierPayments,
  recordSupplierPayment,
  SupplierPaymentError,
} from "../../../../../../lib/supplier-payments";
import { requireVendorPermission } from "../../../../../../lib/vendor-access";

const privateHeaders = { "Cache-Control": "private, no-store" };

function parseSupplierId(rawId: string) {
  const supplierId = Number(rawId);
  if (!Number.isInteger(supplierId) || supplierId < 1) {
    throw new SupplierPaymentError("Supplier is invalid", 400);
  }
  return supplierId;
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { vendorId } = await requireVendorPermission(request, "purchase.write");
    const { id } = await params;
    const supplierId = parseSupplierId(id);
    const data = await withDomainDb((conn) => listSupplierPayments(conn, vendorId, supplierId));
    return Response.json(data, { headers: privateHeaders });
  } catch (error) {
    if (error instanceof SupplierPaymentError) {
      return Response.json({ error: error.message }, { status: error.status, headers: privateHeaders });
    }
    return errorResponse(error);
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "purchase.write");
    const { id } = await params;
    const supplierId = parseSupplierId(id);
    const body = await request.json();
    const result = await withDomainDb((conn) =>
      recordSupplierPayment({
        db: conn,
        vendorId,
        supplierId,
        actorProfileId: profile.id,
        body,
        requestId: request.headers.get("cf-ray") ?? "",
      }),
    );
    return Response.json(result, { status: result.replayed ? 200 : 201, headers: privateHeaders });
  } catch (error) {
    if (error instanceof SupplierPaymentError) {
      return Response.json({ error: error.message }, { status: error.status, headers: privateHeaders });
    }
    return errorResponse(error);
  }
}
