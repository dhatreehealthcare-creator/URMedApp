import { withDomainDb } from "../../../../../db/runtime";
import { errorResponse } from "../../../../../lib/auth-server";
import { getVendorTaxInvoice, taxInvoiceResponse } from "../../../../../lib/tax-invoice";
import { requireVendorPermission } from "../../../../../lib/vendor-access";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { vendorId } = await requireVendorPermission(request, "sale.write");
    const invoiceId = Number((await context.params).id);
    if (!Number.isInteger(invoiceId) || invoiceId < 1) {
      return Response.json({ error: "Invoice is invalid" }, { status: 400, headers: { "Cache-Control": "private, no-store" } });
    }
    const invoice = await withDomainDb((conn) => getVendorTaxInvoice(conn, invoiceId, vendorId));
    if (!invoice) return Response.json({ error: "Invoice not found" }, { status: 404, headers: { "Cache-Control": "private, no-store" } });
    return taxInvoiceResponse(invoice, new URL(request.url).searchParams.get("format"));
  } catch (error) {
    return errorResponse(error);
  }
}
