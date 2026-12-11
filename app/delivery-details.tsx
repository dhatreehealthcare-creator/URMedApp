"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, Camera, Check, ChevronDown, ChevronUp, MapPin, Navigation, Package, Phone, RefreshCw, Store, Truck, UserRound } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { nextRiderAction } from "../lib/operations-controls";
import { parseStoredTime } from "../lib/india-time";
import styles from "./delivery-details.module.css";

export type DeliveryDetail = {
  assignmentId: number; orderId: number; orderNumber: string; customerName: string; customerPhone: string; deliveryAddress: string;
  latitude: string; longitude: string; deliveryStatus: string; paymentMethod: string; totalPaise: number; businessName: string;
  pickupLabel: string; pickupAddress: string; assignedAt: string | null; pickedUpAt: string | null; deliveredAt: string | null;
  proofDocumentId: number | null; pharmacyPhone: string; items: Array<{ name: string; quantity: number }>; events: Array<{ status: string; at: string }>;
};

type Props = {
  orderId: number;
  /** Changes after every action, so the details are read again. */
  version: number;
  busy: boolean;
  error: string;
  message: string;
  proofChosen: boolean;
  codConfirmed: boolean;
  onBack: () => void;
  onChooseProof: (file: File | null) => void;
  onUploadProof: () => void;
  onViewProof: (documentId: number, orderNumber: string) => void;
  onCodConfirm: (confirmed: boolean) => void;
  onAdvance: (delivery: DeliveryDetail, status: string, reason?: string) => void;
};

const STEPS = [["assigned", "Assigned"], ["picked_up", "Picked Up"], ["out_for_delivery", "On the Way"], ["delivered", "Delivered"]] as const;
const ACTIONS: Record<string, string> = { picked_up: "Mark Picked Up", out_for_delivery: "Mark On the Way", delivered: "Mark as Delivered" };
const FAILURE_REASONS = ["Customer not at home", "Customer not answering", "Customer refused the order", "Wrong address"];
const money = (paise: number) => `₹${(Number(paise) / 100).toLocaleString("en-IN", { minimumFractionDigits: Number(paise) % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

function time(value: string | null | undefined) {
  if (!value) return "";
  const date = parseStoredTime(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
}

/** A stored Indian mobile or landline as a dialable number; empty when there is nothing usable. */
function dialable(phone: string) {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length === 10) return digits.startsWith("0") ? digits : `+91${digits}`;
  return digits.length >= 8 && digits.length <= 15 ? (digits.startsWith("91") && digits.length === 12 ? `+${digits}` : digits) : "";
}
const spoken = (phone: string) => /^\+91\d{10}$/.test(phone) ? `+91 ${phone.slice(3, 8)} ${phone.slice(8)}` : phone;

/** Opens directions in the phone's maps app: to the saved map point if there is one, otherwise to the address. */
function directions(delivery: DeliveryDetail) {
  const latitude = Number(delivery.latitude), longitude = Number(delivery.longitude);
  const point = delivery.latitude && delivery.longitude && Number.isFinite(latitude) && Number.isFinite(longitude) ? `${latitude},${longitude}` : delivery.deliveryAddress;
  return point ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(point)}` : "";
}

