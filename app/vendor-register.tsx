"use client";

import { FormEvent, useState } from "react";
import Link from "next/link";
import { ArrowLeft, BadgeCheck, Building2, FileText, Lock, Mail, MapPin, Phone, ReceiptText, Smartphone, UserRound } from "lucide-react";
import { SAFE_EMAIL_REGISTRATION_NOTICE, isProviderIdentityConflict } from "../lib/auth-identity-messages";
import { GENERIC_VERIFICATION_RESEND_NOTICE } from "../lib/account-access";
import { vendorVerificationReturnUrl } from "../lib/vendor-registration-status";
import { emailInboxUrl, maskEmail, validateVendorSignup, vendorSignupMetadata, type VendorSignupErrors, type VendorSignupForm } from "../lib/vendor-auth-form";
import { getAuthClient } from "./marketplace-client";
import { usePhoneRequiredForVendors } from "./use-phone-policy";
import { useResendCooldown, VendorAuthBrand, VendorAuthField, VendorAuthShell, VendorMailArt } from "./vendor-auth-ui";

const emptyForm: VendorSignupForm = { businessName: "", ownerName: "", phone: "", landline: "", email: "", password: "", gstNumber: "" };
const UNAVAILABLE = "Registration is not available right now. Please try again shortly.";

export function VendorRegister() {
  const phoneRequired = usePhoneRequiredForVendors();
  const [form, setForm] = useState<VendorSignupForm>(emptyForm);
  const [errors, setErrors] = useState<VendorSignupErrors>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [submittedEmail, setSubmittedEmail] = useState("");
  const cooldown = useResendCooldown();

  const set = (key: keyof VendorSignupForm, value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  };
  const digits = (value: string) => value.replace(/\D/g, "").slice(0, 10);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setError("");
    const problems = validateVendorSignup(form, phoneRequired);
    setErrors(problems);
    if (Object.keys(problems).length) return;
    setBusy(true);
    try {
      const client = await getAuthClient();
      if (!client) throw new Error(UNAVAILABLE);
      const email = form.email.trim().toLowerCase();
      const { data, error: authError } = await client.auth.signUp({
        email,
        password: form.password,
        options: { emailRedirectTo: vendorVerificationReturnUrl(window.location.origin), data: vendorSignupMetadata(form) },
      });
      // An existing account gets the same screen as a new one, so this form
      // cannot be used to discover who is registered.
      if (authError && !isProviderIdentityConflict(authError)) {
        if (authError.status === 429) throw new Error("Too many attempts. Please wait a few minutes and try again.");
        if (/password/i.test(authError.message)) throw new Error("Choose a stronger password.");
        throw new Error("We could not submit your registration. Check your connection and try again.");
      }
      // If the provider already confirmed the email, finish through the same
      // verified-return screen that creates the vendor record.
      if (data?.session) { window.location.assign("/vendor/verification-return"); return; }
      sessionStorage.setItem("urmed_pending_verification_vendor", email);
      setForm(emptyForm);
      setSubmittedEmail(email);
      cooldown.start();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "We could not submit your registration.");
    } finally { setBusy(false); }
  };

  const resend = async () => {
    setBusy(true); setError(""); setNotice("");
    try {
      const client = await getAuthClient();
      if (!client) throw new Error(UNAVAILABLE);
      const result = await client.auth.resend({ type: "signup", email: submittedEmail, options: { emailRedirectTo: vendorVerificationReturnUrl(window.location.origin) } });
      if (result.error?.status === 429) throw new Error("Please wait a few minutes before asking for another link.");
      if (result.error && (result.error.name === "AuthRetryableFetchError" || (result.error.status ?? 0) >= 500)) throw new Error("We could not send the link. Please try again.");
      cooldown.start();
      setNotice(GENERIC_VERIFICATION_RESEND_NOTICE);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "We could not send the link. Please try again.");
    } finally { setBusy(false); }
  };

  if (submittedEmail) return <VendorAuthShell>
    <VendorAuthBrand />
    <VendorMailArt />
    <h1>Registration Submitted!</h1>
    <p className="va-lead">{SAFE_EMAIL_REGISTRATION_NOTICE}</p>
    <div className="va-tip"><Mail aria-hidden="true" size={24} /><p><b>Next Step</b>Open the email sent to <strong>{maskEmail(submittedEmail)}</strong> and click the verification link. You will be signed in to finish your phone, licence and address details.</p></div>
    {notice && <div className="va-notice success" role="status">{notice}</div>}
    {error && <div className="va-notice error" role="alert">{error}</div>}
    <a className="va-primary" href={emailInboxUrl(submittedEmail)} rel="noopener noreferrer" target="_blank">Open My Email</a>
    <button className="va-outline" disabled={busy || cooldown.left > 0} onClick={() => void resend()} type="button">{busy ? "Sending…" : cooldown.left > 0 ? `Resend in ${cooldown.left}s` : "Resend Verification Link"}</button>
    <Link className="va-back-link" href="/vendor/login"><ArrowLeft size={16} /> Back to Login</Link>
  </VendorAuthShell>;

  return <VendorAuthShell wide>
    <div className="va-register">
      <aside className="va-intro">
        <VendorAuthBrand />
        <h2>Pharmacy Registration</h2>
        <p>Join Medby as a pharmacy vendor and start serving customers online.</p>
        <svg aria-hidden="true" className="va-shop" viewBox="0 0 200 150" xmlns="http://www.w3.org/2000/svg">
          <ellipse cx="100" cy="138" fill="#CFEBDD" rx="90" ry="9" />
          <rect fill="#fff" height="68" width="130" x="35" y="68" />
          <path d="M28 52 42 34h116l14 18Z" fill="#087F5B" />
          <path d="M28 52h18v10a9 9 0 0 1-18 0Zm36 0h18v10a9 9 0 0 1-18 0Zm36 0h18v10a9 9 0 0 1-18 0Zm36 0h18v10a9 9 0 0 1-18 0Z" fill="#16A06F" />
          <path d="M46 52h18v10a9 9 0 0 1-18 0Zm36 0h18v10a9 9 0 0 1-18 0Zm36 0h18v10a9 9 0 0 1-18 0Zm36 0h18v10a9 9 0 0 1-18 0Z" fill="#CFEBDD" />
          <circle cx="100" cy="30" fill="#fff" r="18" stroke="#087F5B" strokeWidth="4" />
          <path d="M100 20v20M90 30h20" stroke="#087F5B" strokeLinecap="round" strokeWidth="6" />
          <rect fill="#BFE0F0" height="36" rx="3" width="52" x="46" y="86" />
          <rect fill="#16A06F" height="52" rx="3" width="34" x="116" y="84" />
          <path d="M22 136c-14-10-12-30-2-36 4 12 10 20 2 36Zm156 0c14-10 12-30 2-36-4 12-10 20-2 36Z" fill="#7CCBA6" />
        </svg>
      </aside>

      <div className="va-main">
        <Link className="va-mobile-back" href="/vendor/login"><ArrowLeft size={18} /><span className="va-sr">Back to Login</span></Link>
        <div className="va-mobile-brand"><VendorAuthBrand /></div>
        <h1>Create Vendor Account</h1>
        <p className="va-lead">Provide your pharmacy and owner details.</p>
        {error && <div className="va-notice error" role="alert">{error}</div>}
        <form className="va-grid" noValidate onSubmit={submit}>
          <VendorAuthField autoComplete="organization" error={errors.businessName} icon={<Building2 size={18} />} label="Shop / Business Name" maxLength={180} onChange={(event) => set("businessName", event.target.value)} placeholder="Enter shop / business name" required value={form.businessName} />
          <VendorAuthField autoComplete="name" error={errors.ownerName} icon={<UserRound size={18} />} label="Owner Name" maxLength={120} onChange={(event) => set("ownerName", event.target.value)} placeholder="Enter owner name" required value={form.ownerName} />
          <VendorAuthField autoComplete="tel-national" error={errors.phone} hint={phoneRequired ? "You will confirm this number with an OTP after verifying your email." : "Optional while we test. You can add it later."} icon={<Smartphone size={18} />} inputMode="numeric" label="Phone" onChange={(event) => set("phone", digits(event.target.value))} optional={!phoneRequired} placeholder="10-digit mobile" prefix="+91" required={phoneRequired} value={form.phone} />
          <VendorAuthField error={errors.landline} icon={<Phone size={18} />} inputMode="numeric" label="Landline" onChange={(event) => set("landline", digits(event.target.value))} optional placeholder="10-digit landline" value={form.landline} />
          <VendorAuthField autoComplete="email" error={errors.email} icon={<Mail size={18} />} label="Email" maxLength={180} onChange={(event) => set("email", event.target.value)} placeholder="Enter email address" required type="email" value={form.email} />
          <VendorAuthField autoComplete="new-password" error={errors.password} hint="12+ characters with upper and lower case, a number and a symbol." icon={<Lock size={18} />} label="Password" onChange={(event) => set("password", event.target.value)} placeholder="Enter password" required type="password" value={form.password} />
          <VendorAuthField error={errors.gstNumber} icon={<ReceiptText size={18} />} label="GST No" maxLength={15} onChange={(event) => set("gstNumber", event.target.value.toUpperCase())} optional placeholder="Enter GST number" value={form.gstNumber} />

          <div className="va-next">
            <strong>After you verify your email</strong>
            <ul>
              {phoneRequired && <li><BadgeCheck aria-hidden="true" size={17} /> Confirm your phone with an OTP</li>}
              <li><FileText aria-hidden="true" size={17} /> Upload your drug licence (JPG, PNG, PDF, DOC, DOCX)</li>
              <li><MapPin aria-hidden="true" size={17} /> Add your address and location. The address is never shown to customers.</li>
            </ul>
          </div>

          <div className="va-actions">
            <Link className="va-outline" href="/vendor/login">Cancel</Link>
            <button className="va-primary" disabled={busy} type="submit">{busy ? "Submitting…" : "Register"}</button>
          </div>
        </form>
      </div>
    </div>
  </VendorAuthShell>;
}
