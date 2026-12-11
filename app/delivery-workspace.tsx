"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Banknote, CheckCircle2, ChevronRight, Clock3, Home, ListFilter, LocateFixed, MapPin, Package, RefreshCw, Store, Truck, UserRound } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { BrandLogo } from "./brand-logo";
import { DeliveryCodCenter } from "./delivery-cod-center";
import { DeliveryDetails } from "./delivery-details";
import { DeliveryHistory } from "./delivery-history";
import { DeliveryAccount } from "./delivery-account";
import { parseStoredTime } from "../lib/india-time";
import styles from "./delivery-workspace.module.css";

type BrowserLocationProof = { latitude: string; longitude: string; accuracy: number; capturedAt: string };
type Assignment = {
  assignmentId: number; orderId: number; orderNumber: string; customerName: string; deliveryAddress: string; deliveryStatus: string;
  paymentMethod: string; paymentStatus: string; totalPaise: number; businessName: string; pickupLabel: string; pickupAddress: string;
  assignedAt: string | null; deliveredAt: string | null; proofDocumentId: number | null;
};
type DeliveryData = { profile: { name: string; email: string }; agent: { vehicleType: string; vehicleNumber: string; availabilityStatus: string }; assignments: Assignment[] };
export type RiderView = "deliveries" | "cash" | "account";
type List = "active" | "completed";