export function DeliveryDetails({ orderId, version, busy, error, message, proofChosen, codConfirmed, onBack, onChooseProof, onUploadProof, onViewProof, onCodConfirm, onAdvance }: Props) {
  const [delivery, setDelivery] = useState<DeliveryDetail | null>(null);
  const [failing, setFailing] = useState(false);
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<{ text: string; gone: boolean } | null>(null);
  const [itemsOpen, setItemsOpen] = useState(false);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const request = ++latest.current;
    setLoading(true);
    try {
      const response = await authenticatedFetch(`/api/delivery?orderId=${orderId}`, { cache: "no-store" });
      const payload = await response.json() as { delivery?: DeliveryDetail; error?: string };
      if (request !== latest.current) return;
      if (!response.ok || !payload.delivery) {
        // Cancelled, reassigned or no longer signed in: nothing about the customer may stay on screen.
        const gone = [401, 403, 404].includes(response.status);
        if (gone) setDelivery(null);
        setFailure({ text: payload.error || "The delivery could not be loaded", gone });
        return;
      }
      setDelivery(payload.delivery);
      setFailure(null);
    } catch (reason) {
      if (request === latest.current) setFailure({ text: reason instanceof Error ? reason.message : "The delivery could not be loaded", gone: false });
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load, version]);
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);
  useEffect(() => { window.scrollTo(0, 0); }, [orderId]);

  const header = <header className={styles.header}>
    <button aria-label="Back to my deliveries" onClick={onBack} type="button"><ArrowLeft size={24} /></button>
    <h1>Delivery Details</h1>
  </header>;

  if (!delivery) {
    return <div className={styles.screen}>
      {header}
      <div className={styles.sheet}>
        {loading && !failure ? <p className={styles.state} role="status">Loading the delivery…</p>
          : <div className={styles.state} role="alert">
            <AlertTriangle size={28} />
            <strong>{failure?.gone ? "This delivery is no longer available" : "We couldn’t load this delivery"}</strong>
            <span>{failure?.gone ? "It may have been cancelled or moved to someone else." : failure?.text}</span>
            {failure?.gone
              ? <button className={styles.primary} onClick={onBack} type="button">Back to my deliveries</button>
              : <button className={styles.primary} disabled={loading} onClick={() => void load()} type="button"><RefreshCw size={18} /> {loading ? "Trying…" : "Try again"}</button>}
          </div>}
      </div>
    </div>;
  }

  const done = delivery.deliveryStatus === "delivered";
  // The parcel is going back to the pharmacy, which decides what happens next.
  const failed = delivery.deliveryStatus === "delivery_failed";
  const closed = done || failed;
  const reached = failed
    ? STEPS.findIndex(([status]) => status === (delivery.events.some((event) => event.status === "out_for_delivery") ? "out_for_delivery" : "picked_up"))
    : STEPS.findIndex(([status]) => status === delivery.deliveryStatus);
  const canFail = delivery.deliveryStatus === "picked_up" || delivery.deliveryStatus === "out_for_delivery";
  const stamp: Record<string, string | null | undefined> = {
    assigned: delivery.assignedAt,
    picked_up: delivery.pickedUpAt,
    out_for_delivery: delivery.events.findLast((event) => event.status === "out_for_delivery")?.at,
    delivered: delivery.deliveredAt,
  };
  const next = nextRiderAction(delivery.deliveryStatus);
  const needsCash = delivery.paymentMethod === "cod" && next === "delivered";
  const customerPhone = dialable(delivery.customerPhone);
  const storePhone = dialable(delivery.pharmacyPhone);
  const route = closed ? "" : directions(delivery);

  return <div className={styles.screen}>
    {header}
    <div className={styles.sheet}>
      <section className={styles.summary}>
        <div>
          <h2>{delivery.orderNumber}</h2>
          <p>Status: <strong>{failed ? "Couldn't deliver" : STEPS[reached]?.[1] ?? delivery.deliveryStatus.replaceAll("_", " ")}</strong></p>
        </div>
        <span className={delivery.paymentMethod === "cod" ? styles.cod : styles.prepaid}>{delivery.paymentMethod === "cod" ? "COD" : "Prepaid"}</span>
        <span className={styles.amount}>{money(delivery.totalPaise)}</span>
      </section>

      <ol aria-label="Delivery progress" className={styles.progress}>
        {STEPS.map(([status, label], index) => <li aria-current={index === reached ? "step" : undefined} className={index <= reached ? styles.reached : undefined} key={status}>
          <i>{index <= reached ? <Check size={16} strokeWidth={3} /> : null}</i>
          <strong>{label}</strong>
          <small>{index <= reached ? time(stamp[status]) || "Time not recorded" : "—"}</small>
        </li>)}
      </ol>

      {failure && <div className={styles.banner} role="alert"><AlertTriangle size={18} /><span>{failure.text}. Showing what was loaded before.</span><button onClick={() => void load()} type="button">Retry</button></div>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      {message && <p className={styles.success} role="status">{message}</p>}

      {failed && <p className={styles.returnNote} role="status"><Store size={20} /><span><strong>Take the parcel back to {delivery.businessName}.</strong> The pharmacy will confirm when it arrives.</span></p>}

      {closed ? <section className={styles.card}><span className={styles.badge}><UserRound size={20} /></span><div><h3>Customer</h3><p>{done ? "Customer details are hidden after delivery." : "Customer details are hidden now that the parcel is going back."}</p></div></section> : <>
        <section className={styles.card}>
          <span className={styles.badge}><UserRound size={20} /></span>
          <div>
            <h3>Customer</h3>
            <p className={styles.strong}>{delivery.customerName || "Name not available"}</p>
            <p>{customerPhone ? spoken(customerPhone) : "No phone number"}</p>
          </div>
          {customerPhone && <a aria-label={`Call ${delivery.customerName || "the customer"}`} className={styles.call} href={`tel:${customerPhone}`}><Phone size={20} /></a>}
        </section>
        <section className={styles.card}>
          <span className={styles.badge}><MapPin size={20} /></span>
          <div>
            <h3>Delivery Address</h3>
            <p className={styles.strong}>{delivery.deliveryAddress || "Address not available"}</p>
            {route && <a className={styles.directions} href={route} rel="noopener noreferrer" target="_blank"><Navigation size={18} /> Get Directions</a>}
          </div>
        </section>
      </>}

      <section className={styles.card}>
        <span className={styles.badge}><Store size={20} /></span>
        <div>
          <h3>Store / Pharmacy</h3>
          <p className={styles.strong}>{delivery.businessName}</p>
          <p>{delivery.pickupAddress ? `${delivery.pickupLabel ? `${delivery.pickupLabel}: ` : ""}${delivery.pickupAddress}` : "Pickup point not published"}</p>
          {storePhone && <p>{spoken(storePhone)}</p>}
        </div>
        {storePhone && <a aria-label={`Call ${delivery.businessName}`} className={styles.call} href={`tel:${storePhone}`}><Phone size={20} /></a>}
      </section>

      {delivery.items.length > 0 && <section className={styles.items}>
        <button aria-expanded={itemsOpen} onClick={() => setItemsOpen((open) => !open)} type="button">
          <span className={styles.badge}><Package size={20} /></span>
          <strong>Items ({delivery.items.length})</strong>
          {itemsOpen ? <ChevronUp size={22} /> : <ChevronDown size={22} />}
        </button>
        {itemsOpen && <ul>{delivery.items.map((item, index) => <li key={`${item.name}-${index}`}><span>{item.name}</span><strong>× {item.quantity}</strong></li>)}</ul>}
      </section>}

      {(delivery.proofDocumentId || !closed) && <section className={styles.card}>
        <span className={styles.badge}><Camera size={20} /></span>
        <div>
          <h3>Proof of Delivery</h3>
          {delivery.proofDocumentId
            ? <><p>Attached.</p><button className={styles.secondary} disabled={busy} onClick={() => onViewProof(delivery.proofDocumentId!, delivery.orderNumber)} type="button">Download proof</button></>
            : <>
              <p>Add a delivery photo or PDF (optional).</p>
              <input accept=".jpg,.jpeg,.png,.pdf" aria-label={`Delivery proof for ${delivery.orderNumber}`} onChange={(event) => onChooseProof(event.target.files?.[0] ?? null)} type="file" />
              <button className={styles.secondary} disabled={busy || !proofChosen} onClick={onUploadProof} type="button">Upload proof</button>
            </>}
        </div>
      </section>}

      {next && <div className={styles.action}>
        {needsCash && !failing && <label className={styles.confirm}>
          <input checked={codConfirmed} onChange={(event) => onCodConfirm(event.target.checked)} type="checkbox" />
          <span>Exact COD cash collected: <strong>{money(delivery.totalPaise)}</strong> (no partial cash)</span>
        </label>}
        {!(canFail && failing) && <button className={styles.primary} disabled={busy || loading || (needsCash && !codConfirmed)} onClick={() => onAdvance(delivery, next)} type="button">
          <Truck size={20} /> {busy ? "Getting your location…" : ACTIONS[next]}
        </button>}
        {canFail && !failing && <button className={styles.fail} disabled={busy || loading} onClick={() => setFailing(true)} type="button">Couldn&apos;t deliver</button>}
        {canFail && failing && <fieldset className={styles.reasons}>
          <legend>Why couldn&apos;t you deliver?</legend>
          {FAILURE_REASONS.map((item) => <label key={item}><input checked={reason === item} name="failure-reason" onChange={() => setReason(item)} type="radio" /> {item}</label>)}
          <button className={styles.fail} disabled={busy || loading || !reason} onClick={() => onAdvance(delivery, "delivery_failed", reason)} type="button">Report and return parcel</button>
          <button className={styles.secondary} disabled={busy} onClick={() => { setFailing(false); setReason(""); }} type="button">Back</button>
        </fieldset>}
      </div>}
    </div>
  </div>;
}
