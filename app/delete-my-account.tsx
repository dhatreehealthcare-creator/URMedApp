"use client";

import Link from "next/link";
import { FormEvent, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { signOutCurrentSession } from "./auth-panel";
import { authenticatedFetch } from "./marketplace-client";
import styles from "./delete-my-account.module.css";

export function DeleteMyAccount() {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // A ref, because a second tap can arrive before the button has been redrawn as disabled.
  const submitting = useRef(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting.current || typed !== "DELETE") return;
    submitting.current = true; setBusy(true); setError("");
    try {
      const response = await authenticatedFetch("/api/customer/account", { method: "DELETE", body: JSON.stringify({ confirm: "DELETE" }) });
      const payload = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Your account could not be deleted. Try again.");
      await signOutCurrentSession().catch(() => {});
      // A full page load, so nothing about the deleted account stays on screen.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/delete-account");
    } catch (reason) {
      setError((reason as Error).message);
      submitting.current = false; setBusy(false);
    }
  };

  return <section className={`portal-panel ${styles.panel}`}>
    <h2>Delete my account</h2>
    <p>This removes your name, email, mobile number, saved addresses and reminders. Past orders, bills and prescriptions are kept because the law requires it. <Link href="/delete-account">Read more</Link></p>
    {!open ? <button className={styles.start} onClick={() => setOpen(true)} type="button"><Trash2 size={16} /> Delete my account</button> : <form onSubmit={submit}>
      <p><strong>This cannot be undone.</strong></p>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <label htmlFor="delete-confirm">Type DELETE to confirm</label>
      <input autoCapitalize="characters" autoComplete="off" id="delete-confirm" onChange={(event) => setTyped(event.target.value)} value={typed} />
      <div>
        <button className={styles.confirm} disabled={busy || typed !== "DELETE"} type="submit">{busy ? "Deleting…" : "Delete permanently"}</button>
        <button className="portal-outline" disabled={busy} onClick={() => { setOpen(false); setTyped(""); setError(""); }} type="button">Keep my account</button>
      </div>
    </form>}
  </section>;
}
