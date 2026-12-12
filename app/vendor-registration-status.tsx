"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle, CalendarDays, Check, Circle, CircleCheck, CircleX, Clock3, Eye, FileCheck2, FileText, Hourglass,
  Landmark, Mail, RefreshCw, ShieldCheck, Store, X,
} from "lucide-react";
import { indiaDateTime, parseStoredTime } from "../lib/india-time";
import {
  complianceChecklist, overallStatus, trackerStages, verificationRows,
  type ChecklistItem, type TrackerInput, type VerificationRow,
} from "../lib/vendor-compliance-tracker";
import { BrandLogo } from "./brand-logo";
import { authenticatedFetch } from "./marketplace-client";
import { VendorSetup } from "./vendor-setup";
import { usePhoneRequiredForVendors } from "./use-phone-policy";

type StatusPayload = TrackerInput & {
  identity: TrackerInput["identity"] & { email: string };
  registration: TrackerInput["registration"] & {
    businessName: string; ownerName: string; registrationSubmittedAt: string | null; reviewNote: string; nextAction: string;
  };
};

const stageIcons: Record<string, typeof FileText> = { registration: FileText, email: Mail, documents: FileCheck2, bank: Landmark, approval: ShieldCheck };
const stageStateText = { done: "completed", current: "in progress", pending: "not started", rejected: "needs attention" } as const;

function day(value: string | null) {
  if (!value) return "Not available";
  const date = parseStoredTime(value);
  return Number.isNaN(date.getTime()) ? "Not available" : date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
}

function ChecklistIcon({ item }: { item: ChecklistItem }) {
  if (item.tone === "green") return <CircleCheck aria-hidden="true" className="vrs-i green" size={20} />;
  if (item.tone === "red") return <CircleX aria-hidden="true" className="vrs-i red" size={20} />;
  if (item.tone === "amber" || item.tone === "blue") return <Clock3 aria-hidden="true" className="vrs-i blue" size={20} />;
  return <Circle aria-hidden="true" className="vrs-i grey" size={20} />;
}

/**
 * Registration status and compliance tracker. Read-only: review decisions are
 * made in the administrator console. `embedded` renders inside the vendor
 * portal shell (approved pharmacies); otherwise it is a standalone page for
 * pharmacies still being onboarded.
 */
