"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, FileCheck2, Landmark, LockKeyhole, RefreshCw, ShieldCheck, Upload, UserRoundCheck } from "lucide-react";
import { authenticatedFetch, getAuthClient } from "./marketplace-client";
import styles from "./admin-screens.module.css";
import { GeoLocationPicker } from "./geo-location-picker";
import { useResendCooldown } from "./vendor-auth-ui";
import { usePhoneRequiredForVendors } from "./use-phone-policy";
import { licenceFileError } from "../lib/vendor-auth-form";
import { isValidGeoPoint } from "../lib/geo";
import { isProviderIdentityConflict, verifiedContactConflictMessage } from "../lib/auth-identity-messages";
import {
  isVerifiedPhoneChangeReady,
  licenceDisplayState,
  passwordPolicyMessage,
  selectCurrentLicence,
  type LicenceDisplayState,
} from "../lib/vendor-profile";

type Vendor = {
  id: number; businessName: string; ownerName: string; phone: string; landline: string; email: string;
  gstNumber: string; licenceNumber: string; address: string; latitude: string; longitude: string; homeDelivery: number;
  approvalStatus: string; complianceStatus: string; deliveryRadiusKm: number;
  registrationStatus: string; registrationSubmittedAt: string | null; updatedAt: string; emailVerified: number; phoneVerified: number;
};
type Bank = { bankName: string; accountName: string; accountLast4: string; ifscCode: string; verificationStatus: string } | null;
type Licence = { id: number; licenceNumber: string; formType: string; issuingAuthority: string; issuedOn: string | null; validFrom: string; validUntil: string; documentName: string; verificationStatus: string };
type Pharmacist = { id: number; fullName: string; councilName: string; registrationNumber: string; validFrom: string | null; validUntil: string | null; documentName: string; verificationStatus: string; active: number };
type Setup = {
  vendor: Vendor;
  registrationDraft: {
    businessName: string; ownerName: string; landline: string; gstNumber: string; address: string;
    latitude: string; longitude: string; homeDelivery: boolean; deliveryRadiusKm: number;
    licenceNumber: string; savedAt: string;
  } | null;
  bank: Bank;
  bankVerification: { status: string; message: string };
  licences: Licence[];
  pharmacists: Pharmacist[];
};
type RegistrationDraft = {
  businessName: string; ownerName: string; landline: string; gstNumber: string; address: string;
  homeDelivery: boolean; deliveryRadiusKm: string; licenceNumber: string; formType: string;
  issuingAuthority: string; issuedOn: string; validFrom: string; validUntil: string;
};

const emptyRegistrationDraft: RegistrationDraft = {
  businessName: "", ownerName: "", landline: "", gstNumber: "", address: "", homeDelivery: false,
  deliveryRadiusKm: "5", licenceNumber: "", formType: "20B", issuingAuthority: "Drugs Control Administration",
  issuedOn: "", validFrom: "", validUntil: "",
};

const registrationSteps = [
  { number: 1, label: "Business" },
  { number: 2, label: "Location" },
  { number: 3, label: "Licence" },
  { number: 4, label: "Review" },
] as const;

async function responsePayload(response: Response) {
  const raw = await response.text();
  let payload: Record<string, unknown> = {};
  try { payload = raw ? JSON.parse(raw) as Record<string, unknown> : {}; } catch { payload = { error: raw || "The server returned an unreadable response" }; }
  if (!response.ok) throw new Error(String(payload.error || (response.status === 401 ? "Sign in with the vendor account to continue" : "The vendor request could not be completed")));
  return payload;
}

function Status({ value }: { value: string }) {
  const tone = value === "verified" || value === "approved" ? "green" : value === "rejected" || value === "suspended" ? "red" : "amber";
  return <span className={`portal-status ${tone}`}>{value.replaceAll("_", " ")}</span>;
}

const licenceStateLabels: Record<LicenceDisplayState, string> = {
  current: "current",
  expiring_soon: "expires within 3 months",
  expired: "expired",
  pending_review: "pending review",
  rejected: "rejected",
};

