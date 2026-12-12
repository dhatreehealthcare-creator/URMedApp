"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import screen from "./admin-screens.module.css";

type Category = "transactional" | "safety" | "reminder" | "marketing";
type Preference = {
  category: Category;
  inAppEnabled: boolean;
  emailEnabled: boolean;
  smsEnabled: false;
  timeZone: string;
  version: number;
  requiredConsentGranted: boolean;
  rules: { inAppRequired: boolean; emailConsentPurpose: string | null; smsAvailable: false };
};
type Settings = { policyVersion: string; emailVerified: boolean; smsAvailable: false; preferences: Preference[] };

const commonTimeZones = ["Asia/Kolkata", "Asia/Dubai", "Europe/London", "America/New_York", "America/Los_Angeles", "UTC"];

export function NotificationPreferences() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [drafts, setDrafts] = useState<Record<string, { inAppEnabled: boolean; emailEnabled: boolean; timeZone: string }>>({});
  const [busy, setBusy] = useState<Category | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      const response = await authenticatedFetch("/api/notification-preferences", { cache: "no-store" });
      const payload = await response.json() as Settings & { error?: string };
      if (!response.ok) throw new Error(payload.error || "Notification preferences are unavailable");
      setSettings(payload);
      setDrafts(Object.fromEntries(payload.preferences.map((preference) => [preference.category, {
        inAppEnabled: preference.inAppEnabled,
        emailEnabled: preference.emailEnabled,
        timeZone: preference.timeZone,
      }])));
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Notification preferences are unavailable");
    }
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);
  const save = async (preference: Preference) => {
    const draft = drafts[preference.category];
    if (!draft) return;
    setBusy(preference.category);
    setError("");
    try {
      const response = await authenticatedFetch("/api/notification-preferences", { method: "POST", body: JSON.stringify({
        category: preference.category, inAppEnabled: draft.inAppEnabled,
        emailEnabled: draft.emailEnabled, smsEnabled: false,
        timeZone: draft.timeZone, version: preference.version,
      }) });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Preference could not be saved");
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Preference could not be saved");
    } finally {
      setBusy(null);
    }
  };
  const names: Record<string, [string, string]> = {
    transactional: ["Order updates", "Where your order is, and delivery."],
    safety: ["Safety alerts", "Important medicine safety notices."],
    reminder: ["Pill and refill reminders", "When a medicine is due again."],
    marketing: ["Offers", "Discounts and news."],
  };
  return <section className={screen.screen}>
    <div className={screen.top}><div><h2>What we can message you about</h2><p>Choose how you hear from us. SMS is unavailable until Medby sets up a provider and a separate consent step.</p></div><button className={screen.secondary} onClick={() => void load()} type="button"><RefreshCw size={15} /> Refresh</button></div>
    {!settings?.emailVerified && <div className={`${screen.notice} ${screen.noticeInfo}`}>Verify your account email before turning on email.</div>}
    {error && <div className={`${screen.notice} ${screen.noticeErr}`} role="alert">{error}</div>}
    <ul className={screen.list}>{settings?.preferences.map((preference) => {
      const draft = drafts[preference.category] ?? { inAppEnabled: preference.inAppEnabled, emailEnabled: false, timeZone: preference.timeZone };
      const optionalChannelAllowed = preference.requiredConsentGranted;
      const emailAllowed = settings.emailVerified && optionalChannelAllowed;
      const [title, hint] = names[preference.category] ?? [preference.category, ""];
      return <li className={screen.card} key={preference.category}>
        <div><strong>{title}</strong><span className={screen.sub}>{hint}{preference.rules.inAppRequired ? " Always on." : ""}{preference.rules.emailConsentPurpose && !optionalChannelAllowed ? " Needs your consent first." : ""}</span></div>
        <div className={screen.row}>
          <label className={screen.row}><input checked={draft.inAppEnabled} disabled={preference.rules.inAppRequired || !optionalChannelAllowed} onChange={(event) => setDrafts((current) => ({ ...current, [preference.category]: { ...draft, inAppEnabled: event.target.checked } }))} type="checkbox" /><span>In the app</span></label>
          <label className={screen.row}><input checked={draft.emailEnabled} disabled={!emailAllowed} onChange={(event) => setDrafts((current) => ({ ...current, [preference.category]: { ...draft, emailEnabled: event.target.checked } }))} type="checkbox" /><span>Email</span></label>
          <label className={screen.row}><input checked={false} disabled type="checkbox" /><span>SMS (not available)</span></label>
        </div>
        <div className={screen.row}>
          <select aria-label={`${title} time zone`} onChange={(event) => setDrafts((current) => ({ ...current, [preference.category]: { ...draft, timeZone: event.target.value } }))} value={draft.timeZone}>{!commonTimeZones.includes(draft.timeZone) && <option value={draft.timeZone}>{draft.timeZone}</option>}{commonTimeZones.map((zone) => <option key={zone} value={zone}>{zone}</option>)}</select>
          <button className={screen.primary} disabled={busy === preference.category} onClick={() => void save(preference)} type="button">{busy === preference.category ? "Saving…" : "Save"}</button>
        </div>
      </li>;
    })}</ul>
    <p className={screen.sub}>Policy version {settings?.policyVersion?.split("-").at(-1) ?? "2026.1"}</p>
  </section>;
}
