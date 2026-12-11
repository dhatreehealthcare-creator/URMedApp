# Delivery Agent module audit

11 December 2026. Audit only: **no code, data or schema was changed and nothing was deleted.** Afterwards the owner approved one fix: the privacy defect DA-01 is now resolved. The rest of this document describes the module as audited.

Companion documents: [screen inventory](DELIVERY-AGENT-SCREEN-INVENTORY.md) · [API wiring](DELIVERY-AGENT-API-WIRING.md) · [integration](DELIVERY-AGENT-INTEGRATION-REPORT.md) · [defects and blockers](DELIVERY-AGENT-DEFECTS-AND-BLOCKERS.md) · [redesign plan](DELIVERY-AGENT-REDESIGN-PLAN.md)

## Scope baseline

`docs/urmed (1).docx` has **no Delivery Agent module**. It asks for: pharmacy "Home delivery (Yes/No)", customer "Pick up or home delivery", and an admin "Home Delivery Report". The rider module is existing supporting functionality for the "Medby delivery" method. Pharmacy self-delivery works without it. Nothing from the Developer SRS is used here.

## Verdict

The core path works and is well protected: a rider sees only their own jobs, each step is stamped with a fresh GPS position, cash must match the order total (on PostgreSQL), and customer details are hidden after delivery.

It is not ready to run with real riders: **one privacy defect**, **three ways an order or its cash gets stuck permanently**, and **no way to add a rider**. The screen itself is a single long desktop-style page, hard to use on a phone.

## How it was checked

| Method | Evidence |
|---|---|
| Code read | files listed in the API wiring document |
| Scenario run on a scratch PostgreSQL database, real API handlers (temporary script, not added to the repository) | results quoted in the integration report |
| Existing tests re-run | 40 unit tests and 52 PostgreSQL tests across delivery, cash, documents, cross-module, authorization and the admin delivery report: all passed |
| Current screen rendered with sample data | 1440, 1280, 1024, 768, 390, 360 px; no horizontal page overflow, no script errors |
| Staging database, read-only | 1 rider account, 1 rider record, 0 assignments, 0 cash records, 0 hand-ins |

Not checked: a real phone's GPS, file upload to real storage, the signed-in rider screen on staging.

## Functionality inventory

| Function | Class | Note |
|---|---|---|
| Rider sign-in (email and password, provisioned account) | Working | no self-registration; no rider-specific password reset page |
| Role isolation; suspended rider refused | Working | |
| Mark available / online / offline | Working | going offline with an open job is allowed |
| Live GPS sharing (every 20 s; server limit 15 s) | Working | needs the page kept open |
| List of assigned jobs | Partially working | active and delivered mixed in one list; newest 100 |
| Order details | Missing | only a three-line summary |
| Customer name and address | Working | |
| Customer phone / call | Partially working | sent by the API, never shown |
| Map / directions | Missing | coordinates are sent, never used |
| Pickup point | Partially working | blank, without even the pharmacy name, if the pharmacy has not published a pickup point |
| Picked up → out for delivery → delivered | Working | |
| Cash confirmation (exact total) | Working on PostgreSQL | optional on the D1 database staging uses |
| Delivery proof upload / download | Working in tests | optional |
| Failed delivery (customer absent, refused) | Missing | the order stays "out for delivery" for ever |
| Decline or reassign a job | Missing | |
| Notify rider of a new job | Missing | rider must press Refresh |
| Delivery history | Partially working | same list; customer details correctly hidden |
| Cash in hand and hand-in (remittance) | Partially working | hand-in works; verification is impossible while accounting is off |
| Shortage notices | Cannot be reached today | created only by verification |
| Hide customer details after delivery | Working | |
| Hide customer details after cancellation | Fixed (was a security issue) | see DA-01 |
| Audit history | Working | assignment, each status, availability |
| Customer told of status changes | Working | email queued (no email service on staging) |
| Add or manage riders | Missing | database only |
