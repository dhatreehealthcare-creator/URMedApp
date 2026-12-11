"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, KeyRound, LogOut, MailCheck, MessageSquareText, ShieldCheck } from "lucide-react";
import { isRoleSessionAuthorized, type WorkspaceProfile, type WorkspaceRole } from "../lib/role-access";
import { isProviderIdentityConflict, SAFE_EMAIL_REGISTRATION_NOTICE, verifiedContactConflictMessage } from "../lib/auth-identity-messages";
import { customerVerificationReturnUrl, getCustomerOnboardingStatus } from "../lib/customer-registration";
import { vendorVerificationReturnUrl } from "../lib/vendor-registration-status";
import { inspectEmailVerificationReturn } from "../lib/vendor-verification-return";
import { AccountAccessPage } from "./account-access";
import { accountAccessPaths } from "../lib/account-access";
import { clearTestAccessToken, getAuthClient, getRuntimeConfig, getTestAccessToken, setTestAccessToken, type RuntimeConfig } from "./marketplace-client";

const roleLabels: Record<WorkspaceRole, string> = {
  customer: "Customer",
  vendor: "Vendor",
  admin: "Administrator",
  delivery: "Delivery agent",
};

function OtpBoxInput({ value, onChange, length = 6, disabled }: { value: string; onChange: (next: string) => void; length?: number; disabled?: boolean }) {
  const refs = useRef<Array<HTMLInputElement | null>>([]);
  const digits = Array.from({ length }, (_, index) => value[index] || "");
  return (
    <div className="otp-box-row" role="group" aria-label="6-digit verification code">
      {digits.map((digit, index) => (
        <input
          aria-label={`Digit ${index + 1}`}
          className="otp-box"
          disabled={disabled}
          inputMode="numeric"
          key={index}
          maxLength={1}
          onChange={(event) => {
            const raw = event.target.value.replace(/\D/g, "");
            if (!raw) { const next = digits.slice(); next[index] = ""; onChange(next.join("")); return; }
            if (raw.length > 1) {
              const next = value.split("");
              for (let i = 0; i < raw.length && index + i < length; i += 1) next[index + i] = raw[i];
              onChange(next.join("").slice(0, length));
              refs.current[Math.min(index + raw.length, length - 1)]?.focus();
              return;
            }
            const next = digits.slice(); next[index] = raw; onChange(next.join(""));
            if (index + 1 < length) refs.current[index + 1]?.focus();
          }}
          onKeyDown={(event) => { if (event.key === "Backspace" && !digits[index] && index > 0) refs.current[index - 1]?.focus(); }}
          onPaste={(event) => {
            const text = event.clipboardData.getData("text").replace(/\D/g, "");
            if (!text) return;
            event.preventDefault();
            const next = text.slice(0, length).split("");
            onChange(next.join("").slice(0, length));
            refs.current[Math.max(Math.min(next.length, length) - 1, 0)]?.focus();
          }}
          ref={(element) => { refs.current[index] = element; }}
          value={digit}
        />
      ))}
    </div>
  );
}

export async function signOutCurrentSession(): Promise<void> {
  const testToken = getTestAccessToken();
  if (testToken) {
    await fetch("/api/auth/local-test-login", {
      method: "DELETE", headers: { Authorization: `Bearer ${testToken}` }, cache: "no-store",
    }).catch(() => {});
    clearTestAccessToken();
  }
  const client = await getAuthClient();
  await client?.auth.signOut();
}

