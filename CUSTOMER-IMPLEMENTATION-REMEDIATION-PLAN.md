# Customer Implementation Remediation Plan (proposal, awaiting approval)

Nothing here has been started. Rules kept: no schema changes, no migrations, no auth logic changes (Supabase calls, role checks, `postLoginPath` rules stay), `gl_enabled=0`, no production deploy.

## Answers to the ten questions

1. **Why login does not match:** the five standalone auth routes render `AccountAccessPage`, a shared vendor/customer "milestone" card built before the redesign; it was never in the 11 screens.
2. **Why approved screens do not show after login:** login redirects to `/customer`, the legacy account portal; the 11 screens are storefront routes that the portal never links to.
3. **Fully implemented:** 01-08, 11.
4. **Partial:** 09 (Razorpay keys), 10 (GSTIN) - configuration only.
5. **Missing:** none of the 11; branded auth and account tabs are missing.
6. **Broken/missing routes:** no `/customer/register`; account tabs are query strings; My Purchases does not link to confirmation/tracking.
7. **Old UI active:** vendor-milestone auth cards, legacy account tabs, legacy order form via `?section=orders`.
8. **APIs not integrated:** none missing for the screens; Razorpay and GSTIN are config. Staging data APIs currently down (D1 daily quota).
9. **Blocking parity:** shared legacy CSS/components, wrong post-login destination, no customer shell.
10. **Sequence:** below.

## Sequence

| Step | Work | Severity addressed | Risk |
|---|---|---|---|
| 1 | **Auth shell**: new branded customer auth layout (logo, mint panel, mobile-first) used by login, register (new `/customer/register` reusing the same Supabase calls), forgot password, verification pending, reset password, sign out. Copy rewritten in plain language. | A1, A4, A5, A6 | Low (presentation only) |
| 2 | **Post-login landing**: after login go to storefront Home `/` (route constant change only, keeping the role/status/verification checks). Add an account link in the storefront header menu. | R1 | Low; needs your OK because it changes the redirect target |
| 3 | **Customer account shell**: storefront header + account sub-navigation + mobile bottom tabs, per-tab routes (`/customer/orders`, `/customer/addresses`, etc.) while keeping `?section=` deep links working. | R2, R4, R6 | Medium |
| 4 | **My Account** and **Change Password** redesign. | R2 | Low |
| 5 | **My Purchases** redesign with status chips, "Track order" link to `/order-confirmation/[id]`, reorder. | R3 | Medium |
| 6 | **My Addresses** redesign (cards, default badge, add/edit sheet); checkout reuse unaffected. | R2 | Medium |
| 7 | **Pill Reminders** redesign. | R2 | Low |
| 8 | **Guard hardening**: distinguish "not signed in" from "profile request failed" (show a retry state, not a guest page). No change to who is authorised. | A3, R7 | Low |
| 9 | Retire `?section=orders` legacy form (decision needed). | R5 | Needs your decision |
| 10 | Screenshot parity pass at 375/768/1280 for each page, tests, staging deploy, report. | all | Low |

Per the agreed cycle, each step ends with screenshots and a report; I will proceed screen by screen unless you say to batch.

## Decisions needed from you

- Approve step 2 (login lands on Home rather than the account portal)?
- Retire the legacy order form (step 9) or keep it hidden?
- Mockups for the account pages: do you have them, or should I design from the existing Mint & Emerald system and show you first?

## Prerequisites outside code (deferred by you earlier)

Staging D1 daily quota (resets 00:00 UTC; paid plan removes it), demo pharmacy GSTIN, Razorpay test keys, Terms/Privacy/Refund documents.
