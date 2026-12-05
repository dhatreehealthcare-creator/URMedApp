# URMED-STAGING-01 — Cloudflare D1 staging deployment preparation

**Prepared:** 4 December 2026 (Asia/Kolkata)  
**Decision: READY FOR CLOUDFLARE STAGING PROVISIONING.** The local, nondeployable staging template and its validation are ready for review. This is **not** approval to create resources, migrate D1, call providers or deploy. The first staging deployment remains gated on real staging identifiers, account and domain ownership, isolated provider setup, separate migration/deployment approvals and remote verification. Production readiness is not established.

## 1. Scope and existing architecture

Reviewed [SETUP-01](URMED-STAGING-SETUP-01.md), [SETUP-02](URMED-STAGING-SETUP-02.md), [SETUP-03](URMED-STAGING-SETUP-03.md), [APPROVAL-01](URMED-STAGING-APPROVAL-01.md), [SECURITY-04](URMED-SECURITY-04.md), [PG bootstrap](URMED-PG-BOOTSTRAP-01.md), current source and generated build. Branch `codex/urmed-security-02`, HEAD `b5d9a06`. Pre-existing changes were left in place.

The production artifact is built by Vite/Vinext and `@cloudflare/vite-plugin` from `vite.config.ts` and `worker/index.ts`, with local configuration generated at `dist/server/wrangler.json`. There is no root `wrangler.toml` or `wrangler.jsonc`. The build produces `dist/server/index.js`, `dist/client` assets and 59 packaged D1 SQL migrations under `dist/.openai/drizzle`. The generated local config uses `main: index.js`, `assets.directory: ../client`, `no_bundle: true`, compatibility date `2026-05-15`, `nodejs_compat`, `DB` and `BUCKET` bindings. Its D1 UUID is the all-zero placeholder, it has all four cron triggers, and it lacks an `IMAGES` binding. It is a **local build output, not a staging deployment manifest**. `scripts/validate-artifact.sh` validates that local output; its expectations were not weakened. `scripts/preview-production.sh` can load `.dev.vars` for **local preview only** and must not be used as a staging command.

The application selects D1 by default in `db/runtime.ts`/`worker/index.ts`; PostgreSQL is selected only with `URMED_USE_POSTGRES=1`. Staging explicitly sets `URMED_USE_POSTGRES=0` and has no PG URL, Hyperdrive or VPC binding. The previously approved PostgreSQL staging/private-network work is a separate later phase. No implicit switch to a production or PostgreSQL database is configured.

## 2. Prepared local staging configuration

Created `config/wrangler.staging.template.json`, `scripts/prepare-staging-config.mjs` and `tests/staging-config.test.mjs`. No application business logic, package manifest, migration, database schema or generated local config was edited. The template proposes Worker `urmed-staging`, `workers_dev: false`, custom domain `staging.<approved-domain>`, staging `APP_STAGE`, D1 runtime selector `0`, `DB`, `BUCKET`, `IMAGES`, observability, and **an empty cron list**. It intentionally contains placeholders and cannot be deployed as-is.

`node scripts/prepare-staging-config.mjs --check-template` checks the template against the current built Vinext config without using credentials or contacting Cloudflare. After provisioning and approval, `--render` copies the current build's entry point, compatibility settings and assets into ignored `dist/server/wrangler.staging.json`, inserts only supplied staging resource identifiers and fails if that output already exists. `--validate-prepared` checks that a previously rendered file still matches the current build and approved identifiers. A fresh build clears `dist`; render again for each immutable build. The script rejects missing or placeholder IDs, unexpected hostname/zone combinations, local integration authentication, PG connection variables, local Site Creator binding names and nonempty crons. Its synthetic test config validates against the installed Wrangler JSON schema. This is **local configuration validation**, not a Cloudflare account/entitlement check.

Required **nonsecret identifiers** for rendering (obtained from the authorized staging owner after resource creation):

| Variable | Required value and check |
| --- | --- |
| `URMED_STAGING_ACCOUNT_ID` | Approved Cloudflare account ID, 32 hex characters. |
| `URMED_STAGING_D1_DATABASE_ID` | Real dedicated staging D1 UUID, never the local all-zero UUID. |
| `URMED_STAGING_D1_DATABASE_NAME` | Dedicated name beginning `urmed-staging-`. |
| `URMED_STAGING_R2_BUCKET_NAME` | Dedicated bucket name beginning `urmed-staging-`. |
| `URMED_STAGING_APPROVED_ZONE` | Owner-approved Cloudflare zone; example/placeholder names rejected. |
| `URMED_STAGING_HOSTNAME` | Exactly `staging.` plus that approved zone. |

