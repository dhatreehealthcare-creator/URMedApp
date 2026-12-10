"use client";

import { useCallback, useEffect, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { Eye, EyeOff } from "lucide-react";
import { BrandLogo } from "./brand-logo";
import { RESEND_COOLDOWN_SECONDS } from "../lib/vendor-auth-form";

/** Standalone layout for the public vendor screens (no workspace sidebar). */
export function VendorAuthShell({ children, wide = false, embedded = false }: { children: ReactNode; wide?: boolean; embedded?: boolean }) {
  const Root = embedded ? "div" : "main";
  return <Root className="va-page">
    <section className={`va-card ${wide ? "wide" : ""}`}>{children}</section>
  </Root>;
}

export function VendorAuthBrand() {
  // A full page load is intentional: it leaves the vendor auth pages for the storefront.
  // eslint-disable-next-line @next/next/no-html-link-for-pages
  return <a aria-label="Medby home" className="va-brand" href="/"><BrandLogo /><span>Vendor Portal</span></a>;
}

type FieldProps = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  icon: ReactNode;
  error?: string;
  hint?: string;
  prefix?: string;
  optional?: boolean;
  /** Hide the visible label (login screens show it as the placeholder). */
  quiet?: boolean;
};

export function VendorAuthField({ label, icon, error, hint, prefix, optional, quiet, type = "text", id, required, ...input }: FieldProps) {
  const [visible, setVisible] = useState(false);
  const isPassword = type === "password";
  const fieldId = id ?? `va-${label.toLowerCase().replace(/[^a-z]+/g, "-")}`;
  const noteId = `${fieldId}-note`;
  return <div className={`va-field ${error ? "invalid" : ""}`}>
    <label className={quiet ? "va-sr" : undefined} htmlFor={fieldId}>{label}{optional ? <em> (Optional)</em> : required && !quiet ? <b aria-hidden="true"> *</b> : null}</label>
    <div className="va-control">
      <span aria-hidden="true" className="va-control-icon">{icon}</span>
      {prefix && <span className="va-prefix">{prefix}</span>}
      <input {...input} aria-describedby={error || hint ? noteId : undefined} aria-invalid={error ? true : undefined} id={fieldId} required={required} type={isPassword && visible ? "text" : type} />
      {isPassword && <button aria-label={visible ? "Hide password" : "Show password"} aria-pressed={visible} className="va-eye" onClick={() => setVisible((value) => !value)} type="button">{visible ? <EyeOff size={17} /> : <Eye size={17} />}</button>}
    </div>
    {(error || hint) && <small id={noteId} role={error ? "alert" : undefined}>{error || hint}</small>}
  </div>;
}

export function useResendCooldown() {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (left <= 0) return;
    const timer = window.setTimeout(() => setLeft((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [left]);
  const start = useCallback(() => setLeft(RESEND_COOLDOWN_SECONDS), []);
  return { left, start };
}

export function VendorMailArt({ pending = false }: { pending?: boolean }) {
  return <svg aria-hidden="true" className="va-art" viewBox="0 0 160 112" xmlns="http://www.w3.org/2000/svg">
    <ellipse cx="80" cy="102" fill="#E8F5EF" rx="62" ry="9" />
    <path d="M40 46 80 18l40 28v46a6 6 0 0 1-6 6H46a6 6 0 0 1-6-6Z" fill="#7CCBA6" />
    <rect fill="#fff" height="56" rx="6" stroke="#CFE6DB" width="60" x="50" y="26" />
    <path d="m40 50 40 30 40-30v42a6 6 0 0 1-6 6H46a6 6 0 0 1-6-6Z" fill="#9AD9BC" />
    {pending ? <>
      <circle cx="116" cy="76" fill="#fff" r="18" stroke="#087F5B" strokeWidth="4" />
      <path d="M116 66v11l8 5" fill="none" stroke="#087F5B" strokeLinecap="round" strokeWidth="4" />
    </> : <>
      <circle cx="80" cy="48" fill="#087F5B" r="15" />
      <path d="m73 48 5 5 9-10" fill="none" stroke="#fff" strokeLinecap="round" strokeLinejoin="round" strokeWidth="4" />
    </>}
    <path d="m28 38-10-5m12 20H17m115-15 10-5m-12 20h13" stroke="#7CCBA6" strokeLinecap="round" strokeWidth="3" />
  </svg>;
}
