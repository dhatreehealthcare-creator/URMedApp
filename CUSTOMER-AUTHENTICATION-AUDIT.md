# Customer Authentication Audit (read-only, 2026-12-10)

No code, schema, route or auth logic was changed. Evidence: source reading plus live runs on https://staging.medby.in (screenshots taken in the browser pane).

## Pages that exist

| Page | Route | Component | Design state |
|---|---|---|---|
| Login (standalone) | `/customer/login` | `AccountAccessPage mode=login` (`app/account-access.tsx`) | **Legacy "vendor milestone" card.** No Medby logo, generic LogIn icon tile, copy: "CUSTOMER ACCOUNT ACCESS / Use the verified customer email and password. This page cannot create accounts or switch account roles." Plain full-width form. Not the Medby design. |
| Login / Register (embedded) | `/customer` (guest state of `RequirementsPortal`) | `AuthPanel` inside customer shell | Closest to Medby theme: logo, mint left panel, Register/Login tabs, Email / Phone OTP toggle. Still a long card nested in a card with an account sidebar that is meaningless to a guest. |
| Registration | `/customer` (Register tab) | `AuthPanel` | Exists only inside the portal. No `/customer/register` route. Name, phone, email, password. |
| Forgot password | `/customer/forgot-password` | `AccountAccessPage` | Legacy card, no logo, technical copy ("role-scoped recovery link"). Also reachable as "Forgot Password?" in the embedded panel. |
| Email verification pending | `/customer/verification-pending` | `AccountAccessPage` | Legacy card, no logo. |
| Reset password | `/customer/reset-password` | `AccountAccessPage` | Legacy card; only works from an emailed recovery link. |
| Sign out | `/customer/sign-out` | `AccountAccessPage` | Legacy card; works. |
| Phone OTP login | `/customer` Login tab > "Phone OTP" | `AuthPanel` | Exists in the embedded panel only. Not re-verified end to end (no OTP provider test). |

Missing: dedicated `/customer/register` route, dedicated OTP verification page, a branded sign-in page that matches the approved screens.

## Mechanics

- Auth is Supabase email+password via `getAuthClient()`; profile is fetched from `GET /api/auth/profile`; role + status + emailVerified decide the landing page (`lib/account-access.ts: postLoginPath`).
- `postLogin` for customer is `/customer` (vendor goes to `/vendor/registration/status`). Every successful customer login therefore lands on the **legacy account portal**, not the storefront Home.
- Guard: `ProtectedRoleRoute` (`app/protected-role-route.tsx`). If the profile is missing or not a verified customer it renders the portal in **guest mode** (login/register panel) instead of redirecting. There is no redirect from a protected page to `/customer/login`.
- Logout: `/customer/sign-out` calls `auth.signOut()`; portal sidebar also has a sign-out path. Works.
- Session persistence: Supabase localStorage session; header reads it and showed the signed-in customer on Home and Cart after login.

## Live observation during this audit

1. Signed in at `/customer/login` with the staging test customer. Redirect went to `/customer`.
2. `/customer` showed the **guest "Login or create an account" panel with the banner "The requested operation could not be completed safely"**, while the header on `/`, `/search`, `/cart` showed the user signed in.
3. Cause: `GET /api/auth/profile` (and every other DB-backed API) returns 500 because the staging D1 database exceeded its free-tier daily read limit. The portal treats a failed profile call as "not logged in". This is an **outage symptom, not a routing bug**, but it exposes a real weakness: a transient API error is shown as a logged-out guest page with a misleading message.

## Findings

| # | Severity | Finding |
|---|---|---|
| A1 | High | `/customer/login`, `/forgot-password`, `/verification-pending`, `/reset-password`, `/sign-out` use the old vendor-milestone card: no logo, wrong icons, technical copy. |
| A2 | High | After login the customer lands on the legacy account portal, not Home. |
| A3 | High | Profile-fetch failure is rendered as logged-out guest with a misleading error. |
| A4 | Medium | Two different login experiences (standalone card vs embedded panel) with different looks. |
| A5 | Medium | No `/customer/register` route; registration only inside the portal. |
| A6 | Low | Login page copy says "This page cannot create accounts" with no link to register. |
| A7 | Not verified | Phone OTP flow end to end; password reset email round trip. |
