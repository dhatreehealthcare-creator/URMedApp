/** Client-side checks for the supplier form. The masters API remains the authority. */

/** Accepts "+91 98765 43210" style input and returns the 10 digits the API expects. */
export function normalizeSupplierPhone(value: string): string {
  const digits = value.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  return digits;
}

/** Display form used in the approved design: +91 98765 43210. Other values are shown as stored. */
export function formatSupplierPhone(value: string): string {
  return /^\d{10}$/.test(value) ? `+91 ${value.slice(0, 5)} ${value.slice(5)}` : value;
}

export function validateSupplierForm(form: { businessName: string; contactName: string; phone: string; email: string }): string {
  if (!form.businessName.trim()) return "Business name is required.";
  if (!form.contactName.trim()) return "Contact person name is required.";
  if (!/^\d{10}$/.test(normalizeSupplierPhone(form.phone))) return "Enter a 10-digit phone number.";
  if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) return "Enter a valid email address, or leave it empty.";
  return "";
}
