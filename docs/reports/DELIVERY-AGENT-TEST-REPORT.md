# Delivery Agent test report

## Delivery Details validation, 11 December 2026

Code tested: `main` at `4c7f82c` (Delivery Details, commit `c967b9a`, also on staging). No application code was changed during this validation.

### Results

| Check | Result |
|---|---|
| PostgreSQL, full suite | **40 of 40 files, 318 tests passed**, 0 failed, 0 skipped |
| Unit and source tests | **608 passed**, 0 failed, 1 skipped |
| Delivery unit tests (8 files) | 47 of 47 passed |
| D1 integration against the production build | passed |
| TypeScript | passed |
| Lint | 0 errors, 31 warnings (all pre-existing) |
| Production build | passed |
| History workflow in a browser, 390 px, real PostgreSQL data | passed (below) |

Delivery-related PostgreSQL files: delivery details 11, cross-module journeys 18, admin home delivery 14, documents 6, authorization sweep 5, COD settlement 4.

### Previously blocked unit test

`tests/admin-sales-report-returns.test.mjs`, "local PostgreSQL sales calculation matches the D1 scenario matrix", failed only with `ECONNREFUSED 127.0.0.1:55432` while Docker was down. With the database running the file passes, 28 of 28.

### Skipped and intermittent tests

- Skipped by design: `tests/pg-bootstrap-schema.test.mjs` needs a separately prepared database (`URMED_PG_BOOTSTRAP_URL`). Not delivery-related; not run.
- `tests/pg/transactional-email-outbox-pg.test.mjs` failed once in an earlier full run. It passed in this full run and 12 further times on its own. The cause was not reproduced, so treat it as intermittent. It is not touched by delivery work.

### Completed deliveries (History)

Browser walk-through: **History** lists the completed delivery ("Customer details hidden after delivery") → opening it shows order, amount, step times and pharmacy → no customer name, phone, address or items, no directions, no action buttons → **Back** returns to History.

API check, same rider, after delivery (real handlers on PostgreSQL; responses searched for the customer's name, phone, email, address, coordinates and medicine):

| Rider request | Used by the rider screens | Customer data returned |
|---|---|---|
| `GET /api/delivery` | yes | none |
| `GET /api/delivery?orderId=` | yes | none |
| `GET /api/delivery/cod-custody` | yes (Cash) | none |
| `GET /api/orders` | **no** | **name, delivery address, medicine names** (DA-19) |
| `GET /api/orders/[id]/tracking` | **no** | **name**, on the "order placed" event (DA-20) |

Another rider gets an empty list and 404 for the delivery.

## DA-19 and DA-20 fixed (approved by the owner)

`lib/rider-privacy.ts`, applied only when the caller is a delivery rider:

- `GET /api/orders`: once an order is delivered, the customer's name, address and items are blank.
- `GET /api/orders` and `GET /api/orders/[id]/tracking`: events made by the customer show "Customer" instead of their name.

While a delivery is live the rider still receives what is needed to deliver it. Customers, pharmacies and administrators see exactly what they did before.

| Check after the fix | Result |
|---|---|
| New tests before the fix | failed, showing both leaks |
| PostgreSQL, full suite | 40 files, 321 passed, 0 failed |
| Unit and source tests | 608 passed, 0 failed, 1 skipped (as above). Two patterns in `order-workflow-authorization.test.mjs` updated for the new response lines |
| D1 integration, with new checks for both APIs | passed |
| TypeScript, production build | passed |
| Lint | 0 errors, 31 pre-existing warnings |

## Remaining issues

No test is failing. No known way remains for a rider to read a completed or cancelled order's customer details.

## Docker

**Error:** Docker Desktop 29.1.3 would not start: `initializing Inference manager: ... remove ...\AppData\Local\Docker\run\dockerInference: The file cannot be accessed by the system`, then the same for `...\AppData\Local\docker-secrets-engine\engine.sock`.

**Cause:** zero-byte connection (socket) files left after an unclean shutdown, which Windows cannot remove.

**What was done earlier today, with approval for the second occurrence:** the two folders holding them were renamed, not deleted; Docker recreated them. Four set-aside folders remain (`Docker\run.stale-20261211`, `…b`, `docker-secrets-engine.stale-20261211`, `…b`), holding only those zero-byte files.

**State during this validation:** Docker running normally; nothing was renamed or deleted. Images, containers and volumes are intact, including the other project's (`advocate-*`) and the data disk `docker_data.vhdx` (10.6 GB).

**Watch:** it has happened twice and may recur; updating Docker Desktop is advisable. Drive C: has 5.5 GB free.

## Staging (DA-19, DA-20)

Commit `8e5e199`, version `6806468e-9273-42c8-bbce-90657dc34e68`, approved and deployed 11 December 2026. Main pages load; the order, history and delivery APIs refuse signed-out requests (401). The rider-specific behaviour was **not** re-checked on staging (needs a signed-in rider with a completed delivery); it is covered by the PostgreSQL and D1 tests.