export function AuthPanel({ role, onProfileChange, hidden = false }: { role: WorkspaceRole; onProfileChange?: (profile: WorkspaceProfile | null) => void; hidden?: boolean }) {
  const provisionedRole = role === "admin" || role === "delivery";
  const mounted = useRef(false);
  const initializationStarted = useRef(false);
  const authSubscription = useRef<(() => void) | undefined>(undefined);
  const [config, setConfig] = useState<RuntimeConfig | null>(null);
  const [mode, setMode] = useState<"register" | "login">(provisionedRole ? "login" : "register");
  const [method, setMethod] = useState<"email" | "phone">("email");
  const [name, setName] = useState("");
  const [businessName, setBusinessName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [profile, setProfile] = useState<WorkspaceProfile | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [registrationSubmitted, setRegistrationSubmitted] = useState(false);
  const [emailVerificationPending, setEmailVerificationPending] = useState(false);

  const syncProfile = useCallback(async (accessToken: string, fallback?: Record<string, unknown>) => {
    let response = await fetch("/api/auth/profile", { headers: { Authorization: `Bearer ${accessToken}` }, cache: "no-store" });
    let payload = await response.json() as { profile?: WorkspaceProfile; error?: string };
    if (!payload.profile && fallback && !provisionedRole) {
      response = await fetch("/api/auth/profile", {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify(fallback),
      });
      payload = await response.json() as { profile?: WorkspaceProfile; error?: string };
    }
    if (!response.ok) throw new Error(payload.error || "Medby profile could not be loaded");
    if (!payload.profile) throw new Error(role === "delivery" ? "This email has not been added as a rider. Ask your administrator to add you." : `No live ${role} profile is linked to this provider account. Complete the required email/password registration first.`);
    const nextProfile = payload.profile ?? null;
    if (nextProfile && !isRoleSessionAuthorized(nextProfile, role)) throw new Error(`Sign in with an active ${role} account to continue`);
    setProfile(nextProfile);
    if (nextProfile?.phone) setPhone((current) => current || nextProfile.phone);
    onProfileChange?.(nextProfile);
  }, [onProfileChange, provisionedRole, role]);

  useEffect(() => {
    mounted.current = true;
    if (!initializationStarted.current) {
      initializationStarted.current = true;
      const callback = role === "customer" ? inspectEmailVerificationReturn(window.location.href) : { kind: "none" as const };
      if (callback.kind !== "none") window.history.replaceState({}, "", role === "customer" ? "/customer" : window.location.pathname);
      void getRuntimeConfig().then(async (value) => {
        if (!mounted.current) return;
        setConfig(value);
        if (value.localTestAuth && !value.supabase.ready) {
          setMode("login");
          const token = getTestAccessToken();
          if (token) {
            try { await syncProfile(token); }
            catch { clearTestAccessToken(); }
          }
        }
      }).catch((reason) => mounted.current && setError(reason instanceof Error ? reason.message : "Configuration unavailable"));
      void getAuthClient().then(async (client) => {
        if (!client) return;
        try {
          if (callback.kind === "provider_error" || callback.kind === "invalid") {
            throw new Error("This email verification link is invalid, expired, or has already been used. Sign in to request a new link.");
          }
          let session = (await client.auth.getSession()).data.session;
          if (callback.kind === "session") {
            const result = await client.auth.setSession({ access_token: callback.accessToken, refresh_token: callback.refreshToken });
            if (result.error) throw result.error;
            session = result.data.session;
          }
          if (session && mounted.current) {
            const { data: providerData, error: providerError } = await client.auth.getUser();
            if (providerError) throw providerError;
            const user = providerData.user;
            const metadata = user.user_metadata ?? {};
            if (callback.kind === "session" && (!user.email_confirmed_at || metadata.role !== "customer")) {
              throw new Error("This verification return does not belong to a customer email registration.");
            }
            const metadataPhone = String(metadata.phone ?? "").replace(/\D/g, "").slice(-10);
            if (metadataPhone) setPhone((current) => current || metadataPhone);
            const fallback = user.email && metadata.role === role && !provisionedRole ? {
              role,
              name: metadata.name || metadata.owner_name || user.email.split("@")[0] || "Medby user",
              businessName: metadata.business_name || "Pharmacy registration",
              phone: metadataPhone,
            } : undefined;
            await syncProfile(session.access_token, fallback);
            if (callback.kind === "session" && mounted.current) setMessage("Email verified. Now verify the registered mobile number to activate customer access.");
          }
        } catch (reason) {
          if (mounted.current) setError(reason instanceof Error ? reason.message : "Profile unavailable");
        }
        const { data } = client.auth.onAuthStateChange((_event, sessionValue) => {
          if (!mounted.current) return;
          if (!sessionValue) { setProfile(null); onProfileChange?.(null); }
        });
        authSubscription.current = () => data.subscription.unsubscribe();
      });
    }
    return () => {
      mounted.current = false;
      authSubscription.current?.();
      authSubscription.current = undefined;
    };
  }, [onProfileChange, provisionedRole, role, syncProfile]);

  const finishSignIn = async (accessToken: string, allowProfileCreation = false) => {
    await syncProfile(accessToken, allowProfileCreation && !provisionedRole ? { role, name: name || email.split("@")[0] || "Medby user", businessName, phone } : undefined);
    setMessage(`${roleLabels[role]} sign-in completed.`);
  };

  const submitEmail = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true); setError(""); setMessage("");
    try {
      if (config?.localTestAuth && !config.supabase.ready) {
        const response = await fetch("/api/auth/local-test-login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: email.trim(), password }),
          cache: "no-store",
        });
        const result = await response.json() as { token?: string; error?: string };
        if (!response.ok || !result.token) throw new Error(result.error || "Local test sign-in failed");
        setTestAccessToken(result.token);
        try { await finishSignIn(result.token); }
        catch (reason) { clearTestAccessToken(); throw reason; }
        setPassword("");
        return;
      }
      const client = await getAuthClient();
      if (!client) throw new Error("Authentication keys are not connected yet");
      if (mode === "register") {
        if (role !== "delivery" && !name.trim()) throw new Error("Name is required");
        if (role === "vendor" && !businessName.trim()) throw new Error("Shop or business name is required");
        if ((role === "vendor" || role === "customer") && !/^\d{10}$/.test(phone)) throw new Error(`Enter the ${role}’s 10-digit mobile number`);
        if (role === "customer" && password !== confirmPassword) throw new Error("Password and confirmation must match");
        if (role === "delivery" && password !== confirmPassword) throw new Error("Password and confirmation must match");
        const emailRedirectTo = role === "vendor"
          ? vendorVerificationReturnUrl(window.location.origin)
          : role === "customer" ? customerVerificationReturnUrl(window.location.origin) : window.location.origin;
        const { data, error: authError } = await client.auth.signUp({
          email: email.trim(), password,
          options: { emailRedirectTo, data: { role, name: name.trim(), owner_name: name.trim(), business_name: businessName.trim(), phone } },
        });
        if (authError && isProviderIdentityConflict(authError)) {
          setMessage(SAFE_EMAIL_REGISTRATION_NOTICE);
          return;
        }
        if (authError) throw authError;
        if (data.session) await finishSignIn(data.session.access_token, true);
        else { setMessage(SAFE_EMAIL_REGISTRATION_NOTICE); setRegistrationSubmitted(true); }
      } else {
        const { data, error: authError } = await client.auth.signInWithPassword({ email: email.trim(), password });
        if (authError && /email not confirmed/i.test(authError.message)) {
          const emailRedirectTo = role === "vendor"
            ? vendorVerificationReturnUrl(window.location.origin)
            : role === "customer" ? customerVerificationReturnUrl(window.location.origin) : window.location.origin;
          const { error: resendError } = await client.auth.resend({ type: "signup", email: email.trim(), options: { emailRedirectTo } });
          if (resendError) throw resendError;
          setMessage("Email is not verified. A new secure verification link has been sent.");
          setEmailVerificationPending(true);
          return;
        }
        if (authError) throw authError;
        await finishSignIn(data.session.access_token);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Authentication failed");
    } finally { setBusy(false); }
  };

  const resendVerificationEmail = async () => {
    setBusy(true); setError("");
    try {
      const client = await getAuthClient();
      if (!client) throw new Error("Authentication keys are not connected yet");
      const emailRedirectTo = role === "vendor"
        ? vendorVerificationReturnUrl(window.location.origin)
        : role === "customer" ? customerVerificationReturnUrl(window.location.origin) : window.location.origin;
      const { error: resendError } = await client.auth.resend({ type: "signup", email: email.trim(), options: { emailRedirectTo } });
      if (resendError) throw resendError;
      setMessage("Email is not verified. A new secure verification link has been sent.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "The verification email could not be resent"); }
    finally { setBusy(false); }
  };

  const sendPasswordReset = async () => {
    setBusy(true); setError(""); setMessage("");
    try {
      if (!email.trim()) throw new Error("Enter your account email first, then request a reset link");
      const client = await getAuthClient();
      if (!client) throw new Error("Authentication keys are not connected yet");
      // The link must open the page that can set a new password.
      const redirectTo = role === "customer" || role === "vendor" ? new URL(accountAccessPaths(role).resetPassword, window.location.origin).toString() : window.location.origin;
      const { error: resetError } = await client.auth.resetPasswordForEmail(email.trim(), { redirectTo });
      if (resetError) throw resetError;
      setMessage("If an account exists for that email, a password reset link has been sent.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "The password reset email could not be sent"); }
    finally { setBusy(false); }
  };

  const sendOtp = async () => {
    setBusy(true); setError(""); setMessage("");
    try {
      if (!/^\d{10}$/.test(phone)) throw new Error("Enter a valid 10-digit Indian mobile number");
      if (mode === "register") throw new Error(`Create the ${role} email and password account first, then verify its mobile number during onboarding`);
      const client = await getAuthClient();
      if (!client) throw new Error("OTP keys are not connected yet");
      const { error: authError } = await client.auth.signInWithOtp({
        phone: `+91${phone}`,
        options: { shouldCreateUser: false },
      });
      if (authError) throw authError;
      setOtpSent(true); setMessage("OTP sent. Enter the 6-digit code to verify this phone.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "OTP could not be sent"); }
    finally { setBusy(false); }
  };

  const verifyOtp = async () => {
    setBusy(true); setError("");
    try {
      const client = await getAuthClient();
      if (!client) throw new Error("OTP keys are not connected yet");
      const { data, error: authError } = await client.auth.verifyOtp({ phone: `+91${phone}`, token: otp, type: "sms" });
      if (authError) throw authError;
      if (!data.session) throw new Error("OTP verification did not create a session");
      await finishSignIn(data.session.access_token);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "OTP verification failed"); }
    finally { setBusy(false); }
  };

  const sendCustomerPhoneVerification = async () => {
    setBusy(true); setError(""); setMessage("");
    try {
      if (profile?.role !== "customer" || !profile.emailVerified) throw new Error("Verify the customer account email before verifying its mobile number");
      if (!/^\d{10}$/.test(phone)) throw new Error("Enter the required 10-digit Indian mobile number");
      const client = await getAuthClient();
      if (!client) throw new Error("OTP keys are not connected yet");
      const { error: updateError } = await client.auth.updateUser({ phone: `+91${phone}` });
      if (updateError && isProviderIdentityConflict(updateError)) throw new Error(verifiedContactConflictMessage("phone"));
      if (updateError) throw updateError;
      setOtpSent(true);
      setMessage("A 6-digit verification code was sent to the registered mobile number.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Phone verification could not be started"); }
    finally { setBusy(false); }
  };

  const confirmCustomerPhoneVerification = async () => {
    setBusy(true); setError(""); setMessage("");
    try {
      if (profile?.role !== "customer" || !profile.emailVerified) throw new Error("A verified customer email session is required");
      if (!/^\d{10}$/.test(phone) || !/^\d{6}$/.test(otp)) throw new Error("Enter the 10-digit mobile number and 6-digit OTP");
      const client = await getAuthClient();
      if (!client) throw new Error("OTP keys are not connected yet");
      const { error: verifyError } = await client.auth.verifyOtp({ phone: `+91${phone}`, token: otp, type: "phone_change" });
      if (verifyError) throw verifyError;
      const session = (await client.auth.getSession()).data.session;
      if (!session) throw new Error("The customer session expired. Sign in again before verifying the phone.");
      await syncProfile(session.access_token);
      setOtp(""); setOtpSent(false);
      setMessage("Mobile number verified. Customer ordering access is now active.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Phone verification failed"); }
    finally { setBusy(false); }
  };

  const signOut = async () => {
    await signOutCurrentSession();
    setProfile(null); onProfileChange?.(null); setMessage("Signed out securely.");
  };

  if (hidden) return <div className="auth-panel-hidden" aria-hidden="true" />;

  if (profile) {
    const vendorState = profile.role === "vendor" ? profile.vendorAccessStatus : null;
    const customerState = profile.role === "customer" ? getCustomerOnboardingStatus(profile) : null;
    return <section className={`auth-live-card ${customerState && customerState !== "operational" ? "customer-onboarding-card" : ""}`}><span><CheckCircle2 size={28} /></span><div><small>AUTHENTICATED {profile.role.toUpperCase()}</small><h3>{profile.name}</h3><p>{profile.email || profile.phone} · Account {profile.status}</p>{(profile.role === "vendor" || profile.role === "customer") && <div className="identity-state-list"><span className={profile.emailVerified ? "complete" : "pending"}>{profile.emailVerified ? "Email verified" : "Email verification pending"}</span><span className={profile.phoneVerified ? "complete" : "pending"}>{profile.phoneVerified ? "Phone verified" : "Phone verification pending"}</span>{profile.role === "vendor" ? <span className={vendorState === "operational" ? "complete" : "pending"}>{vendorState === "registration_draft" ? "Registration draft" : vendorState === "review_pending" ? "Registration submitted · administrator review pending" : vendorState === "operational" ? "Operational access approved" : "Identity verification incomplete"}</span> : <span className={customerState === "operational" ? "complete" : "pending"}>{customerState === "operational" ? "Customer access active" : "Customer access restricted"}</span>}</div>}{profile.role === "vendor" && <a className="auth-status-link" href="/vendor/registration/status">View detailed registration status</a>}{customerState && customerState !== "operational" && <div className="customer-verification-step"><strong>{customerState === "email_pending" ? "Verify the account email first" : "Verify your mobile number"}</strong><p>{customerState === "email_pending" ? "Open the secure verification email, then return and sign in. Mobile OTP verification becomes available only after the provider confirms the email." : "Customer ordering and account operations stay locked until the required mobile OTP is confirmed on this same email/password account."}</p>{message && <div className="auth-message success">{message}</div>}{error && <div className="auth-message error">{error}</div>}{customerState === "phone_pending" && <div className="customer-phone-verification"><label className="portal-field"><span>10-digit mobile number *</span><div className="phone-entry"><b>+91</b><input inputMode="numeric" maxLength={10} onChange={(event) => setPhone(event.target.value.replace(/\D/g, ""))} pattern="[0-9]{10}" required value={phone} /></div></label>{!otpSent ? <button className="portal-primary" disabled={busy} onClick={() => void sendCustomerPhoneVerification()} type="button">{busy ? "Sending…" : "Send mobile OTP"}</button> : <><label className="portal-field"><span>6-digit OTP *</span><OtpBoxInput disabled={busy} onChange={setOtp} value={otp} /></label><button className="portal-primary" disabled={busy || otp.length !== 6} onClick={() => void confirmCustomerPhoneVerification()} type="button">{busy ? "Verifying…" : "Verify mobile and activate"}</button><button className="portal-link-button" disabled={busy} onClick={() => void sendCustomerPhoneVerification()} type="button">Resend OTP</button></>}</div>}</div>}</div><button onClick={() => void signOut()} type="button"><LogOut size={16} /> Sign out</button></section>;
  }

  // Vendors use the standalone login screen; registration lives at /vendor/register.
  // Local test sign-in (no identity provider) keeps the simple form below.
  if (role === "vendor" && !config?.localTestAuth) {
    return <>{error && <div className="auth-message error" role="alert">{error}</div>}<AccountAccessPage embedded mode="login" role="vendor" /></>;
  }

  if (registrationSubmitted) {
    return <section className="portal-panel auth-panel-live auth-success-panel">
      <div className="auth-success-icon"><CheckCircle2 size={48} /></div>
      <h2>Registration submitted</h2>
      <p>{message || SAFE_EMAIL_REGISTRATION_NOTICE}</p>
      <button className="portal-primary wide" onClick={() => { setRegistrationSubmitted(false); setMode("login"); setMessage(""); setError(""); }} type="button">Go to Login</button>
    </section>;
  }

  const resetAuthView = () => { setRegistrationSubmitted(false); setEmailVerificationPending(false); setMessage(""); setError(""); };
  const showVerifyPanel = emailVerificationPending && mode === "login";
  const isCustomer = role === "customer";
  const showCustomerRegisterAside = isCustomer && mode === "register" && !provisionedRole && !config?.localTestAuth;
  const showCustomerLoginAside = isCustomer && mode === "login" && !provisionedRole && !config?.localTestAuth && !showVerifyPanel;

  return <section className={`portal-panel auth-panel-live${showVerifyPanel ? " auth-panel-split" : ""}${showCustomerRegisterAside || showCustomerLoginAside ? " auth-panel-split customer-register-split" : ""}`}>
    {showCustomerRegisterAside && <CustomerRegisterAside />}
    {showCustomerLoginAside && <CustomerLoginAside />}
    <div className="auth-panel-primary">
      <div className="portal-panel-heading"><div>{!isCustomer && <span className="portal-kicker">LIVE {role.toUpperCase()} ACCESS</span>}<h2>{mode === "register" ? (isCustomer ? "Create Your Medby Account" : `Create ${role} account`) : isCustomer ? "Welcome Back!" : `${roleLabels[role]} login`}</h2>{isCustomer && mode === "login" ? <p>Sign in to your Medby account</p> : !isCustomer && <p>{config?.localTestAuth ? "Sign in with a provisioned local test account." : role === "delivery" ? "Use the email your administrator added you with." : provisionedRole ? `${roleLabels[role]} access requires a pre-provisioned active profile. Public registration cannot create this role.` : "Supabase secures the account, Twilio sends phone OTPs, and verified email links return the user to Medby."}</p>}</div><ShieldCheck size={23} /></div>
      {!config?.supabase.ready && <div className="integration-warning"><KeyRound size={18} /><span><strong>{config?.localTestAuth ? "Local test account access" : "Private integration setup"}</strong><small>{config?.localTestAuth ? "Use a provisioned local test account. No OTP or email is sent." : "The screens are ready. Connect the test keys to send real OTPs and verification emails."}</small></span></div>}
      {!provisionedRole && !config?.localTestAuth && <div className="auth-switch"><button className={mode === "register" ? "active" : ""} onClick={() => { setMode("register"); setMethod("email"); resetAuthView(); }} type="button">Register</button><button className={mode === "login" ? "active" : ""} onClick={() => { setMode("login"); resetAuthView(); }} type="button">Login</button></div>}
      {!provisionedRole && !config?.localTestAuth && <div className="auth-switch compact"><button className={method === "email" ? "active" : ""} onClick={() => setMethod("email")} type="button"><MailCheck size={14} /> Email</button>{mode === "login" && <button className={method === "phone" ? "active" : ""} onClick={() => setMethod("phone")} type="button"><MessageSquareText size={14} /> Phone OTP</button>}</div>}
      {message && !showVerifyPanel && <div className="auth-message success">{message}</div>}{error && <div className="auth-message error">{error}</div>}
      {provisionedRole || method === "email" ? <form className="portal-form-grid one" onSubmit={submitEmail}>
        {mode === "register" && role !== "delivery" && <><label className="portal-field"><span>{role === "vendor" ? "Owner name" : "Full Name"} *</span><input autoComplete="name" onChange={(event) => setName(event.target.value)} required value={name} /></label>{role === "vendor" && <label className="portal-field"><span>Shop / business name *</span><input onChange={(event) => setBusinessName(event.target.value)} required value={businessName} /></label>}{(role === "vendor" || role === "customer") && <label className="portal-field"><span>{isCustomer ? "Phone Number" : "10-digit mobile number"} *</span><div className="phone-entry"><b>+91</b><input autoComplete="tel" inputMode="numeric" maxLength={10} onChange={(event) => setPhone(event.target.value.replace(/\D/g, ""))} pattern="[0-9]{10}" placeholder={isCustomer ? "10-digit mobile number" : undefined} required value={phone} /></div></label>}</>}
        <label className="portal-field"><span>Email *</span><input autoComplete="email" onChange={(event) => setEmail(event.target.value)} required type="email" value={email} /></label>
        <label className="portal-field"><span>Password *</span><input autoComplete={mode === "login" ? "current-password" : "new-password"} minLength={8} onChange={(event) => setPassword(event.target.value)} required type="password" value={password} /></label>
        {mode === "register" && role === "customer" && <label className="portal-field"><span>Confirm password *</span><input autoComplete="new-password" minLength={8} onChange={(event) => setConfirmPassword(event.target.value)} required type="password" value={confirmPassword} /></label>}
        {mode === "register" && role === "delivery" && <label className="portal-field"><span>Confirm password *</span><input autoComplete="new-password" minLength={8} onChange={(event) => setConfirmPassword(event.target.value)} required type="password" value={confirmPassword} /></label>}
        {isCustomer && mode === "login" && <button className="portal-link-button auth-forgot-password" disabled={busy} onClick={() => void sendPasswordReset()} type="button">Forgot Password?</button>}
        <button className="portal-primary wide" disabled={busy} type="submit">{busy ? "Please wait…" : mode === "register" ? (isCustomer ? "Register" : role === "delivery" ? "Create password" : "Register and verify email") : "Sign in securely"}</button>
        {role === "delivery" && !config?.localTestAuth && <button className="portal-link-button" disabled={busy} onClick={() => { setMode(mode === "login" ? "register" : "login"); resetAuthView(); }} type="button">{mode === "login" ? "First time here? Create your password" : "I already have a password"}</button>}
      </form> : <div className="portal-form-grid one">
        <label className="portal-field"><span>Indian mobile number *</span><div className="phone-entry"><b>+91</b><input inputMode="numeric" maxLength={10} onChange={(event) => setPhone(event.target.value.replace(/\D/g, ""))} value={phone} /></div></label>
        {!otpSent ? <button className="portal-primary wide" disabled={busy} onClick={() => void sendOtp()} type="button">{busy ? "Sending…" : "Send OTP"}</button> : <><label className="portal-field"><span>6-digit OTP *</span><OtpBoxInput disabled={busy} onChange={setOtp} value={otp} /></label><button className="portal-primary wide" disabled={busy || otp.length !== 6} onClick={() => void verifyOtp()} type="button">{busy ? "Verifying…" : "Verify and continue"}</button><button className="portal-link-button" disabled={busy} onClick={() => void sendOtp()} type="button">Resend OTP</button></>}
      </div>}
    </div>
    {showVerifyPanel && <div className="auth-verify-panel">
      <MailCheck size={32} />
      <h3>Email Verification Required</h3>
      <p>{message}</p>
      <button className="portal-primary wide" disabled={busy} onClick={() => void resendVerificationEmail()} type="button">{busy ? "Sending…" : "Resend Verification Link"}</button>
      <button className="portal-link-button" onClick={() => setEmailVerificationPending(false)} type="button">Back to Login</button>
    </div>}
  </section>;
}

const CUSTOMER_REGISTER_BENEFITS = [
  "Order medicines online",
  "Upload prescriptions securely",
  "Choose pickup or home delivery",
  "Track your purchases",
  "Set pill reminders",
];

function CustomerRegisterAside() {
  return <div className="auth-verify-panel customer-register-aside">
    <svg aria-hidden="true" className="customer-register-illustration" viewBox="0 0 160 140" xmlns="http://www.w3.org/2000/svg">
      <ellipse cx="80" cy="122" fill="#E8F5EF" rx="62" ry="12" />
      <rect fill="#087F5B" height="70" rx="14" width="46" x="40" y="38" />
      <rect fill="#ffffff" height="14" rx="4" width="46" x="40" y="38" />
      <rect fill="#ffffff" height="42" opacity=".92" rx="6" width="30" x="48" y="60" />
      <path d="M63 68v26M50 81h26" stroke="#087F5B" strokeLinecap="round" strokeWidth="5" />
      <circle cx="112" cy="54" fill="#102A43" opacity=".08" r="20" />
      <path d="M104 54a8 8 0 1 1 16 0 8 8 0 0 1-16 0Z" fill="#D97706" opacity=".85" />
      <rect fill="#102A43" height="4" opacity=".15" rx="2" width="30" x="22" y="26" />
    </svg>
    <h3>Create Your Medby Account</h3>
    <ul className="customer-register-benefits">
      {CUSTOMER_REGISTER_BENEFITS.map((item) => <li key={item}><CheckCircle2 size={16} /> {item}</li>)}
    </ul>
  </div>;
}

function CustomerLoginAside() {
  return <div className="auth-verify-panel customer-register-aside">
    <svg aria-hidden="true" className="customer-register-illustration" viewBox="0 0 160 140" xmlns="http://www.w3.org/2000/svg">
      <ellipse cx="80" cy="122" fill="#E8F5EF" rx="62" ry="12" />
      <rect fill="#102A43" height="46" rx="6" width="84" x="38" y="46" />
      <rect fill="#ffffff" height="36" rx="3" width="74" x="43" y="51" />
      <rect fill="#102A43" height="6" rx="3" width="100" x="30" y="92" />
      <rect fill="#087F5B" height="30" rx="8" width="26" x="96" y="70" />
      <path d="M103 78h12M103 84h12" stroke="#ffffff" strokeLinecap="round" strokeWidth="3" />
      <circle cx="109" cy="104" fill="#D97706" opacity=".85" r="6" />
    </svg>
    <h3>Welcome Back!</h3>
    <ul className="customer-register-benefits">
      {CUSTOMER_REGISTER_BENEFITS.map((item) => <li key={item}><CheckCircle2 size={16} /> {item}</li>)}
    </ul>
  </div>;
}