export function VendorSetup({ registrationMode = false, section = "all" }: { registrationMode?: boolean; section?: "all" | "profile" | "bank" | "password" | "compliance" }) {
  const phoneRequired = usePhoneRequiredForVendors();
  const [setup, setSetup] = useState<Setup | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [licenceFile, setLicenceFile] = useState<File | null>(null);
  const [licenceDragging, setLicenceDragging] = useState(false);
  const { left: otpWait, start: startOtpWait } = useResendCooldown();
  const [pharmacistFile, setPharmacistFile] = useState<File | null>(null);
  const [phoneDraft, setPhoneDraft] = useState("");
  const [phoneOtp, setPhoneOtp] = useState("");
  const [phoneOtpSent, setPhoneOtpSent] = useState(false);
  const [providerVerifiedPhone, setProviderVerifiedPhone] = useState("");
  const [passwordNonce, setPasswordNonce] = useState("");
  const [passwordOtpSent, setPasswordOtpSent] = useState(false);
  const [latitude, setLatitude] = useState("");
  const [longitude, setLongitude] = useState("");
  const [registrationStep, setRegistrationStep] = useState(1);
  const [registrationSubmitted, setRegistrationSubmitted] = useState(false);
  const [registrationDraft, setRegistrationDraft] = useState<RegistrationDraft>(emptyRegistrationDraft);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const response = await authenticatedFetch("/api/vendor/setup", { cache: "no-store" });
      const result = await responsePayload(response) as unknown as Setup;
      const storedDraft = result.registrationDraft;
      setSetup(result); setPhoneDraft(result.vendor.phone);
      setProviderVerifiedPhone(result.vendor.phoneVerified ? result.vendor.phone : "");
      setLatitude(storedDraft?.latitude || result.vendor.latitude || "");
      setLongitude(storedDraft?.longitude || result.vendor.longitude || "");
      setRegistrationDraft({
        ...emptyRegistrationDraft,
        businessName: storedDraft?.businessName || result.vendor.businessName,
        ownerName: storedDraft?.ownerName || result.vendor.ownerName,
        landline: storedDraft?.landline || result.vendor.landline,
        gstNumber: storedDraft?.gstNumber || result.vendor.gstNumber,
        address: storedDraft?.address || result.vendor.address,
        homeDelivery: storedDraft?.homeDelivery ?? Boolean(result.vendor.homeDelivery),
        deliveryRadiusKm: String(storedDraft?.deliveryRadiusKm || result.vendor.deliveryRadiusKm || 5),
        licenceNumber: storedDraft?.licenceNumber || result.vendor.licenceNumber || "",
      });
      // A new vendor's phone, landline and GST number were typed at sign-up and
      // are held by the identity provider until the phone is verified.
      if (!result.vendor.phone) {
        const client = await getAuthClient();
        const metadata = (await client?.auth.getUser())?.data.user?.user_metadata ?? {};
        const typed = (value: unknown) => String(value ?? "").trim();
        if (/^\d{10}$/.test(typed(metadata.phone))) setPhoneDraft(typed(metadata.phone));
        setRegistrationDraft((current) => ({
          ...current,
          landline: current.landline || typed(metadata.landline),
          gstNumber: current.gstNumber || typed(metadata.gst_number),
        }));
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Vendor setup is unavailable");
    } finally { setLoading(false); }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const save = async (action: string, values: Record<string, unknown>) => {
    setBusy(action); setError(""); setMessage("");
    try {
      const response = await authenticatedFetch("/api/vendor/setup", { method: "POST", body: JSON.stringify({ action, ...values }) });
      const result = await responsePayload(response) as unknown as Setup & { saved: boolean };
      setSetup(result);
      if (action === "profile") {
        setPhoneDraft(result.vendor.phone);
        setProviderVerifiedPhone(result.vendor.phoneVerified ? result.vendor.phone : "");
      }
      setMessage(action === "registration_draft"
        ? "Registration draft saved. You can sign out and resume from this account later."
        : `${action === "registration" ? "Vendor registration" : action === "profile" ? "Pharmacy profile" : action === "bank" ? "Bank details" : action === "licence" ? "Drug licence" : "Pharmacist registration"} saved successfully.`);
    } finally { setBusy(""); }
  };

  const upload = async (file: File | null, purpose: string) => {
    if (!file) throw new Error("Choose the supporting document first");
    const form = new FormData(); form.set("file", file); form.set("purpose", purpose);
    const response = await authenticatedFetch("/api/documents", { method: "POST", body: form });
    const result = await responsePayload(response) as { document: { id: number } };
    return result.document.id;
  };

  const sendPhoneOtp = async () => {
    setBusy("phone-otp"); setError(""); setMessage("");
    try {
      if (!/^\d{10}$/.test(phoneDraft)) throw new Error("Enter a valid 10-digit Indian mobile number");
      if (setup && phoneDraft === setup.vendor.phone && setup.vendor.phoneVerified) {
        setProviderVerifiedPhone(phoneDraft); setMessage("This is already the provider-verified phone number."); return;
      }
      const client = await getAuthClient();
      if (!client) throw new Error("OTP service keys are not connected yet");
      const { error: authError } = await client.auth.updateUser({ phone: `+91${phoneDraft}` });
      if (authError && isProviderIdentityConflict(authError)) throw new Error(verifiedContactConflictMessage("phone"));
      if (authError) throw authError;
      setProviderVerifiedPhone(""); setPhoneOtpSent(true); startOtpWait(); setMessage("OTP sent to the new phone number. The profile is unchanged until provider verification succeeds.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Phone OTP could not be sent"); }
    finally { setBusy(""); }
  };

  const verifyPhoneOtp = async () => {
    setBusy("phone-otp"); setError(""); setMessage("");
    try {
      if (!/^\d{6}$/.test(phoneOtp)) throw new Error("Enter the 6-digit OTP");
      const client = await getAuthClient();
      if (!client) throw new Error("OTP service keys are not connected yet");
      const { error: authError } = await client.auth.verifyOtp({ phone: `+91${phoneDraft}`, token: phoneOtp, type: "phone_change" });
      if (authError) throw authError;
      const { data: userResult, error: userError } = await client.auth.getUser();
      if (userError) throw userError;
      const confirmedPhone = String(userResult.user?.phone ?? "").replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "");
      if (confirmedPhone !== phoneDraft || !userResult.user?.phone_confirmed_at) throw new Error("The identity provider has not confirmed this phone number yet");
      setProviderVerifiedPhone(phoneDraft); setPhoneOtpSent(false); setPhoneOtp(""); setMessage("Phone number verified by the identity provider. Save the pharmacy profile to apply it.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Phone OTP could not be verified"); }
    finally { setBusy(""); }
  };

  const submitPassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); const formElement = event.currentTarget; const form = new FormData(formElement);
    const password = String(form.get("password") || ""); const confirm = String(form.get("confirmPassword") || "");
    setBusy("password"); setError(""); setMessage("");
    try {
      const policyError = passwordPolicyMessage(password);
      if (policyError) throw new Error(policyError);
      if (password !== confirm) throw new Error("The new password and confirmation do not match");
      if (!/^\d{6}$/.test(passwordNonce)) throw new Error("Enter the 6-digit reauthentication code sent by the identity provider");
      const client = await getAuthClient();
      if (!client) throw new Error("Authentication keys are not connected yet");
      const { error: authError } = await client.auth.updateUser({ password, nonce: passwordNonce });
      if (authError) throw authError;
      formElement.reset(); setPasswordNonce(""); setPasswordOtpSent(false); setMessage("Password changed after identity-provider reauthentication.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Password could not be changed"); }
    finally { setBusy(""); }
  };

  const requestPasswordNonce = async () => {
    setBusy("password-reauth"); setError(""); setMessage("");
    try {
      const client = await getAuthClient();
      if (!client) throw new Error("Authentication keys are not connected yet");
      const { error: authError } = await client.auth.reauthenticate();
      if (authError) throw authError;
      setPasswordOtpSent(true); setMessage("A 6-digit password-change code was sent by the identity provider.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Password reauthentication could not be started"); }
    finally { setBusy(""); }
  };

  const submitProfile = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); const form = new FormData(event.currentTarget);
    void save("profile", Object.fromEntries(form.entries())).catch((reason) => setError(reason instanceof Error ? reason.message : "Profile could not be saved"));
  };
  const submitBank = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); const form = new FormData(event.currentTarget);
    void save("bank", Object.fromEntries(form.entries())).catch((reason) => setError(reason instanceof Error ? reason.message : "Bank details could not be saved"));
  };
  const submitLicence = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); const form = new FormData(event.currentTarget);
    void (async () => { setBusy("licence"); setError(""); const documentId = await upload(licenceFile, "drug_licence"); await save("licence", { ...Object.fromEntries(form.entries()), documentId }); setLicenceFile(null); })().catch((reason) => { setBusy(""); setError(reason instanceof Error ? reason.message : "Licence could not be submitted"); });
  };
  const submitPharmacist = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); const form = new FormData(event.currentTarget);
    void (async () => { setBusy("pharmacist"); setError(""); const documentId = await upload(pharmacistFile, "pharmacist_registration"); await save("pharmacist", { ...Object.fromEntries(form.entries()), documentId }); setPharmacistFile(null); })().catch((reason) => { setBusy(""); setError(reason instanceof Error ? reason.message : "Pharmacist registration could not be submitted"); });
  };

  const chooseLicence = (file: File | null) => {
    const problem = file ? licenceFileError(file) : null;
    if (problem) { setLicenceFile(null); setError(problem); return; }
    setError(""); setLicenceFile(file);
  };

  const updateRegistration = <Key extends keyof RegistrationDraft>(key: Key, value: RegistrationDraft[Key]) => {
    setRegistrationDraft((current) => ({ ...current, [key]: value }));
  };

  const continueRegistration = () => {
    setError(""); setMessage("");
    if (registrationStep === 1) {
      if (!registrationDraft.businessName.trim() || !registrationDraft.ownerName.trim()) return setError("Shop or business name and owner name are required");
      if (phoneDraft ? !/^\d{10}$/.test(phoneDraft) : phoneRequired) return setError("Phone must contain exactly 10 digits");
      if (registrationDraft.landline && !/^\d{10}$/.test(registrationDraft.landline)) return setError("Landline must contain exactly 10 digits when entered");
      if (phoneRequired && !isVerifiedPhoneChangeReady({ originalPhone: vendor.phone, originalPhoneVerified: Boolean(vendor.phoneVerified), draftPhone: phoneDraft, providerVerifiedPhone })) return setError("Verify the mobile number with OTP before continuing");
    }
    if (registrationStep === 2) {
      if (!registrationDraft.address.trim()) return setError("Enter the private registered address");
      if (!isValidGeoPoint({ latitude: Number(latitude), longitude: Number(longitude) })) return setError("Select a valid private pharmacy location");
    }
    if (registrationStep === 3) {
      if (!registrationDraft.licenceNumber.trim() || !registrationDraft.issuingAuthority.trim() || !registrationDraft.validFrom || !registrationDraft.validUntil) return setError("Complete the required drug licence details");
      if (registrationDraft.validUntil < registrationDraft.validFrom) return setError("Licence expiry must be after the valid-from date");
      if (!licenceFile) return setError("Choose the drug licence document");
    }
    void save("registration_draft", { ...registrationDraft, latitude, longitude })
      .then(() => setRegistrationStep((current) => Math.min(4, current + 1)))
      .catch((reason) => setError(reason instanceof Error ? reason.message : "Registration draft could not be saved"));
  };

  const submitRegistration = () => {
    void (async () => {
      setBusy("registration"); setError(""); setMessage("");
      const documentId = await upload(licenceFile, "drug_licence");
      await save("registration", { ...registrationDraft, phone: phoneDraft, latitude, longitude, documentId });
      setRegistrationSubmitted(true);
      window.location.assign("/vendor/registration/status");
    })().catch((reason) => { setBusy(""); setError(reason instanceof Error ? reason.message : "Vendor registration could not be submitted"); });
  };

  if (loading) return <section className="portal-panel"><div className="recovery-loading"><span className="catalogue-loader" /> Loading the secured pharmacy profile…</div></section>;
  if (!setup) return <section className="portal-panel vendor-setup-gate"><AlertTriangle size={23} /><div><h2>Vendor sign-in required</h2><p>{error || "Create or sign in to a vendor account above, then complete the pharmacy profile."}</p></div><button className="portal-outline" onClick={() => void load()} type="button"><RefreshCw size={15} /> Try again</button></section>;

  const { vendor, bank, licences, pharmacists } = setup;
  const phoneChangeReady = isVerifiedPhoneChangeReady({
    originalPhone: vendor.phone,
    originalPhoneVerified: Boolean(vendor.phoneVerified),
    draftPhone: phoneDraft,
    providerVerifiedPhone,
  });
  const currentLicence = selectCurrentLicence(licences);
  const currentLicenceState = currentLicence ? licenceDisplayState(currentLicence) : null;
  const complianceForms = (
    <div className="portal-split compliance-forms">
      <section className="portal-panel"><div className="portal-panel-heading compact"><div><span className="portal-kicker">DRUG LICENCE</span><h2>Licence renewal and replacement</h2><p>Submit a current replacement before expiry. Forms 20, 21, 20B, 21B, 20F and 21F are supported.</p></div><FileCheck2 size={21} /></div>
        {currentLicence ? <div className="saved-record"><FileCheck2 size={18} /><div><strong>{currentLicence.licenceNumber} · Form {currentLicence.formType}</strong><small>Valid until {currentLicence.validUntil} · {licenceStateLabels[currentLicenceState!]}</small></div><Status value={currentLicenceState!} /></div> : <div className="saved-record"><AlertTriangle size={18} /><div><strong>No current drug licence</strong><small>Submit a licence document for administrator review.</small></div><Status value="not_submitted" /></div>}
        <form className="portal-form-grid one" onSubmit={submitLicence}><label className="portal-field"><span>Licence number *</span><input defaultValue={currentLicence?.licenceNumber || ""} name="licenceNumber" required /></label><label className="portal-field"><span>Form *</span><select defaultValue={currentLicence?.formType || "20B"} name="formType" required>{["20", "21", "20B", "21B", "20F", "21F"].map((form) => <option key={form}>{form}</option>)}</select></label><label className="portal-field"><span>Issuing authority *</span><input defaultValue={currentLicence?.issuingAuthority || "Drugs Control Administration"} name="issuingAuthority" required /></label><label className="portal-field"><span>Issue date</span><input name="issuedOn" type="date" /></label><label className="portal-field"><span>Valid from *</span><input name="validFrom" required type="date" /></label><label className="portal-field"><span>Valid until *</span><input min={new Date().toISOString().slice(0, 10)} name="validUntil" required type="date" /></label><label className="portal-field"><span>Replacement licence document *</span><div className="file-control"><Upload size={17} /><span>{licenceFile?.name || "Choose JPG, PNG, PDF, DOC or DOCX"}</span><input accept=".jpg,.jpeg,.png,.pdf,.doc,.docx" onChange={(event) => setLicenceFile(event.target.files?.[0] || null)} required type="file" /></div></label><button className="portal-primary wide" disabled={Boolean(busy)} type="submit">{busy === "licence" ? "Validating and uploading…" : currentLicence ? "Submit replacement for review" : "Submit licence for review"}</button></form>
        <p className="portal-help-note">A replacement is marked pending until administrator review. The existing verified licence remains in history and is not overwritten when the number changes.</p>
        <div className="saved-record-list">{licences.map((item) => { const state = licenceDisplayState(item); return <div className="saved-record" key={item.id}><FileCheck2 size={17} /><div><strong>{item.licenceNumber} · Form {item.formType}</strong><small>Valid until {item.validUntil} · {item.documentName}</small></div><Status value={state} /></div>; })}</div>
      </section>

      <section className="portal-panel"><div className="portal-panel-heading compact"><div><span className="portal-kicker">REGISTERED PHARMACIST</span><h2>Pharmacist verification</h2><p>Add the State Pharmacy Council registration used for dispensing.</p></div><UserRoundCheck size={21} /></div>
        <form className="portal-form-grid one" onSubmit={submitPharmacist}><label className="portal-field"><span>Pharmacist full name *</span><input name="fullName" required /></label><label className="portal-field"><span>State Pharmacy Council *</span><input defaultValue="Telangana State Pharmacy Council" name="councilName" required /></label><label className="portal-field"><span>Registration number *</span><input name="registrationNumber" required /></label><label className="portal-field"><span>Valid from</span><input name="validFrom" type="date" /></label><label className="portal-field"><span>Valid until</span><input name="validUntil" type="date" /></label><label className="portal-field"><span>Registration document *</span><div className="file-control"><Upload size={17} /><span>{pharmacistFile?.name || "Choose JPG, PNG, PDF, DOC or DOCX"}</span><input accept=".jpg,.jpeg,.png,.pdf,.doc,.docx" onChange={(event) => setPharmacistFile(event.target.files?.[0] || null)} required type="file" /></div></label><button className="portal-primary wide" disabled={Boolean(busy)} type="submit">{busy === "pharmacist" ? "Validating and uploading…" : "Submit pharmacist for review"}</button></form>
        <div className="saved-record-list">{pharmacists.map((item) => <div className="saved-record" key={item.id}><UserRoundCheck size={17} /><div><strong>{item.fullName}</strong><small>{item.registrationNumber} · {item.councilName}</small></div><Status value={item.verificationStatus} /></div>)}</div>
      </section>
    </div>
  );

  if (section === "compliance") return <div className="portal-stack vendor-setup-live">
    {(message || error) && <div className={`auth-message ${error ? "error" : "success"}`} role={error ? "alert" : "status"}>{error || message}</div>}
    {complianceForms}
  </div>;
  if (section === "bank") return <div className="portal-stack vendor-setup-live">
    {message && <div className="portal-success"><CheckCircle2 size={18} /><span>{message}</span></div>}
    {error && <div className="recovery-error"><AlertTriangle size={18} /><span><strong>Action needed</strong><small>{error}</small></span></div>}
    <section className="portal-panel"><div className="portal-panel-heading"><div><span className="portal-kicker">SETTLEMENT ACCOUNT</span><h2>Bank details</h2><p>The account number is encrypted before storage; only its last four digits are returned.</p></div><Landmark size={22} /></div>
      <div className="saved-record"><Landmark size={18} /><div><strong>{bank ? `${bank.bankName} · •••• ${bank.accountLast4}` : "No settlement account submitted"}</strong><small>{setup.bankVerification.message}{bank ? ` · ${bank.accountName} · ${bank.ifscCode}` : ""}</small></div><Status value={setup.bankVerification.status} /></div>
      <form className="portal-form-grid" onSubmit={submitBank}><label className="portal-field"><span>Bank name *</span><input defaultValue={bank?.bankName || ""} name="bankName" required /></label><label className="portal-field"><span>Account name *</span><input defaultValue={bank?.accountName || vendor.businessName} name="accountName" required /></label><label className="portal-field"><span>Account number *</span><input autoComplete="off" inputMode="numeric" maxLength={18} minLength={8} name="accountNumber" pattern="[0-9]{8,18}" required /></label><label className="portal-field"><span>IFSC code *</span><input defaultValue={bank?.ifscCode || ""} maxLength={11} name="ifscCode" pattern="[A-Za-z]{4}0[A-Za-z0-9]{6}" required /></label><button className="portal-secondary wide" disabled={Boolean(busy)} type="submit">{busy === "bank" ? "Encrypting and saving…" : "Save encrypted bank details"}</button></form>
      <p className="portal-help-note">Submitting new bank details replaces the active settlement record and resets verification to pending. Settlement activation still requires administrator verification.</p>
    </section>
  </div>;

  if (section === "password") return <div className="portal-stack vendor-setup-live">
    {message && <div className="portal-success"><CheckCircle2 size={18} /><span>{message}</span></div>}
    {error && <div className="recovery-error"><AlertTriangle size={18} /><span><strong>Action needed</strong><small>{error}</small></span></div>}
    <section className="portal-panel"><div className="portal-panel-heading compact"><div><span className="portal-kicker">ACCOUNT SECURITY</span><h2>Change password</h2><p>Request a provider reauthentication code, then use a unique password with at least 12 characters.</p></div><LockKeyhole size={21} /></div><form className="portal-form-grid" onSubmit={submitPassword}><div className="phone-verify-row wide"><button className="portal-outline" disabled={Boolean(busy)} onClick={() => void requestPasswordNonce()} type="button">{busy === "password-reauth" ? "Sending…" : passwordOtpSent ? "Resend reauthentication code" : "Send reauthentication code"}</button>{passwordOtpSent && <label className="portal-field"><span>6-digit reauthentication code *</span><input autoComplete="one-time-code" inputMode="numeric" maxLength={6} onChange={(event) => setPasswordNonce(event.target.value.replace(/\D/g, ""))} required value={passwordNonce} /></label>}</div><label className="portal-field"><span>New password *</span><input autoComplete="new-password" minLength={12} name="password" required type="password" /><small>Use uppercase, lowercase, a number and a symbol.</small></label><label className="portal-field"><span>Confirm new password *</span><input autoComplete="new-password" minLength={12} name="confirmPassword" required type="password" /></label><button className="portal-secondary wide" disabled={Boolean(busy) || !passwordOtpSent || passwordNonce.length !== 6} type="submit">{busy === "password" ? "Changing…" : "Change password securely"}</button></form></section>
  </div>;

  if (registrationMode) {
    const stepTitle = registrationStep === 1 ? "About your pharmacy" : registrationStep === 2 ? "Where your pharmacy is" : registrationStep === 3 ? "Your drug licence" : "Check and send";
    const stepWhy = registrationStep === 1 ? "We confirm your email and mobile number so we can reach you about orders." : registrationStep === 2 ? "This address stays private. Customers never see it." : registrationStep === 3 ? "Customers can only buy from pharmacies with a valid licence." : "Make sure everything is right. Our team reviews it after you send.";
    return <div className={styles.stack}>
      <section className={styles.screen}>
        <div className={styles.top}>
          <div><h2>Register your pharmacy</h2><p>Four short steps. Your answers are saved as you go.</p></div>
          <div className={styles.row}><span className={`${styles.pill} ${vendor.emailVerified ? styles.green : styles.amber}`}>{vendor.emailVerified ? "Email verified" : "Email not verified"}</span><span className={`${styles.pill} ${vendor.phoneVerified ? styles.green : styles.amber}`}>{vendor.phoneVerified ? "Mobile verified" : "Mobile not verified"}</span></div>
        </div>
        {message && <div className={`${styles.notice} ${styles.noticeOk}`} role="status"><CheckCircle2 size={18} /><span>{message}</span></div>}
        {error && <div className={`${styles.notice} ${styles.noticeErr}`} role="alert"><AlertTriangle size={18} /><span>{error}</span></div>}
      </section>
      {registrationSubmitted || vendor.registrationStatus === "submitted" ? <>
        <section className={styles.screen}>
          <div className={styles.top}><div><h2>We have your registration</h2><p>Our team is reviewing it. You can start selling once it is approved.</p></div><span className={`${styles.pill} ${styles.amber}`}>In review</span></div>
          <div className={styles.actions}><a className={styles.primary} href="/vendor/registration/status">See my registration status</a></div>
        </section>
        <section className={styles.screen}>
          <div className={styles.top}><div><h2>Add your pharmacist</h2><p>A registered pharmacist is needed for approval. Add the State Pharmacy Council registration.</p></div></div>
          <form className={styles.formGrid} onSubmit={submitPharmacist}>
            <label className={styles.field}><span>Pharmacist full name</span><input name="fullName" required /></label>
            <label className={styles.field}><span>State Pharmacy Council</span><input defaultValue="Telangana State Pharmacy Council" name="councilName" required /></label>
            <label className={styles.field}><span>Registration number</span><input name="registrationNumber" required /></label>
            <label className={styles.field}><span>Valid from</span><input name="validFrom" type="date" /></label>
            <label className={styles.field}><span>Valid until</span><input name="validUntil" type="date" /></label>
            <label className={styles.field}><span>Registration document</span><div className="file-control"><Upload size={17} /><span>{pharmacistFile?.name || "Choose a JPG, PNG, PDF, DOC or DOCX file"}</span><input accept=".jpg,.jpeg,.png,.pdf,.doc,.docx" onChange={(event) => setPharmacistFile(event.target.files?.[0] || null)} required type="file" /></div></label>
            <div className={`${styles.actions} ${styles.wide}`}><button className={styles.primary} disabled={Boolean(busy)} type="submit">{busy === "pharmacist" ? "Uploading…" : "Send pharmacist for review"}</button></div>
          </form>
          {pharmacists.length > 0 && <ul className={styles.list}>{pharmacists.map((item) => <li className={styles.todo} key={item.id}><div className={styles.grow}><strong>{item.fullName}</strong><span className={styles.sub}>{item.registrationNumber} · {item.councilName}</span></div><Status value={item.verificationStatus} /></li>)}</ul>}
        </section>
      </> : <section className={styles.screen}>
        <ol aria-label="Registration progress" className={styles.steps}>{registrationSteps.map(({ number, label }) => <li aria-current={registrationStep === number ? "step" : undefined} className={registrationStep === number ? styles.stepNow : registrationStep > number ? styles.stepDone : ""} key={label}><button disabled={number > registrationStep} onClick={() => setRegistrationStep(number)} type="button"><span className={styles.stepBar} /><small>{registrationStep > number ? "Done" : `Step ${number}`}</small><strong>{label}</strong></button></li>)}</ol>
        <div><h2>{stepTitle}</h2><p className={styles.sub}>{stepWhy}</p>{setup.registrationDraft?.savedAt && <p className={styles.sub}>We restored your draft from {new Date(setup.registrationDraft.savedAt).toLocaleString()}. Choose your files again before you send.</p>}</div>
        {registrationStep === 1 && <div className={styles.formGrid}>
          <label className={styles.field}><span>Pharmacy name</span><input autoComplete="organization" maxLength={180} onChange={(event) => updateRegistration("businessName", event.target.value)} required value={registrationDraft.businessName} /></label>
          <label className={styles.field}><span>Owner name</span><input autoComplete="name" maxLength={120} onChange={(event) => updateRegistration("ownerName", event.target.value)} required value={registrationDraft.ownerName} /></label>
          <label className={styles.field}><span>{phoneRequired ? "Mobile number (10 digits)" : "Mobile number (optional while we test)"}</span><input inputMode="numeric" maxLength={10} onChange={(event) => { setPhoneDraft(event.target.value.replace(/\D/g, "")); setProviderVerifiedPhone(""); setPhoneOtpSent(false); }} pattern="[0-9]{10}" required={phoneRequired} value={phoneDraft} /><small className={styles.sub}>{phoneChangeReady ? "Verified" : phoneRequired ? "Needs an OTP to verify" : "You can add and verify it later"}</small></label>
          <label className={styles.field}><span>Landline (optional)</span><input inputMode="numeric" maxLength={10} onChange={(event) => updateRegistration("landline", event.target.value.replace(/\D/g, ""))} pattern="[0-9]{10}" value={registrationDraft.landline} /></label>
          <label className={styles.field}><span>Account email</span><input readOnly value={vendor.email} /><small className={styles.sub}>{vendor.emailVerified ? "Verified" : "Not verified yet. Open the link we emailed you."}</small></label>
          <label className={styles.field}><span>GST number (optional)</span><input maxLength={15} onChange={(event) => updateRegistration("gstNumber", event.target.value.toUpperCase())} pattern="[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]" value={registrationDraft.gstNumber} /><small className={styles.sub}>You need it before selling GST-rated items.</small></label>
          <div className={`${styles.row} ${styles.wide}`}><button className={styles.secondary} disabled={Boolean(busy) || phoneChangeReady || otpWait > 0} onClick={() => void sendPhoneOtp()} type="button">{phoneChangeReady ? "Mobile verified" : busy === "phone-otp" ? "Sending…" : otpWait > 0 ? `Send again in ${otpWait}s` : phoneOtpSent ? "Send OTP again" : "Send OTP"}</button>{phoneOtpSent && <><input aria-label="OTP from your phone" inputMode="numeric" maxLength={6} onChange={(event) => setPhoneOtp(event.target.value.replace(/\D/g, ""))} placeholder="6-digit OTP" value={phoneOtp} /><button className={styles.primary} disabled={Boolean(busy) || phoneOtp.length !== 6} onClick={() => void verifyPhoneOtp()} type="button">Verify</button></>}</div>
        </div>}
        {registrationStep === 2 && <div className={styles.formGrid}>
          <label className={`${styles.field} ${styles.wide}`}><span>Registered address</span><textarea maxLength={500} onChange={(event) => updateRegistration("address", event.target.value)} required rows={4} value={registrationDraft.address} /><small className={styles.sub}>Only our compliance team sees this.</small></label>
          <GeoLocationPicker label="Pharmacy location" latitude={latitude} longitude={longitude} onChange={(location) => { setLatitude(location.latitude); setLongitude(location.longitude); }} />
          <label className={styles.field}><span>Home delivery</span><select onChange={(event) => updateRegistration("homeDelivery", event.target.value === "1")} value={registrationDraft.homeDelivery ? "1" : "0"}><option value="1">Yes</option><option value="0">No</option></select></label>
          <label className={styles.field}><span>How far do you deliver? (km)</span><input max="50" min="1" onChange={(event) => updateRegistration("deliveryRadiusKm", event.target.value)} type="number" value={registrationDraft.deliveryRadiusKm} /></label>
        </div>}
        {registrationStep === 3 && <div className={styles.formGrid}>
          <label className={styles.field}><span>Licence number</span><input maxLength={80} onChange={(event) => updateRegistration("licenceNumber", event.target.value.toUpperCase())} required value={registrationDraft.licenceNumber} /></label>
          <label className={styles.field}><span>Licence form</span><select onChange={(event) => updateRegistration("formType", event.target.value)} value={registrationDraft.formType}>{["20", "21", "20B", "21B", "20F", "21F"].map((form) => <option key={form}>{form}</option>)}</select></label>
          <label className={`${styles.field} ${styles.wide}`}><span>Issued by</span><input maxLength={180} onChange={(event) => updateRegistration("issuingAuthority", event.target.value)} required value={registrationDraft.issuingAuthority} /></label>
          <label className={styles.field}><span>Issue date</span><input onChange={(event) => updateRegistration("issuedOn", event.target.value)} type="date" value={registrationDraft.issuedOn} /></label>
          <label className={styles.field}><span>Valid from</span><input onChange={(event) => updateRegistration("validFrom", event.target.value)} required type="date" value={registrationDraft.validFrom} /></label>
          <label className={styles.field}><span>Valid until</span><input onChange={(event) => updateRegistration("validUntil", event.target.value)} required type="date" value={registrationDraft.validUntil} /></label>
          <label className={`${styles.field} ${styles.wide}`}><span>Photo or PDF of the licence</span><div className={`file-control va-drop ${licenceDragging ? "dragging" : ""}`} onDragLeave={() => setLicenceDragging(false)} onDragOver={(event) => { event.preventDefault(); setLicenceDragging(true); }} onDrop={(event) => { event.preventDefault(); setLicenceDragging(false); chooseLicence(event.dataTransfer.files?.[0] ?? null); }}><Upload size={22} /><span>{licenceFile ? `${licenceFile.name} · ${(licenceFile.size / 1024 / 1024).toFixed(2)} MB` : "Choose a file or drag it here"}</span><small>JPG, PNG, PDF, DOC or DOCX, up to 8 MB</small><input accept=".jpg,.jpeg,.png,.pdf,.doc,.docx" onChange={(event) => chooseLicence(event.target.files?.[0] ?? null)} type="file" /></div></label>
        </div>}
        {registrationStep === 4 && <ul className={styles.list}>
          <li className={styles.card}><div className={styles.cardHead}><div className={styles.grow}><small className={styles.sub}>About your pharmacy</small><strong>{registrationDraft.businessName}</strong><span className={styles.sub}>{registrationDraft.ownerName} · {phoneDraft}{registrationDraft.landline ? ` · ${registrationDraft.landline}` : ""}</span><span className={styles.sub}>{vendor.email}{registrationDraft.gstNumber ? ` · ${registrationDraft.gstNumber}` : " · No GST number yet"}</span></div><button className={styles.secondary} onClick={() => setRegistrationStep(1)} type="button">Edit</button></div></li>
          <li className={styles.card}><div className={styles.cardHead}><div className={styles.grow}><small className={styles.sub}>Where your pharmacy is</small><strong>{registrationDraft.address}</strong><span className={styles.sub}>Home delivery {registrationDraft.homeDelivery ? `up to ${registrationDraft.deliveryRadiusKm} km` : "off"}</span></div><button className={styles.secondary} onClick={() => setRegistrationStep(2)} type="button">Edit</button></div></li>
          <li className={styles.card}><div className={styles.cardHead}><div className={styles.grow}><small className={styles.sub}>Your drug licence</small><strong>{registrationDraft.licenceNumber} · Form {registrationDraft.formType}</strong><span className={styles.sub}>Valid {registrationDraft.validFrom} to {registrationDraft.validUntil} · {licenceFile?.name}</span></div><button className={styles.secondary} onClick={() => setRegistrationStep(3)} type="button">Edit</button></div></li>
          <li className={`${styles.notice} ${styles.noticeInfo}`}><ShieldCheck size={18} /><span>Your address and exact location stay private. Only compliance and your own team can see them.</span></li>
        </ul>}
        <div className={styles.pager}>{registrationStep > 1 ? <button className={styles.secondary} disabled={Boolean(busy)} onClick={() => setRegistrationStep((current) => current - 1)} type="button"><ChevronLeft size={16} /> Back</button> : <span />}{registrationStep < 4 ? <button className={styles.primary} disabled={Boolean(busy)} onClick={continueRegistration} type="button">{busy === "registration_draft" ? "Saving…" : "Save and continue"} <ChevronRight size={16} /></button> : <button className={styles.primary} disabled={Boolean(busy) || !vendor.emailVerified || (phoneRequired && !phoneChangeReady)} onClick={submitRegistration} type="button">{busy === "registration" ? "Sending…" : "Send for review"} <ShieldCheck size={16} /></button>}</div>
      </section>}
    </div>;
  }
  return <div className="portal-stack vendor-setup-live">
    <section className="portal-panel setup-progress"><div><span className="portal-kicker">LIVE VENDOR ONBOARDING</span><h2>{registrationMode ? "Complete pharmacy verification" : "Pharmacy profile and compliance"}</h2><p>Your email stays read-only. Private address, bank and compliance records are never shown to customers.</p></div><div className="setup-statuses"><Status value={vendor.approvalStatus} /><Status value={vendor.complianceStatus} /></div></section>
    {message && <div className="portal-success"><CheckCircle2 size={18} /><span>{message}</span></div>}
    {error && <div className="recovery-error"><AlertTriangle size={18} /><span><strong>Action needed</strong><small>{error}</small></span></div>}

    <section className="portal-panel"><div className="portal-panel-heading"><div><span className="portal-kicker">PHARMACY PROFILE</span><h2>Business and delivery details</h2><p>The registered email cannot be changed here. A changed phone is saved only after the identity provider confirms its OTP.</p></div><ShieldCheck size={22} /></div>
      <form className="portal-form-grid" onSubmit={submitProfile}>
        <label className="portal-field"><span>Shop / business name *</span><input defaultValue={vendor.businessName} name="businessName" required /></label>
        <label className="portal-field"><span>Owner name *</span><input defaultValue={vendor.ownerName} name="ownerName" required /></label>
        <label className="portal-field"><span>10-digit phone *</span><input inputMode="numeric" maxLength={10} name="phone" onChange={(event) => { setPhoneDraft(event.target.value.replace(/\D/g, "")); setProviderVerifiedPhone(""); setPhoneOtpSent(false); }} pattern="[0-9]{10}" required value={phoneDraft} /><small>{phoneChangeReady ? "Provider verified" : "Provider verification required before saving"}</small></label>
        <label className="portal-field"><span>10-digit landline</span><input defaultValue={vendor.landline} inputMode="numeric" maxLength={10} name="landline" pattern="[0-9]{10}" /></label>
        <label className="portal-field"><span>Verified email</span><input defaultValue={vendor.email} readOnly /></label>
        <label className="portal-field"><span>GSTIN</span><input defaultValue={vendor.gstNumber} maxLength={15} name="gstNumber" /></label>
        <label className="portal-field wide"><span>Registered address *</span><textarea defaultValue={vendor.address} name="address" required rows={3} /></label>
        <input name="latitude" type="hidden" value={latitude} /><input name="longitude" type="hidden" value={longitude} />
        <GeoLocationPicker label="Pharmacy entrance and dispatch location" latitude={latitude} longitude={longitude} onChange={(location) => { setLatitude(location.latitude); setLongitude(location.longitude); }} />
        <label className="portal-field"><span>Home delivery</span><select defaultValue={vendor.homeDelivery ? "1" : ""} name="homeDelivery"><option value="1">Yes</option><option value="">No</option></select></label>
        <label className="portal-field"><span>Delivery radius (km)</span><input defaultValue={vendor.deliveryRadiusKm || 5} max="50" min="1" name="deliveryRadiusKm" type="number" /></label>
        <div className="phone-verify-row wide"><button className="portal-outline" disabled={Boolean(busy) || phoneChangeReady} onClick={() => void sendPhoneOtp()} type="button">{phoneChangeReady ? "Phone verified" : busy === "phone-otp" ? "Sending…" : "Send phone OTP"}</button>{phoneOtpSent && <><input aria-label="Phone OTP" inputMode="numeric" maxLength={6} onChange={(event) => setPhoneOtp(event.target.value.replace(/\D/g, ""))} placeholder="6-digit OTP" value={phoneOtp} /><button className="portal-secondary" disabled={Boolean(busy) || phoneOtp.length !== 6} onClick={() => void verifyPhoneOtp()} type="button">Verify OTP</button></>}</div>
        <button className="portal-primary wide" disabled={Boolean(busy) || (phoneRequired && !phoneChangeReady)} type="submit">{busy === "profile" ? "Saving…" : "Save pharmacy profile"}</button>
      </form>
    </section>

    <section className="portal-panel"><div className="portal-panel-heading"><div><span className="portal-kicker">SETTLEMENT ACCOUNT</span><h2>Bank details</h2><p>The account number is encrypted before storage; only its last four digits are returned.</p></div><Landmark size={22} /></div>
      <div className="saved-record"><Landmark size={18} /><div><strong>{bank ? `${bank.bankName} · •••• ${bank.accountLast4}` : "No settlement account submitted"}</strong><small>{setup.bankVerification.message}{bank ? ` · ${bank.accountName} · ${bank.ifscCode}` : ""}</small></div><Status value={setup.bankVerification.status} /></div>
      <form className="portal-form-grid" onSubmit={submitBank}><label className="portal-field"><span>Bank name *</span><input defaultValue={bank?.bankName || ""} name="bankName" required /></label><label className="portal-field"><span>Account name *</span><input defaultValue={bank?.accountName || vendor.businessName} name="accountName" required /></label><label className="portal-field"><span>Account number *</span><input autoComplete="off" inputMode="numeric" maxLength={18} minLength={8} name="accountNumber" pattern="[0-9]{8,18}" required /></label><label className="portal-field"><span>IFSC code *</span><input defaultValue={bank?.ifscCode || ""} maxLength={11} name="ifscCode" pattern="[A-Za-z]{4}0[A-Za-z0-9]{6}" required /></label><button className="portal-secondary wide" disabled={Boolean(busy)} type="submit">{busy === "bank" ? "Encrypting and saving…" : "Save encrypted bank details"}</button></form>
      <p className="portal-help-note">Submitting new bank details replaces the active settlement record and resets verification to pending. Settlement activation still requires administrator verification.</p>
    </section>

    <section className="portal-panel"><div className="portal-panel-heading compact"><div><span className="portal-kicker">ACCOUNT SECURITY</span><h2>Change password</h2><p>Request a provider reauthentication code, then use a unique password with at least 12 characters.</p></div><LockKeyhole size={21} /></div><form className="portal-form-grid" onSubmit={submitPassword}><div className="phone-verify-row wide"><button className="portal-outline" disabled={Boolean(busy)} onClick={() => void requestPasswordNonce()} type="button">{busy === "password-reauth" ? "Sending…" : passwordOtpSent ? "Resend reauthentication code" : "Send reauthentication code"}</button>{passwordOtpSent && <label className="portal-field"><span>6-digit reauthentication code *</span><input autoComplete="one-time-code" inputMode="numeric" maxLength={6} onChange={(event) => setPasswordNonce(event.target.value.replace(/\D/g, ""))} required value={passwordNonce} /></label>}</div><label className="portal-field"><span>New password *</span><input autoComplete="new-password" minLength={12} name="password" required type="password" /><small>Use uppercase, lowercase, a number and a symbol.</small></label><label className="portal-field"><span>Confirm new password *</span><input autoComplete="new-password" minLength={12} name="confirmPassword" required type="password" /></label><button className="portal-secondary wide" disabled={Boolean(busy) || !passwordOtpSent || passwordNonce.length !== 6} type="submit">{busy === "password" ? "Changing…" : "Change password securely"}</button></form></section>

    {complianceForms}
  </div>;
}
