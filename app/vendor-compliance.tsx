"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, ExternalLink, RefreshCw, ShieldCheck, XCircle } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import styles from "./admin-screens.module.css";
import { useTestingSwitches } from "./use-testing-switches";

type Application = { vendorId: number; businessName: string; ownerName: string; phone: string; email: string; address: string; approvalStatus: string; complianceStatus: string; registeredAt: string; licenceCount: number; validLicenceCount: number; pharmacistCount: number; validPharmacistCount: number };
type Licence = { id: number; vendorId: number; licenceNumber: string; formType: string; issuingAuthority: string; validFrom: string; validUntil: string; verificationStatus: string; documentId: number; documentName: string };
type Pharmacist = { id: number; vendorId: number; fullName: string; councilName: string; registrationNumber: string; validFrom: string | null; validUntil: string | null; verificationStatus: string; documentId: number; documentName: string };
type BankAccount = { id: number; vendorId: number; businessName: string; bankName: string; accountName: string; accountLast4: string; ifscCode: string; verificationStatus: string; submittedAt: string };
type Payload = { applications: Application[]; licences: Licence[]; pharmacists: Pharmacist[]; bankAccounts: BankAccount[]; error?: string };
type Entity = "licence" | "pharmacist" | "bank_account";
type Tab = "review" | "approved" | "rejected";

const tabOf = (application: Application): Tab =>
  application.approvalStatus === "rejected" || application.complianceStatus === "rejected" ? "rejected"
    : application.approvalStatus === "approved" && application.complianceStatus === "verified" ? "approved" : "review";

function Status({ value }: { value: string }) {
  const tone = value === "verified" || value === "approved" ? styles.green : value === "rejected" ? styles.red : styles.amber;
  const label = value === "verified" ? "Verified" : value === "rejected" ? "Rejected" : value === "approved" ? "Approved" : "Waiting";
  return <span className={`${styles.pill} ${tone}`}>{label}</span>;
}

