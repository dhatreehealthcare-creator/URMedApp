"use client";

import { useCallback, useEffect, useState } from "react";
import { BellOff, BellRing } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";

type Preference = { category: string; inAppEnabled: boolean; emailEnabled: boolean; timeZone: string; version: number };

/**
 * A reminder is delivered only when the customer has agreed to health reminders
 * and has reminder notifications switched on. Say so, and offer both in one step.
 */
export function ReminderDeliveryNotice({ consented, onEnabled }: { consented: boolean; onEnabled: () => void }) {
  const [preference, setPreference] = useState<Preference | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const response = await authenticatedFetch("/api/notification-preferences", { cache: "no-store" });
    if (!response.ok) return;
    const body = await response.json() as { preferences?: Preference[] };
    setPreference(body.preferences?.find((item) => item.category === "reminder") ?? null);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load, consented]);

  if (!preference) return null;
  if (consented && (preference.inAppEnabled || preference.emailEnabled)) {
    return <p className="rd-on" role="status"><BellRing size={16} /> Reminder notifications are on.</p>;
  }

  const enable = async () => {
    setBusy(true); setError("");
    try {
      if (!consented) {
        const consent = await authenticatedFetch("/api/customer/safety", { method: "POST", body: JSON.stringify({ action: "consent", purpose: "health_reminders", granted: true }) });
        if (!consent.ok) throw new Error();
      }
      const saved = await authenticatedFetch("/api/notification-preferences", { method: "POST", body: JSON.stringify({ category: "reminder", inAppEnabled: true, emailEnabled: preference.emailEnabled, smsEnabled: false, timeZone: preference.timeZone, version: preference.version }) });
      if (!saved.ok) throw new Error();
      await load();
      onEnabled();
    } catch {
      setError("Notifications could not be turned on. Please try again.");
      await load();
    } finally { setBusy(false); }
  };

  return <div className="rd-off" role="alert">
    <BellOff size={20} />
    <span><strong>You will not be notified yet</strong><small>Your reminders are saved. To receive them, allow health reminders and turn on reminder notifications.</small>{error && <small className="rd-error">{error}</small>}</span>
    <button className="portal-primary" disabled={busy} onClick={() => void enable()} type="button">{busy ? "Turning on…" : "Turn on notifications"}</button>
  </div>;
}
