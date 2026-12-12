"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import {
  AlertTriangle, CheckCircle2, CreditCard, Eye, EyeOff, FileText, Info, KeyRound, Landmark, Lock, Mail, MapPin,
  Phone, PhoneCall, Save, Store, Truck, Upload, UserRound, X,
} from "lucide-react";
import { authenticatedFetch, getAuthClient } from "./marketplace-client";
import { GeoLocationPicker } from "./geo-location-picker";
import { VendorPublicLocation } from "./vendor-public-location";
import { VendorSetup } from "./vendor-setup";
import { isProviderIdentityConflict, verifiedContactConflictMessage } from "../lib/auth-identity-messages";
import { isVerifiedPhoneChangeReady, licenceDisplayState, selectCurrentLicence } from "../lib/vendor-profile";
import { usePhoneRequiredForVendors } from "./use-phone-policy";
import { bankErrors, passwordErrors, profileErrors, type BankForm, type FieldErrors, type ProfileForm } from "../lib/vendor-account-form";

export type AccountTab = "profile" | "bank" | "password";

type Licence = { id: number; licenceNumber: string; formType: string; validUntil: string; documentId: number | null; documentName: string | null; documentSizeBytes: number | null; verificationStatus: string };
type Setup = {
  vendor: { businessName: string; ownerName: string; phone: string; landline: string; email: string; gstNumber: string; address: string; latitude: string; longitude: string; homeDelivery: number | boolean; deliveryRadiusKm: number; phoneVerified: number | boolean };
  bank: { bankName: string; accountName: string; accountLast4: string; ifscCode: string; verificationStatus: string } | null;
  bankVerification: { status: string; message: string };
  licences: Licence[];
};
type Note = { ok: boolean; text: string } | null;

const toForm = (setup: Setup): ProfileForm => ({
  businessName: setup.vendor.businessName ?? "", ownerName: setup.vendor.ownerName ?? "", phone: setup.vendor.phone ?? "", landline: setup.vendor.landline ?? "",
  gstNumber: setup.vendor.gstNumber ?? "", address: setup.vendor.address ?? "", latitude: setup.vendor.latitude ?? "", longitude: setup.vendor.longitude ?? "",
  homeDelivery: Boolean(setup.vendor.homeDelivery), deliveryRadiusKm: String(setup.vendor.deliveryRadiusKm || 5),
});
const emptyPassword = { current: "", next: "", confirm: "", code: "" };
const fileSize = (bytes: number | null) => (!bytes ? "" : bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const LICENCE_STATE: Record<string, [string, string]> = {
  current: ["Verified", "ok"], expiring_soon: ["Expiring soon", "warn"], pending_review: ["Pending review", "info"], rejected: ["Rejected", "bad"], expired: ["Expired", "bad"],
};
const BANK_STATE: Record<string, [string, string]> = { verified: ["Verified", "ok"], rejected: ["Needs correction", "bad"], pending: ["Pending review", "info"], not_submitted: ["Not added", "neutral"] };

async function payloadOf<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(body.error || (response.status === 403 ? "You do not have permission to do this." : "The request could not be completed."));
  return body;
}
const reasonText = (reason: unknown, fallback: string) => (reason instanceof Error && reason.message ? reason.message : fallback);
const post = (body: Record<string, unknown>) => authenticatedFetch("/api/vendor/setup", { method: "POST", body: JSON.stringify(body) }).then((r) => payloadOf<Setup>(r));

const Message = ({ note }: { note: Note }) => (note ? <div className={note.ok ? "vd-state od-flash" : "vd-state error"} role={note.ok ? "status" : "alert"}>{note.ok ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />} {note.text}</div> : null);

function Field({ icon, label, required, hint, error, children }: { icon: React.ReactNode; label: string; required?: boolean; hint?: string; error?: string; children: React.ReactNode }) {
  return <div className="ac-field"><span aria-hidden="true" className="ac-icon">{icon}</span><div className="ac-control">
    <span className="ac-label">{label}{required && <em> *</em>}{hint && <small> {hint}</small>}</span>{children}
    {error && <small className="ac-error" role="alert">{error}</small>}
  </div></div>;
}

