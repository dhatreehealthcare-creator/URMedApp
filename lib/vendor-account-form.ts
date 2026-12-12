/** On-screen checks for the Profile & Bank Details screen. The server repeats every one of them. */
import { passwordPolicyMessage } from "./vendor-profile.ts";

export type ProfileForm = {
  businessName: string; ownerName: string; phone: string; landline: string; gstNumber: string;
  address: string; latitude: string; longitude: string; homeDelivery: boolean; deliveryRadiusKm: string;
};
export type BankForm = { bankName: string; accountName: string; accountNumber: string; ifscCode: string };
export type FieldErrors = Partial<Record<string, string>>;

const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;

const inRange = (value: string, limit: number) => value.trim() !== "" && Number.isFinite(Number(value)) && Math.abs(Number(value)) <= limit;

export function profileErrors(form: ProfileForm, phoneVerified: boolean, phoneRequired = true): FieldErrors {
  const errors: FieldErrors = {};
  if (!form.businessName.trim()) errors.businessName = "Enter the shop or business name.";
  if (!form.ownerName.trim()) errors.ownerName = "Enter the owner name.";
  if (!form.phone) { if (phoneRequired) errors.phone = "Enter a 10-digit mobile number."; }
  else if (!/^\d{10}$/.test(form.phone)) errors.phone = "Enter a 10-digit mobile number.";
  else if (phoneRequired && !phoneVerified) errors.phone = "Verify this number with the OTP before saving.";
  if (form.landline && !/^\d{10}$/.test(form.landline)) errors.landline = "Landline must be 10 digits.";
  if (form.gstNumber && !GSTIN.test(form.gstNumber)) errors.gstNumber = "That GST number is not in the right format.";
  if (!form.address.trim()) errors.address = "Enter the address.";
  if (!inRange(form.latitude, 90)) errors.latitude = "Latitude must be between -90 and 90.";
  if (!inRange(form.longitude, 180)) errors.longitude = "Longitude must be between -180 and 180.";
  if (form.homeDelivery) {
    const radius = Number(form.deliveryRadiusKm);
    if (!Number.isFinite(radius) || radius < 1 || radius > 50) errors.deliveryRadiusKm = "Delivery radius must be 1 to 50 km.";
  }
  return errors;
}

export function bankErrors(form: BankForm): FieldErrors {
  const errors: FieldErrors = {};
  if (!form.bankName.trim()) errors.bankName = "Enter the bank name.";
  if (!form.accountName.trim()) errors.accountName = "Enter the account holder name.";
  if (!/^\d{8,18}$/.test(form.accountNumber.replace(/\s/g, ""))) errors.accountNumber = "Account number must be 8 to 18 digits.";
  if (!IFSC.test(form.ifscCode)) errors.ifscCode = "IFSC is 4 letters, a zero, then 6 letters or digits.";
  return errors;
}

export function passwordErrors(form: { current: string; next: string; confirm: string; code: string }): FieldErrors {
  const errors: FieldErrors = {};
  if (!form.current) errors.current = "Enter your current password.";
  const policy = passwordPolicyMessage(form.next);
  if (policy) errors.next = policy;
  else if (form.next === form.current) errors.next = "Choose a password different from the current one.";
  if (form.confirm !== form.next) errors.confirm = "The passwords do not match.";
  if (!/^\d{6}$/.test(form.code)) errors.code = "Enter the 6-digit code that was sent to you.";
  return errors;
}
