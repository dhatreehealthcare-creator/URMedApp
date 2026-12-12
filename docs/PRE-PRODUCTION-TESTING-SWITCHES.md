# Before launch: turn off everything that is only for testing

During testing on staging we relaxed some rules so people can move quickly. **Every item below must be undone before real customers use Medby.** Nothing here is meant for production.

How the safety works: each switch in this list only works when the site is **staging** and the switch is set to `1`. If one is set by mistake in production, it is ignored. Even so, remove them.

The admin portal shows an amber **"Testing mode is on"** banner while any switch is on. When the banner is gone, the switches are off.

## 1. App switches (in the staging config)

These are set in `scripts/prepare-free-staging-config.mjs`, in the `vars` of the staging Worker.

| Switch | What it relaxes | To turn it off |
| --- | --- | --- |
| `PHONE_OPTIONAL_FOR_TESTING` | A pharmacy can register without a verified phone number. | Delete the line, then deploy. The phone becomes mandatory again. |
| `ADMIN_APPROVAL_SHORTCUT_FOR_TESTING` | Admin sees an **Approve now (testing)** button on Vendor approvals that approves a pharmacy with no licence or pharmacist. | Delete the line, then deploy. The button disappears and the server refuses the request. |

Check: after deploying, open `https://staging.medby.in/api/runtime`. `testingSwitches` must be an empty list, and `phoneRequiredForVendors` must be `true`.

Run `npm run check:no-testing-switches -- <the config you are about to deploy>` before any production deploy. It fails if any testing switch is present.

## 2. Settings in other services (not in this code)

| Where | What was changed | To undo |
| --- | --- | --- |
| Supabase, Authentication, Email | "Confirm email" turned off (only if we did this). | Turn it back **on**. |
| Supabase, Authentication, Users | Demo logins such as `demo.vendor1@example.com`, made by `scripts/staging-demo-accounts.mjs`. | Delete them. |
| Staging database | Pharmacies approved with the testing shortcut. Their audit entries are `admin.vendor.approved_for_testing`. | Review or remove these test pharmacies. They never carried verified documents. |
| Cloudflare Worker secret | `SUPABASE_SERVICE_ROLE_KEY` (used to remove a login when an account is deleted). | Keep it, but set it separately for production. Never reuse the staging key. |
| Local file | `.demo-accounts.local.json` holds demo passwords. It is ignored by git. | Delete the file. |

## 3. Still to be done properly for launch (not testing switches)

- SMS codes (DLT) set up, so phone verification can really work.
- Email sending (Resend) set up, so verification emails really arrive.
- Razorpay live keys tested with the real provider.
- Your accountant has approved the chart of accounts and opening balances, and accounting is switched on.

## 4. Final check

1. Banner gone from the admin portal, and `/api/runtime` shows no testing switches.
2. A new pharmacy cannot register without a verified phone and verified email.
3. A new pharmacy cannot be approved until its licence and its pharmacist are verified.
4. `npm run check:no-testing-switches -- <production config>` passes.