function PasswordInput({ label, value, onChange, autoComplete }: { label: string; value: string; onChange: (value: string) => void; autoComplete: string }) {
  const [shown, setShown] = useState(false);
  return <div className="ac-secret"><input aria-label={label} autoComplete={autoComplete} onChange={(e) => onChange(e.target.value)} type={shown ? "text" : "password"} value={value} />
    <button aria-label={`${shown ? "Hide" : "Show"} ${label.toLowerCase()}`} aria-pressed={shown} onClick={() => setShown((v) => !v)} type="button">{shown ? <EyeOff size={18} /> : <Eye size={18} />}</button></div>;
}

function ProfileTab({ setup, onSaved, onReload }: { setup: Setup; onSaved: (next: Setup) => void; onReload: () => void }) {
  const phoneRequired = usePhoneRequiredForVendors();
  const saved = toForm(setup);
  const [form, setForm] = useState<ProfileForm>(saved);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [note, setNote] = useState<Note>(null);
  const [busy, setBusy] = useState("");
  const [otp, setOtp] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [verifiedByProvider, setVerifiedByProvider] = useState("");
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [records, setRecords] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);

  const set = <K extends keyof ProfileForm>(key: K, value: ProfileForm[K]) => { setForm((current) => ({ ...current, [key]: value })); setErrors((current) => ({ ...current, [key]: undefined })); setNote(null); };
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const phoneVerified = isVerifiedPhoneChangeReady({ originalPhone: saved.phone, originalPhoneVerified: Boolean(setup.vendor.phoneVerified), draftPhone: form.phone, providerVerifiedPhone: verifiedByProvider });
  const licence = selectCurrentLicence(setup.licences);
  const licenceState = licence ? LICENCE_STATE[licenceDisplayState(licence)] : null;

  const sendOtp = async () => {
    setBusy("otp"); setNote(null);
    try {
      if (!/^\d{10}$/.test(form.phone)) throw new Error("Enter a 10-digit mobile number first.");
      const client = await getAuthClient();
      if (!client) throw new Error("The OTP service is not connected.");
      const { error } = await client.auth.updateUser({ phone: `+91${form.phone}` });
      if (error && isProviderIdentityConflict(error)) throw new Error(verifiedContactConflictMessage("phone"));
      if (error) throw error;
      setOtpSent(true); setOtp(""); setNote({ ok: true, text: "OTP sent to the new number. Nothing changes until you verify it." });
    } catch (reason) { setNote({ ok: false, text: reasonText(reason, "The OTP could not be sent.") }); }
    finally { setBusy(""); }
  };

  const verifyOtp = async () => {
    setBusy("otp"); setNote(null);
    try {
      if (!/^\d{6}$/.test(otp)) throw new Error("Enter the 6-digit OTP.");
      const client = await getAuthClient();
      if (!client) throw new Error("The OTP service is not connected.");
      const { error } = await client.auth.verifyOtp({ phone: `+91${form.phone}`, token: otp, type: "phone_change" });
      if (error) throw error;
      const { data, error: userError } = await client.auth.getUser();
      if (userError) throw userError;
      const confirmed = String(data.user?.phone ?? "").replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "");
      if (confirmed !== form.phone || !data.user?.phone_confirmed_at) throw new Error("This number has not been confirmed yet.");
      setVerifiedByProvider(form.phone); setOtpSent(false); setOtp(""); setErrors((current) => ({ ...current, phone: undefined }));
      setNote({ ok: true, text: "Number verified. Press Save Changes to apply it." });
    } catch (reason) { setNote({ ok: false, text: reasonText(reason, "The OTP could not be verified. It may be wrong or expired.") }); }
    finally { setBusy(""); }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const found = profileErrors(form, phoneVerified, phoneRequired);
    setErrors(found);
    if (Object.keys(found).length) { setNote({ ok: false, text: "Check the highlighted fields." }); return; }
    setBusy("save"); setNote(null);
    try {
      const next = await post({ action: "profile", ...form, deliveryRadiusKm: Number(form.deliveryRadiusKm) || 5 });
      setForm(toForm(next)); onSaved(next);
      setNote({ ok: true, text: "Your profile has been saved." });
    } catch (reason) { setNote({ ok: false, text: reasonText(reason, "The profile could not be saved. Check your connection and try again.") }); }
    finally { setBusy(""); }
  };

  const view = async (id: number) => {
    setNote(null);
    try {
      const response = await authenticatedFetch(`/api/documents/${id}`, { cache: "no-store" });
      if (!response.ok) throw new Error("The licence file could not be opened.");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url; link.target = "_blank"; link.rel = "noopener";
      document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (reason) { setNote({ ok: false, text: reasonText(reason, "The licence file could not be opened.") }); }
  };

  const text = (key: "businessName" | "ownerName" | "landline" | "gstNumber" | "latitude" | "longitude", label: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}, transform = (value: string) => value) =>
    <input aria-invalid={Boolean(errors[key])} aria-label={label} onChange={(e) => set(key, transform(e.target.value))} value={form[key]} {...extra} />;
  const digits = (value: string) => value.replace(/\D/g, "").slice(0, 10);

  return <div className="ac-form">
    <Message note={note} />
    {/* Only the profile fields are in this form: the sections below have forms of their own. */}
    <form className="ac-form" noValidate onSubmit={(event) => void save(event)}>
    <div className="ac-card ac-grid">
      <Field error={errors.businessName} icon={<Store size={22} />} label="Shop / Business Name" required>{text("businessName", "Shop or business name", { maxLength: 180 })}</Field>
      <Field error={errors.ownerName} icon={<UserRound size={22} />} label="Owner Name" required>{text("ownerName", "Owner name", { maxLength: 120 })}</Field>

      <Field error={errors.phone} icon={<Phone size={22} />} label={phoneRequired ? "Phone" : "Phone (optional while we test)"} required={phoneRequired}>
        <div className="ac-phone"><span className="ac-prefix">+91</span>
          <input aria-invalid={Boolean(errors.phone)} aria-label="Phone" inputMode="numeric" onChange={(e) => { set("phone", digits(e.target.value)); setOtpSent(false); }} value={form.phone} />
          {phoneVerified ? <span className="ac-verified"><CheckCircle2 size={16} /> Verified</span>
            : <button className="od-btn" disabled={busy !== "" || form.phone.length !== 10} onClick={() => void sendOtp()} type="button">{busy === "otp" && !otpSent ? "Sending…" : otpSent ? "Resend OTP" : "Verify OTP"}</button>}
        </div>
        {otpSent && !phoneVerified && <div className="ac-phone"><input aria-label="OTP" autoComplete="one-time-code" inputMode="numeric" maxLength={6} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))} placeholder="6-digit OTP" value={otp} />
          <button className="od-btn primary" disabled={busy !== ""} onClick={() => void verifyOtp()} type="button">{busy === "otp" ? "Checking…" : "Confirm OTP"}</button></div>}
      </Field>
      <Field error={errors.landline} icon={<PhoneCall size={22} />} label="Landline">{text("landline", "Landline", { inputMode: "numeric", placeholder: "10 digits (optional)" }, digits)}</Field>

      <Field icon={<Mail size={22} />} label="Email" hint="(Read Only)"><input aria-label="Email" readOnly value={setup.vendor.email ?? ""} /></Field>
      <Field error={errors.gstNumber} icon={<CreditCard size={22} />} label="GST No">{text("gstNumber", "GST number", { maxLength: 15, placeholder: "Optional" }, (v) => v.toUpperCase().replace(/\s/g, ""))}</Field>

      <Field icon={<FileText size={22} />} label="License Upload" required>
        {licence ? <div className="ac-file"><FileText className="ac-file-icon" size={30} />
          <span><strong>{licence.documentName || `Licence ${licence.licenceNumber}`}</strong>
            <small>{[(licence.documentName ?? "").split(".").pop()?.toUpperCase(), fileSize(licence.documentSizeBytes), `No. ${licence.licenceNumber}`, `valid until ${licence.validUntil}`].filter(Boolean).join(" · ")}</small>
            {licenceState && <span className={`vo-pill small ${licenceState[1]}`}>{licenceState[0]}</span>}</span>
          {licence.documentId ? <button aria-label="View licence" className="ac-icon-btn" onClick={() => void view(licence.documentId!)} type="button"><Eye size={19} /></button> : null}
        </div> : <p className="ac-help warn">No licence has been uploaded yet.</p>}
        <button className="od-btn ac-replace" onClick={() => setRecords(true)} type="button"><Upload size={16} /> {licence ? "Replace licence" : "Upload licence"}</button>
        <small className="ac-help">JPG, PNG, PDF, DOC or DOCX, up to 8 MB. A new file is used only after an administrator approves it.</small>
      </Field>
      <Field error={errors.address} icon={<MapPin size={22} />} label="Address" hint="(Internal Use)" required>
        <textarea aria-invalid={Boolean(errors.address)} aria-label="Address" maxLength={500} onChange={(e) => set("address", e.target.value)} rows={3} value={form.address} />
        <small className="ac-help"><Info size={14} /> For internal use (operations, delivery and verification). Not visible to customers.</small>
      </Field>

      <Field error={errors.deliveryRadiusKm} icon={<Truck size={22} />} label="Home Delivery">
        <div aria-label="Home delivery" className="ac-yesno" role="radiogroup">
          {([[true, "Yes"], [false, "No"]] as const).map(([value, label]) => <button aria-checked={form.homeDelivery === value} key={label} onClick={() => set("homeDelivery", value)} role="radio" type="button"><i /> {label}</button>)}
        </div>
        {form.homeDelivery && <label className="ac-radius">Delivery radius (km)<input aria-label="Delivery radius in kilometres" inputMode="numeric" onChange={(e) => set("deliveryRadiusKm", e.target.value.replace(/\D/g, "").slice(0, 2))} value={form.deliveryRadiusKm} /></label>}
      </Field>
      <Field error={errors.latitude || errors.longitude} icon={<MapPin size={22} />} label="Location" required>
        <div className="ac-coords">
          <label>Latitude{text("latitude", "Latitude", { inputMode: "decimal", maxLength: 24 })}</label>
          <label>Longitude{text("longitude", "Longitude", { inputMode: "decimal", maxLength: 24 })}</label>
        </div>
        <button className="ac-link" onClick={() => setMapOpen((v) => !v)} type="button">{mapOpen ? "Hide map" : "Pick on map"}</button>
      </Field>
      {mapOpen && <div className="ac-map"><GeoLocationPicker label="Pharmacy location (private)" latitude={form.latitude} longitude={form.longitude} onChange={(location) => { set("latitude", location.latitude); set("longitude", location.longitude); }} /></div>}
    </div>

    <div className="ac-actions">
      <button className="od-btn" disabled={!dirty || busy !== ""} onClick={() => setConfirmCancel(true)} type="button">Cancel</button>
      <button className="od-btn primary" disabled={!dirty || busy !== ""} type="submit"><Save size={18} /> {busy === "save" ? "Saving…" : "Save Changes"}</button>
    </div>
    </form>

    <details className="ac-card ac-more"><summary>Public storefront location (what customers see)</summary>
      <p className="ac-help">This is separate from your private address above. Saving your profile never changes it.</p>
      <VendorPublicLocation />
    </details>
    <button className="ac-link" onClick={() => setRecords(true)} type="button">Licence history and pharmacist records</button>

    {confirmCancel && <div className="vp-modal-backdrop"><div aria-label="Discard changes?" aria-modal="true" className="vp-modal" role="dialog">
      <h2>Discard your changes?</h2><div className="vp-modal-body"><p>The form will go back to what was last saved. Uploaded documents are kept.</p></div>
      <div className="vp-modal-foot"><button className="od-btn" onClick={() => setConfirmCancel(false)} type="button">Keep editing</button>
        <button className="od-btn primary" onClick={() => { setForm(saved); setErrors({}); setNote(null); setOtpSent(false); setConfirmCancel(false); }} type="button">Discard</button></div>
    </div></div>}
    {records && <div className="iv-backdrop"><aside aria-label="Licence and pharmacist records" aria-modal="true" className="iv-drawer ac-drawer" role="dialog">
      <div className="iv-drawer-head"><span><FileText size={22} /></span><h2>Licence &amp; pharmacist</h2><button aria-label="Close" onClick={() => { setRecords(false); onReload(); }} type="button"><X size={22} /></button></div>
      <div className="iv-drawer-body"><VendorSetup section="compliance" /></div>
    </aside></div>}
  </div>;
}

