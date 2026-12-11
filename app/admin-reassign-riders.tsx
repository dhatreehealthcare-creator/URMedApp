"use client";

import { useRef, useState } from "react";
import { authenticatedFetch } from "./marketplace-client";
import styles from "./admin-riders.module.css";

type Delivery = { orderId: number; orderNumber: string; businessName: string; deliveryMethod: string; deliveryStatus: string; agentName?: string | null };
type Agent = { id: number; name: string; vehicleNumber: string; availabilityStatus: string };

/** Orders a rider has been given but not yet picked up: they can be moved or taken back. */
export function AdminReassignRiders({ deliveries, agents, onChanged }: { deliveries: Delivery[]; agents: Agent[]; onChanged: () => Promise<void> | void }) {
  const [chosen, setChosen] = useState<Record<number, string>>({});
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  // A ref, because a second tap can arrive before the button has been redrawn as disabled.
  const submitting = useRef(false);
  const waiting = deliveries.filter((row) => row.deliveryMethod === "urmed" && row.deliveryStatus === "assigned");
  const available = agents.filter((agent) => ["available", "online"].includes(agent.availabilityStatus));

  const send = async (body: Record<string, unknown>, success: string) => {
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setError(""); setMessage("");
    try {
      const response = await authenticatedFetch("/api/admin/operations", { method: "POST", body: JSON.stringify(body) });
      const payload = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "That did not work. Try again.");
      setMessage(success);
    } catch (reason) { setError((reason as Error).message); }
    // Also after a refusal: the rider may have picked it up meanwhile.
    finally { await onChanged(); submitting.current = false; setBusy(false); }
  };

  return <section className={`portal-panel ${styles.panel}`}>
    <div className="portal-panel-heading"><div><h2>Change a rider</h2><p>For orders not yet picked up. Move one to another rider, or take it back to assign later.</p></div></div>
    {error && <div className="auth-message error" role="alert">{error}</div>}
    {message && <div className="auth-message success" role="status">{message}</div>}
    {waiting.length === 0 ? <p>No order is waiting to be picked up.</p> : <ul className={styles.list}>
      {waiting.map((row) => {
        const others = available.filter((agent) => agent.name !== row.agentName);
        const pick = chosen[row.orderId] ?? "";
        return <li key={row.orderId}>
          <div><strong>{row.orderNumber}</strong><span>{row.businessName}</span><span>Now with {row.agentName ?? "no rider"}</span></div>
          <select aria-label={`New rider for ${row.orderNumber}`} className={styles.pick} disabled={busy || !others.length} onChange={(event) => setChosen((current) => ({ ...current, [row.orderId]: event.target.value }))} value={pick}>
            <option value="">{others.length ? "Choose a new rider" : "No other rider is online"}</option>
            {others.map((agent) => <option key={agent.id} value={agent.id}>{[agent.name, agent.vehicleNumber].filter(Boolean).join(" · ")}</option>)}
          </select>
          <button className="portal-primary" disabled={busy || !pick} onClick={() => void send({ action: "assign_delivery", reassign: true, orderId: row.orderId, agentId: Number(pick) }, `${row.orderNumber} moved to the new rider.`)} type="button">Move</button>
          <button className="portal-outline" disabled={busy} onClick={() => void send({ action: "unassign_delivery", orderId: row.orderId }, `${row.orderNumber} is ready to be assigned again.`)} type="button">Remove rider</button>
        </li>;
      })}
    </ul>}
  </section>;
}
