import { withDomainDb } from "../../../../db/runtime";
import { errorResponse, requireLocalProfile } from "../../../../lib/auth-server";
import { listCustomerReceivables } from "../../../../lib/customer-credit-collections";

const privateHeaders = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  try {
    const { profile } = await requireLocalProfile(request, ["customer"]);
    const data = await withDomainDb((db) => listCustomerReceivables(db, profile.id));
    return Response.json(data, { headers: privateHeaders });
  } catch (error) {
    return errorResponse(error);
  }
}
