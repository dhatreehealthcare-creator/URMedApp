"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle, Banknote, BarChart3, CheckCircle2, ChevronLeft, ChevronRight, CreditCard, Download, Info, Minus,
  Phone, Pill, Plus, Printer, Receipt, RotateCcw, Search, ShieldCheck, ShoppingCart, Smartphone, Store, Trash2,
  UserRound, Wallet, X,
} from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { downloadInvoice, printInvoice } from "./invoice-client";
import { VendorOperationsCenter } from "./operations-centers";
import { calculatePosBill, posCashChange, type PosBatch } from "../lib/vendor-pos-cart";
import { indiaDateTime } from "../lib/india-time";

type Product = {
  productId: number; productName: string; genericName: string; tradeName: string; manufacturer: string;
  strengthValue: string | null; strengthUnit: string | null; packType: string | null; dispensingUom: string | null;
  availableQuantity: number; requiresPrescription: boolean; classificationRequired: boolean; batches: PosBatch[];
};
type Pagination = { page: number; pageSize: number; total: number; totalPages: number };
type CartLine = Product & { quantity: number };
type Customer = { id: number; name: string; email: string; phone: string };
type Branch = { id: number; name: string; branchCode: string };
export type ReceiptDetail = {
  id: number; saleNumber: string; invoiceId: number; invoiceNumber: string; customerName: string; customerPhone: string;
  paymentMode: string; grossPaise: number; discountPaise: number; subtotalPaise: number; taxPaise: number; cgstPaise: number;
  sgstPaise: number; igstPaise: number; totalPaise: number; createdAt: string;
  lines: Array<{ id: number; productName: string; batchNumber: string; expiryDate: string; quantity: number; unitPricePaise: number; discountPaise: number; gstPercent: number; lineTotalPaise: number }>;
};
type Prescription = {
  id: number; captureNumber: string; patientName: string; prescriberName: string; prescribedOn: string; status: string;
  rejectionReason: string; usedInSaleId?: number | null;
  items: Array<{ productId: number; medicineText: string; quantityRequested: number }>;
};
type SaleSummary = { id: number; saleNumber: string; invoiceNumber: string; customerName: string; paymentMode: string; totalPaise: number; createdAt: string };
type Receivable = { offlineSaleId: number; saleNumber: string; customerName: string; totalPaise: number; collectedPaise: number; outstandingPaise: number };
type Collection = { id: number; collectionNumber: string; saleNumber: string; customerName: string; amountPaise: number; paymentMode: string; collectionDate: string };

const money = (paise: number) => `₹${((paise || 0) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (value: string) => {
  const date = new Date(`${value.slice(0, 10)}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
};
const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const unitOf = (product: Product) => product.dispensingUom || "units";
const strengthOf = (product: Product) => [product.strengthValue && `${product.strengthValue}${product.strengthUnit ?? ""}`, product.packType].filter(Boolean).join(" · ");
const message = (reason: unknown, fallback: string) => (reason instanceof Error && reason.message ? reason.message : fallback);

async function payloadOf<T>(response: Response): Promise<T> {
  const result = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(result.error || (response.status === 403 ? "You do not have permission to do this." : "The request could not be completed."));
  return result;
}

function Confirm({ title, children, confirmLabel, busy, onCancel, onConfirm }: { title: string; children: React.ReactNode; confirmLabel: string; busy?: boolean; onCancel: () => void; onConfirm: () => void }) {
  return <div className="vp-modal-backdrop">
    <div aria-label={title} aria-modal="true" className="vp-modal" role="dialog">
      <h2>{title}</h2>
      <div className="vp-modal-body">{children}</div>
      <div className="vp-modal-foot"><button className="od-btn" disabled={busy} onClick={onCancel} type="button">Cancel</button>
        <button className="od-btn primary" disabled={busy} onClick={onConfirm} type="button">{confirmLabel}</button></div>
    </div>
  </div>;
}

