"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { Landmark, RefreshCw } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { parseStoredTime } from "../lib/india-time";
import type { CashReceipt } from "../lib/cod-receipts";
import styles from "./delivery-screens.module.css";

type OpenCollection = { id: number; orderNumber: string; vendorName: string; collectionDate: string; collectedAmountPaise: number };
type HandIn = {
  id: number; remittanceNumber: string; submittedDate: string; submittedAt: string; depositMode: string; proofDocumentId: number | null;
  allocatedAmountPaise: number; verifiedAmountPaise: number; variancePaise: number; status: string; rejectionReason: string | null; orderCount: number;
};
type Shortage = { id: number; amountPaise: number; resolvedPaise: number };
type CashData = {
  policy: { maxCodCustodyPaise: number };
  summary: { unremittedPaise: number; custodyLimitBreached: boolean; remittanceSlaBreached: boolean };
  openCollections: OpenCollection[];
  remittances: HandIn[];
  discrepancies: Shortage[];
  receipts?: CashReceipt[];
};
type DepositMode = "company_cash_office" | "bank_deposit" | "upi_transfer" | "neft_imps";

const PLACES: [DepositMode, string][] = [["company_cash_office", "Office"], ["bank_deposit", "Bank deposit"], ["upi_transfer", "UPI"], ["neft_imps", "Bank transfer"]];
const placeName = (mode: string) => PLACES.find(([key]) => key === mode)?.[1] ?? "Hand-in";
const money = (paise: number) => `₹${(Number(paise || 0) / 100).toLocaleString("en-IN", { minimumFractionDigits: Number(paise) % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
const day = (value: string) => {
  const date = parseStoredTime(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
};

async function readJson<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(body.error || "Something went wrong. Try again.");
  return body;
}

/** The status of one hand-in, in the rider's words. */
function outcome(row: HandIn, receipt?: CashReceipt) {
  if (row.status === "rejected") return { label: "Rejected", tone: styles.bad!, note: `${row.rejectionReason || "Not accepted"}. Hand it in again.` };
  const short = receipt ? receipt.expectedPaise - receipt.receivedPaise : row.status === "verified_short" ? Math.abs(row.variancePaise) : 0;
  if (receipt || row.status.startsWith("verified")) {
    return { label: "Received", tone: styles.good!, note: short > 0 ? `Short by ${money(short)}${receipt?.notes ? `: ${receipt.notes}` : ""}` : "" };
  }
  return { label: "Waiting", tone: styles.wait!, note: "" };
}

export function DeliveryCodCenter() {
  const [data, setData] = useState<CashData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [handingIn, setHandingIn] = useState(false);
  const [leftOut, setLeftOut] = useState<Record<number, boolean>>({});
  const [mode, setMode] = useState<DepositMode>("company_cash_office");
  const [reference, setReference] = useState("");
  const [slip, setSlip] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  // One key per hand-in, so a retry after a dropped connection cannot create a second one.
  const [key, setKey] = useState(() => crypto.randomUUID());
  const submitting = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await readJson<CashData>(await authenticatedFetch("/api/delivery/cod-custody", { cache: "no-store" })));
      setError("");
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const open = data?.openCollections ?? [];
  const chosen = open.filter((row) => !leftOut[row.id]);
  const total = chosen.reduce((sum, row) => sum + Number(row.collectedAmountPaise || 0), 0);
  const needsSlip = mode !== "company_cash_office";
  const shortage = (data?.discrepancies ?? []).reduce((sum, row) => sum + Math.max(0, row.amountPaise - row.resolvedPaise), 0);
  const receiptFor = (id: number) => data?.receipts?.find((receipt) => receipt.remittanceId === id);

  const viewSlip = async (documentId: number, name: string) => {
    setError("");
    try {
      const response = await authenticatedFetch(`/api/documents/${documentId}`, { cache: "no-store" });
      if (!response.ok) throw new Error("The slip could not be downloaded.");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `COD-proof-${name}`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (reason) {
      setError((reason as Error).message);
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current) return;
    if (!chosen.length) { setError("Choose at least one order."); return; }
    if (needsSlip && !slip) { setError("Add a photo of the slip or receipt."); return; }
    submitting.current = true; setBusy(true); setError(""); setMessage("");
    try {
      let proofDocumentId: number | undefined;
      if (slip) {
        const form = new FormData();
        form.set("purpose", "cod_deposit_proof");
        form.set("file", slip);
        const uploaded = await readJson<{ document?: { id: number } }>(await authenticatedFetch("/api/documents", { method: "POST", body: form }));
        if (!uploaded.document?.id) throw new Error("The photo could not be uploaded.");
        proofDocumentId = uploaded.document.id;
      }
      await readJson(await authenticatedFetch("/api/delivery/cod-remittances", {
        method: "POST",
        body: JSON.stringify({
          idempotencyKey: key,
          collectionIds: chosen.map((row) => row.id),
          claimedAmountPaise: total,
          depositMode: mode,
          depositReference: reference.trim(),
          ...(proofDocumentId ? { proofDocumentId } : {}),
          notes: "",
        }),
      }));
      setMessage(`${money(total)} handed in. It shows as Waiting until the office confirms it.`);
      setHandingIn(false); setLeftOut({}); setReference(""); setSlip(null); setKey(crypto.randomUUID());
      await load();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      submitting.current = false; setBusy(false);
    }
  };

  return <>
    <header className={styles.header}><h1>Cash</h1></header>
    <div className={styles.body}>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {message && <p className={styles.success} role="status">{message}</p>}
      {!data ? (loading ? <p className={styles.empty} role="status">Loading your cash…</p>
        : <button className={styles.outline} onClick={() => void load()} type="button"><RefreshCw size={18} /> Try again</button>) : <>
        <div className={`${styles.card} ${styles.hero}`}>
          <span className={styles.muted}>Cash with you</span>
          <strong>{money(data.summary.unremittedPaise)}</strong>
          <span className={styles.muted}>{open.length ? `from ${open.length} order${open.length === 1 ? "" : "s"}` : "Nothing to hand in"}</span>
        </div>
        {(data.summary.custodyLimitBreached || data.summary.remittanceSlaBreached) && <p className={styles.notice} role="status">
          {data.summary.custodyLimitBreached ? `You are holding more than the ${money(data.policy.maxCodCustodyPaise)} limit. ` : "You have been holding this cash too long. "}Please hand it in.
        </p>}
        {shortage > 0 && <p className={styles.notice} role="status">Cash short: {money(shortage)} still to be settled with the office.</p>}

        {open.length > 0 && !handingIn && <button className={styles.primary} onClick={() => { setHandingIn(true); setMessage(""); setError(""); }} type="button"><Landmark size={18} /> Hand in cash</button>}
        {open.length > 0 && handingIn && <form className={`${styles.card} ${styles.form}`} onSubmit={(event) => void submit(event)}>
          <fieldset>
            <legend>Orders</legend>
            {open.map((row) => <label className={styles.choice} key={row.id}>
              <input checked={!leftOut[row.id]} onChange={(event) => setLeftOut((current) => ({ ...current, [row.id]: !event.target.checked }))} type="checkbox" />
              <span>{row.orderNumber}<br /><small className={styles.muted}>{row.vendorName}</small></span>
              <strong>{money(row.collectedAmountPaise)}</strong>
            </label>)}
          </fieldset>
          <fieldset>
            <legend>Where did you hand it in?</legend>
            {PLACES.map(([value, label]) => <label className={styles.choice} key={value}>
              <input checked={mode === value} name="cash-place" onChange={() => setMode(value)} type="radio" /><span>{label}</span>
            </label>)}
          </fieldset>
          <label className={styles.field}>{needsSlip ? "Slip or transaction number" : "Receipt number (optional)"}
            <input maxLength={100} onChange={(event) => setReference(event.target.value)} required={needsSlip} value={reference} />
          </label>
          <label className={styles.field}>{needsSlip ? "Photo of the slip or receipt" : "Photo of the receipt (optional)"}
            <input accept=".jpg,.jpeg,.png,.pdf" onChange={(event) => setSlip(event.target.files?.[0] ?? null)} type="file" />
          </label>
          <button className={styles.primary} disabled={busy || !chosen.length} type="submit">{busy ? "Sending…" : `Hand in ${money(total)}`}</button>
          <button className={styles.outline} disabled={busy} onClick={() => { setHandingIn(false); setError(""); }} type="button">Cancel</button>
        </form>}

        <p className={styles.label}>Past hand-ins</p>
        {!data.remittances.length && <p className={styles.empty}>Cash you hand in appears here.</p>}
        <ul>{data.remittances.map((row) => {
          const status = outcome(row, receiptFor(row.id));
          return <li className={styles.card} key={row.id}>
            <div className={styles.row}><strong>{money(row.allocatedAmountPaise)}</strong><span className={`${styles.pill} ${status.tone}`}>{status.label}</span></div>
            <div className={styles.muted}>{placeName(row.depositMode)} · {day(row.submittedAt || row.submittedDate)} · {row.orderCount} order{row.orderCount === 1 ? "" : "s"}</div>
            {status.note && <div className={styles.muted}>{status.note}</div>}
            {row.proofDocumentId && <button className={styles.link} onClick={() => void viewSlip(row.proofDocumentId!, row.remittanceNumber)} type="button">View slip</button>}
          </li>;
        })}</ul>
      </>}
    </div>
  </>;
}