These syntax and name checks **do not prove ownership or isolation**. The owner must compare the account, zone, D1 UUID and bucket to the Cloudflare inventory, confirm they are not production resources, and record that review before remote actions. No actual account, route, D1 ID or bucket existence was queried here. The generated local all-zero D1 ID is unchanged.

## 3. D1, R2, Images and isolation

The rendered manifest binds only the approved dedicated staging D1 to `DB`, using `migrations_dir: ../.openai/drizzle` relative to `dist/server`. Before any remote migration, independently verify the target DB ID, migration inventory, backup/recovery method and current migration ledger. Do **not** infer that an HTTP 200 proves D1 isolation. Prove it later with a staging-only synthetic marker and Cloudflare D1 identity/row checks, and confirm production D1 lacks the marker using an authorized read-only review. No such remote proof exists yet.

The dedicated R2 bucket binds as `BUCKET`; current document keys use `purpose/{vendor-or-profile-id}/{uuid}.{extension}`. The bucket boundary, rather than a new prefix or modified upload logic, isolates staging objects. Restrict bucket access to the staging Worker/operator, allow only synthetic documents, use bounded upload/image tests and define cleanup/retention. No public R2 domain or production bucket is configured in the template. Access policy and actual bucket isolation remain unverified until provisioning.

`worker/index.ts` already handles `/_vinext/image` using a same-origin `ASSETS` fetch and `env.IMAGES.input(...).transform(...).output(...)`, with Vinext width/quality/MIME checks and security headers. The new manifest supplies the missing [Cloudflare Images binding](https://developers.cloudflare.com/images/optimization/binding/) as `IMAGES`. The local mocked route test in SECURITY-04 returned 200 for allowed raster input and 400 for SVG, HTML, external URL, invalid width and quality. That does **not** verify the live Images service, decoder behavior, entitlement or error fallback. Later use a small synthetic raster and malformed input, inspect content type/headers, transformation, size/CPU limits and logs, then clean up. Keep image and document access under existing application authorization.

The [custom domain route](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) is staged in the manifest. DNS/TLS changes happen during a future authorized deploy, not during this task. Validate ownership, certificates and the absence of production route overlap first. `observability.enabled` prepares Worker logs; account-specific access, retention, redaction, alerting and cost controls still require owner setup.

## 4. Staging authentication and provider inventory

No real secret value belongs in the template or report. The Worker consumes the following names in `worker/index.ts` and `lib/runtime-env.ts`:

| Area | Names and staging requirement |
| --- | --- |
| Auth | `SUPABASE_URL`, `SUPABASE_ANON_KEY`: separate staging project and synthetic accounts/roles. Confirm staging site URL, email/reset redirects and callback allowlist under the approved hostname. Inspect cookie and session isolation across hostnames before auth smoke tests. |
| Encryption | `DATA_ENCRYPTION_KEY`: independent staging key, securely injected, with custody/rotation plan. |
| Payment | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`: test-mode credentials and staging-only webhook endpoint/signature. No live charge, refund or settlement. |
| Email | `RESEND_API_KEY`, `RESEND_FROM_EMAIL`: staging sender and allowlisted synthetic recipient/sink. No real customer message. |
| Optional controlled jobs | `REMINDER_JOB_SECRET` only if a later approved manual reminder trigger requires it. |
| Optional e-invoicing | `EINVOICE_API_URL`, `EINVOICE_API_KEY` only for an approved sandbox; absent initially. |

`SUPABASE_ANON_KEY` and Razorpay's key ID may be client-visible by design, but both must identify staging/test projects. All provider values and calls remain unconfigured/unverified here. Never set `INTEGRATION_TEST_AUTH_SECRET`, `URMED_LOCAL_TEST_AUTH`, `DATABASE_URL` or `URMED_PG_DATABASE_URL` on this D1-first staging Worker; never copy `.dev.vars` into a remote command. `APP_STAGE=staging` and `URMED_USE_POSTGRES=0` are the only literal application variables in the prepared manifest. Independent provider approval is required before calls or communications.

## 5. Scheduled jobs

The generated **local** config retains four schedules, while the prepared **staging** config has `triggers.crons: []`. `worker/index.ts` dispatches by exact expression; later adding one schedule enables that handler. Each later activation needs its own reviewed manifest change, synthetic data, monitoring, idempotency/replay evidence and approval:

| Handler | Expression | Side effect to control |
| --- | --- | --- |
| Reservation recovery | `*/5 * * * *` | Releases expired order reservations and inventory custody; check duplicate dispatch and stock consistency. |
| Reminder processing | `*/15 * * * *` | Generates reminders and may enqueue communication; use a test sink and synthetic users. |
| Vendor inventory alerts | `30 0 * * *` | Generates vendor alerts; check ownership and duplicate windows. |
| Transactional email outbox | `7,17,27,37,47,57 * * * *` | Sends queued email; require a staging sender/recipient allowlist and replay controls. |

No cron was activated. Existing idempotency and ownership logic remains unchanged; it must be verified against the deployed isolated D1 before enabling any schedule.

## 6. Local validation evidence and limits

All checks below used the working tree and local/synthetic facilities. Node 24 from the installed Codex runtime was used for Wrangler/tests/build because the default shell Node 20 is below Wrangler's Node 22 minimum; future operators need Node 22 or newer.

| Check | Result |
| --- | --- |
| Dependency audit | `npm audit --omit=dev --json`: **0 production advisories**. Full `npm audit --json`: **30 findings** (0 critical, 14 high, 15 moderate, 1 low); development/toolchain risks remain per SECURITY-04. No packages changed. |
| TypeScript / ESLint | `tsc --noEmit` passed; full ESLint passed with zero errors and two existing navigation warnings. |
| Unit tests | **411 passed, 1 skipped, 0 failed** (412 total). The isolated PG schema test is intentionally skipped without its explicit local database selector. |
| D1/R2 integration | `scripts/test-integration.sh` passed using temporary local state and mocked integrations. No hosted D1/R2 calls. |
| Focused PostgreSQL | Adapter, reporting and bootstrap-schema tests **9/9 passed** against retained isolated loopback `urmed_bootstrap_final_20261204`; no shared DB reset or remote migration. This is regression evidence only for the separate PG path. |
| Vinext build / artifact | `scripts/build-verified.sh` and packaged artifact validator passed. Build retains the local placeholder/crons by design; staging rendering is separate. |
| Staging config | `--check-template` passed; `node --test tests/staging-config.test.mjs` **2/2 passed**, including installed Wrangler JSON schema validation with synthetic IDs. `--render` was not run because real approved IDs are unavailable. |
| Artifact reference scan | Searched 27 built server JavaScript files for known local Site Creator DB/bucket names, all-zero placeholder UUID and `.dev.vars`; no matches. This is a bounded literal scan, not proof that no inlined or runtime production connection exists. |
| GL boundary | Read-only check of the retained isolated local PG database found **0 `accounting_cutover_configs` rows and 0 `journal_entries` rows**: no GL enablement or T0 there. Shared/remote accounting state was not queried. No GL writes were made. |

No remote Worker, hosted D1/R2, Cloudflare Images, auth tenant, payment/email sandbox, live route, Linux CI deployment or recovery drill was tested. Remote isolation and deployed reachability remain open.

## 7. Future remote sequence and command plan — **do not run without separate approvals**

Cloudflare actions below are examples for an operator **after** account, resource identity, cost and change-window approvals. The commands were checked against installed Wrangler 4.92.0 help; no command in this section was executed. Do not put credentials in command arguments, Git, logs or this report. Ensure the CLI is authenticated to the **approved staging account** by an operator and verify `--config` targets the rendered manifest. Preserve a digest of `dist/server/index.js`, client assets, packaged migration files and the manifest for the deployment record.

1. **Approve resource design and budget:** owner confirms staging account/zone, `urmed-staging` name, `staging.<approved-domain>`, ingress restriction, D1/R2/Images entitlement, log retention, rollback owner, sandbox identities and no overlap with production. A Worker may be reserved/created in the dashboard under its own authorization; otherwise `wrangler deploy` creates/publishes it later. Merely naming a Worker in a file creates nothing.
2. **Approve and create staging D1 and R2 independently:** `wrangler d1 create <approved-staging-d1-name>` and `wrangler r2 bucket create <approved-staging-r2-name>`. Record the returned real D1 UUID and inventory, with no automatic config update. Take/plan a staging-only D1 pre-migration backup/export. Images uses an account binding in the manifest; verify entitlement, not a fabricated Images resource ID.
3. **Approve hostname/route and config:** owner verifies the Cloudflare zone and DNS/TLS route. Set the six **nonsecret** `URMED_STAGING_*` renderer values in the operator's controlled environment. Rebuild with the verified build script if needed. Run `node scripts/prepare-staging-config.mjs --render`, then `node scripts/prepare-staging-config.mjs --validate-prepared`, `node --test tests/staging-config.test.mjs` and `scripts/validate-artifact.sh` locally. Review the rendered JSON and verify `triggers.crons=[]`, `URMED_USE_POSTGRES=0`, one staging `DB`, one staging `BUCKET`, `IMAGES`, no PG URL, no test-auth value and no production account/route. The rendered file is ignored under `dist/` and cannot be reused after a fresh build without rerendering.
4. **Approve and inject staging-only secrets/variables:** use a separately approved secure secret channel, for example `wrangler secret put <APPROVED_SECRET_NAME> --config dist/server/wrangler.staging.json` for each needed name. Confirm Wrangler's behavior for a not-yet-deployed Worker: secret injection may create or modify a draft Worker, so this is itself a remote change gate. Never use `.dev.vars`, shell history containing values, or a production provider project. Approve provider sandbox calls separately.
5. **Approve D1 migration as its own change:** record the actual D1 UUID, backup and packaged 59-file migration inventory, then run **only against the approved staging binding**: `wrangler d1 migrations apply DB --remote --config dist/server/wrangler.staging.json`. Wrangler prompts interactively and captures a backup; review the exact target and pending migration list before confirmation. Verify ledger/schema and staging identity afterward. No remote migration was run here. If the first Worker does not yet exist, confirm the Wrangler command's account/config resolution in the approved change window before applying; stop on ambiguity.
6. **Approve immutable deployment separately:** compare the artifact/manifest hashes to the reviewed set, confirm secret presence by **name only**, D1 schema readiness, custom-domain route, `workers_dev=false`, no cron triggers and rollback path. Then `wrangler deploy --config dist/server/wrangler.staging.json`. This operation creates/publishes the Worker if necessary and may attach the custom domain/DNS/TLS. Do not assume a dry run or local build proves this remote result.
7. **Approve and run bounded smoke/security tests:** confirm deployed version, route, headers, synthetic auth/RBAC denials, D1-only data marker, R2 synthetic upload access, live Images transform/negative input, audit/log redaction and no cron dispatch. Verify provider modes before any test transaction/message. Review OG/RSC/dependency reachability and rollback per SECURITY-04. Capture evidence, clean up synthetic objects, and keep GL off/T0 unset/journals zero.

Every numbered remote action needs the owner approval named in [APPROVAL-01](URMED-STAGING-APPROVAL-01.md); the migration, deployment, provider calls and active probes need separate approval after provisioning. If Worker creation and migration sequencing cannot be made safe for the first deployment, resolve that operational ordering before executing either action. No PostgreSQL/RDS/private network resource is needed for this **D1-first** staging step; those remain pending for the separate PG staging phase.

## 8. Remaining prerequisites, risks and decision

**Unverified/required:** approved Cloudflare account and zone; dedicated D1 UUID/name and R2 bucket; Images entitlement; staging DNS/TLS and ingress restrictions; Supabase staging project/callbacks/synthetic users; Razorpay test and Resend sink credentials; staging encryption key; secret handling; log/alert retention; budget/owners; D1 backup/recovery and migration approval; immutable artifact and rollback approval; live Images/security smoke; Linux CI; and the remaining full-audit development/toolchain findings. The existing PG staging runner is loopback-only; do not treat this D1 deployment package as approval for remote PG migration. No production identifier was intentionally placed in the template, but actual isolation can be proven only after owner inventory review and approved deployed checks.

**Final decision: READY FOR CLOUDFLARE STAGING PROVISIONING** as a local configuration package, conditional on the separate resource approvals above. **Not ready for D1 migration execution or deployment without those approvals and real identities.** The only new tracked-location files are the template, renderer, test and this report. The six pre-existing modified files and pre-existing untracked migration/security/staging documents remain untouched; the branch and HEAD are unchanged. `git diff --check` found no whitespace errors (one existing CRLF conversion warning). No resource was created or changed remotely, no deployment or remote migration was executed, no provider was called, and no commit or push occurred. D1 remains default, PostgreSQL remains opt-in, and this staging manifest explicitly disables PostgreSQL and all cron triggers.
