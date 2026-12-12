export type UrmedRuntimeEnv = {
  URMED_USE_POSTGRES?: string;
  DATABASE_URL?: string;
  URMED_PG_DATABASE_URL?: string;
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  RAZORPAY_KEY_ID?: string;
  RAZORPAY_KEY_SECRET?: string;
  RAZORPAY_WEBHOOK_SECRET?: string;
  DATA_ENCRYPTION_KEY?: string;
  APP_STAGE?: string;
  /** "1" on staging only: pharmacies may register without a verified mobile number. See lib/phone-policy.ts. */
  PHONE_OPTIONAL_FOR_TESTING?: string;
  /** "1" on staging only: an admin can approve a pharmacy without documents. See lib/testing-switches.ts. */
  ADMIN_APPROVAL_SHORTCUT_FOR_TESTING?: string;
  INTEGRATION_TEST_AUTH_SECRET?: string;
  URMED_LOCAL_TEST_AUTH?: string;
  REMINDER_JOB_SECRET?: string;
  EINVOICE_API_URL?: string;
  EINVOICE_API_KEY?: string;
};

export function getRuntimeEnv(): UrmedRuntimeEnv {
  return (globalThis as typeof globalThis & { __URMED_RUNTIME__?: UrmedRuntimeEnv }).__URMED_RUNTIME__ ?? {};
}

export function getRequiredRuntimeValue(key: keyof UrmedRuntimeEnv): string {
  const value = getRuntimeEnv()[key]?.trim();
  if (!value) throw new Error(`${key} is not configured for this deployment`);
  return value;
}