export function ReceiptDialog({ receipt, fresh, onClose }: { receipt: ReceiptDetail; fresh: boolean; onClose: () => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const invoice = async (kind: "pdf" | "print") => {
    setBusy(true); setError("");
    try {
      const endpoint = `/api/vendor/invoices/${receipt.invoiceId}`;
      if (kind === "pdf") await downloadInvoice(endpoint); else await printInvoice(endpoint);
    } catch (reason) {
      setError(message(reason, "The GST invoice is unavailable."));
    } finally { setBusy(false); }
  };
  return <div className="vp-modal-backdrop">
    <div aria-label="Sale receipt" aria-modal="true" className="vp-modal wide" role="dialog">
      <div className="vp-modal-title"><h2>{fresh ? <><CheckCircle2 size={22} /> Sale completed</> : <><Receipt size={22} /> Receipt</>}</h2><button aria-label="Close receipt" onClick={onClose} type="button"><X size={20} /></button></div>
      <div className="vp-modal-body">
        <dl className="vp-facts">
          <div><dt>Sale number</dt><dd>{receipt.saleNumber}</dd></div>
          <div><dt>Invoice number</dt><dd>{receipt.invoiceNumber}</dd></div>
          <div><dt>Date and time</dt><dd>{indiaDateTime(receipt.createdAt)}</dd></div>
          <div><dt>Customer</dt><dd>{receipt.customerName}{receipt.customerPhone ? ` · ${receipt.customerPhone}` : ""}</dd></div>
          <div><dt>Payment</dt><dd>{receipt.paymentMode.toUpperCase()}</dd></div>
        </dl>
        <ul className="vp-receipt-lines">{receipt.lines.map((line) => <li key={line.id}>
          <span><strong>{line.productName}</strong><small>Batch {line.batchNumber}{line.expiryDate ? ` · Exp ${day(line.expiryDate)}` : ""} · {line.quantity} × {money(line.unitPricePaise)} · GST {line.gstPercent}%</small></span>
          <b>{money(line.lineTotalPaise)}</b>
        </li>)}</ul>
        <dl className="vp-sums">
          <div><dt>Subtotal</dt><dd>{money(receipt.grossPaise)}</dd></div>
          <div><dt>Discount</dt><dd>− {money(receipt.discountPaise)}</dd></div>
          <div><dt>Tax (GST)</dt><dd>{money(receipt.taxPaise)}</dd></div>
          <div className="grand"><dt>Grand Total</dt><dd>{money(receipt.totalPaise)}</dd></div>
        </dl>
        {error && <div className="vd-state error" role="alert"><AlertTriangle size={16} /> {error}</div>}
      </div>
      <div className="vp-modal-foot three">
        <button className="od-btn" disabled={busy} onClick={() => void invoice("print")} type="button"><Printer size={16} /> Print</button>
        <button className="od-btn" disabled={busy} onClick={() => void invoice("pdf")} type="button"><Download size={16} /> Download invoice</button>
        <button className="od-btn primary" onClick={onClose} type="button">{fresh ? "New sale" : "Close"}</button>
      </div>
    </div>
  </div>;
}

function Counter({ branchId, branchName, onDirty, onReceipt, clearSignal }: { branchId: number; branchName: string; onDirty: (dirty: boolean) => void; onReceipt: (receipt: ReceiptDetail) => void; clearSignal: number }) {
  const [queryInput, setQueryInput] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [products, setProducts] = useState<Product[]>([]);
  const [pagination, setPagination] = useState<Pagination>({ page: 1, pageSize: 5, total: 0, totalPages: 1 });
  const [loading, setLoading] = useState(true);
  const [catalogError, setCatalogError] = useState("");
  const [version, setVersion] = useState(0);

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [customerNote, setCustomerNote] = useState("");

  const [cart, setCart] = useState<CartLine[]>([]);
  const [discountType, setDiscountType] = useState("none");
  const [discountValue, setDiscountValue] = useState("");
  const [paymentMode, setPaymentMode] = useState("cash");
  const [received, setReceived] = useState("");
  const [stateCode, setStateCode] = useState("36");
  const [buyerGstin, setBuyerGstin] = useState("");

  const [prescriptions, setPrescriptions] = useState<Prescription[]>([]);
  const [prescriptionCaptureId, setPrescriptionCaptureId] = useState("");
  const [capturing, setCapturing] = useState(false);
  const [rx, setRx] = useState({ patientAddress: "", prescriberName: "", prescriberAddress: "", prescribedOn: "", serialNumber: "" });
  const [rxFile, setRxFile] = useState<File | null>(null);
  const [reviewNotes, setReviewNotes] = useState("");
  const [rxVersion, setRxVersion] = useState(0);

  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<"sale" | "clear" | null>(null);
  // One key per distinct sale: retrying the same bill replays it instead of selling twice.
  const attempt = useRef({ signature: "", key: "" });
  const submitting = useRef(false);

  useEffect(() => {
    const timer = window.setTimeout(() => { setQuery(queryInput.trim()); setPage(1); }, 300);
    return () => window.clearTimeout(timer);
  }, [queryInput]);

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      setLoading(true); setCatalogError("");
      try {
        const params = new URLSearchParams({ q: query, page: String(page), pageSize: "5" });
        if (branchId) params.set("branchId", String(branchId));
        const result = await payloadOf<{ products: Product[]; pagination: Pagination }>(await authenticatedFetch(`/api/vendor/pos/catalog?${params}`, { cache: "no-store", signal: controller.signal }));
        setProducts(result.products);
        setPagination(result.pagination);
        // Keep stock figures of items already in the cart current.
        setCart((current) => current.map((line) => {
          const fresh = result.products.find((item) => item.productId === line.productId);
          return fresh ? { ...fresh, quantity: line.quantity } : line;
        }));
      } catch (reason) {
        if (!controller.signal.aborted) setCatalogError(message(reason, "Medicines could not be loaded."));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [branchId, query, page, version]);

  useEffect(() => {
    const controller = new AbortController();
    authenticatedFetch("/api/vendor/pos/prescriptions", { cache: "no-store", signal: controller.signal })
      .then((response) => payloadOf<{ prescriptions: Prescription[] }>(response))
      .then((result) => setPrescriptions(result.prescriptions))
      .catch(() => undefined);
    return () => controller.abort();
  }, [rxVersion]);

  const reset = useCallback(() => {
    setCart([]); setName(""); setPhone(""); setCustomer(null); setCustomerNote(""); setDiscountType("none"); setDiscountValue("");
    setPaymentMode("cash"); setReceived(""); setBuyerGstin(""); setPrescriptionCaptureId(""); setError("");
    attempt.current = { signature: "", key: "" };
  }, []);

  useEffect(() => {
    if (!clearSignal) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    reset();
  }, [clearSignal, reset]);

  useEffect(() => { onDirty(cart.length > 0); }, [cart.length, onDirty]);

  const bill = useMemo(() => calculatePosBill(cart, discountType, discountValue), [cart, discountType, discountValue]);
  const cash = posCashChange(bill.totalPaise, paymentMode === "cash" ? received : "");
  const regulated = cart.filter((line) => line.requiresPrescription);
  const approved = prescriptions.filter((rx) => rx.status === "approved" && !rx.usedInSaleId);
  const pending = prescriptions.filter((item) => item.status === "uploaded");

  const blocker = !cart.length ? "Add a medicine to start the bill."
    : bill.problem ? bill.problem
      : regulated.length && !prescriptionCaptureId ? "An approved prescription is needed for the Rx medicine."
        : paymentMode === "credit" && !customer ? "Credit needs a registered customer. Find them by mobile number."
          : cash.problem;

  const add = (product: Product) => {
    setError(""); setNotice("");
    setCart((current) => {
      const existing = current.find((line) => line.productId === product.productId);
      if (!existing) return [...current, { ...product, quantity: 1 }];
      return current.map((line) => line.productId === product.productId ? { ...line, quantity: Math.min(line.availableQuantity, line.quantity + 1) } : line);
    });
  };
  const setQuantity = (productId: number, quantity: number) => setCart((current) => current.map((line) => line.productId === productId
    ? { ...line, quantity: Math.max(0, Math.min(line.availableQuantity, 1000, Math.floor(quantity) || 0)) }
    : line));
  const remove = (productId: number) => setCart((current) => current.filter((line) => line.productId !== productId));

  const findCustomer = async () => {
    setCustomerNote(""); setError("");
    try {
      const result = await payloadOf<{ customer: Customer | null }>(await authenticatedFetch(`/api/vendor/pos/customers?q=${encodeURIComponent(phone.trim())}`, { cache: "no-store" }));
      setCustomer(result.customer);
      if (result.customer) { setName(result.customer.name); setPhone(result.customer.phone); }
      else setCustomerNote("No registered customer with this number. The sale will be saved as walk-in.");
    } catch (reason) {
      setCustomerNote(message(reason, "Customer lookup failed."));
    }
  };

  const capture = async (event: FormEvent) => {
    event.preventDefault();
    if (!rxFile) { setError("Choose the prescription file."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const form = new FormData();
      form.set("purpose", "offline_prescription");
      form.set("file", rxFile);
      const uploaded = await payloadOf<{ document: { id: number } }>(await authenticatedFetch("/api/documents", { method: "POST", body: form }));
      const result = await payloadOf<{ prescription: { id: number; captureNumber: string }; prescriptions: Prescription[] }>(await authenticatedFetch("/api/vendor/pos/prescriptions", {
        method: "POST",
        body: JSON.stringify({
          ...rx,
          documentId: uploaded.document.id,
          customerProfileId: customer?.id ?? null,
          patientName: customer?.name ?? name,
          items: regulated.map((line) => ({ productId: line.productId, medicineText: line.productName, quantityRequested: line.quantity })),
        }),
      }));
      setPrescriptions(result.prescriptions);
      setCapturing(false); setRxFile(null);
      setNotice(`${result.prescription.captureNumber} sent for pharmacist review.`);
    } catch (reason) {
      setError(message(reason, "The prescription could not be saved."));
    } finally { setBusy(false); }
  };

  const review = async (item: Prescription, decision: "approved" | "rejected" | "clarification_required") => {
    setBusy(true); setError(""); setNotice("");
    try {
      await payloadOf(await authenticatedFetch(`/api/vendor/pos/prescriptions/${item.id}/review`, {
        method: "POST",
        body: JSON.stringify({
          decision,
          notes: reviewNotes,
          items: decision === "approved" ? item.items.map((entry) => ({ productId: entry.productId, quantityApproved: entry.quantityRequested })) : [],
        }),
      }));
      if (decision === "approved") setPrescriptionCaptureId(String(item.id));
      setReviewNotes("");
      setNotice(`${item.captureNumber} marked ${decision.replaceAll("_", " ")}.`);
      setRxVersion((value) => value + 1);
    } catch (reason) {
      setError(message(reason, "The prescription review failed."));
    } finally { setBusy(false); }
  };

  const complete = async () => {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true); setError(""); setNotice("");
    const sale = {
      branchId: branchId || undefined,
      customerProfileId: customer?.id ?? null,
      customerName: customer?.name ?? name.trim(),
      customerPhone: customer?.phone ?? phone.trim(),
      paymentMode,
      discountType: discountType === "none" || !discountValue.trim() ? "none" : discountType,
      discountValue: discountValue || "0",
      buyerGstin,
      placeOfSupplyStateCode: stateCode,
      prescriptionCaptureId: regulated.length ? prescriptionCaptureId : null,
      items: cart.map((line) => ({ productId: line.productId, quantity: line.quantity })),
    };
    const signature = JSON.stringify(sale);
    if (attempt.current.signature !== signature) attempt.current = { signature, key: `pos:${crypto.randomUUID()}` };
    try {
      const result = await payloadOf<{ receipt: ReceiptDetail }>(await authenticatedFetch("/api/vendor/pos/sales", {
        method: "POST",
        body: JSON.stringify({ ...sale, idempotencyKey: attempt.current.key }),
      }));
      reset();
      onReceipt(result.receipt);
      setVersion((value) => value + 1);
      setRxVersion((value) => value + 1);
    } catch (reason) {
      setError(message(reason, "The sale could not be completed. Check the connection and try again; it will not be charged twice."));
      setVersion((value) => value + 1);
    } finally {
      setConfirming(null);
      setBusy(false);
      submitting.current = false;
    }
  };

  const payments = [["cash", "Cash", Banknote], ["upi", "UPI", Smartphone], ["card", "Card", CreditCard], ["credit", "Credit", Wallet]] as const;

  return <div className="vp-grid">
    <div className="vp-main">
      {error && <div className="vd-state error" role="alert"><AlertTriangle size={16} /> {error}</div>}
      {notice && <div className="vd-state od-flash" role="status"><CheckCircle2 size={16} /> {notice}</div>}

      <section aria-label="Customer details" className="vp-card vp-customer">
        <label className="iv-field"><span><UserRound size={16} /> Customer Name</span>
          <input disabled={Boolean(customer)} maxLength={160} onChange={(e) => setName(e.target.value)} placeholder="Walk-in customer" value={name} /></label>
        <div className="iv-field"><span><Phone size={16} /> Phone <small>(Optional)</small></span>
          <div className="vp-phone">
            <input aria-label="Customer phone" disabled={Boolean(customer)} inputMode="tel" maxLength={16} onChange={(e) => { setPhone(e.target.value); setCustomerNote(""); }} placeholder="10-digit mobile number" value={phone} />
            {customer
              ? <button className="od-btn" onClick={() => { setCustomer(null); setName(""); setPhone(""); }} type="button">Change</button>
              : <button className="od-btn" disabled={!phone.trim()} onClick={() => void findCustomer()} type="button">Find</button>}
          </div></div>
        {customer && <p className="vp-hint ok"><CheckCircle2 size={14} /> Registered customer linked to this sale.</p>}
        {customerNote && <p className="vp-hint">{customerNote}</p>}
      </section>

      <section aria-label="Medicine search" className="vp-card">
        <label className="vo-search vp-search"><Search size={18} /><input aria-label="Search medicine" onChange={(e) => setQueryInput(e.target.value)} placeholder="Search medicine by name, brand or composition..." type="search" value={queryInput} /></label>
        {catalogError ? <div className="vd-state error" role="alert"><AlertTriangle size={16} /> {catalogError} <button className="od-btn" onClick={() => setVersion((v) => v + 1)} type="button">Retry</button></div>
          : loading && !products.length ? <div aria-busy="true" className="vd-skeleton vo-skeleton" />
            : !products.length ? <div className="vd-state vo-empty"><Pill size={22} /><div><strong>{query ? "No medicines found." : "No stock available to sell."}</strong><br />{query ? "Try another name, brand or composition." : `Add stock to ${branchName || "this branch"} first.`}</div></div>
              : <ul aria-busy={loading} className="vp-results">{products.map((product) => {
                const first = product.batches[0];
                const inCart = cart.find((line) => line.productId === product.productId);
                return <li key={product.productId}>
                  <span className="vp-pill-icon"><Pill size={20} /></span>
                  <div className="vp-result-name">
                    <strong>{product.productName}{product.requiresPrescription && <em className="vp-rx">Rx Required</em>}</strong>
                    <small>{[product.tradeName && `Trade: ${product.tradeName}`, product.manufacturer && `Manufacturer: ${product.manufacturer}`, strengthOf(product)].filter(Boolean).join("  |  ")}</small>
                  </div>
                  <div className="vp-result-stock">
                    <span><b>Stock:</b> {product.availableQuantity} {unitOf(product)}</span>
                    {first && <small>Batch {first.batchNumber} · Exp {day(first.expiryDate)}{product.batches.length > 1 ? ` · +${product.batches.length - 1} more` : ""}</small>}
                    {first && <small>{money(first.unitPricePaise)} + GST {first.gstPercent}%</small>}
                  </div>
                  {product.classificationRequired
                    ? <span className="vp-hint warn">Not classified — cannot be sold</span>
                    : <button aria-label={`Add ${product.productName}`} className="od-btn vp-add" disabled={!first || (inCart?.quantity ?? 0) >= product.availableQuantity} onClick={() => add(product)} type="button"><Plus size={16} /> Add</button>}
                </li>;
              })}</ul>}
        {pagination.totalPages > 1 && <div className="vo-pager vp-pager"><span>{pagination.total} medicines</span><nav aria-label="Medicine pages">
          <button aria-label="Previous product page" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} type="button"><ChevronLeft size={16} /></button>
          <span>{page} / {pagination.totalPages}</span>
          <button aria-label="Next product page" disabled={page >= pagination.totalPages} onClick={() => setPage((p) => p + 1)} type="button"><ChevronRight size={16} /></button>
        </nav></div>}
      </section>

      <section aria-label="Sale items" className="vp-card">
        <h2><ShoppingCart size={20} /> Sale Items ({cart.length})</h2>
        {!cart.length ? <div className="vd-state vo-empty"><ShoppingCart size={22} /><div><strong>The bill is empty.</strong><br />Search above and press Add.</div></div>
          : <ol className="vp-cart">
            <li aria-hidden="true" className="vp-cart-head"><span>Product</span><span>Batch</span><span>Available</span><span>Qty</span><span>Unit price</span><span>GST</span><span>Amount</span><span /></li>
            {cart.map((line) => {
              const parts = bill.lines.filter((part) => part.productId === line.productId);
              const shown = parts.length ? parts : line.batches.slice(0, 1);
              return <li key={line.productId}>
                <span className="vp-c-name"><strong>{line.productName}{line.requiresPrescription && <em className="vp-rx">Rx</em>}</strong><small>{[line.tradeName, line.manufacturer].filter(Boolean).join(" | ")}</small></span>
                <span className="vp-c-batch" data-label="Batch">{shown.map((part) => <span key={part.inventoryId}>{part.batchNumber}{parts.length > 1 ? ` × ${(part as { quantity?: number }).quantity}` : ""}<small>Exp {day(part.expiryDate)}</small></span>)}</span>
                <span data-label="Available">{line.availableQuantity} {unitOf(line)}</span>
                <span className="vp-qty" data-label="Qty">
                  <button aria-label={`Reduce ${line.productName} quantity`} disabled={line.quantity <= 1} onClick={() => setQuantity(line.productId, line.quantity - 1)} type="button"><Minus size={14} /></button>
                  <input aria-label={`${line.productName} quantity`} inputMode="numeric" onChange={(e) => setQuantity(line.productId, Number(e.target.value.replace(/\D/g, "")))} value={line.quantity || ""} />
                  <button aria-label={`Increase ${line.productName} quantity`} disabled={line.quantity >= line.availableQuantity} onClick={() => setQuantity(line.productId, line.quantity + 1)} type="button"><Plus size={14} /></button>
                </span>
                <span data-label="Unit price">{[...new Set(shown.map((part) => money(part.unitPricePaise)))].join(" / ")}</span>
                <span data-label="GST">{[...new Set(shown.map((part) => `${part.gstPercent}%`))].join(" / ")}</span>
                <span className="vp-c-amount" data-label="Amount">{money(parts.reduce((sum, part) => sum + part.totalPaise, 0))}</span>
                <button aria-label={`Remove ${line.productName} from cart`} className="vp-remove" onClick={() => remove(line.productId)} type="button"><Trash2 size={18} /></button>
              </li>;
            })}
          </ol>}
        <p className="vp-info"><Info size={16} /> Stock shown is from {branchName || "your branch"}. The batch expiring first is sold first.</p>
      </section>

      {regulated.length > 0 && <section aria-label="Prescription" className="vp-card vp-rx-card">
        <h2><ShieldCheck size={20} /> Prescription needed</h2>
        <p>{regulated.map((line) => line.productName).join(", ")} can be sold only after a verified pharmacist approves the prescription.</p>
        {approved.length > 0 && <ul className="vp-rx-list">{approved.slice(0, 6).map((item) => <li key={item.id}>
          <span><strong>{item.captureNumber}</strong><small>{item.patientName} · {item.items.map((entry) => `${entry.medicineText} × ${entry.quantityRequested}`).join(", ")}</small></span>
          <button className={`od-btn ${prescriptionCaptureId === String(item.id) ? "primary" : ""}`} onClick={() => setPrescriptionCaptureId(String(item.id))} type="button">{prescriptionCaptureId === String(item.id) ? "Selected" : "Use capture"}</button>
        </li>)}</ul>}
        <div className="vp-rx-tools">
          <label className="iv-field"><span>Approved capture ID</span><input inputMode="numeric" onChange={(e) => setPrescriptionCaptureId(e.target.value.replace(/\D/g, ""))} placeholder="Pick above or type the ID" value={prescriptionCaptureId} /></label>
          <button className="od-btn" onClick={() => setCapturing((value) => !value)} type="button">{capturing ? "Close upload" : "Upload new prescription"}</button>
        </div>
        {capturing && <form className="vp-rx-form" onSubmit={(event) => void capture(event)}>
          <label className="iv-field wide"><span>Prescription file <em>*</em></span><input accept=".jpg,.jpeg,.png,.pdf,.doc,.docx" onChange={(e) => setRxFile(e.target.files?.[0] ?? null)} required type="file" /></label>
          <label className="iv-field"><span>Patient address <em>*</em></span><input onChange={(e) => setRx({ ...rx, patientAddress: e.target.value })} required value={rx.patientAddress} /></label>
          <label className="iv-field"><span>Doctor name <em>*</em></span><input onChange={(e) => setRx({ ...rx, prescriberName: e.target.value })} required value={rx.prescriberName} /></label>
          <label className="iv-field"><span>Doctor address <em>*</em></span><input onChange={(e) => setRx({ ...rx, prescriberAddress: e.target.value })} required value={rx.prescriberAddress} /></label>
          <label className="iv-field"><span>Prescription date <em>*</em></span><input max={istToday()} onChange={(e) => setRx({ ...rx, prescribedOn: e.target.value })} required type="date" value={rx.prescribedOn} /></label>
          <label className="iv-field"><span>Serial number</span><input onChange={(e) => setRx({ ...rx, serialNumber: e.target.value })} value={rx.serialNumber} /></label>
          <button className="od-btn primary" disabled={busy} type="submit">Send for review</button>
        </form>}
        {pending.length > 0 && <div className="vp-rx-review">
          <h3>Waiting for pharmacist review</h3>
          <label className="iv-field"><span>Review notes (required to reject)</span><input onChange={(e) => setReviewNotes(e.target.value)} value={reviewNotes} /></label>
          <ul className="vp-rx-list">{pending.slice(0, 6).map((item) => <li key={item.id}>
            <span><strong>{item.captureNumber}</strong><small>{item.patientName} · {item.prescriberName} · {item.items.map((entry) => `${entry.medicineText} × ${entry.quantityRequested}`).join(", ")}</small></span>
            <span className="vp-rx-actions">
              <button className="od-btn" disabled={busy} onClick={() => void review(item, "approved")} type="button">Approve</button>
              <button className="od-btn" disabled={busy || reviewNotes.trim().length < 5} onClick={() => void review(item, "clarification_required")} type="button">Ask for clarification</button>
              <button className="od-btn danger" disabled={busy || reviewNotes.trim().length < 5} onClick={() => void review(item, "rejected")} type="button">Reject</button>
            </span>
          </li>)}</ul>
        </div>}
      </section>}
    </div>

    <aside aria-label="Bill summary" className="vp-card vp-bill">
      <h2><Receipt size={20} /> Bill Summary</h2>
      <div className="vp-discount">
        <label className="iv-field"><span>Bill discount</span><select onChange={(e) => { setDiscountType(e.target.value); setDiscountValue(""); }} value={discountType}><option value="none">No discount</option><option value="percent">Percent (%)</option><option value="fixed">Amount (₹)</option></select></label>
        {discountType !== "none" && <label className="iv-field"><span>{discountType === "percent" ? "Percent" : "Amount ₹"}</span><input inputMode="decimal" onChange={(e) => setDiscountValue(e.target.value)} value={discountValue} /></label>}
      </div>
      <dl className="vp-sums">
        <div><dt>Subtotal ({cart.length} {cart.length === 1 ? "item" : "items"})</dt><dd>{money(bill.grossPaise)}</dd></div>
        <div className="discount"><dt>Discount</dt><dd>− {money(bill.discountPaise)}</dd></div>
        <div><dt>Tax (GST)</dt><dd>{money(bill.taxPaise)}</dd></div>
        <div className="grand"><dt>Grand Total</dt><dd>{money(bill.totalPaise)}</dd></div>
      </dl>
      <fieldset className="vp-pay"><legend>Payment Method <em>*</em></legend>
        {payments.map(([value, label, Icon]) => <button aria-pressed={paymentMode === value} className={paymentMode === value ? "active" : ""} key={value} onClick={() => setPaymentMode(value)} type="button"><Icon size={18} /> {label}</button>)}
      </fieldset>
      {paymentMode === "cash" && <>
        <label className="iv-field"><span>Amount Received (₹)</span><input inputMode="decimal" onChange={(e) => setReceived(e.target.value)} placeholder="Optional, to work out change" value={received} /></label>
        <div className="vp-change"><span>Change Due</span><strong>{money(cash.changePaise)}</strong></div>
      </>}
      {(paymentMode === "upi" || paymentMode === "card") && <p className="vp-hint">Check that the money has arrived on your {paymentMode === "upi" ? "UPI app" : "card machine"} before completing. This screen does not take the payment.</p>}
      {paymentMode === "credit" && <p className="vp-hint">The amount is recorded as due from the registered customer.</p>}
      <details className="vp-more"><summary>GST billing details</summary>
        <label className="iv-field"><span>Place of supply (state code)</span><input inputMode="numeric" maxLength={2} onChange={(e) => setStateCode(e.target.value.replace(/\D/g, ""))} value={stateCode} /></label>
        <label className="iv-field"><span>Buyer GSTIN (optional)</span><input maxLength={15} onChange={(e) => setBuyerGstin(e.target.value.toUpperCase())} value={buyerGstin} /></label>
      </details>
      {blocker && cart.length > 0 && <p className="vp-hint warn" role="status">{blocker}</p>}
      <button className="od-btn primary vp-complete" disabled={busy || Boolean(blocker)} onClick={() => setConfirming("sale")} type="button"><CheckCircle2 size={18} /> {busy ? "Saving…" : "Complete Sale"}</button>
      <button className="od-btn vp-clear" disabled={busy || (!cart.length && !name && !phone)} onClick={() => (cart.length ? setConfirming("clear") : reset())} type="button"><RotateCcw size={16} /> Clear</button>
    </aside>

    {confirming === "sale" && <Confirm busy={busy} confirmLabel={busy ? "Saving…" : "Confirm sale"} onCancel={() => setConfirming(null)} onConfirm={() => void complete()} title="Complete this sale?">
      <dl className="vp-facts">
        <div><dt>Branch</dt><dd>{branchName || "Main"}</dd></div>
        <div><dt>Customer</dt><dd>{customer?.name || name.trim() || "Walk-in customer"}</dd></div>
        <div><dt>Payment</dt><dd>{paymentMode.toUpperCase()}</dd></div>
        {regulated.length > 0 && <div><dt>Prescription</dt><dd>Capture #{prescriptionCaptureId}</dd></div>}
      </dl>
      <ul className="vp-receipt-lines">{bill.lines.map((part) => {
        const line = cart.find((item) => item.productId === part.productId);
        return <li key={part.inventoryId}><span><strong>{line?.productName}</strong><small>Batch {part.batchNumber} · {part.quantity} × {money(part.unitPricePaise)} · GST {part.gstPercent}%</small></span><b>{money(part.totalPaise)}</b></li>;
      })}</ul>
      <dl className="vp-sums">{bill.discountPaise > 0 && <div><dt>Discount</dt><dd>− {money(bill.discountPaise)}</dd></div>}<div className="grand"><dt>Grand Total</dt><dd>{money(bill.totalPaise)}</dd></div></dl>
    </Confirm>}
    {confirming === "clear" && <Confirm confirmLabel="Clear bill" onCancel={() => setConfirming(null)} onConfirm={() => { reset(); setConfirming(null); }} title="Clear this bill?">
      <p>All items will be removed. Stock is not affected.</p>
    </Confirm>}
  </div>;
}

function Receipts({ branchId, onOpen }: { branchId: number; onOpen: (receipt: ReceiptDetail) => void }) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ sales: SaleSummary[]; pagination: Pagination } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setError("");
      try {
        const params = new URLSearchParams({ q: search.trim(), page: String(page), pageSize: "20" });
        if (branchId) params.set("branchId", String(branchId));
        setData(await payloadOf(await authenticatedFetch(`/api/vendor/pos/sales?${params}`, { cache: "no-store", signal: controller.signal })));
      } catch (reason) {
        if (!controller.signal.aborted) setError(message(reason, "Receipts could not be loaded."));
      }
    }, 300);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [branchId, search, page]);

  const open = async (id: number) => {
    setError("");
    try {
      const result = await payloadOf<{ receipt: ReceiptDetail }>(await authenticatedFetch(`/api/vendor/pos/sales/${id}`, { cache: "no-store" }));
      onOpen(result.receipt);
    } catch (reason) {
      setError(message(reason, "The receipt could not be loaded."));
    }
  };

  return <section className="vp-card">
    <label className="vo-search vp-search"><Search size={18} /><input aria-label="Search receipts" onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search by sale number, invoice, customer or phone..." type="search" value={search} /></label>
    {error && <div className="vd-state error" role="alert"><AlertTriangle size={16} /> {error}</div>}
    {!data && !error ? <div aria-busy="true" className="vd-skeleton vo-skeleton" />
      : data && !data.sales.length ? <div className="vd-state vo-empty"><Receipt size={22} /><div><strong>No sales found.</strong></div></div>
        : <ul className="vp-list">{data?.sales.map((sale) => <li key={sale.id}>
          <span><strong>{sale.saleNumber}</strong><small>{sale.customerName} · {sale.paymentMode.toUpperCase()} · {indiaDateTime(sale.createdAt)}</small></span>
          <b>{money(sale.totalPaise)}</b>
          <button className="od-btn" onClick={() => void open(sale.id)} type="button">View receipt</button>
        </li>)}</ul>}
    {data && data.pagination.totalPages > 1 && <div className="vo-pager"><span>{data.pagination.total} sales</span><nav aria-label="Receipt pages">
      <button aria-label="Previous page" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} type="button"><ChevronLeft size={16} /></button>
      <span>{page} / {data.pagination.totalPages}</span>
      <button aria-label="Next page" disabled={page >= data.pagination.totalPages} onClick={() => setPage((p) => p + 1)} type="button"><ChevronRight size={16} /></button>
    </nav></div>}
  </section>;
}

