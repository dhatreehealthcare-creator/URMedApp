import { getRuntimeEnv, type UrmedRuntimeEnv } from "./runtime-env.ts";
import { testingSwitchOn } from "./testing-switches.ts";

/**
 * Whether a pharmacy must give a verified mobile number to register.
 *
 * It is always required, except on the staging site when PHONE_OPTIONAL_FOR_TESTING is "1".
 * That lets testers add pharmacies before text-message codes (SMS) are set up.
 * To make the phone mandatory again, remove that one setting. Production ignores it.
 */
export function phoneRequiredForVendors(env: UrmedRuntimeEnv = getRuntimeEnv()): boolean {
  return !testingSwitchOn("PHONE_OPTIONAL_FOR_TESTING", env);
}
