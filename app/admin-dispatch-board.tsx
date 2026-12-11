"use client";

import { useRef, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { parseStoredTime } from "../lib/india-time";
import styles from "./admin-dispatch.module.css";

export type DispatchDelivery = {
  orderId: number; orderNumber: string; customerName: string; businessName: string; deliveryMethod: string; deliveryStatus: string;
  agentName: string | null; assignmentStatus: string | null; createdAt?: string | null; assignedAt?: string | null; deliveredAt?: string | null;
};
export type DispatchRider = {
  id: number; name: string; vehicleType: string; vehicleNumber: string; availabilityStatus: string; activeAssignments: number;
  unremittedCashPaise?: number; custodyLimitBreached?: boolean; remittanceSlaBreached?: boolean;
};

const money = (paise: number) => `₹${(Number(paise || 0) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const online = (rider: DispatchRider) => ["available", "online"].includes(rider.availabilityStatus);
const day = (date: Date) => date.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

function ago(value?: string | null) {
  if (!value) return "";
  const minutes = Math.round((Date.now() - parseStoredTime(value).getTime()) / 60000);
  if (!Number.isFinite(minutes) || minutes < 0) return "";
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return minutes < 1440 ? `${Math.floor(minutes / 60)} h ago` : `${Math.floor(minutes / 1440)} d ago`;
}
function clock(value?: string | null) {
  if (!value) return "";
  const date = parseStoredTime(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
}

const STATUS: Record<string, { label: string; tone: string }> = {
  assigned: { label: "Waiting for pickup", tone: styles.purple! },
  picked_up: { label: "Picked up", tone: styles.blue! },
  out_for_delivery: { label: "On the way", tone: styles.blue! },
  delivery_failed: { label: "Couldn't deliver", tone: styles.red! },
};

/** One screen for dispatch: orders that need a rider, orders with riders, and the riders themselves. */
export function AdminDispatchBoard({ deliveries, riders, onChanged }: { deliveries: DispatchDelivery[]; riders: DispatchRider[]; onChanged: () => Promise<void> | void }) {
  const [pick, setPick] = useState<Record<number, string>>({});
  const [changing, setChanging] = useState<number | null>(null);
  const [showDelivered, setShowDelivered] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  // A ref, because a second tap can arrive before the button has been redrawn as disabled.
  const submitting = useRef(false);

  const own = deliveries.filter((row) => row.deliveryMethod === "urmed");
  const needs = own.filter((row) => row.deliveryStatus === "ready_for_pickup" && !row.agentName);
  const withRiders = own.filter((row) => row.agentName && STATUS[row.deliveryStatus]);
  const count = (...statuses: string[]) => withRiders.filter((row) => statuses.includes(row.deliveryStatus)).length;
  const today = day(new Date());
  const delivered = own.filter((row) => row.deliveryStatus === "delivered" && row.deliveredAt && day(parseStoredTime(row.deliveredAt)) === today);
  const available = riders.filter(online);

  const send = async (body: Record<string, unknown>, success: string) => {
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setError(""); setMessage("");
    try {
      const response = await authenticatedFetch("/api/admin/operations", { method: "POST", body: JSON.stringify(body) });
      const payload = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "That did not work. Try again.");
      setMessage(success); setChanging(null);
    } catch (reason) { setError((reason as Error).message); }
    // Also after a refusal: the rider may have picked it up meanwhile.
    finally { await onChanged(); submitting.current = false; setBusy(false); }
  };

  const riderOptions = (excludeName?: string | null) => available.filter((rider) => rider.name !== excludeName).map((rider) =>
    <option key={rider.id} value={rider.id}>{[rider.name, `${rider.activeAssignments} active`, (rider.unremittedCashPaise ?? 0) > 0 ? `${money(rider.unremittedCashPaise ?? 0)} cash` : ""].filter(Boolean).join(" · ")}</option>);

  return <section className={`portal-panel ${styles.board}`}>
    <div className={styles.top}>
      <div><h2>Assign riders</h2><p>Send each order to a rider, and see where every delivery is.</p></div>
      <button className="portal-outline" disabled={busy} onClick={() => void onChanged()} type="button"><RefreshCw size={15} /> Refresh</button>
    </div>
    {error && <div className="auth-message error" role="alert">{error}</div>}
    {message && <div className="auth-message success" role="status">{message}</div>}

    <div className={styles.counts}>
      <div><span>Needs a rider</span><strong className={needs.length ? styles.amber : undefined}>{needs.length}</strong></div>
      <div><span>Waiting for pickup</span><strong>{count("assigned")}</strong></div>
      <div><span>On the way</span><strong>{count("picked_up", "out_for_delivery")}</strong></div>
      <div><span>Couldn&apos;t deliver</span><strong className={count("delivery_failed") ? styles.redText : undefined}>{count("delivery_failed")}</strong></div>
    </div>

    <h3>Needs a rider</h3>
    {needs.length === 0 ? <p className={styles.empty}>No order is waiting for a rider.</p> : <ul>{needs.map((row) => <li key={row.orderId}>
      <div className={styles.info}>
        <strong>{row.orderNumber}</strong> <span className={`${styles.pill} ${styles.amberPill}`}>Placed {ago(row.createdAt) || "recently"}</span>
        <span className={styles.sub}>{row.businessName} · {row.customerName}</span>
      </div>
      <select aria-label={`Rider for ${row.orderNumber}`} disabled={busy} onChange={(event) => setPick((current) => ({ ...current, [row.orderId]: event.target.value }))} value={pick[row.orderId] ?? ""}>
        <option value="">{available.length ? "Choose a rider" : "No rider is online"}</option>{riderOptions()}
      </select>
      <button className="portal-primary" disabled={busy || !pick[row.orderId]} onClick={() => void send({ action: "assign_delivery", orderId: row.orderId, agentId: Number(pick[row.orderId]) }, `${row.orderNumber} assigned.`)} type="button">Assign</button>
    </li>)}</ul>}

    <h3>With riders</h3>
    {withRiders.length === 0 ? <p className={styles.empty}>No order is with a rider.</p> : <ul>{withRiders.map((row) => {
      const status = STATUS[row.deliveryStatus]!;
      const movable = row.deliveryStatus === "assigned";
      return <li className={row.deliveryStatus === "delivery_failed" ? styles.alert : undefined} key={row.orderId}>
        <div className={styles.info}>
          <strong>{row.orderNumber}</strong> <span className={`${styles.pill} ${status.tone}`}>{status.label}</span>
          <span className={styles.sub}>{row.businessName} · Rider: {row.agentName}{row.assignedAt && !movable ? ` · since ${clock(row.assignedAt)}` : ""}</span>
          {row.deliveryStatus === "delivery_failed" && <span className={styles.sub}>The pharmacy decides next: send again or cancel.</span>}
        </div>
        {movable && changing !== row.orderId && <>
          <button className="portal-outline" disabled={busy} onClick={() => setChanging(row.orderId)} type="button">Change rider</button>
          <button className="portal-outline" disabled={busy} onClick={() => void send({ action: "unassign_delivery", orderId: row.orderId }, `${row.orderNumber} is ready to be assigned again.`)} type="button">Remove</button>
        </>}
        {movable && changing === row.orderId && <>
          <select aria-label={`New rider for ${row.orderNumber}`} disabled={busy} onChange={(event) => setPick((current) => ({ ...current, [row.orderId]: event.target.value }))} value={pick[row.orderId] ?? ""}>
            <option value="">Choose a new rider</option>{riderOptions(row.agentName)}
          </select>
          <button className="portal-primary" disabled={busy || !pick[row.orderId]} onClick={() => void send({ action: "assign_delivery", reassign: true, orderId: row.orderId, agentId: Number(pick[row.orderId]) }, `${row.orderNumber} moved to the new rider.`)} type="button">Move</button>
          <button className="portal-outline" disabled={busy} onClick={() => setChanging(null)} type="button">Cancel</button>
        </>}
      </li>;
    })}</ul>}

    <h3>Riders</h3>
    {riders.length === 0 ? <p className={styles.empty}>No riders yet. Add them under Home Delivery, then Riders.</p> : <div className={styles.riders}>{riders.map((rider) => {
      const warn = rider.custodyLimitBreached || rider.remittanceSlaBreached;
      return <div className={warn ? styles.alert : undefined} key={rider.id}>
        <strong><i className={online(rider) ? styles.on : styles.off} aria-hidden="true" />{rider.name}</strong>
        <span className={styles.sub}>{online(rider) ? "Online" : "Offline"} · {rider.activeAssignments} {rider.activeAssignments === 1 ? "delivery" : "deliveries"}{(rider.unremittedCashPaise ?? 0) > 0 ? ` · ${money(rider.unremittedCashPaise ?? 0)} cash` : ""}</span>
        {warn && <span className={`${styles.sub} ${styles.redText}`}><AlertTriangle size={13} /> {rider.custodyLimitBreached ? "Holding too much cash" : "Cash is overdue"}</span>}
      </div>;
    })}</div>}

    <button aria-expanded={showDelivered} className={styles.more} onClick={() => setShowDelivered((open) => !open)} type="button">
      {showDelivered ? <ChevronDown size={16} /> : <ChevronRight size={16} />} Delivered today ({delivered.length})
    </button>
    {showDelivered && (delivered.length === 0 ? <p className={styles.empty}>Nothing delivered yet today.</p> : <ul>{delivered.map((row) => <li key={row.orderId}>
      <div className={styles.info}><strong>{row.orderNumber}</strong> <span className={`${styles.pill} ${styles.greenPill}`}>Delivered {clock(row.deliveredAt)}</span><span className={styles.sub}>{row.businessName} · Rider: {row.agentName ?? "—"}</span></div>
    </li>)}</ul>)}
  </section>;
}
