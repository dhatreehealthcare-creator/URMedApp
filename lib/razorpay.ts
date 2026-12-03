import { getRequiredRuntimeValue } from "./runtime-env.ts";

const RAZORPAY_API = "https://api.razorpay.com/v1";

type RazorpayErrorBody = {
  error?: { description?: string };
};

export type RazorpayPayment = {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: string;
};

export type RazorpayRefund = {
  id: string;
  payment_id: string;
  amount: number;
  currency: string;
  receipt: string;
  status: "pending" | "processed" | "failed";
};

export type RazorpaySettlementRecord = {
  id: string;
  entity: "settlement";
  amount: number;
  status: string;
  fees: number;
  tax: number;
  utr: string;
  created_at: number;
  supplier_gstin?: string;
  tax_invoice_number?: string;
  tax_invoice_date?: string;
};

export type RazorpaySettlementReconItem = {
  entity_id: string;
  type: string;
  debit: number;
  credit: number;
  amount: number;
  currency: string;
  fee: number;
  tax: number;
  settled: boolean;
  created_at: number;
  settled_at: number | null;
  settlement_id: string;
  order_id: string;
  settlement_utr: string;
  description?: string;
};

export class RazorpayProviderError extends Error {
  readonly status: number;

  constructor(message: string, status = 502) {
    super(message);
    this.name = "RazorpayProviderError";
    this.status = status;
  }
}

function authorizationHeader() {
  const keyId = getRequiredRuntimeValue("RAZORPAY_KEY_ID");
  const keySecret = getRequiredRuntimeValue("RAZORPAY_KEY_SECRET");
  return `Basic ${btoa(`${keyId}:${keySecret}`)}`;
}

async function parseResponse<T>(response: Response, fallback: string): Promise<T> {
  let payload: (T & RazorpayErrorBody) | null = null;
  try {
    payload = await response.json() as T & RazorpayErrorBody;
  } catch {
    throw new RazorpayProviderError(fallback);
  }
  if (!response.ok) {
    throw new RazorpayProviderError(payload.error?.description?.trim() || fallback);
  }
  return payload;
}

export async function fetchRazorpayPayment(paymentId: string): Promise<RazorpayPayment> {
  const response = await fetch(`${RAZORPAY_API}/payments/${encodeURIComponent(paymentId)}`, {
    headers: { Authorization: authorizationHeader() },
  });
  const payload = await parseResponse<Partial<RazorpayPayment>>(response, "Razorpay could not verify the payment");
  if (!payload.id || !payload.order_id || !Number.isInteger(payload.amount) || !payload.currency || !payload.status) {
    throw new RazorpayProviderError("Razorpay returned an incomplete payment record");
  }
  return payload as RazorpayPayment;
}

export async function createRazorpayRefund(input: {
  paymentId: string;
  amountPaise: number;
  receipt: string;
  orderId: number;
  reason: string;
}): Promise<RazorpayRefund> {
  const response = await fetch(`${RAZORPAY_API}/payments/${encodeURIComponent(input.paymentId)}/refund`, {
    method: "POST",
    headers: {
      Authorization: authorizationHeader(),
      "Content-Type": "application/json",
      "X-Refund-Idempotency": input.receipt,
    },
    body: JSON.stringify({
      amount: input.amountPaise,
      speed: "normal",
      receipt: input.receipt,
      notes: { urmed_order_id: String(input.orderId), reason: input.reason.slice(0, 200) },
    }),
  });
  const payload = await parseResponse<Partial<RazorpayRefund>>(response, "Razorpay could not initiate the refund");
  if (!payload.id || payload.payment_id !== input.paymentId || payload.amount !== input.amountPaise
    || payload.currency !== "INR" || payload.receipt !== input.receipt
    || !["pending", "processed", "failed"].includes(payload.status ?? "")) {
    throw new RazorpayProviderError("Razorpay returned an inconsistent refund record");
  }
  return payload as RazorpayRefund;
}

