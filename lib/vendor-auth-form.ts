import { accountPasswordPolicyMessage } from "./account-access.ts";

/** Seconds a vendor waits before asking for another email or SMS. The provider enforces its own limits too. */
export const RESEND_COOLDOWN_SECONDS = 60;

export const LICENCE_MAX_BYTES = 8 * 1024 * 1024;
export const LICENCE_EXTENSIONS = ["jpg", "jpeg", "png", "pdf", "doc", "docx"] as const;

const gstPattern = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type VendorSignupForm = {
  businessName: string;
  ownerName: string;
  phone: string;
  landline: string;
  email: string;
  password: string;
  gstNumber: string;
};

export type VendorSignupErrors = Partial<Record<keyof VendorSignupForm, string>>;

/** The phone is optional only while staging lets testers skip it (lib/phone-policy.ts). */
export function validateVendorSignup(form: VendorSignupForm, phoneRequired = true): VendorSignupErrors {
  const errors: VendorSignupErrors = {};
  if (!form.businessName.trim()) errors.businessName = "Enter your shop or business name";
  if (!form.ownerName.trim()) errors.ownerName = "Enter the owner’s name";
  if (form.phone || phoneRequired) {
    if (!/^[6-9]\d{9}$/.test(form.phone)) errors.phone = phoneRequired ? "Enter a 10-digit mobile number" : "Enter a 10-digit mobile number, or leave it blank";
  }
  if (form.landline && !/^\d{10}$/.test(form.landline)) errors.landline = "Landline must be 10 digits, or leave it blank";
  if (!emailPattern.test(form.email.trim())) errors.email = "Enter a valid email address";
  const passwordError = accountPasswordPolicyMessage(form.password);
  if (passwordError) errors.password = passwordError.replace("The new password", "Password").replace(" in the new password", "");
  const gst = form.gstNumber.trim().toUpperCase();
  if (gst && !gstPattern.test(gst)) errors.gstNumber = "GSTIN format is invalid, or leave it blank";
  return errors;
}

/**
 * Details sent with the provider signup. Only non-secret registration values;
 * verification flags are never included because the server reads them from the
 * provider.
 */
export function vendorSignupMetadata(form: VendorSignupForm) {
  return {
    role: "vendor" as const,
    name: form.ownerName.trim(),
    owner_name: form.ownerName.trim(),
    business_name: form.businessName.trim(),
    phone: form.phone,
    landline: form.landline,
    gst_number: form.gstNumber.trim().toUpperCase(),
  };
}

export function maskEmail(value: string): string {
  const [name, domain] = value.trim().split("@");
  if (!name || !domain) return "";
  const shown = name.length <= 2 ? name.slice(0, 1) : name.slice(0, 2);
  return `${shown}${"•".repeat(Math.max(3, Math.min(name.length - shown.length, 8)))}@${domain}`;
}

/** Webmail inbox for well-known providers; otherwise the device's mail app. */
export function emailInboxUrl(value: string): string {
  const domain = value.trim().toLowerCase().split("@")[1] ?? "";
  if (domain === "gmail.com" || domain === "googlemail.com") return "https://mail.google.com/";
  if (["outlook.com", "hotmail.com", "live.com", "msn.com"].includes(domain)) return "https://outlook.live.com/mail/";
  if (domain === "yahoo.com" || domain === "yahoo.in" || domain === "yahoo.co.in") return "https://mail.yahoo.com/";
  return "mailto:";
}

export function licenceFileError(file: { name: string; size: number }): string | null {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (!(LICENCE_EXTENSIONS as readonly string[]).includes(extension)) return "Choose a JPG, JPEG, PNG, PDF, DOC or DOCX file";
  if (!file.size) return "That file is empty";
  if (file.size > LICENCE_MAX_BYTES) return "The licence file must be 8 MB or smaller";
  return null;
}