function BankTab({ setup, onSaved }: { setup: Setup; onSaved: (next: Setup) => void }) {
  const initial = (source: Setup): BankForm => ({ bankName: source.bank?.bankName ?? "", accountName: source.bank?.accountName ?? "", accountNumber: "", ifscCode: source.bank?.ifscCode ?? "" });
  const [form, setForm] = useState(() => initial(setup));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [note, setNote] = useState<Note>(null);
  const [busy, setBusy] = useState(false);
  const set = (key: keyof BankForm, value: string) => { setForm((current) => ({ ...current, [key]: value })); setErrors((current) => ({ ...current, [key]: undefined })); setNote(null); };
  const dirty = JSON.stringify(form) !== JSON.stringify(initial(setup));
  const state = BANK_STATE[setup.bankVerification.status] ?? BANK_STATE.pending;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const found = bankErrors(form);
    setErrors(found);
    if (Object.keys(found).length) { setNote({ ok: false, text: "Check the highlighted fields." }); return; }
    setBusy(true); setNote(null);
    try {
      const next = await post({ action: "bank", ...form, accountNumber: form.accountNumber.replace(/\s/g, "") });
      setForm(initial(next)); onSaved(next);
      setNote({ ok: true, text: "Bank details saved. An administrator will verify them before any payout." });
    } catch (reason) { setNote({ ok: false, text: reasonText(reason, "Bank details could not be saved. Check your connection and try again.") }); }
    finally { setBusy(false); }
  };

  return <form className="ac-form" noValidate onSubmit={(event) => void save(event)}>
    <Message note={note} />
    <div className="ac-card ac-bank-status">
      <Landmark size={26} />
      <div>{setup.bank ? <><strong>{setup.bank.bankName} · account ending {setup.bank.accountLast4}</strong><small>{setup.bank.accountName} · {setup.bank.ifscCode}</small></> : <strong>No bank account added yet</strong>}<small>{setup.bankVerification.message}</small></div>
      <span className={`vo-pill small ${state[1]}`}>{state[0]}</span>
    </div>
    <div className="ac-card ac-grid">
      <Field error={errors.bankName} icon={<Landmark size={22} />} label="Bank Name" required><input aria-label="Bank name" maxLength={120} onChange={(e) => set("bankName", e.target.value)} value={form.bankName} /></Field>
      <Field error={errors.accountName} icon={<UserRound size={22} />} label="Account Name" required><input aria-label="Account name" maxLength={160} onChange={(e) => set("accountName", e.target.value)} value={form.accountName} /></Field>
      <Field error={errors.accountNumber} icon={<CreditCard size={22} />} label="Account No" required>
        <PasswordInput autoComplete="off" label="Account number" onChange={(v) => set("accountNumber", v.replace(/[^\d\s]/g, "").slice(0, 22))} value={form.accountNumber} />
        <small className="ac-help">{setup.bank ? `Saved: •••• ${setup.bank.accountLast4}. Type the full number to change any bank detail.` : "Stored encrypted. Only the last four digits are shown afterwards."}</small>
      </Field>
      <Field error={errors.ifscCode} icon={<FileText size={22} />} label="IFSC Code" required><input aria-label="IFSC code" maxLength={11} onChange={(e) => set("ifscCode", e.target.value.toUpperCase().replace(/\s/g, ""))} value={form.ifscCode} /></Field>
    </div>
    <div className="ac-actions">
      <button className="od-btn" disabled={!dirty || busy} onClick={() => { setForm(initial(setup)); setErrors({}); setNote(null); }} type="button">Cancel</button>
      <button className="od-btn primary" disabled={!dirty || busy} type="submit"><Save size={18} /> {busy ? "Saving…" : "Save Bank Details"}</button>
    </div>
  </form>;
}

