#!/usr/bin/env node
/**
 * Creates demo pharmacy logins on STAGING with the email already confirmed, so testers can sign in
 * without waiting for a verification email.
 *
 *   $env:SUPABASE_SERVICE_ROLE_KEY = "<staging service key>"; node scripts/staging-demo-accounts.mjs
 *
 * - It finds the Supabase project from the live staging site and refuses to run if that site is not staging.
 * - Each password is random and saved only to .demo-accounts.local.json (ignored by git). Passwords are never printed.
 * - It never changes an account that already exists. Delete the account in Supabase first to recreate it.
 * - Customers and admins are not created here.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const SITE = "https://staging.medby.in";
const OUTPUT = new URL("../.demo-accounts.local.json", import.meta.url);
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
if (!serviceKey) {
  console.error("Set SUPABASE_SERVICE_ROLE_KEY for this one command (the staging service key), then run again.");
  process.exit(1);
}

const runtime = await (await fetch(`${SITE}/api/runtime`, { cache: "no-store" })).json();
if (runtime.stage !== "staging" || !runtime.supabase?.url) {
  console.error(`${SITE} does not report itself as staging. Nothing was created.`);
  process.exit(1);
}
const base = runtime.supabase.url.replace(/\/$/, "");

const accounts = [
  { email: "demo.vendor1@example.com", name: "Demo Owner One", business: "Demo Pharmacy One" },
  { email: "demo.vendor2@example.com", name: "Demo Owner Two", business: "Demo Pharmacy Two" },
];

// 20 characters with upper and lower case, a number and a symbol, to satisfy the password policy.
const makePassword = () => `${randomBytes(12).toString("base64url")}Aa1!`;

const saved = existsSync(OUTPUT) ? JSON.parse(readFileSync(OUTPUT, "utf8")) : {};
for (const account of accounts) {
  const password = makePassword();
  const response = await fetch(`${base}/auth/v1/admin/users`, {
    method: "POST",
    // The newer "secret" keys (sb_secret_...) go in apikey only; the older service_role key is a token that also goes in Authorization.
    headers: { apikey: serviceKey, ...(serviceKey.startsWith("sb_secret_") ? {} : { Authorization: `Bearer ${serviceKey}` }), "Content-Type": "application/json" },
    body: JSON.stringify({
      email: account.email, password, email_confirm: true,
      user_metadata: { role: "vendor", name: account.name, owner_name: account.name, business_name: account.business, phone: "", landline: "", gst_number: "" },
    }),
  });
  if (response.ok) {
    saved[account.email] = { password, business: account.business };
    console.log(`created   ${account.email}  (${account.business})`);
  } else if (response.status === 422) {
    console.log(`exists    ${account.email}  (left unchanged)`);
  } else {
    console.error(`failed    ${account.email}  (HTTP ${response.status})`);
    process.exitCode = 1;
  }
}
writeFileSync(OUTPUT, JSON.stringify(saved, null, 2));
console.log("Passwords are saved in .demo-accounts.local.json. That file is ignored by git.");
