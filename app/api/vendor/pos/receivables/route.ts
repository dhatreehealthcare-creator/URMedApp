import { withDomainDb } from "../../../../../db/runtime";
import { errorResponse } from "../../../../../lib/auth-server";
import {
  CustomerReceivableError,
  listVendorReceivables,
  recordCustomerCreditCollection,
} from "../../../../../lib/customer-credit-collections";
import { requireVendorPermission } from "../../../../../lib/vendor-access";

const privateHeaders = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  try {
    const { vendorId } = await requireVendorPermission(request, "sale.write");
    const url = new URL(request.url);
    const includeSettled = url.searchParams.get("includeSettled") === "1";
    const customerParam = url.searchParams.get("customerProfileId");
    const customerProfileId = customerParam && /^\d+$/.test(customerParam) ? Number(customerParam) : null;
    const data = await withDomainDb((db) => listVendorReceivables(db, vendorId, { includeSettled, customerProfileId }));
    return Response.json(data, { headers: privateHeaders });
  } catch (error) {
    if (error instanceof CustomerReceivableError) {
      return Response.json({ error: error.message }, { status: error.status, headers: privateHeaders });
    }
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "sale.write");
    const body = await request.json();
    const result = await withDomainDb((db) => recordCustomerCreditCollection({
      db,
      vendorId,
      actorProfileId: profile.id,
      body,
      requestId: request.headers.get("cf-ray") ?? "",
    }));
    return Response.json(result, { status: result.replayed ? 200 : 201, headers: privateHeaders });
  } catch (error) {
    if (error instanceof CustomerReceivableError) {
      return Response.json({ error: error.message }, { status: error.status, headers: privateHeaders });
    }
    return errorResponse(error);
  }
}
