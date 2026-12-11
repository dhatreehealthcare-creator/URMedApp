"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { Plus, RefreshCw } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { VEHICLE_TYPES, type Rider } from "../lib/rider-types";
import styles from "./admin-riders.module.css";

const EMPTY = { name: "", email: "", phone: "", vehicleType: "bike", vehicleNumber: "", licenceNumber: "" };

async function send(method: string, body?: unknown) {
  const response = await authenticatedFetch("/api/admin/riders", { method, cache: "no-store", ...(body ? { body: JSON.stringify(body) } : {}) });
  const payload = await response.json().catch(() => ({})) as { riders?: Rider[]; error?: string };
  if (!response.ok) throw new Error(payload.error || "That did not work. Try again.");
  return payload;
}

export function AdminRiders() {
  const [riders, setRiders] = useState<Rider[] | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  // A ref, because a second tap can arrive before the button has been redrawn as disabled.
  const submitting = useRef(false);

  const load = useCallback(async () => {
    try { setRiders((await send("GET")).riders ?? []); }
    catch (reason) { setError((reason as Error).message); }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const run = async (action: () => Promise<unknown>, success: string) => {
    if (submitting.current) return false;
    submitting.current = true; setBusy(true); setError(""); setMessage("");
    try { await action(); setMessage(success); await load(); return true; }
    catch (reason) { setError((reason as Error).message); return false; }
    finally { submitting.current = false; setBusy(false); }
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    const { name, email } = form;
    if (await run(() => send("POST", form), `${name} added. Ask them to open the delivery page, choose "First time here" and create a password using ${email}.`)) setForm(EMPTY);
  };

  const field = (key: keyof typeof EMPTY, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) =>
    <label className="portal-field"><span>{label}</span><input {...props} onChange={(event) => setForm((current) => ({ ...current, [key]: event.target.value }))} value={form[key]} /></label>;

  return <section className={`portal-panel ${styles.panel}`}>
    <div className="portal-panel-heading"><div><h2>Delivery riders</h2><p>Add a rider here. They create their own password the first time they sign in.</p></div></div>
    {error && <div className="auth-message error" role="alert">{error}</div>}
    {message && <div className="auth-message success" role="status">{message}</div>}

    <form className={styles.form} onSubmit={add}>
      {field("name", "Full name *", { required: true, maxLength: 120, autoComplete: "off" })}
      {field("email", "Email *", { required: true, type: "email", maxLength: 180, autoComplete: "off" })}
      {field("phone", "Mobile number *", { required: true, inputMode: "numeric", maxLength: 10, pattern: "[0-9]{10}", title: "10 digits", autoComplete: "off" })}
      <label className="portal-field"><span>Vehicle *</span><select onChange={(event) => setForm((current) => ({ ...current, vehicleType: event.target.value }))} value={form.vehicleType}>{VEHICLE_TYPES.map((type) => <option key={type} value={type}>{type[0]!.toUpperCase() + type.slice(1)}</option>)}</select></label>
      {field("vehicleNumber", "Vehicle number", { maxLength: 20 })}
      {field("licenceNumber", "Driving licence number", { maxLength: 40 })}
      <button className="portal-primary" disabled={busy} type="submit"><Plus size={16} /> Add rider</button>
    </form>

    {!riders ? <p><RefreshCw size={16} /> Loading riders…</p> : riders.length === 0 ? <p>No riders yet.</p> : <ul className={styles.list}>
      {riders.map((rider) => <li key={rider.agentId}>
        <div>
          <strong>{rider.name}</strong>
          <span>{rider.email} · {rider.phone || "No mobile number"}</span>
          <span>{[rider.vehicleType, rider.vehicleNumber].filter(Boolean).join(" · ")}{rider.openDeliveries > 0 ? ` · ${rider.openDeliveries} delivery in progress` : ""}</span>
        </div>
        <em className={!rider.active ? styles.paused : rider.signedIn ? styles.active : styles.waiting}>{!rider.active ? "Paused" : rider.signedIn ? "Active" : "Waiting for first sign-in"}</em>
        <button className="portal-outline" disabled={busy} onClick={() => void run(() => send("PATCH", { agentId: rider.agentId, active: !rider.active }), rider.active ? `${rider.name} is paused and cannot sign in.` : `${rider.name} is active again.`)} type="button">{rider.active ? "Pause" : "Reactivate"}</button>
      </li>)}
    </ul>}
  </section>;
}