export function VendorCompliance() {
  const shortcut = useTestingSwitches().includes("ADMIN_APPROVAL_SHORTCUT_FOR_TESTING");
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>("review");
  const [rejecting, setRejecting] = useState("");
  const [reasons, setReasons] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const response = await authenticatedFetch("/api/admin/vendor-compliance", { cache: "no-store" });
      const payload = await response.json() as Payload;
      if (!response.ok) throw new Error(payload.error || "Vendor applications are unavailable");
      setData(payload);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Vendor applications are unavailable"); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const decide = async (entity: Entity, id: number, decision: "verified" | "rejected") => {
    const key = `${entity}-${id}`;
    if (decision === "rejected" && !(reasons[key] || "").trim()) { setError("Write a short reason before rejecting, so the pharmacy knows what to fix."); return; }
    setBusy(key); setError("");
    try {
      const response = await authenticatedFetch("/api/admin/vendor-compliance", { method: "POST", body: JSON.stringify({ entity, id, decision, reason: reasons[key] || "" }) });
      const payload = await response.json() as Payload;
      if (!response.ok) throw new Error(payload.error || "The decision could not be saved");
      setData(payload); setRejecting("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "The decision could not be saved"); }
    finally { setBusy(""); }
  };

  // Testing only (staging): approve without documents. The normal route is to verify the licence and the pharmacist.
  const approveForTesting = async (vendorId: number) => {
    const key = `testing-${vendorId}`; setBusy(key); setError("");
    try {
      const response = await authenticatedFetch("/api/admin/vendor-compliance", { method: "POST", body: JSON.stringify({ entity: "vendor_testing_approval", id: vendorId }) });
      const payload = await response.json() as Payload;
      if (!response.ok) throw new Error(payload.error || "The pharmacy could not be approved");
      setData(payload);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "The pharmacy could not be approved"); }
    finally { setBusy(""); }
  };

  const openDocument = async (documentId: number) => {
    const key = `document-${documentId}`; setBusy(key); setError("");
    try {
      const response = await authenticatedFetch(`/api/documents/${documentId}`, { cache: "no-store" });
      if (!response.ok) throw new Error((await response.text()) || "Document could not be opened");
      const objectUrl = URL.createObjectURL(await response.blob());
      window.open(objectUrl, "_blank", "noopener,noreferrer");
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Document could not be opened"); }
    finally { setBusy(""); }
  };

  const counts = useMemo(() => {
    const result: Record<Tab, number> = { review: 0, approved: 0, rejected: 0 };
    for (const application of data?.applications ?? []) result[tabOf(application)] += 1;
    return result;
  }, [data]);
  const shown = (data?.applications ?? []).filter((application) => tabOf(application) === tab);

  const decisionButtons = (entity: Entity, id: number, status: string) => {
    const key = `${entity}-${id}`;
    if (entity === "bank_account" && status !== "pending") return null;
    return <>
      <div className={styles.actions}>
        {status !== "verified" && <button className={styles.primary} disabled={busy === key} onClick={() => void decide(entity, id, "verified")} type="button"><CheckCircle2 size={15} /> Verify</button>}
        {status !== "rejected" && <button className={styles.danger} disabled={busy === key} onClick={() => setRejecting(rejecting === key ? "" : key)} type="button"><XCircle size={15} /> Reject</button>}
      </div>
      {rejecting === key && <div className={styles.stack}>
        <textarea aria-label="Reason for rejecting" className={styles.reason} onChange={(event) => setReasons((current) => ({ ...current, [key]: event.target.value }))} placeholder="Why is this being rejected?" rows={2} value={reasons[key] || ""} />
        <div className={styles.actions}><button className={styles.danger} disabled={busy === key} onClick={() => void decide(entity, id, "rejected")} type="button">Confirm reject</button><button className={styles.secondary} onClick={() => setRejecting("")} type="button">Cancel</button></div>
      </div>}
    </>;
  };

  const documentButton = (documentId: number, name: string, fallback: string) => documentId
    ? <button className={styles.linkBtn} disabled={busy === `document-${documentId}`} onClick={() => void openDocument(documentId)} type="button"><ExternalLink size={14} /> {name || fallback}</button>
    : null;

  return <section className={styles.screen}>
    <div className={styles.top}>
      <div><h2>Vendor approvals</h2><p>A pharmacy goes live once its drug licence and pharmacist are verified. Check the bank account too, so payouts can be sent.</p></div>
      <button className={styles.secondary} onClick={() => void load()} type="button"><RefreshCw size={15} /> Refresh</button>
    </div>
    <div className={styles.tabs} role="group" aria-label="Pharmacies">
      {([["review", "Needs review"], ["approved", "Approved"], ["rejected", "Rejected"]] as const).map(([key, label]) => <button aria-pressed={tab === key} className={styles.tab} key={key} onClick={() => setTab(key)} type="button">{label} <small>{counts[key]}</small></button>)}
    </div>
    {loading && <div className={styles.empty}>Loading pharmacies…</div>}
    {error && <div className={`${styles.notice} ${styles.noticeErr}`} role="alert"><AlertTriangle size={18} /><span>{error}</span></div>}
    {data && !loading && shown.length === 0 && <div className={styles.empty}><ShieldCheck size={24} /><strong>{tab === "review" ? "Nothing waiting for review" : tab === "approved" ? "No approved pharmacies yet" : "No rejected pharmacies"}</strong>{tab === "review" && "New pharmacies show up here after they register."}</div>}
    <ul className={styles.list}>{data && shown.map((application) => {
      const licences = data.licences.filter((item) => item.vendorId === application.vendorId);
      const pharmacists = data.pharmacists.filter((item) => item.vendorId === application.vendorId);
      const banks = data.bankAccounts.filter((item) => item.vendorId === application.vendorId);
      const licenceDone = application.validLicenceCount > 0;
      const pharmacistDone = application.validPharmacistCount > 0;
      const bankDone = banks.some((item) => item.verificationStatus === "verified");
      const done = [licenceDone, pharmacistDone, bankDone].filter(Boolean).length;
      return <li className={styles.card} key={application.vendorId}>
        <div className={styles.cardHead}>
          <div className={styles.grow}><strong>{application.businessName}</strong><span className={styles.sub}>{application.ownerName} · {application.phone || "No phone yet"} · {application.email}</span><span className={styles.sub}>{application.address || "Address not added yet"}</span></div>
          <span className={`${styles.pill} ${done === 3 ? styles.green : styles.amber}`}>{done} of 3 checks done</span>
        </div>
        <ul className={styles.checks}>
          <li className={styles.check}>
            <div className={styles.checkHead}><strong>Drug licence</strong><Status value={licenceDone ? "verified" : licences.some((item) => item.verificationStatus === "rejected") && !licences.some((item) => item.verificationStatus === "pending") ? "rejected" : "pending"} /></div>
            {licences.length === 0 && <span className={styles.sub}>No licence uploaded yet.</span>}
            {licences.map((item) => <div className={styles.item} key={item.id}>
              <div className={styles.row}><div className={styles.grow}><strong>{item.licenceNumber} · Form {item.formType}</strong><span className={styles.sub}>{item.issuingAuthority} · valid {item.validFrom} to {item.validUntil}</span></div><Status value={item.verificationStatus} /></div>
              {documentButton(item.documentId, item.documentName, "Open licence document")}
              {decisionButtons("licence", item.id, item.verificationStatus)}
            </div>)}
          </li>
          <li className={styles.check}>
            <div className={styles.checkHead}><strong>Pharmacist</strong><Status value={pharmacistDone ? "verified" : pharmacists.some((item) => item.verificationStatus === "rejected") && !pharmacists.some((item) => item.verificationStatus === "pending") ? "rejected" : "pending"} /></div>
            {pharmacists.length === 0 && <span className={styles.sub}>No pharmacist added yet.</span>}
            {pharmacists.map((item) => <div className={styles.item} key={item.id}>
              <div className={styles.row}><div className={styles.grow}><strong>{item.fullName}</strong><span className={styles.sub}>{item.councilName} · {item.registrationNumber}</span></div><Status value={item.verificationStatus} /></div>
              {documentButton(item.documentId, item.documentName, "Open registration document")}
              {decisionButtons("pharmacist", item.id, item.verificationStatus)}
            </div>)}
          </li>
          <li className={styles.check}>
            <div className={styles.checkHead}><strong>Bank account</strong><Status value={bankDone ? "verified" : banks.some((item) => item.verificationStatus === "rejected") && !banks.some((item) => item.verificationStatus === "pending") ? "rejected" : "pending"} /></div>
            {banks.length === 0 ? <span className={styles.sub}>No bank account added yet.</span> : <span className={styles.sub}>Only the last 4 digits are shown. The full number is never sent to this page.</span>}
            {banks.map((item) => <div className={styles.item} key={item.id}>
              <div className={styles.row}><div className={styles.grow}><strong>{item.bankName} · ····{item.accountLast4}</strong><span className={styles.sub}>{item.accountName} · {item.ifscCode}</span></div><Status value={item.verificationStatus} /></div>
              {decisionButtons("bank_account", item.id, item.verificationStatus)}
            </div>)}
          </li>
        </ul>
        {shortcut && tab === "review" && <div className={`${styles.notice} ${styles.noticeInfo}`}><div className={styles.grow}><strong>Testing only</strong><span className={styles.sub}>Approve this pharmacy now without a licence or pharmacist. It can sell straight away. This button does not exist in production.</span></div><button className={styles.primary} disabled={busy === `testing-${application.vendorId}`} onClick={() => void approveForTesting(application.vendorId)} type="button">Approve now (testing)</button></div>}
        <span className={styles.sub}>{tab === "approved" ? "This pharmacy is live." : tab === "rejected" ? "This pharmacy was rejected and cannot sell." : "The pharmacy is approved automatically once the licence and pharmacist are verified."}</span>
      </li>;
    })}</ul>
  </section>;
}
