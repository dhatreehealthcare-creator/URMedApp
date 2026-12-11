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

export function VendorAuthBrand({ label = "Vendor Portal" }: { label?: string }) {
  // A full page load is intentional: it leaves the sign-in pages for the storefront.
  // eslint-disable-next-line @next/next/no-html-link-for-pages
  return <a aria-label="Medby home" className="va-brand" href="/"><BrandLogo /><span>{label}</span></a>;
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

/** Side illustration for customer sign-up: medicines arriving at home. */
export function CustomerArt() {
  return <svg aria-hidden="true" className="va-shop" viewBox="0 0 200 150" xmlns="http://www.w3.org/2000/svg">
    <ellipse cx="100" cy="138" fill="#CFEBDD" rx="90" ry="9" />
    <path d="M30 78 74 44l44 34v56H30Z" fill="#fff" />
    <path d="M22 80 74 40l52 40" fill="none" stroke="#087F5B" strokeLinecap="round" strokeLinejoin="round" strokeWidth="8" />
    <rect fill="#BFE0F0" height="24" rx="3" width="24" x="42" y="88" />
    <rect fill="#16A06F" height="42" rx="3" width="26" x="78" y="92" />
    <path d="M122 76h48l6 60h-60Z" fill="#7CCBA6" />
    <path d="M134 82V68a12 12 0 0 1 24 0v14" fill="none" stroke="#087F5B" strokeLinecap="round" strokeWidth="5" />
    <circle cx="146" cy="108" fill="#fff" r="16" />
    <path d="M146 99v18M137 108h18" stroke="#087F5B" strokeLinecap="round" strokeWidth="6" />
    <g transform="rotate(-32 168 40)"><rect fill="#fff" height="18" rx="9" stroke="#087F5B" strokeWidth="3" width="40" x="148" y="31" /><path d="M168 31h11a9 9 0 0 1 0 18h-11Z" fill="#16A06F" /></g>
  </svg>;
}

/** Side illustration for rider sign-up: a delivery scooter with a medicine box. */
export function RiderArt() {
  return <svg aria-hidden="true" className="va-shop" viewBox="0 0 200 150" xmlns="http://www.w3.org/2000/svg">
    <ellipse cx="100" cy="138" fill="#CFEBDD" rx="90" ry="9" />
    <rect fill="#087F5B" height="44" rx="6" width="52" x="30" y="52" />
    <circle cx="56" cy="74" fill="#fff" r="13" />
    <path d="M56 67v14M49 74h14" stroke="#087F5B" strokeLinecap="round" strokeWidth="5" />
    <path d="M44 112c0-14 14-18 30-18h30l16-40h18" fill="none" stroke="#16A06F" strokeLinecap="round" strokeLinejoin="round" strokeWidth="11" />
    <path d="M120 54h22c8 20 14 36 24 52h-22c-4 8-14 14-26 14H76" fill="#7CCBA6" />
    <circle cx="52" cy="120" fill="#102A43" r="17" /><circle cx="52" cy="120" fill="#fff" r="6" />
    <circle cx="156" cy="120" fill="#102A43" r="17" /><circle cx="156" cy="120" fill="#fff" r="6" />
    <path d="M10 70h14M6 86h16M12 102h12" stroke="#7CCBA6" strokeLinecap="round" strokeWidth="4" />
  </svg>;
}
