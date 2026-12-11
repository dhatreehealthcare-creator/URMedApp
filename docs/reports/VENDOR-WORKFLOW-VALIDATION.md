# VENDOR-WORKFLOW-VALIDATION.md

Business-rule and workflow questions that must be verified against the existing application (code, database, requirements document) before implementation — per the brief's explicit instruction not to guess, invent, or auto-approve workflow behaviour. None of these were resolved in this Phase 0 pass; they are listed as open verification items.

## 1. Prescription review workflow

- Exact status-transition model: what states exist beyond "Pending Review / Approved / Rejected" (mockups also show "Approval Required," "Clarification Required/Requested")? `vendor-prescription-dashboard.tsx` (1011 lines) was not fully read this pass — must be read in full before any UI change to this screen.
- Does rejecting a prescription require a mandatory reason? Mockups show a "Reject" button but do not show a reason-capture field in the legible portions of the boards.
- Is "Request Clarification" (seen as "Request Clear Prescription" in board 1) a currently-implemented action, or would it be new functionality? The brief forbids inventing workflow actions — this must be confirmed against existing code/API before being added or removed from the UI.
- Does the backend enforce that an order cannot be dispatched/packed while its prescription status is pending review? The brief explicitly requires this invariant be preserved, not newly added — confirm it already exists server-side.
- Who is recorded as the reviewer, and is there an audit trail (reviewer, timestamp, reason) already captured? Not confirmed this pass.

## 2. Order status model

- Full status enum used by the backend (board shows: Prescription Review, Approved, Rejected, Packed, Out for Delivery, Delivered/Completed, Cancelled, Pending) — must be read from the actual order schema/API rather than inferred from mockup tab labels, since tab labels are illustrative UI text, not necessarily the literal backend enum values.
- Whether "Online Orders" and "Offline Sales" share one order table/status model or are distinct entities — current nav groups them together under "Orders," but mockups mostly show them as either sibling tabs (All/Online/Offline) or fully separate top-level nav items, which may reflect two different data models.

## 3. Purchase orders & stock posting

- When does a purchase order increase available stock — on creation, on marking "Received," or via a separate stock-posting step? The brief explicitly flags this as something not to assume. Board 3 shows PO statuses "Received(46)" vs totals, suggesting a received/draft distinction, but the exact posting trigger is not visible in any mockup and must come from the existing purchases API/schema.
- How are stock adjustments authorized (role/permission check) — not visible in mockups, must be read from existing authorization code.
- How is expired stock handled — removed from sellable inventory automatically, or does it require a manual write-off action? Not shown in any mockup; must be confirmed against existing inventory logic.
- GST/tax calculation shown in the new-PO mockup (Amount Before Tax, Tax (GST), Total Amount) — the brief requires preserving existing financial calculations exactly, not recalculating them client-side from mockup-implied formulas. The existing `/api/purchases` response shape must be the source of these figures.
- `gl_enabled=0` must remain unchanged — no GL/accounting posting is to be introduced by this redesign, confirmed as an explicit restriction in the brief.

## 4. Product master & alternate products

- The "Alternate Products" search field shown inside the mockup's Add Product form has no located equivalent in current `product-master.tsx`. Before adding it, confirm: (a) does the backend/API already support linking alternate products to a product record, or would this be net-new functionality (which the brief says not to invent without approval)? (b) what defines "alternate" — same salt/generic, same category, pharmacist-curated list? Not specified anywhere in the mockups or this audit.
- "Prescription Mandatory: Yes/No" field shown on the Add Product form — confirm this flag already exists on the product entity and already drives the prescription-review gating described in §1, rather than being a new field.

## 5. Suppliers vs. manufacturers

- Mockups show these as two distinct master lists (separate nav items/tabs in the authoritative boards). Current code serves both through one `ProcurementCenter mode="masters"` section. Before splitting the UI into two screens, confirm whether the backend already models them as two distinct entities (two tables/endpoints) or one entity with a type flag — `/api/vendor/masters` was the only endpoint observed this pass, and its response shape was not inspected.

## 6. Registration / OTP / email verification

- The board-1 registration flow shows: Shop Details → Business & License → Address, then phone OTP (Send OTP / resend), then a separate "Verify Email" step with a resend-email action, then a "Registration Successful" confirmation screen with a "Go to Dashboard" CTA. None of these as discrete steps were located in current `vendor-setup.tsx` (371 lines, not fully read this pass). Before implementing, confirm: is OTP verification already wired to a real SMS/OTP provider, or does current code have a different (or no) verification step? Do not fabricate a verification flow that doesn't already exist server-side.

## 7. Change password

- No vendor-facing Change Password screen or route was located in this audit. Before adding one, confirm whether a password-change API already exists for vendor accounts (vs. customer/admin-only) and what its validation rules are (current password confirmation, strength rules, session invalidation on change).

## 8. Notifications / Alerts

- Board 2 shows a dedicated "Alerts" nav item with a badge count (3), distinct from the header notification bell. Confirm whether this represents a real, separate alerts feed (e.g. low-stock + near-expiry + compliance alerts aggregated) that already exists in the backend, or whether it would duplicate the existing header bell notification feed. Do not implement a second, parallel alerts system without confirming the data source.

## Resolution process

Every item above should be answered by reading the actual implicated code/schema/API (not re-reading the mockups) and, where the business rule is genuinely undocumented or ambiguous, raised as a blocker for explicit approval rather than guessed — consistent with the brief's "do not guess" instruction. See [[VENDOR-DECISIONS-AND-BLOCKERS]] for the subset of these already elevated to blocker status.