function Credit() {
  const [data, setData] = useState<{ receivables: Receivable[]; collections: Collection[] } | null>(null);
  const [saleId, setSaleId] = useState("");
  const [amount, setAmount] = useState("");
  const [mode, setMode] = useState("cash");
  const [reference, setReference] = useState("");
  const [date, setDate] = useState(istToday);
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  const key = useRef("");

  useEffect(() => {
    const controller = new AbortController();
    authenticatedFetch("/api/vendor/pos/receivables", { cache: "no-store", signal: controller.signal })
      .then((response) => payloadOf<{ receivables: Receivable[]; collections: Collection[] }>(response))
      .then(setData)
      .catch((reason) => { if (!controller.signal.aborted) setError(message(reason, "Credit balances could not be loaded.")); });
    return () => controller.abort();
  }, [version]);

  const open = data?.receivables.filter((row) => row.outstandingPaise > 0) ?? [];
  const selected = open.find((row) => String(row.offlineSaleId) === saleId) ?? open[0];

  const collect = async (event: FormEvent) => {
    event.preventDefault();
    if (!selected) return;
    setBusy(true); setError(""); setNotice("");
    key.current ||= `cc-${selected.offlineSaleId}-${crypto.randomUUID()}`;
    try {
      const result = await payloadOf<{ collection: Collection }>(await authenticatedFetch("/api/vendor/pos/receivables", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ offlineSaleId: selected.offlineSaleId, amountRupees: Number(amount || selected.outstandingPaise / 100), paymentMode: mode, referenceNumber: reference.trim(), collectionDate: date, notes: notes.trim(), idempotencyKey: key.current }),
      }));
      key.current = "";
      setNotice(`Recorded ${result.collection.collectionNumber} (${money(result.collection.amountPaise)}).`);
      setAmount(""); setReference(""); setNotes(""); setSaleId("");
      setVersion((value) => value + 1);
    } catch (reason) {
      setError(message(reason, "The collection could not be recorded."));
    } finally { setBusy(false); }
  };
  const edit = <T,>(setter: (value: T) => void) => (value: T) => { key.current = ""; setter(value); };

  return <section className="vp-card">
    <h2><Wallet size={20} /> Customer credit</h2>
    {error && <div className="vd-state error" role="alert"><AlertTriangle size={16} /> {error}</div>}
    {notice && <div className="vd-state od-flash" role="status"><CheckCircle2 size={16} /> {notice}</div>}
    {!data && !error ? <div aria-busy="true" className="vd-skeleton vo-skeleton" />
      : !selected ? <div className="vd-state vo-empty"><Wallet size={22} /><div><strong>No money is due from customers.</strong></div></div>
        : <form className="vp-rx-form" onSubmit={(event) => void collect(event)}>
          <label className="iv-field wide"><span>Credit sale</span><select onChange={(e) => edit(setSaleId)(e.target.value)} value={String(selected.offlineSaleId)}>{open.map((row) => <option key={row.offlineSaleId} value={row.offlineSaleId}>{row.saleNumber} · {row.customerName} (due {money(row.outstandingPaise)})</option>)}</select></label>
          <label className="iv-field"><span>Amount collected (₹)</span><input inputMode="decimal" onChange={(e) => edit(setAmount)(e.target.value)} placeholder={(selected.outstandingPaise / 100).toFixed(2)} value={amount} /></label>
          <label className="iv-field"><span>Payment mode</span><select onChange={(e) => edit(setMode)(e.target.value)} value={mode}><option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="bank_transfer">Bank transfer</option></select></label>
          <label className="iv-field"><span>Collection date</span><input onChange={(e) => edit(setDate)(e.target.value)} required type="date" value={date} /></label>
          <label className="iv-field"><span>Reference / UTR</span><input onChange={(e) => edit(setReference)(e.target.value)} required={mode !== "cash"} value={reference} /></label>
          <label className="iv-field wide"><span>Notes</span><input onChange={(e) => edit(setNotes)(e.target.value)} value={notes} /></label>
          <button className="od-btn primary" disabled={busy} type="submit">{busy ? "Saving…" : "Record collection"}</button>
        </form>}
    {data && data.collections.length > 0 && <ul className="vp-list">{data.collections.slice(0, 8).map((row) => <li key={row.id}>
      <span><strong>{row.collectionNumber}</strong><small>{row.saleNumber} · {row.customerName} · {day(row.collectionDate)}</small></span><b>{money(row.amountPaise)}</b>
    </li>)}</ul>}
  </section>;
}

