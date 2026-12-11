"use client";

import Link from "next/link";
import { useState } from "react";
import { Bike, ChevronRight, LogOut } from "lucide-react";
import { signOutCurrentSession } from "./auth-panel";
import styles from "./delivery-screens.module.css";

type Props = {
  rider: { name: string; email: string; vehicleType: string; vehicleNumber: string } | null;
  online: boolean;
  busy: boolean;
  error: string;
  onToggleOnline: () => void;
};

export function DeliveryAccount({ rider, online, busy, error, onToggleOnline }: Props) {
  const [leaving, setLeaving] = useState(false);
  const initials = rider?.name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("") || "R";
  const signOut = async () => {
    setLeaving(true);
    await signOutCurrentSession().catch(() => {});
    // A full page load, so nothing about this rider's deliveries stays on screen.
    window.location.reload();
  };

  return <>
    <header className={styles.header}><h1>Account</h1></header>
    <div className={styles.body}>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {rider ? <>
        <div className={`${styles.card} ${styles.person}`}>
          <span aria-hidden="true" className={styles.avatar}>{initials}</span>
          <span className={styles.strong}>{rider.name}</span>
          <span className={styles.muted}>{rider.email}</span>
        </div>
        <div className={`${styles.card} ${styles.row}`}>
          <div><div className={styles.strong}>{online ? "You're online" : "You're offline"}</div><div className={styles.muted}>{online ? "You can receive deliveries" : "Go online to receive deliveries"}</div></div>
          <button aria-checked={online} aria-label="Available for deliveries" className={styles.toggle} disabled={busy} onClick={onToggleOnline} role="switch" type="button"><span /></button>
        </div>
        <div className={styles.card}>
          <div className={styles.row}><span className={styles.row}><Bike size={20} /> {rider.vehicleType ? rider.vehicleType[0]!.toUpperCase() + rider.vehicleType.slice(1) : "Vehicle"}</span><span className={styles.strong}>{rider.vehicleNumber || "No number"}</span></div>
          <div className={styles.muted}>To change it, ask your administrator.</div>
        </div>
      </> : <p className={styles.empty}>Your details could not be loaded.</p>}
      <nav aria-label="Policies" className={`${styles.card} ${styles.links}`}>
        <Link href="/privacy">Privacy policy <ChevronRight size={18} /></Link>
        <Link href="/terms">Terms of use <ChevronRight size={18} /></Link>
      </nav>
      <button className={styles.danger} disabled={leaving} onClick={() => void signOut()} type="button"><LogOut size={18} /> {leaving ? "Signing out…" : "Sign out"}</button>
    </div>
  </>;
}
