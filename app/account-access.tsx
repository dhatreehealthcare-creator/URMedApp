"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, KeyRound, LogIn, LogOut, Lock, Mail, MailCheck, RotateCw, ShieldCheck } from "lucide-react";
import {
  accountAccessPaths,
  accountPasswordPolicyMessage,
  GENERIC_LOGIN_FAILURE,
  GENERIC_PASSWORD_RECOVERY_NOTICE,
  GENERIC_RECOVERY_LINK_ERROR,
  GENERIC_VERIFICATION_RESEND_NOTICE,
  inspectAccountRecoveryReturn,
  postLoginPath,
  type AccountAccessMode,
  type PublicAccountRole,
} from "../lib/account-access";
import { customerVerificationReturnUrl } from "../lib/customer-registration";
import { vendorVerificationReturnUrl } from "../lib/vendor-registration-status";
import { vendorVerificationProfileSeed, type VendorVerificationUser } from "../lib/vendor-verification-return";
import type { WorkspaceProfile } from "../lib/role-access";
import { getAuthClient } from "./marketplace-client";
import { BrandLogo } from "./brand-logo";
import { useResendCooldown, VendorAuthBrand, VendorAuthField, VendorAuthShell, VendorMailArt } from "./vendor-auth-ui";

type Notice = { tone: "success" | "error"; message: string } | null;

const CONNECTION_FAILURE = "We could not reach the sign-in service. Check your connection and try again.";

/** A network or provider outage, as opposed to an answer about the account. */
function isConnectionFailure(error: { name?: string; status?: number } | null | undefined) {
  return Boolean(error && (error.name === "AuthRetryableFetchError" || (error.status ?? 0) >= 500));
}

async function activeProfile(accessToken: string) {
  const response = await fetch("/api/auth/profile", {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store",
  });
  const payload = await response.json() as { profile?: WorkspaceProfile | null };
  return response.ok ? payload.profile ?? null : null;
}

/** A verified vendor whose email link never finished still gets their account record on first login. */
async function createVerifiedVendorProfile(accessToken: string, user: VendorVerificationUser) {
  const seed = vendorVerificationProfileSeed(user);
  if (!seed) return null;
  const response = await fetch("/api/auth/profile", {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(seed),
  });
  const payload = await response.json() as { profile?: WorkspaceProfile | null };
  return response.ok ? payload.profile ?? null : null;
}