export async function fetchRazorpaySettlement(settlementId: string): Promise<RazorpaySettlementRecord> {
  const cleanId = String(settlementId ?? "").trim();
  if (!cleanId) {
    throw new RazorpayProviderError("Settlement ID is required", 400);
  }
  const response = await fetch(`${RAZORPAY_API}/settlements/${encodeURIComponent(cleanId)}`, {
    headers: { Authorization: authorizationHeader() },
  });
  const payload = await parseResponse<Partial<RazorpaySettlementRecord>>(response, "Razorpay could not fetch the settlement");
  if (!payload.id || !Number.isInteger(payload.amount) || !Number.isInteger(payload.fees) || !Number.isInteger(payload.tax) || !payload.status) {
    throw new RazorpayProviderError("Razorpay returned an incomplete settlement record");
  }
  return {
    id: payload.id,
    entity: "settlement",
    amount: Number(payload.amount),
    status: String(payload.status),
    fees: Number(payload.fees),
    tax: Number(payload.tax),
    utr: String(payload.utr ?? "").trim(),
    created_at: Number(payload.created_at ?? 0),
    supplier_gstin: payload.supplier_gstin ? String(payload.supplier_gstin).trim().toUpperCase() : undefined,
    tax_invoice_number: payload.tax_invoice_number ? String(payload.tax_invoice_number).trim() : undefined,
    tax_invoice_date: payload.tax_invoice_date ? String(payload.tax_invoice_date).trim() : undefined,
  };
}

export async function fetchRazorpaySettlements(input?: {
  count?: number;
  skip?: number;
  from?: number;
  to?: number;
}): Promise<RazorpaySettlementRecord[]> {
  const params = new URLSearchParams();
  if (input?.count !== undefined) params.set("count", String(input.count));
  if (input?.skip !== undefined) params.set("skip", String(input.skip));
  if (input?.from !== undefined) params.set("from", String(input.from));
  if (input?.to !== undefined) params.set("to", String(input.to));
  const query = params.toString();
  const response = await fetch(`${RAZORPAY_API}/settlements${query ? `?${query}` : ""}`, {
    headers: { Authorization: authorizationHeader() },
  });
  const payload = await parseResponse<{ items?: Partial<RazorpaySettlementRecord>[] }>(response, "Razorpay could not list settlements");
  if (!Array.isArray(payload.items)) {
    throw new RazorpayProviderError("Razorpay returned an invalid settlements list payload");
  }
  return payload.items.map((item) => {
    if (!item.id || !Number.isInteger(item.amount) || !Number.isInteger(item.fees) || !Number.isInteger(item.tax)) {
      throw new RazorpayProviderError("Razorpay returned an incomplete settlement list item");
    }
    return {
      id: item.id,
      entity: "settlement",
      amount: Number(item.amount),
      status: String(item.status ?? ""),
      fees: Number(item.fees),
      tax: Number(item.tax),
      utr: String(item.utr ?? "").trim(),
      created_at: Number(item.created_at ?? 0),
      supplier_gstin: item.supplier_gstin ? String(item.supplier_gstin).trim().toUpperCase() : undefined,
      tax_invoice_number: item.tax_invoice_number ? String(item.tax_invoice_number).trim() : undefined,
      tax_invoice_date: item.tax_invoice_date ? String(item.tax_invoice_date).trim() : undefined,
    };
  });
}

export async function fetchRazorpaySettlementRecon(input: {
  year: number;
  month: number;
  day?: number;
  count?: number;
  skip?: number;
}): Promise<RazorpaySettlementReconItem[]> {
  const params = new URLSearchParams({
    year: String(input.year),
    month: String(input.month),
  });
  if (input.day !== undefined) params.set("day", String(input.day));
  if (input.count !== undefined) params.set("count", String(input.count));
  if (input.skip !== undefined) params.set("skip", String(input.skip));
  const response = await fetch(`${RAZORPAY_API}/settlements/recon/combined?${params.toString()}`, {
    headers: { Authorization: authorizationHeader() },
  });
  const payload = await parseResponse<{ items?: Partial<RazorpaySettlementReconItem>[] }>(
    response,
    "Razorpay could not fetch settlement reconciliation items",
  );
  if (!Array.isArray(payload.items)) {
    throw new RazorpayProviderError("Razorpay returned an invalid settlement recon payload");
  }
  return payload.items.map((item) => {
    if (!item.entity_id || !item.type || !Number.isInteger(item.amount)) {
      throw new RazorpayProviderError("Razorpay returned an incomplete settlement recon item");
    }
    return {
      entity_id: String(item.entity_id),
      type: String(item.type),
      debit: Number(item.debit ?? 0),
      credit: Number(item.credit ?? 0),
      amount: Number(item.amount),
      currency: String(item.currency ?? "INR"),
      fee: Number(item.fee ?? 0),
      tax: Number(item.tax ?? 0),
      settled: Boolean(item.settled),
      created_at: Number(item.created_at ?? 0),
      settled_at: item.settled_at !== null && item.settled_at !== undefined ? Number(item.settled_at) : null,
      settlement_id: String(item.settlement_id ?? ""),
      order_id: String(item.order_id ?? ""),
      settlement_utr: String(item.settlement_utr ?? ""),
      description: item.description ? String(item.description) : undefined,
    };
  });
}