function PasswordTab() {
  const [form, setForm] = useState(emptyPassword);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [note, setNote] = useState<Note>(null);
  const [busy, setBusy] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const set = (key: keyof typeof emptyPassword, value: string) => { setForm((current) => ({ ...current, [key]: value })); setErrors((current) => ({ ...current, [key]: undefined })); setNote(null); };

  const sendCode = async () => {
    setBusy("code"); setNote(null);
    try {
      const client = await getAuthClient();
      if (!client) throw new Error("The sign-in service is not connected.");
      const { error } = await client.auth.reauthenticate();
      if (error) throw error;
      setCodeSent(true); setNote({ ok: true, text: "A 6-digit code has been sent to you." });
    } catch (reason) { setNote({ ok: false, text: reasonText(reason, "The code could not be sent.") }); }
    finally { setBusy(""); }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const found = passwordErrors(form);
    setErrors(found);
    if (Object.keys(found).length) { setNote({ ok: false, text: "Check the highlighted fields." }); return; }
    setBusy("save"); setNote(null);
    try {
      const client = await getAuthClient();
      if (!client) throw new Error("The sign-in service is not connected.");
      const { data, error: userError } = await client.auth.getUser();
      if (userError || !data.user?.email) throw new Error("Sign in again before changing your password.");
      // The sign-in provider checks the current password; nothing is stored by Medby.
      const { error: currentError } = await client.auth.signInWithPassword({ email: data.user.email, password: form.current });
      if (currentError) { setErrors({ current: "The current password is not correct." }); throw new Error("The current password is not correct."); }
      const { error } = await client.auth.updateUser({ password: form.next, nonce: form.code });
      if (error) throw error;
      setForm(emptyPassword); setCodeSent(false); setNote({ ok: true, text: "Your password has been changed. You stay signed in." });
    } catch (reason) { setNote({ ok: false, text: reasonText(reason, "The password could not be changed.") }); }
    finally { setBusy(""); }
  };

  return <form className="ac-form" noValidate onSubmit={(event) => void save(event)}>
    <Message note={note} />
    <div className="ac-card ac-grid one">
      <Field error={errors.current} icon={<Lock size={22} />} label="Current Password" required><PasswordInput autoComplete="current-password" label="Current password" onChange={(v) => set("current", v)} value={form.current} /></Field>
      <Field error={errors.next} icon={<KeyRound size={22} />} label="New Password" required><PasswordInput autoComplete="new-password" label="New password" onChange={(v) => set("next", v)} value={form.next} />
        <small className="ac-help">At least 12 characters, with uppercase, lowercase, a number and a symbol.</small></Field>
      <Field error={errors.confirm} icon={<KeyRound size={22} />} label="Confirm New Password" required><PasswordInput autoComplete="new-password" label="Confirm new password" onChange={(v) => set("confirm", v)} value={form.confirm} /></Field>
      <Field error={errors.code} icon={<Mail size={22} />} label="Security Code" required>
        <div className="ac-phone"><input aria-label="Security code" autoComplete="one-time-code" inputMode="numeric" maxLength={6} onChange={(e) => set("code", e.target.value.replace(/\D/g, ""))} placeholder="6-digit code" value={form.code} />
          <button className="od-btn" disabled={busy !== ""} onClick={() => void sendCode()} type="button">{busy === "code" ? "Sending…" : codeSent ? "Resend code" : "Send code"}</button></div>
      </Field>
    </div>
    <div className="ac-actions">
      <button className="od-btn" disabled={busy !== ""} onClick={() => { setForm(emptyPassword); setErrors({}); setNote(null); }} type="button">Cancel</button>
      <button className="od-btn primary" disabled={busy !== ""} type="submit"><Save size={18} /> {busy === "save" ? "Saving…" : "Save Password"}</button>
    </div>
  </form>;
}