export function AccountAccessPage({ role, mode, embedded = false }: { role: PublicAccountRole; mode: AccountAccessMode; embedded?: boolean }) {
  const paths = accountAccessPaths(role);
  const mounted = useRef(false);
  const recoveryStarted = useRef(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(mode === "sign-out" || mode === "reset-password");
  const [recoveryReady, setRecoveryReady] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [otherEmail, setOtherEmail] = useState(false);
  const cooldown = useResendCooldown();

  useEffect(() => {
    mounted.current = true;
    if (mode === "sign-out") {
      void getAuthClient().then(async (client) => {
        if (!client) throw new Error("Authentication keys are not connected yet");
        const result = await client.auth.signOut();
        if (result.error) throw result.error;
        if (mounted.current) { setSignedOut(true); setBusy(false); }
      }).catch(() => {
        if (mounted.current) {
          setNotice({ tone: "error", message: "Sign-out could not be confirmed. Close this browser session or try again when authentication is available." });
          setBusy(false);
        }
      });
    }
    if (mode === "reset-password" && !recoveryStarted.current) {
      recoveryStarted.current = true;
      const inspection = inspectAccountRecoveryReturn(window.location.href);
      window.history.replaceState({}, "", paths.resetPassword);
      void (async () => {
        try {
          if (inspection.kind === "provider_error" || inspection.kind === "invalid") throw new Error(GENERIC_RECOVERY_LINK_ERROR);
          const client = await getAuthClient();
          if (!client) throw new Error("Authentication keys are not connected yet");
          if (inspection.kind !== "session") throw new Error(GENERIC_RECOVERY_LINK_ERROR);
          const result = await client.auth.setSession({ access_token: inspection.accessToken, refresh_token: inspection.refreshToken });
          if (result.error) throw result.error;
          const session = result.data.session;
          if (!session) throw new Error(GENERIC_RECOVERY_LINK_ERROR);
          const profile = await activeProfile(session.access_token);
          if (!profile || profile.role !== role || profile.status !== "active") {
            await client.auth.signOut();
            throw new Error(GENERIC_RECOVERY_LINK_ERROR);
          }
          if (mounted.current) setRecoveryReady(true);
        } catch (reason) {
          if (mounted.current) setNotice({ tone: "error", message: reason instanceof Error && /not connected/i.test(reason.message) ? reason.message : GENERIC_RECOVERY_LINK_ERROR });
        } finally {
          if (mounted.current) setBusy(false);
        }
      })();
    }
    return () => { mounted.current = false; };
  }, [mode, paths.resetPassword, role]);

  const submitLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true); setNotice(null);
    try {
      const client = await getAuthClient();
      if (!client) throw new Error("Authentication keys are not connected yet");
      const result = await client.auth.signInWithPassword({ email: email.trim(), password });
      if (result.error || !result.data.session) {
        if (isConnectionFailure(result.error)) throw new Error(CONNECTION_FAILURE);
        if (/email not confirmed/i.test(result.error?.message ?? "")) {
          // An unverified account gets a fresh link straight away. A provider
          // rate limit is not fatal: the pending screen offers resend again.
          const emailRedirectTo = role === "vendor" ? vendorVerificationReturnUrl(window.location.origin) : customerVerificationReturnUrl(window.location.origin);
          await client.auth.resend({ type: "signup", email: email.trim(), options: { emailRedirectTo } }).catch(() => {});
          sessionStorage.setItem(`urmed_pending_verification_${role}`, email.trim().toLowerCase());
          window.location.assign(paths.verificationPending);
          return;
        }
        throw new Error(GENERIC_LOGIN_FAILURE);
      }
      let profile = await activeProfile(result.data.session.access_token);
      if (!profile && role === "vendor") profile = await createVerifiedVendorProfile(result.data.session.access_token, result.data.user);
      const destination = profile ? postLoginPath(role, profile) : null;
      if (!destination) {
        await client.auth.signOut();
        throw new Error(GENERIC_LOGIN_FAILURE);
      }
      if (!profile?.emailVerified) {
        sessionStorage.setItem(`urmed_pending_verification_${role}`, email.trim().toLowerCase());
        await client.auth.signOut();
      }
      window.location.assign(destination);
    } catch (reason) {
      const message = reason instanceof Error && (/not connected/i.test(reason.message) || reason.message === CONNECTION_FAILURE) ? reason.message : GENERIC_LOGIN_FAILURE;
      setNotice({ tone: "error", message });
    } finally { setBusy(false); }
  };

  const resendVerification = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true); setNotice(null);
    try {
      const client = await getAuthClient();
      if (!client) throw new Error("Authentication keys are not connected yet");
      const emailRedirectTo = role === "vendor"
        ? vendorVerificationReturnUrl(window.location.origin)
        : customerVerificationReturnUrl(window.location.origin);
      const result = await client.auth.resend({ type: "signup", email: email.trim(), options: { emailRedirectTo } });
      if (isConnectionFailure(result.error)) { setNotice({ tone: "error", message: CONNECTION_FAILURE }); return; }
      sessionStorage.setItem(`urmed_pending_verification_${role}`, email.trim().toLowerCase());
      setOtherEmail(false);
      cooldown.start();
      setNotice({ tone: "success", message: GENERIC_VERIFICATION_RESEND_NOTICE });
    } catch (reason) {
      if (reason instanceof Error && /not connected/i.test(reason.message)) setNotice({ tone: "error", message: reason.message });
      else setNotice({ tone: "success", message: GENERIC_VERIFICATION_RESEND_NOTICE });
    } finally { setBusy(false); }
  };

  const requestRecovery = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true); setNotice(null);
    try {
      const client = await getAuthClient();
      if (!client) throw new Error("Authentication keys are not connected yet");
      const result = await client.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: new URL(paths.resetPassword, window.location.origin).toString(),
      });
      if (isConnectionFailure(result.error)) { setNotice({ tone: "error", message: CONNECTION_FAILURE }); return; }
      cooldown.start();
      setNotice({ tone: "success", message: GENERIC_PASSWORD_RECOVERY_NOTICE });
    } catch (reason) {
      if (reason instanceof Error && /not connected/i.test(reason.message)) setNotice({ tone: "error", message: reason.message });
      else setNotice({ tone: "success", message: GENERIC_PASSWORD_RECOVERY_NOTICE });
    } finally { setBusy(false); }
  };

  const resetPassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true); setNotice(null);
    try {
      const policyError = accountPasswordPolicyMessage(password);
      if (policyError) throw new Error(policyError);
      if (password !== confirmPassword) throw new Error("The new password and confirmation do not match");
      const client = await getAuthClient();
      if (!client) throw new Error("Authentication keys are not connected yet");
      const result = await client.auth.updateUser({ password });
      if (result.error) throw new Error(GENERIC_RECOVERY_LINK_ERROR);
      await client.auth.signOut();
      setRecoveryReady(false);
      setPassword(""); setConfirmPassword("");
      setNotice({ tone: "success", message: "Password changed. Sign in again with the new password." });
    } catch (reason) {
      const safeMessages = new Set([
        "The new password must contain at least 12 characters",
        "Use uppercase, lowercase, a number and a symbol in the new password",
        "The new password and confirmation do not match",
        "Authentication keys are not connected yet",
      ]);
      const message = reason instanceof Error && safeMessages.has(reason.message) ? reason.message : GENERIC_RECOVERY_LINK_ERROR;
      setNotice({ tone: "error", message });
    } finally { setBusy(false); }
  };

  useEffect(() => {
    if (mode !== "verification-pending") return;
    const stored = sessionStorage.getItem(`urmed_pending_verification_${role}`) ?? "";
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (stored) setEmail(stored);
  }, [mode, role]);

  const Icon = mode === "login" ? LogIn : mode === "verification-pending" ? MailCheck : mode === "sign-out" ? LogOut : KeyRound;

  if (role === "customer") {
    const heading = mode === "login" ? "Welcome back"
      : mode === "verification-pending" ? "Verify your email"
        : mode === "forgot-password" ? "Forgot your password?"
          : mode === "reset-password" ? "Set a new password"
            : "You have been signed out";
    const lead = mode === "login" ? "Sign in to order medicines, track deliveries and manage your prescriptions."
      : mode === "verification-pending" ? "Enter the email you registered with and we will send the verification link again."
        : mode === "forgot-password" ? "Enter your account email and we will send you a link to reset your password."
          : mode === "reset-password" ? "Choose a strong password you have not used before."
            : busy ? "Signing you out…" : signedOut ? "You have been signed out on this device." : "Sign-out finished.";
    return <main className="ca-page">
      <header className="ca-top">
        <Link aria-label="Medby home" className="ca-logo" href="/"><BrandLogo /></Link>
        <Link className="ca-home" href="/"><ArrowLeft size={16} /> Back to store</Link>
      </header>
      <section className="ca-shell">
        <aside className="ca-side" aria-hidden="true">
          <h2>Your neighbourhood pharmacy, online</h2>
          <ul>
            <li><ShieldCheck size={18} /> Genuine medicines from verified pharmacies</li>
            <li><MailCheck size={18} /> Upload prescriptions securely</li>
            <li><KeyRound size={18} /> Pickup or home delivery</li>
          </ul>
        </aside>
        <div className="ca-card">
          <span className="ca-icon"><Icon size={26} /></span>
          <h1>{heading}</h1>
          <p className="ca-lead">{lead}</p>
          {notice && <div className={`ca-notice ${notice.tone}`} role={notice.tone === "error" ? "alert" : "status"}>{notice.message}</div>}

          {mode === "login" && <form className="ca-form" onSubmit={submitLogin}>
            <label><span>Email</span><input autoComplete="email" onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" required type="email" value={email} /></label>
            <label><span>Password</span><input autoComplete="current-password" onChange={(event) => setPassword(event.target.value)} placeholder="Your password" required type="password" value={password} /></label>
            <Link className="ca-forgot" href={paths.forgotPassword}>Forgot password?</Link>
            <button className="ca-primary" disabled={busy} type="submit">{busy ? "Signing in…" : "Sign in"}</button>
          </form>}

          {mode === "verification-pending" && <form className="ca-form" onSubmit={resendVerification}>
            <label><span>Registered email</span><input autoComplete="email" onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" required type="email" value={email} /></label>
            <button className="ca-primary" disabled={busy} type="submit">{busy ? "Sending…" : "Resend verification email"}</button>
          </form>}

          {mode === "forgot-password" && <form className="ca-form" onSubmit={requestRecovery}>
            <label><span>Account email</span><input autoComplete="email" onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" required type="email" value={email} /></label>
            <button className="ca-primary" disabled={busy} type="submit">{busy ? "Sending…" : "Send reset link"}</button>
          </form>}

          {mode === "reset-password" && recoveryReady && <form className="ca-form" onSubmit={resetPassword}>
            <label><span>New password</span><input autoComplete="new-password" minLength={12} onChange={(event) => setPassword(event.target.value)} required type="password" value={password} /><small>At least 12 characters with upper and lower case, a number and a symbol.</small></label>
            <label><span>Confirm new password</span><input autoComplete="new-password" minLength={12} onChange={(event) => setConfirmPassword(event.target.value)} required type="password" value={confirmPassword} /></label>
            <button className="ca-primary" disabled={busy} type="submit">{busy ? "Saving…" : "Change password"}</button>
          </form>}

          {mode === "reset-password" && busy && <p className="ca-hint">Checking your reset link…</p>}
          {mode === "sign-out" && !busy && <Link className="ca-primary ca-linkbtn" href={paths.login}>Sign in again</Link>}

          <div className="ca-links">
            {mode === "login" && <><span>New to Medby? <Link href="/customer">Create an account</Link></span><Link href={paths.verificationPending}>Did not get the verification email?</Link></>}
            {(mode === "forgot-password" || mode === "verification-pending" || mode === "reset-password") && <Link href={paths.login}>Back to sign in</Link>}
            {mode === "forgot-password" && <Link href={paths.verificationPending}>Did not get the verification email?</Link>}
          </div>
        </div>
      </section>
    </main>;
  }

  const notices = notice && <div className={`va-notice ${notice.tone}`} role={notice.tone === "error" ? "alert" : "status"}>{notice.message}</div>;
  const backToLogin = <Link className="va-back-link" href={paths.login}><ArrowLeft size={16} /> Back to Login</Link>;
  const emailField = <VendorAuthField autoComplete="email" icon={<Mail size={18} />} label="Email address" onChange={(event) => setEmail(event.target.value)} placeholder="Email address" quiet required type="email" value={email} />;

  return <VendorAuthShell embedded={embedded}>
    <VendorAuthBrand />

    {mode === "login" && <>
      <h1>Vendor Login</h1>
      <p className="va-lead">Login to your Medby Vendor Portal.</p>
      {notices}
      <form className="va-form" onSubmit={submitLogin}>
        {emailField}
        <VendorAuthField autoComplete="current-password" icon={<Lock size={18} />} label="Password" onChange={(event) => setPassword(event.target.value)} placeholder="Password" quiet required type="password" value={password} />
        <button className="va-primary" disabled={busy} type="submit">{busy ? "Logging in…" : "Login"}</button>
      </form>
      <Link className="va-text-link" href={paths.forgotPassword}>Forgot Password?</Link>
      <div className="va-tip"><ShieldCheck aria-hidden="true" size={24} /><p>Use your verified email to login. Please verify your email if you have not completed the verification yet.</p></div>
      <p className="va-foot">New pharmacy? <Link href="/vendor/register">Register as a vendor</Link></p>
    </>}

    {mode === "verification-pending" && <>
      <VendorMailArt pending />
      <h1>Email Verification Pending</h1>
      <p className="va-lead">Your email is not verified yet.</p>
      {notices}
      {email && !otherEmail && <div className="va-tip"><Mail aria-hidden="true" size={24} /><p>A verification link was sent to<strong className="va-block">{email}</strong></p></div>}
      <p className="va-lead">Please open the email and click the verification link to activate your account.</p>
      <form className="va-form" onSubmit={resendVerification}>
        {(!email || otherEmail) && emailField}
        <button className="va-primary" disabled={busy || cooldown.left > 0} type="submit"><RotateCw aria-hidden="true" size={17} /> {busy ? "Sending…" : cooldown.left > 0 ? `Resend in ${cooldown.left}s` : "Resend Verification Link"}</button>
      </form>
      {email && !otherEmail && <button className="va-outline" onClick={() => { setOtherEmail(true); setEmail(""); setNotice(null); }} type="button">Use a Different Email</button>}
      {(otherEmail || !email) && <p className="va-foot">Registered with the wrong email? <Link href="/vendor/register">Register again with the correct one</Link></p>}
      {backToLogin}
    </>}

    {mode === "forgot-password" && <>
      <h1>Forgot Password</h1>
      <p className="va-lead">Enter your registered email. We’ll send a password reset link.</p>
      {notices}
      <form className="va-form" onSubmit={requestRecovery}>
        {emailField}
        <button className="va-primary" disabled={busy || cooldown.left > 0} type="submit">{busy ? "Sending…" : cooldown.left > 0 ? `Send again in ${cooldown.left}s` : "Send Reset Link"}</button>
      </form>
      {backToLogin}
    </>}

    {mode === "reset-password" && <>
      <h1>Reset Password</h1>
      <p className="va-lead">Choose a new password for your vendor account.</p>
      {notices}
      {busy && !recoveryReady && <p className="va-lead" role="status">Checking your reset link…</p>}
      {recoveryReady && <form className="va-form" onSubmit={resetPassword}>
        <VendorAuthField autoComplete="new-password" hint="At least 12 characters with upper and lower case, a number and a symbol." icon={<Lock size={18} />} label="New password" minLength={12} onChange={(event) => setPassword(event.target.value)} required type="password" value={password} />
        <VendorAuthField autoComplete="new-password" icon={<Lock size={18} />} label="Confirm new password" minLength={12} onChange={(event) => setConfirmPassword(event.target.value)} required type="password" value={confirmPassword} />
        <button className="va-primary" disabled={busy} type="submit">{busy ? "Saving…" : "Reset Password"}</button>
      </form>}
      {!busy && !recoveryReady && notice?.tone === "error" && <Link className="va-primary" href={paths.forgotPassword}>Request a new link</Link>}
      {backToLogin}
    </>}

    {mode === "sign-out" && <>
      <h1>{busy ? "Signing out…" : "Signed out"}</h1>
      <p className="va-lead">{busy ? "Ending your session." : signedOut ? "You have been signed out on this device." : "Sign-out finished."}</p>
      {notices}
      {!busy && <Link className="va-primary" href={paths.login}>Return to Vendor Login</Link>}
    </>}
  </VendorAuthShell>;
}