export function VendorRegistrationStatus({ embedded = false, onOpenBank }: { embedded?: boolean; onOpenBank?: () => void }) {
  const phoneRequired = usePhoneRequiredForVendors();
  const [data, setData] = useState<StatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ message: string; signIn: boolean } | null>(null);
  const [documentError, setDocumentError] = useState("");
  const [checkedAt, setCheckedAt] = useState("");
  const [drawer, setDrawer] = useState<"compliance" | "bank" | null>(null);
  const request = useRef(0);
  const lastLoad = useRef(0);

  const load = useCallback(async () => {
    const mine = ++request.current;
    lastLoad.current = Date.now();
    setLoading(true); setError(null);
    try {
      const response = await authenticatedFetch("/api/vendor/registration/status", { cache: "no-store" });
      const payload = await response.json().catch(() => ({})) as StatusPayload & { error?: string };
      // A slower, older request must not overwrite a newer answer.
      if (mine !== request.current) return;
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) setData(null);
        setError({
          signIn: response.status === 401,
          message: response.status === 401 ? "Sign in with your vendor account to view registration status." : payload.error || "Registration status is unavailable.",
        });
        return;
      }
      setData(payload);
      setCheckedAt(new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }));
    } catch {
      if (mine === request.current) setError({ signIn: false, message: "We could not reach Medby. Check your connection and try again." });
    } finally {
      if (mine === request.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    // Re-check when the vendor comes back to this tab, for example from their email.
    const onVisible = () => { if (document.visibilityState === "visible" && Date.now() - lastLoad.current > 30_000) void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  const view = async (id: number) => {
    setDocumentError("");
    try {
      const response = await authenticatedFetch(`/api/documents/${id}`, { cache: "no-store" });
      if (!response.ok) throw new Error(response.status === 404 ? "That document is not available." : "The document could not be opened.");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url; link.target = "_blank"; link.rel = "noopener";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (reason) {
      setDocumentError(reason instanceof Error ? reason.message : "The document could not be opened.");
    }
  };

  const overall = data ? overallStatus(data) : null;
  const rows = data ? verificationRows(data) : [];
  const approved = data?.registration.nextAction === "operational";
  const incomplete = overall?.key === "incomplete";
  // The owner can add bank details as soon as a verified registration is submitted.
  const canEditBank = Boolean(data && !incomplete && overall?.key !== "suspended" && data.identity.emailVerified && (data.identity.phoneVerified || !phoneRequired));
  const openBank = onOpenBank ?? (canEditBank ? () => setDrawer("bank") : undefined);

  const action = (row: VerificationRow) => {
    if (row.documentId) return <button className="vrs-view" onClick={() => void view(row.documentId!)} type="button"><Eye aria-hidden="true" size={15} /> View<span className="vrs-sr"> {row.requirement} document</span></button>;
    if (row.kind === "bank" && openBank) return <button className="vrs-view" onClick={openBank} type="button"><Eye aria-hidden="true" size={15} /> View<span className="vrs-sr"> bank details</span></button>;
    return <span className="vrs-none">—</span>;
  };

  const content = <div className="vrs">
    <div className="vrs-head">
      <div>
        <h1>Registration Status &amp; Compliance</h1>
        <p>Track your vendor registration progress, document verification and approval status.</p>
      </div>
      <div className="vrs-refresh">
        <button disabled={loading} onClick={() => void load()} type="button"><RefreshCw aria-hidden="true" className={loading ? "spinning" : ""} size={16} /> Refresh</button>
        {checkedAt && <small>Last checked {checkedAt}</small>}
      </div>
    </div>

    {error && <div className="vrs-alert" role="alert"><AlertTriangle aria-hidden="true" size={20} /><p>{error.message}</p>{error.signIn ? <Link href="/vendor/login">Vendor Login</Link> : <button onClick={() => void load()} type="button">Try again</button>}</div>}
    {loading && !data && <div className="vrs-card vrs-loading" role="status">Loading your registration status…</div>}

    {data && overall && <>
      <ol aria-label="Registration progress" className="vrs-card vrs-steps">
        {trackerStages(data).map((stage, index) => {
          const Icon = stage.state === "done" ? Check : stage.state === "rejected" ? AlertTriangle : stage.state === "current" ? Hourglass : stageIcons[stage.key]!;
          return <li aria-current={stage.state === "current" ? "step" : undefined} className={stage.state} key={stage.key}>
            <span className="vrs-dot"><Icon aria-hidden="true" size={22} /></span>
            <span className="vrs-step-text"><i>{index + 1}</i><b>{stage.label}</b><span className="vrs-sr">, {stageStateText[stage.state]}</span></span>
          </li>;
        })}
      </ol>

      <div className="vrs-grid">
        <section className="vrs-card">
          <h2>Overall Status</h2>
          <div className={`vrs-overall ${overall.tone}`}>
            {overall.tone === "green" ? <CircleCheck aria-hidden="true" size={26} /> : overall.tone === "red" ? <AlertTriangle aria-hidden="true" size={26} /> : <Hourglass aria-hidden="true" size={26} />}
            <strong>{overall.label}</strong>
          </div>
          <p>{overall.message}</p>
          {data.registration.reviewNote && <p className="vrs-remark"><b>Remarks:</b> {data.registration.reviewNote}</p>}
          <div className="vrs-submitted">
            <CalendarDays aria-hidden="true" size={24} />
            <div><small>Submitted On</small><strong>{data.registration.registrationSubmittedAt ? indiaDateTime(data.registration.registrationSubmittedAt) : "Not submitted yet"}</strong></div>
          </div>
          <dl className="vrs-who">
            <div><dt>Business</dt><dd>{data.registration.businessName}</dd></div>
            <div><dt>Owner</dt><dd>{data.registration.ownerName}</dd></div>
            <div><dt>Email</dt><dd>{data.identity.email}</dd></div>
          </dl>
          <div className="vrs-actions">
            {!data.identity.emailVerified && <Link className="vrs-button" href="/vendor/verification-pending">Resend email verification</Link>}
            {!embedded && (incomplete || (phoneRequired && !data.identity.phoneVerified)) && <Link className="vrs-button" href="/vendor">Complete registration</Link>}
            {!embedded && approved && <Link className="vrs-button" href="/vendor">Go to Vendor Portal</Link>}
            {!incomplete && overall.key !== "suspended" && <button className="vrs-button outline" onClick={() => setDrawer("compliance")} type="button">Update licence or pharmacist</button>}
            {openBank && <button className="vrs-button outline" onClick={openBank} type="button">{data.bank ? "Update bank details" : "Add bank details"}</button>}
          </div>
        </section>

        <section className="vrs-card">
          <h2>Compliance Checklist</h2>
          <ul className="vrs-checklist">
            {complianceChecklist(data).map((item) => <li key={item.key}>
              <ChecklistIcon item={item} />
              <div><strong>{item.label}</strong><small>{item.note}</small></div>
              <span className={`vrs-badge ${item.tone}`}>{item.status}</span>
            </li>)}
          </ul>
        </section>
      </div>

      <section className="vrs-card">
        <h2><FileText aria-hidden="true" size={20} /> Documents &amp; Verifications</h2>
        {documentError && <div className="vrs-alert" role="alert"><AlertTriangle aria-hidden="true" size={18} /><p>{documentError}</p></div>}
        {rows.length === 0 ? <p className="vrs-empty">No documents have been submitted yet.</p> : <table className="vrs-table">
          <thead><tr><th scope="col">#</th><th scope="col">Requirement</th><th scope="col">File / Details</th><th scope="col">Status</th><th scope="col">Submitted On</th><th scope="col">Remarks</th><th scope="col">Actions</th></tr></thead>
          <tbody>{rows.map((row, index) => <tr key={row.key}>
            <td className="vrs-num">{index + 1}</td>
            <td className="vrs-req">{row.requirement}</td>
            <td className="vrs-file"><span>{row.fileName}</span><small>{row.detail}</small></td>
            <td className="vrs-state"><span className={`vrs-badge ${row.tone}`}>{row.status}</span></td>
            <td data-label="Submitted">{day(row.submittedAt)}</td>
            <td data-label="Remarks">{row.remarks || "—"}</td>
            <td className="vrs-act">{action(row)}</td>
          </tr>)}</tbody>
        </table>}
        {!data.bank && <p className="vrs-empty">{openBank
          ? <>No bank account added yet. <button className="vrs-link" onClick={openBank} type="button">Add bank details</button></>
          : "Bank details can be added after your registration is submitted."}</p>}
      </section>
    </>}

    {drawer && <div className="iv-backdrop"><aside aria-label={drawer === "bank" ? "Bank details" : "Licence and pharmacist records"} aria-modal="true" className="iv-drawer ac-drawer" role="dialog">
      <div className="iv-drawer-head"><span>{drawer === "bank" ? <Landmark size={20} /> : <FileCheck2 size={20} />}</span><h2>{drawer === "bank" ? "Bank details" : "Licence & pharmacist"}</h2><button aria-label="Close" onClick={() => { setDrawer(null); void load(); }} type="button"><X size={20} /></button></div>
      <div className="iv-drawer-body"><VendorSetup section={drawer} /></div>
    </aside></div>}
  </div>;

  if (embedded) return content;
  return <main className="vrs-page">
    <header className="vrs-top">
      {/* A full page load is intentional: it leaves the vendor pages for the storefront. */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a aria-label="Medby home" className="vrs-logo" href="/"><BrandLogo /><span>Vendor Portal</span></a>
      {data && <div className="vrs-store"><Store aria-hidden="true" size={18} /><strong>{data.registration.businessName}</strong></div>}
      <nav aria-label="Account"><Link href="/vendor">Vendor home</Link><Link href="/vendor/sign-out">Log out</Link></nav>
    </header>
    {content}
  </main>;
}
