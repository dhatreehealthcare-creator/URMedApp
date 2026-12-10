# Vendor workflow audit

Date: 10 December 2026. Scope: Vendor Screens 01–14 against `docs/urmed (1).docx`.

## Method

1. Read the requirements document in full.
2. Built an import graph from every route to find code nothing renders.
3. Followed each vendor menu entry and button to its screen, API and tables.
4. Ran every PostgreSQL test, and added one end-to-end test covering the whole chain.

## The connected workflow, as verified

Sign-up → pharmacy created (no operational access) → registration, licence, pharmacist, bank → administrator approval → public pickup location → manufacturer and product (administrator approval) → supplier → purchase received into stock → near-expiry alert → counter sale → zero-stock alert and dashboard count → customer order → accepted, packed, ready, delivered → offline and online sales reports → a second pharmacy sees none of it.

Result: all 10 steps pass on PostgreSQL.

## Status transitions

| Object | States | Who moves it |
|---|---|---|
| Registration | draft → submitted | vendor |
| Licence, pharmacist, bank | pending → verified / rejected | administrator |
| Pharmacy access | registration_draft → review_pending → operational | derived |
| Product, manufacturer request | pending → approved / rejected | administrator |
| Purchase order | draft → submitted → approved → partially received → received, or cancelled | vendor |
| Online order | received → accepted → packed → ready for pickup / out for delivery → delivered, or cancelled | vendor or delivery agent |

An order that needs a prescription cannot be accepted until the prescription is approved (`lib/order-workflow.ts`), and checkout requires one. The staging demo order `DEMO-STG-ORD-014`, which offered Accept without a prescription, was stored as "not required" by the sample data despite containing a prescription medicine. This is a data error, not a code path.

## Defects found and fixed

| # | Defect | Effect | Fix |
|---|---|---|---|
| 1 | Catalogue text search failed on PostgreSQL ("could not determine data type of parameter") | every medicine search would fail after the database migration | count query now names every bound value (`lib/customer-catalog.ts`) |
| 2 | New Purchase Order had no manufacturing date field | a required column could not be entered | field added |
| 3 | "Reports" menu opened an old analytics page | the required offline/online reports were only reachable from the counter screen | menu opens Sales Reports |
| 4 | Header search showed "not connected yet" | a visible control did nothing | searches Product Master |
| 5 | Dashboard "out of stock" counted empty batches | disagreed with Stock Alerts | same rule as Stock Alerts |
| 6 | Two supplier forms and two purchase order forms | two ways to do the same thing | one of each |

## Not verified

Real SMS OTP, verification and password emails, and online payment (not configured). PostgreSQL results are from a local database; staging runs on D1.