const STATUS: Record<string, { label: string; tone: string }> = {
  assigned: { label: "Assigned", tone: styles.assigned! },
  picked_up: { label: "Picked Up", tone: styles.picked! },
  out_for_delivery: { label: "Out for Delivery", tone: styles.transit! },
  delivery_failed: { label: "Return to Pharmacy", tone: styles.picked! },
  delivered: { label: "Delivered", tone: styles.delivered! },
};
const statusOf = (status: string) => STATUS[status] ?? { label: status.replaceAll("_", " "), tone: styles.assigned! };
const money = (paise: number) => `₹${(Number(paise) / 100).toLocaleString("en-IN", { minimumFractionDigits: Number(paise) % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
const isCompleted = (job: Assignment) => job.deliveryStatus === "delivered";

/** Time for today, date otherwise, in Indian time. */
function when(value: string | null) {
  if (!value) return "";
  const date = parseStoredTime(value);
  if (Number.isNaN(date.getTime())) return "";
  const day = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  return day(date) === day(new Date())
    ? date.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" })
    : date.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
}

export function DeliveryOperationsCenter({ view, onViewChange }: { view: RiderView; onViewChange: (view: RiderView) => void }) {
  const [data, setData] = useState<DeliveryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [liveTracking, setLiveTracking] = useState(false);
  const [lastFix, setLastFix] = useState<BrowserLocationProof | null>(null);
  const [locating, setLocating] = useState(false);
  const [proofFiles, setProofFiles] = useState<Record<number, File | null>>({});
  const [codConfirmations, setCodConfirmations] = useState<Record<number, boolean>>({});
  const [list, setList] = useState<List>("active");
  // The order whose Delivery Details are open, and a counter that makes it re-read after an action.
  const [openOrderId, setOpenOrderId] = useState<number | null>(null);
  const [version, setVersion] = useState(0);
  // A ref, because a second tap can arrive before the button has been redrawn as disabled.
  const submitting = useRef(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [payment, setPayment] = useState("all");
  const [step, setStep] = useState("all");
  const lastSentAt = useRef(0);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await authenticatedFetch("/api/delivery", { cache: "no-store" });
      const payload = await response.json() as DeliveryData & { error?: string };
      if (!response.ok) {
        // A refused session must not leave customer details on screen; a passing fault keeps the last list.
        if ([401, 403, 404].includes(response.status)) setData(null);
        throw new Error(payload.error || "Your deliveries could not be loaded");
      }
      setData(payload);
      setLoadError("");
    } catch (reason) {
      setLoadError(reason instanceof Error ? reason.message : "Your deliveries could not be loaded");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    // Coming back to the app re-reads the list, so a job cancelled meanwhile drops off.
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  const fromPosition = (position: GeolocationPosition): BrowserLocationProof => ({
    latitude: position.coords.latitude.toFixed(6), longitude: position.coords.longitude.toFixed(6),
    accuracy: Math.round(position.coords.accuracy * 10) / 10, capturedAt: new Date(position.timestamp).toISOString(),
  });
  const captureFreshLocation = () => new Promise<BrowserLocationProof>((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error("This browser does not support GPS location")); return; }
    navigator.geolocation.getCurrentPosition(
      (position) => resolve(fromPosition(position)),
      (reason) => reject(new Error(reason.code === reason.PERMISSION_DENIED ? "Location permission was denied. Enable it before updating a delivery." : "A fresh GPS position could not be captured. Retry outdoors or near a window.")),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    );
  });

  useEffect(() => {
    if (!liveTracking || !navigator.geolocation) return;
    const watchId = navigator.geolocation.watchPosition((position) => {
      const proof = fromPosition(position);
      setLastFix(proof);
      const now = Date.now();
      if (now - lastSentAt.current < 20000) return;
      lastSentAt.current = now;
      void authenticatedFetch("/api/delivery", { method: "POST", body: JSON.stringify({ availabilityStatus: "online", ...proof, source: "gps_watch" }) })
        .then(async (response) => {
          if (!response.ok) throw new Error(((await response.json()) as { error?: string }).error || "Live location update failed");
        })
        .catch((reason) => setError(reason instanceof Error ? reason.message : "Live location update failed"));
    }, (reason) => {
      setError(reason.code === reason.PERMISSION_DENIED ? "Location permission was denied. Enable it in browser settings to share your location." : "Your location could not be read.");
      setLiveTracking(false);
    }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
    return () => navigator.geolocation.clearWatch(watchId);
  }, [liveTracking]);

  const availability = async (value: "available" | "offline") => {
    setError(""); setMessage(""); setLocating(true);
    try {
      const proof = value === "offline" ? null : await captureFreshLocation();
      if (proof) setLastFix(proof);
      const response = await authenticatedFetch("/api/delivery", { method: "POST", body: JSON.stringify({ availabilityStatus: value, ...(proof ?? {}), source: "browser_geolocation" }) });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Availability update failed");
      setMessage(value === "offline" ? "You are offline." : "You are online.");
      await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Availability update failed"); }
    finally { setLocating(false); }
  };

  const toggleLiveTracking = () => {
    if (liveTracking) { setLiveTracking(false); return; }
    if (!navigator.geolocation) { setError("This browser does not support live GPS tracking"); return; }
    setError("");
    setLiveTracking(true);
  };

  const uploadDeliveryProof = async (orderId: number, file: File) => {
    const form = new FormData();
    form.set("purpose", "delivery_proof");
    form.set("orderId", String(orderId));
    form.set("file", file);
    const response = await authenticatedFetch("/api/documents", { method: "POST", body: form });
    const payload = await response.json() as { document?: { id: number }; error?: string };
    if (!response.ok || !payload.document?.id) throw new Error(payload.error || "Delivery proof upload failed");
    setProofFiles((current) => ({ ...current, [orderId]: null }));
    return payload.document.id;
  };

  const attachProofOnly = async (orderId: number) => {
    const file = proofFiles[orderId];
    if (!file) { setError("Choose a JPG, PNG, or PDF delivery proof file first"); return; }
    if (submitting.current) return;
    submitting.current = true;
    setError(""); setMessage(""); setLocating(true);
    try { await uploadDeliveryProof(orderId, file); setMessage("Delivery proof uploaded."); await load(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Delivery proof upload failed"); }
    finally { setLocating(false); submitting.current = false; setVersion((current) => current + 1); }
  };

  const viewProof = async (documentId: number, orderNumber: string) => {
    setError(""); setLocating(true);
    try {
      const response = await authenticatedFetch(`/api/documents/${documentId}`, { cache: "no-store" });
      if (!response.ok) throw new Error("Delivery proof download failed");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url; link.download = `Medby-proof-${orderNumber}`; link.click();
      URL.revokeObjectURL(url);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Delivery proof download failed"); }
    finally { setLocating(false); }
  };

  const advance = async (job: Pick<Assignment, "orderId" | "orderNumber" | "paymentMethod" | "totalPaise" | "proofDocumentId">, status: string, reason?: string) => {
    const needsCodConfirm = job.paymentMethod === "cod" && status === "delivered";
    if (needsCodConfirm && !codConfirmations[job.orderId]) { setError(`Confirm exact COD cash collected (${money(job.totalPaise)}) before marking delivered.`); return; }
    if (submitting.current) return;
    submitting.current = true;
    setError(""); setMessage(""); setLocating(true);
    try {
      const proof = await captureFreshLocation();
      setLastFix(proof);
      let proofDocumentId = job.proofDocumentId;
      const selectedFile = proofFiles[job.orderId];
      if (status === "delivered" && selectedFile && !proofDocumentId) proofDocumentId = await uploadDeliveryProof(job.orderId, selectedFile);
      const response = await authenticatedFetch(`/api/orders/${job.orderId}/tracking`, {
        method: "POST",
        body: JSON.stringify({
          status,
          ...proof,
          ...(proofDocumentId ? { proofDocumentId } : {}),
          ...(needsCodConfirm ? { codConfirmation: { confirmedCollected: true, collectedAmountPaise: job.totalPaise } } : {}),
          note: reason ? `Could not deliver: ${reason}` : `Delivery agent updated order to ${status.replaceAll("_", " ")}`,
        }),
      });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Tracking update failed");
      // The same words as the progress steps on Delivery Details.
      setMessage(`${job.orderNumber}: ${status === "out_for_delivery" ? "On the Way" : status === "delivery_failed" ? "Reported. Take the parcel back to the pharmacy" : statusOf(status).label}.`);
      setCodConfirmations((current) => ({ ...current, [job.orderId]: false }));
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Tracking update failed"); }
    finally {
      setLocating(false);
      // Also after a refusal: the order may have been cancelled or moved on.
      await load();
      submitting.current = false;
      setVersion((current) => current + 1);
    }
  };

  const jobs = data?.assignments ?? [];
  const active = jobs.filter((job) => !isCompleted(job));
  const completed = jobs.filter(isCompleted);
  const shown = (list === "active" ? active : completed)
    .filter((job) => payment === "all" || (payment === "cod") === (job.paymentMethod === "cod"))
    .filter((job) => list === "completed" || step === "all" || job.deliveryStatus === step);
  const filtering = payment !== "all" || (list === "active" && step !== "all");
  const online = Boolean(data && (liveTracking || data.agent.availabilityStatus !== "offline"));
  const showList = (next: List) => { setList(next); setOpenOrderId(null); onViewChange("deliveries"); };
  const openDetails = (orderId: number) => { setError(""); setMessage(""); setOpenOrderId(orderId); };
  const toggleOnline = () => {
    // Going offline does not cancel anything, but the rider should know it before they do it.
    if (online && active.length > 0 && !window.confirm(`You have ${active.length} ${active.length === 1 ? "delivery" : "deliveries"} in progress. Going offline will not cancel ${active.length === 1 ? "it" : "them"}. Go offline anyway?`)) return;
    if (online) setLiveTracking(false);
    void availability(online ? "offline" : "available");
  };

  const tabs = [
    { key: "deliveries", label: "Deliveries", icon: Home, current: view === "deliveries" && list === "active", open: () => showList("active") },
    { key: "cash", label: "Cash", icon: Banknote, current: view === "cash", open: () => onViewChange("cash") },
    { key: "history", label: "History", icon: Clock3, current: view === "deliveries" && list === "completed", open: () => showList("completed") },
    { key: "account", label: "Account", icon: UserRound, current: view === "account", open: () => onViewChange("account") },
  ];

  if (view === "deliveries" && openOrderId !== null) {
    return <DeliveryDetails
      busy={locating}
      codConfirmed={Boolean(codConfirmations[openOrderId])}
      error={error}
      key={openOrderId}
      message={message}
      onAdvance={(delivery, status, reason) => void advance(delivery, status, reason)}
      onBack={() => { setOpenOrderId(null); setError(""); setMessage(""); void load(); }}
      onChooseProof={(file) => setProofFiles((current) => ({ ...current, [openOrderId]: file }))}
      onCodConfirm={(confirmed) => setCodConfirmations((current) => ({ ...current, [openOrderId]: confirmed }))}
      onUploadProof={() => void attachProofOnly(openOrderId)}
      onViewProof={(documentId, orderNumber) => void viewProof(documentId, orderNumber)}
      orderId={openOrderId}
      proofChosen={Boolean(proofFiles[openOrderId])}
      version={version}
    />;
  }

  return <div className={styles.app}>
    {view === "deliveries" && list === "completed" && (data ? <DeliveryHistory jobs={completed} onOpen={openDetails} />
      : <p className={styles.state} role="status">{loading && !loadError ? "Loading your history…" : loadError || "Your history could not be loaded"}</p>)}

    {view === "deliveries" && list === "active" && <>
      <header className={styles.brand}><BrandLogo reversed /><p>Delivery Partner</p></header>
      <div className={styles.sheet}>
        {!data ? (
          loading && !loadError ? <p className={styles.state} role="status">Loading your deliveries…</p>
            : <div className={styles.state} role="alert">
              <AlertTriangle size={28} />
              <strong>We couldn&apos;t load your deliveries</strong>
              <span>{loadError}</span>
              <button className={styles.primary} disabled={loading} onClick={() => void load()} type="button"><RefreshCw size={18} /> {loading ? "Trying…" : "Try again"}</button>
            </div>
        ) : <>
          <section className={styles.rider}>
            <span aria-hidden="true" className={styles.avatar}>{data.profile.name.trim().charAt(0).toUpperCase() || "R"}</span>
            <div>
              <h1>Hi {data.profile.name.trim().split(/\s+/)[0]},</h1>
              <p className={online ? styles.online : styles.offline}><i />{locating ? "Getting your location…" : online ? "You’re Online" : "You’re Offline"}</p>
            </div>
            <button aria-checked={online} aria-label="Available for deliveries" className={styles.switch} disabled={locating} onClick={toggleOnline} role="switch" type="button"><span /></button>
          </section>

          <section aria-label="Delivery summary" className={styles.summary}>
            {([["Assigned", active.filter((job) => job.deliveryStatus === "assigned").length, Package, styles.blue],
              ["In Progress", active.filter((job) => ["picked_up", "out_for_delivery", "delivery_failed"].includes(job.deliveryStatus)).length, Truck, styles.amber],
              ["Delivered", completed.length, CheckCircle2, styles.green]] as const).map(([label, value, Icon, tone]) =>
              <div className={tone} key={label}><Icon size={22} /><strong>{value}</strong><span>{label}</span></div>)}
          </section>

          <section className={styles.location}>
            <LocateFixed size={22} />
            <div>
              <h2>Current location</h2>
              <p>{lastFix ? `GPS accurate to about ${Math.round(lastFix.accuracy)} m · ${when(lastFix.capturedAt)}` : liveTracking ? "Waiting for GPS…" : "Not being shared. Each delivery step asks for a fresh GPS position."}</p>
            </div>
            <button aria-pressed={liveTracking} className={styles.secondary} disabled={locating} onClick={toggleLiveTracking} type="button">{liveTracking ? "Stop sharing" : "Share live"}</button>
          </section>

          {loadError && <div className={styles.banner} role="alert"><AlertTriangle size={18} /><span>{loadError}. Showing the last list.</span><button onClick={() => void load()} type="button">Retry</button></div>}
          {error && <p className={styles.error} role="alert">{error}</p>}
          {message && <p className={styles.success} role="status">{message}</p>}

          <div className={styles.toolbar}>
            <div aria-label="My deliveries" className={styles.tabs} role="group">
              <button aria-pressed={list === "active"} onClick={() => showList("active")} type="button">Active ({active.length})</button>
              <button aria-pressed={false} onClick={() => showList("completed")} type="button">Completed ({completed.length})</button>
            </div>
            <button aria-expanded={filtersOpen} aria-label={filtering ? "Filters (on)" : "Filters"} className={`${styles.icon} ${filtering ? styles.iconOn : ""}`} onClick={() => setFiltersOpen((open) => !open)} type="button"><ListFilter size={20} /></button>
            <button aria-label="Refresh deliveries" className={styles.icon} disabled={loading} onClick={() => void load()} type="button"><RefreshCw className={loading ? styles.spin : undefined} size={20} /></button>
          </div>
          {filtersOpen && <div className={styles.filters}>
            <label><span>Payment</span><select onChange={(event) => setPayment(event.target.value)} value={payment}><option value="all">All payments</option><option value="cod">COD</option><option value="prepaid">Prepaid</option></select></label>
            {list === "active" && <label><span>Status</span><select onChange={(event) => setStep(event.target.value)} value={step}><option value="all">All statuses</option><option value="assigned">Assigned</option><option value="picked_up">Picked Up</option><option value="out_for_delivery">Out for Delivery</option></select></label>}
          </div>}

          {shown.length === 0 ? <div className={styles.state}>
            <Package size={28} />
            <strong>{filtering ? "No deliveries match these filters" : list === "active" ? "No active deliveries" : "No completed deliveries yet"}</strong>
            <span>{filtering ? "" : list === "active" ? "New jobs appear here after they are assigned to you." : "Deliveries you finish appear here."}</span>
            {filtering && <button className={styles.secondary} onClick={() => { setPayment("all"); setStep("all"); }} type="button">Clear filters</button>}
          </div> : <ul className={styles.list}>
            {shown.map((job) => {
              const status = statusOf(job.deliveryStatus);
              return <li className={styles.card} key={job.assignmentId}>
                <button className={styles.summaryButton} onClick={() => openDetails(job.orderId)} type="button">
                  <span className={styles.cardTop}>
                    <strong>{job.orderNumber}</strong>
                    <span className={job.paymentMethod === "cod" ? styles.cod : styles.prepaid}>{job.paymentMethod === "cod" ? "COD" : "Prepaid"}</span>
                    <span className={styles.amount}>{money(job.totalPaise)}</span>
                  </span>
                  <span className={styles.cardStatus}>
                    <span className={`${styles.pill} ${status.tone}`}>{status.label}</span>
                    <time>{when(isCompleted(job) ? job.deliveredAt : job.assignedAt)}</time>
                  </span>
                  <span className={styles.line}><Store size={17} /><span>{job.businessName}</span></span>
                  <span className={styles.line}><MapPin size={17} /><span>{job.deliveryAddress || (job.deliveryStatus === "delivery_failed" ? "Take the parcel back to the pharmacy" : "Customer details hidden after delivery")}</span></span>
                  <ChevronRight className={styles.chevron} size={22} />
                </button>
              </li>;
            })}
          </ul>}
        </>}
      </div>
    </>}

    {view === "cash" && <div className={styles.cash}><DeliveryCodCenter /></div>}

    {view === "account" && <DeliveryAccount busy={locating} error={error} onToggleOnline={toggleOnline} online={online}
      rider={data ? { name: data.profile.name, email: data.profile.email, vehicleType: data.agent.vehicleType, vehicleNumber: data.agent.vehicleNumber } : null} />}

    <nav aria-label="Delivery sections" className={styles.nav}>
      {tabs.map(({ key, label, icon: Icon, current, open }) =>
        <button aria-current={current ? "page" : undefined} key={key} onClick={open} type="button"><Icon size={23} /><span>{label}</span></button>)}
    </nav>
  </div>;
}
