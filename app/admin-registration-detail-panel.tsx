"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ExternalLink, X } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import type { AdminRegistrationDetail } from "../lib/admin-registration-detail";
import { indiaDateTime } from "../lib/india-time";
import styles from "./admin-registrations.module.css";

const words = (value: string) => value.replaceAll("_", " ").replaceAll(".", " ");
const sentence = (value: string) => { const text = words(value); return text ? text[0]!.toUpperCase() + text.slice(1) : "—"; };
const tone = (value: string) => (value === "verified" ? styles.greenPill : value === "rejected" ? styles.redPill : styles.amberPill);

function Facts({ rows }: { rows: [string, string][] }) {
  return <dl className={styles.facts}>{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || "—"}</dd></div>)}</dl>;
}

/**
 * Details of one registration. Verify and Reject use the existing compliance
 * review, which enforces administrator access, pending-only records, a reason
 * for rejection and the audit trail.
 */
export function AdminRegistrationDetailPanel({ profileId, onClose, onChanged }: { profileId: number; onClose: () => void; onChanged: () => void }) {
  const [detail, setDetail] = useState<AdminRegistrationDetail | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const closeButton = useRef<HTMLButtonElement>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });

  const load = useCallback(async () => {
    try {
      const response = await authenticatedFetch(`/api/admin/registrations/${profileId}`, { cache: "no-store" });
      const payload = await response.json() as AdminRegistrationDetail & { error?: string };
      if (!response.ok) throw new Error(payload.error || "These details could not be loaded");
      setDetail(payload);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "These details could not be loaded"); }
  }, [profileId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeButton.current?.focus();
    const keys = (event: KeyboardEvent) => { if (event.key === "Escape") close.current(); };
    window.addEventListener("keydown", keys);
    return () => { window.removeEventListener("keydown", keys); previous?.focus(); };
  }, []);

  const decide = async (entity: "licence" | "pharmacist", id: number, decision: "verified" | "rejected") => {
    const key = `${entity}-${id}`;
    const reason = (reasons[key] ?? "").trim();
    setError(""); setMessage("");
    if (decision === "rejected" && reason.length < 5) { setError("Add a clear rejection reason (at least 5 characters)."); return; }
    setBusy(key);
    try {
      const response = await authenticatedFetch("/api/admin/vendor-compliance", { method: "POST", body: JSON.stringify({ entity, id, decision, reason }) });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "The decision could not be saved");
      setMessage(`${entity === "licence" ? "Licence" : "Pharmacist"} ${decision}.`);
      await load();
      onChanged();
    } catch (reason_) { setError(reason_ instanceof Error ? reason_.message : "The decision could not be saved"); }
    finally { setBusy(""); }
  };

  const openDocument = async (documentId: number) => {
    setError("");
    try {
      const response = await authenticatedFetch(`/api/documents/${documentId}`, { cache: "no-store" });
      if (!response.ok) throw new Error("The document could not be opened");
      const url = URL.createObjectURL(await response.blob());
      window.open(url, "_blank", "noopener,noreferrer");
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "The document could not be opened"); }
  };

  const review = (entity: "licence" | "pharmacist", item: { id: number; verificationStatus: string; documentId: number }, title: string, facts: [string, string][]) => {
    const key = `${entity}-${item.id}`;
    return <article className={styles.record} key={key}>
      <header><strong>{title}</strong><span className={`${styles.pill} ${tone(item.verificationStatus)}`}>{sentence(item.verificationStatus)}</span></header>
      <Facts rows={facts} />
      {item.documentId ? <button className={styles.link} onClick={() => void openDocument(item.documentId)} type="button"><ExternalLink size={15} /> Open document</button> : <p className={styles.muted}>No document uploaded.</p>}
      {item.verificationStatus === "pending" && <div className={styles.decision}>
        <input aria-label={`Rejection reason for ${title}`} maxLength={500} onChange={(event) => setReasons({ ...reasons, [key]: event.target.value })} placeholder="Reason (needed to reject)" value={reasons[key] ?? ""} />
        <button className={styles.approve} disabled={busy === key} onClick={() => void decide(entity, item.id, "verified")} type="button">Verify</button>
        <button className={styles.reject} disabled={busy === key} onClick={() => void decide(entity, item.id, "rejected")} type="button">Reject</button>
      </div>}
    </article>;
  };

  const row = detail?.registration;
  const pharmacy = detail?.pharmacy;
  return <div className={styles.overlay} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div aria-label="Registration details" aria-modal="true" className={styles.panel} role="dialog">
      <header className={styles.panelHead}>
        <div><h2>{row ? row.businessName || row.name || "Registration" : "Registration details"}</h2>{row && <span className={`${styles.pill} ${styles[`${row.tone}Pill`]}`}>{row.label}</span>}</div>
        <button aria-label="Close details" onClick={onClose} ref={closeButton} type="button"><X size={20} /></button>
      </header>
      {error && <div className={styles.error} role="alert"><AlertTriangle size={17} /><span>{error}</span></div>}
      {message && <p className={styles.success} role="status">{message}</p>}
      {!detail && !error && <p className={styles.message} role="status">Loading details…</p>}
      {row && <>
        <h3>Account</h3>
        <Facts rows={[["Name", row.name], ["Type", sentence(row.role)], ["Email", row.email], ["Phone", row.phone], ["Verification", sentence(row.verificationStatus)], ["Location", row.location], ["Registered on", indiaDateTime(String(row.registeredAt))]]} />
      </>}
      {pharmacy && <>
        <h3>Pharmacy</h3>
        <Facts rows={[["Business name", pharmacy.businessName], ["Owner", pharmacy.ownerName], ["GSTIN", pharmacy.gstNumber], ["Address", pharmacy.address], ["Home delivery", pharmacy.homeDelivery ? "Yes" : "No"], ["Registration", sentence(pharmacy.registrationStatus)], ["Approval", sentence(pharmacy.approvalStatus)], ["Compliance", sentence(pharmacy.complianceStatus)], ...(pharmacy.suspensionReason ? [["Suspension reason", pharmacy.suspensionReason] as [string, string]] : [])]} />
        <p className={styles.muted}>A pharmacy is approved once a current drug licence and a registered pharmacist are both verified. Bank accounts are reviewed under Vendor approvals.</p>
        <h3>Drug licences</h3>
        {detail.licences.length ? detail.licences.map((item) => review("licence", item, `${item.licenceNumber} · Form ${item.formType}`, [["Authority", item.issuingAuthority], ["Valid", `${item.validFrom} to ${item.validUntil}`]])) : <p className={styles.muted}>No licence submitted.</p>}
        <h3>Pharmacists</h3>
        {detail.pharmacists.length ? detail.pharmacists.map((item) => review("pharmacist", item, item.fullName, [["Council", item.councilName], ["Registration number", item.registrationNumber], ...(item.validUntil ? [["Valid until", item.validUntil] as [string, string]] : [])])) : <p className={styles.muted}>No pharmacist added.</p>}
        <h3>Review history</h3>
        {detail.history.length ? <ul className={styles.history}>{detail.history.map((item) => <li key={item.id}><strong>{sentence(item.action)}</strong><small>{indiaDateTime(item.createdAt)}{item.reason ? ` · ${item.reason}` : ""}</small></li>)}</ul> : <p className={styles.muted}>No review activity yet.</p>}
      </>}
    </div>
  </div>;
}
