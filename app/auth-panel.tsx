"use client";

import { CustomerArt, RiderArt, VendorAuthBrand, VendorAuthField, VendorMailArt } from "./vendor-auth-ui";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { Bike, CheckCircle2, FileText, KeyRound, Lock, LogIn, LogOut, Mail, MailCheck, MapPin, MessageSquareText, ShieldCheck, Smartphone, Truck, UserRound } from "lucide-react";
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
  const [businessName] = useState("");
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
        if ((role === "customer" || (role === "vendor" && (phone || config?.phoneRequiredForVendors !== false))) && !/^\d{10}$/.test(phone)) throw new Error(`Enter the ${role}’s 10-digit mobile number`);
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
    return <div className={`va-page${role === "customer" ? " va-inline" : ""}`}><section className="va-card va-shared">
      <VendorAuthBrand label={role === "delivery" ? "Delivery Partner" : "Customer Account"} />
      <VendorMailArt />
      <h1>Registration Submitted!</h1>
      <p className="va-lead">{message || SAFE_EMAIL_REGISTRATION_NOTICE}</p>
      <button className="va-primary" onClick={() => { setRegistrationSubmitted(false); setMode("login"); setMessage(""); setError(""); }} type="button">Go to Login</button>
    </section></div>;
  }

  const resetAuthView = () => { setRegistrationSubmitted(false); setEmailVerificationPending(false); setMessage(""); setError(""); };
  const showVerifyPanel = emailVerificationPending && mode === "login";
  const isCustomer = role === "customer";
  const portalName = role === "admin" ? "Admin Portal" : role === "delivery" ? "Delivery Partner" : "Customer Account";
  const title = mode === "register"
    ? (isCustomer ? "Create Your Medby Account" : role === "delivery" ? "Create Your Password" : `Create ${role} account`)
    : isCustomer ? "Welcome Back!" : role === "admin" ? "Admin Login" : "Delivery Login";
  const lead = config?.localTestAuth ? "Sign in with a provisioned local test account."
    : role === "delivery" ? "Use the email your administrator added you with."
      : role === "admin" ? "Login to your Medby Admin Portal."
        : mode === "register" ? "Register with your email and mobile number." : "Sign in to your Medby account.";

  if (mode === "register" && (isCustomer || role === "delivery")) {
    return <div className={`va-page${isCustomer ? " va-inline" : ""}`}>
      <section className="va-card wide va-shared">
        <div className="va-register">
          <aside className="va-intro">
            <VendorAuthBrand label={portalName} />
            <h2>{isCustomer ? "Customer Registration" : "Rider Sign-up"}</h2>
            <p>{isCustomer ? "Join Medby and get your medicines from verified pharmacies near you." : "Set your password and start delivering medicines with Medby."}</p>
            {isCustomer ? <CustomerArt /> : <RiderArt />}
          </aside>
          <div className="va-main">
            <div className="va-mobile-brand"><VendorAuthBrand label={portalName} /></div>
            <h1>{title}</h1>
            <p className="va-lead">{isCustomer ? "Provide your details to create your account." : "Use the email your administrator added you with."}</p>
            {message && <div className="va-notice success" role="status">{message}</div>}{error && <div className="va-notice error" role="alert">{error}</div>}
            <form className="va-grid" onSubmit={submitEmail}>
              {isCustomer && <VendorAuthField autoComplete="name" icon={<UserRound size={18} />} label="Full Name" maxLength={120} onChange={(event) => setName(event.target.value)} placeholder="Enter your name" required value={name} />}
              {isCustomer && <VendorAuthField autoComplete="tel-national" hint="You will confirm this number with an OTP after verifying your email." icon={<Smartphone size={18} />} inputMode="numeric" label="Phone Number" maxLength={10} onChange={(event) => setPhone(event.target.value.replace(/\D/g, ""))} pattern="[0-9]{10}" placeholder="10-digit mobile number" prefix="+91" required value={phone} />}
              <VendorAuthField autoComplete="email" icon={<Mail size={18} />} label="Email" maxLength={180} onChange={(event) => setEmail(event.target.value)} placeholder="Enter email address" required type="email" value={email} />
              <VendorAuthField autoComplete="new-password" hint="At least 8 characters." icon={<Lock size={18} />} label="Password" minLength={8} onChange={(event) => setPassword(event.target.value)} placeholder="Enter password" required type="password" value={password} />
              <VendorAuthField autoComplete="new-password" icon={<ShieldCheck size={18} />} label="Confirm password" minLength={8} onChange={(event) => setConfirmPassword(event.target.value)} placeholder="Re-enter password" required type="password" value={confirmPassword} />

              <div className="va-next">
                <strong>After you verify your email</strong>
                <ul>{isCustomer ? <>
                  <li><Smartphone aria-hidden="true" size={17} /> Confirm your phone with an OTP</li>
                  <li><FileText aria-hidden="true" size={17} /> Upload a prescription when a medicine needs one</li>
                  <li><Truck aria-hidden="true" size={17} /> Order for home delivery or pickup</li>
                </> : <>
                  <li><LogIn aria-hidden="true" size={17} /> Log in with your email and new password</li>
                  <li><Bike aria-hidden="true" size={17} /> Go online to receive deliveries</li>
                  <li><MapPin aria-hidden="true" size={17} /> Allow location when you pick up and deliver</li>
                </>}</ul>
              </div>

              {isCustomer && <p className="va-agree">By registering you agree to our <a href="/terms" rel="noopener" target="_blank">Terms of Use</a> and <a href="/privacy" rel="noopener" target="_blank">Privacy Policy</a>.</p>}

              <div className="va-actions">
                <button className="va-outline" disabled={busy} onClick={() => { setMode("login"); resetAuthView(); }} type="button">{isCustomer ? "I have an account" : "I already have a password"}</button>
                <button className="va-primary" disabled={busy} type="submit">{busy ? "Please wait…" : isCustomer ? "Register" : "Create password"}</button>
              </div>
            </form>
          </div>
        </div>
      </section>
    </div>;
  }

  return <div className={`va-page${isCustomer ? " va-inline" : ""}`}>
    <section className="va-card va-shared">
      <VendorAuthBrand label={portalName} />
      <h1>{title}</h1>
      <p className="va-lead">{lead}</p>
      {config && !config.supabase.ready && <div className="va-tip"><KeyRound aria-hidden="true" size={24} /><p>{config?.localTestAuth ? "Use a provisioned local test account. No OTP or email is sent." : "Sign-in is not connected yet."}</p></div>}
      {!provisionedRole && !config?.localTestAuth && <div className="auth-switch"><button className={mode === "register" ? "active" : ""} onClick={() => { setMode("register"); setMethod("email"); resetAuthView(); }} type="button">Register</button><button className={mode === "login" ? "active" : ""} onClick={() => { setMode("login"); resetAuthView(); }} type="button">Login</button></div>}
      {!provisionedRole && !config?.localTestAuth && <div className="auth-switch compact"><button className={method === "email" ? "active" : ""} onClick={() => setMethod("email")} type="button"><MailCheck size={14} /> Email</button>{mode === "login" && <button className={method === "phone" ? "active" : ""} onClick={() => setMethod("phone")} type="button"><MessageSquareText size={14} /> Phone OTP</button>}</div>}
      {message && !showVerifyPanel && <div className="va-notice success" role="status">{message}</div>}{error && <div className="va-notice error" role="alert">{error}</div>}
      {provisionedRole || method === "email" ? <form className="va-form" onSubmit={submitEmail}>
        <VendorAuthField autoComplete="email" icon={<Mail size={18} />} label="Email address" onChange={(event) => setEmail(event.target.value)} placeholder="Email address" quiet required type="email" value={email} />
        <VendorAuthField autoComplete={mode === "login" ? "current-password" : "new-password"} icon={<Lock size={18} />} label="Password" minLength={8} onChange={(event) => setPassword(event.target.value)} placeholder="Password" quiet required type="password" value={password} />
        {isCustomer && mode === "login" && <button className="portal-link-button auth-forgot-password" disabled={busy} onClick={() => void sendPasswordReset()} type="button">Forgot Password?</button>}
        <button className="va-primary" disabled={busy} type="submit">{busy ? "Please wait…" : mode === "register" ? (isCustomer ? "Register" : role === "delivery" ? "Create password" : "Register and verify email") : "Login"}</button>
        {role === "delivery" && !config?.localTestAuth && <button className="portal-link-button" disabled={busy} onClick={() => { setMode(mode === "login" ? "register" : "login"); resetAuthView(); }} type="button">{mode === "login" ? "First time here? Create your password" : "I already have a password"}</button>}
      </form> : <div className="va-form">
        <VendorAuthField autoComplete="tel-national" icon={<Smartphone size={18} />} inputMode="numeric" label="Indian mobile number" maxLength={10} onChange={(event) => setPhone(event.target.value.replace(/\D/g, ""))} placeholder="10-digit mobile number" prefix="+91" quiet value={phone} />
        {!otpSent ? <button className="portal-primary wide" disabled={busy} onClick={() => void sendOtp()} type="button">{busy ? "Sending…" : "Send OTP"}</button> : <><label className="portal-field"><span>6-digit OTP *</span><OtpBoxInput disabled={busy} onChange={setOtp} value={otp} /></label><button className="portal-primary wide" disabled={busy || otp.length !== 6} onClick={() => void verifyOtp()} type="button">{busy ? "Verifying…" : "Verify and continue"}</button><button className="portal-link-button" disabled={busy} onClick={() => void sendOtp()} type="button">Resend OTP</button></>}
      </div>}
      {showVerifyPanel && <div className="va-tip"><MailCheck aria-hidden="true" size={24} /><div><p>{message}</p>
        <button className="va-outline" disabled={busy} onClick={() => void resendVerificationEmail()} type="button">{busy ? "Sending…" : "Resend Verification Link"}</button>
        <button className="va-text-link" onClick={() => setEmailVerificationPending(false)} type="button">Back to Login</button>
      </div></div>}
      {!showVerifyPanel && provisionedRole && <div className="va-tip"><ShieldCheck aria-hidden="true" size={24} /><p>{role === "delivery" ? "Your administrator adds you as a rider. Verify your email before you first log in." : "Only administrator accounts can open this portal."}</p></div>}
    </section>
  </div>;
}