export function VendorAccountScreen({ initialTab = "profile" }: { initialTab?: AccountTab }) {
  const [tab, setTab] = useState<AccountTab>(initialTab);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    authenticatedFetch("/api/vendor/setup", { cache: "no-store", signal: controller.signal })
      .then((response) => payloadOf<Setup>(response))
      .then((data) => { setSetup(data); setError(""); })
      .catch((reason) => { if (!controller.signal.aborted) setError(reasonText(reason, "Your profile could not be loaded.")); });
    return () => controller.abort();
  }, [version]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  const tabs: Array<[AccountTab, string, React.ReactNode]> = [["profile", "Profile", <UserRound key="p" size={20} />], ["bank", "Bank Details", <Landmark key="b" size={20} />], ["password", "Change Password", <Lock key="l" size={20} />]];
  const body = (content: (data: Setup) => React.ReactNode) => error && !setup
    ? <div className="vd-state error" role="alert"><AlertTriangle size={16} /> {error} <button className="od-btn" onClick={reload} type="button">Retry</button></div>
    : !setup ? <div aria-busy="true" aria-label="Loading profile" className="vd-skeleton vo-skeleton" /> : content(setup);

  return <div className="vo-wrap ac-wrap">
    <div className="vo-head"><div><h1>Profile &amp; Bank Details</h1><p>Manage your pharmacy profile, business details and bank information.</p></div></div>
    <div aria-label="Account sections" className="ac-tabs" role="tablist">
      {tabs.map(([value, label, icon]) => <button aria-selected={tab === value} className={tab === value ? "active" : ""} key={value} onClick={() => setTab(value)} role="tab" type="button">{icon} {label}</button>)}
    </div>
    {/* Tabs stay mounted so unsaved typing survives switching between them. */}
    <div hidden={tab !== "profile"} role="tabpanel">{body((data) => <ProfileTab onReload={reload} onSaved={setSetup} setup={data} />)}</div>
    <div hidden={tab !== "bank"} role="tabpanel">{body((data) => <BankTab onSaved={setSetup} setup={data} />)}</div>
    <div hidden={tab !== "password"} role="tabpanel"><PasswordTab /></div>
  </div>;
}