type Tab = "pos" | "receipts" | "credit" | "tools";

export function VendorPosScreen({ onOpenReports }: { onOpenReports: () => void }) {
  const [tab, setTab] = useState<Tab>("pos");
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branchId, setBranchId] = useState(0);
  const [locked, setLocked] = useState(false);
  const [ready, setReady] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [nextBranch, setNextBranch] = useState<number | null>(null);
  const [clearSignal, setClearSignal] = useState(0);
  const [receipt, setReceipt] = useState<{ detail: ReceiptDetail; fresh: boolean } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    authenticatedFetch("/api/vendor/branches", { cache: "no-store", signal: controller.signal })
      .then((response) => payloadOf<{ branches?: Branch[]; activeBranchId?: number; staffBranchId?: number | null }>(response))
      .then((result) => {
        setBranches(result.branches ?? []);
        setBranchId(result.staffBranchId ?? result.activeBranchId ?? result.branches?.[0]?.id ?? 0);
        setLocked(Boolean(result.staffBranchId));
        setReady(true);
      })
      .catch(() => { if (!controller.signal.aborted) setReady(true); });
    return () => controller.abort();
  }, []);

  const branchName = branches.find((branch) => branch.id === branchId)?.name ?? "";
  const changeBranch = (value: number) => (dirty ? setNextBranch(value) : setBranchId(value));
  const onFresh = useCallback((detail: ReceiptDetail) => setReceipt({ detail, fresh: true }), []);

  const tabs: Array<[Tab, string, typeof ShoppingCart]> = [["pos", "Offline Sales (POS)", ShoppingCart], ["receipts", "Receipts", Receipt], ["credit", "Customer credit", Wallet], ["tools", "Returns & stock tools", RotateCcw]];

  return <div className="vo-wrap vp-wrap">
    <nav aria-label="Sales" className="vp-tabs">
      {tabs.map(([value, label, Icon]) => <button aria-current={tab === value ? "page" : undefined} className={tab === value ? "active" : ""} key={value} onClick={() => setTab(value)} type="button"><Icon size={17} /> {label}</button>)}
      <button onClick={onOpenReports} type="button"><BarChart3 size={17} /> Sales Reports</button>
    </nav>
    {tab !== "tools" && <div className="vo-head">
      <div><h1>{tab === "pos" ? "Offline Sales" : tab === "receipts" ? "Receipts" : "Customer Credit"}</h1><p>{tab === "pos" ? "Create a walk-in pharmacy sale." : tab === "receipts" ? "Completed counter sales and their invoices." : "Collect money due from registered customers."}</p></div>
      {tab !== "credit" && branches.length > 0 && <label className="vp-branch"><Store size={18} /><span>Selling Branch:</span><select aria-label="Selling branch" disabled={locked || branches.length === 1} onChange={(e) => changeBranch(Number(e.target.value))} value={branchId}>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></label>}
    </div>}
    {/* The counter stays mounted so switching tabs never loses the bill. */}
    <div hidden={tab !== "pos"}>{ready ? <Counter branchId={branchId} branchName={branchName} clearSignal={clearSignal} onDirty={setDirty} onReceipt={onFresh} /> : <div aria-busy="true" className="vd-skeleton vo-skeleton" />}</div>
    {tab === "receipts" && <Receipts branchId={branchId} onOpen={(detail) => setReceipt({ detail, fresh: false })} />}
    {tab === "credit" && <Credit />}
    {tab === "tools" && <VendorOperationsCenter hidePos />}
    {receipt && <ReceiptDialog fresh={receipt.fresh} onClose={() => setReceipt(null)} receipt={receipt.detail} />}
    {nextBranch !== null && <Confirm confirmLabel="Change branch" onCancel={() => setNextBranch(null)} onConfirm={() => { setBranchId(nextBranch); setClearSignal((v) => v + 1); setNextBranch(null); }} title="Change selling branch?">
      <p>The current bill will be cleared because stock is different in each branch.</p>
    </Confirm>}
  </div>;
}
