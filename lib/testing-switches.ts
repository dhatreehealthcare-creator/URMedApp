import { getRuntimeEnv, type UrmedRuntimeEnv } from "./runtime-env.ts";

/**
 * Staging-only switches that relax a rule so testers can move quickly.
 *
 * Every one of them works only when APP_STAGE is "staging" AND the setting is "1".
 * Production ignores them even if someone sets them by mistake.
 * Each one must be switched off, and its line removed from the staging config, before launch.
 * The full list, and how to turn each off, is in docs/PRE-PRODUCTION-TESTING-SWITCHES.md.
 */
export const TESTING_SWITCHES = {
  PHONE_OPTIONAL_FOR_TESTING: "Pharmacies can register without a verified phone number",
  ADMIN_APPROVAL_SHORTCUT_FOR_TESTING: "An admin can approve a pharmacy without a verified licence or pharmacist",
} as const;

export type TestingSwitch = keyof typeof TESTING_SWITCHES;

export function testingSwitchOn(name: TestingSwitch, env: UrmedRuntimeEnv = getRuntimeEnv()): boolean {
  return env.APP_STAGE === "staging" && env[name] === "1";
}

/** The switches that are on right now. Names only, so it is safe to show in the app. */
export function activeTestingSwitches(env: UrmedRuntimeEnv = getRuntimeEnv()): TestingSwitch[] {
  return (Object.keys(TESTING_SWITCHES) as TestingSwitch[]).filter((name) => testingSwitchOn(name, env));
}
