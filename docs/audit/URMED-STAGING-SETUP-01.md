# URMED-STAGING-SETUP-01 — Staging environment setup package

**Prepared:** 3 December 2026 (Asia/Kolkata)  
**Decision: STAGING SETUP PLAN READY FOR REVIEW.** This document specifies a proposed isolated environment and approval gates. It does not establish that staging exists, that its integrations work, or that security verification has passed.

## 1. Basis and gaps

Read [staging readiness](URMED-STAGING-SECURITY-01.md) and [SECURITY-01](URMED-SECURITY-01.md), [SECURITY-02](URMED-SECURITY-02.md), [SECURITY-03](URMED-SECURITY-03.md), and [SECURITY-04](URMED-SECURITY-04.md). Branch `codex/urmed-security-02` and HEAD `b5d9a06` matched the request. Nine pre-existing worktree entries were preserved; this report is the only new file. No remote environment was inspected. The last local evidence is 30 full-audit package findings (0 critical; 14 high, 15 moderate, 1 low), zero production-only findings, and the local Worker tests recorded in SECURITY-04. Those results do not prove staging reachability.

`vite.config.ts` constructs a **local** Cloudflare configuration. The generated `dist/server/wrangler.json` has `nodejs_compat`, four crons, `DB` with a placeholder D1 ID, `BUCKET` with a local bucket name, and packaged assets. It has no `IMAGES`, PostgreSQL/Hyperdrive/VPC binding, staging Worker identity, staging route or staging environment variables. `worker/index.ts` needs `IMAGES` for `/_vinext/image`; it passes runtime variables to `lib/runtime-env.ts`. `db/runtime.ts` defaults to D1 and requires `URMED_USE_POSTGRES=1` plus a PG URL to opt in. No repository staging deployment manifest or staging migration runner was verified. Local `.dev.vars` values were not read; `scripts/preview-production.sh` auto-loads local environment files and is **not** a staging deployment procedure. Remote resources might exist independently; their existence remains unverified.

## 2. Proposed isolated architecture and infrastructure inventory

| Resource | Staging requirement | Isolation and verification |
| --- | --- | --- |
| Worker, route, assets | Dedicated `urmed-staging` Worker (proposed name), separate staging host or restricted route, immutable build identity and compatibility settings | Explicit staging account/zone/route ownership; deny production routes; record source commit, lockfile hash, artifact digest and deployed version. Do not copy the generated local placeholder manifest directly. |
| D1 | Dedicated staging database bound as `DB`, even when PG experiments are planned because the packaged artifact expects the binding | Obtain real staging ID only after approval; compare account/database ID against an owner-approved allowlist and production denylist before migration or deployment. D1 remains runtime default. |
| R2 | Dedicated staging bucket bound as `BUCKET`; synthetic document/image objects only | Separate bucket/account permissions, upload size/type limits, object ownership checks, lifecycle cleanup and no production bucket token. |
| Images and assets | Explicit Cloudflare Images `IMAGES` binding and packaged `ASSETS` fetcher | Bind only staging resources; use small synthetic PNG/JPEG/WebP, bounded malformed samples, no real customer image. Validate live transform and error behavior. |
| PostgreSQL, optional | Dedicated isolated PG database and private Worker connection path if PG staging is in scope | `URMED_USE_POSTGRES=1` explicitly, staging-only URL, TLS, constrained role, network allowlist, connection/pooling budget, fail-closed check. No production connection string. Hyperdrive/VPC/RDS route is a separate architecture decision; do not assume the current Worker can use one. |
| Auth | Separate Supabase project/tenant, allowlisted staging redirect URLs, synthetic identities for customer, vendor, admin and delivery roles | Isolated cookies/session origin, token validation, revocation and cross-role tests. Do not enable local integration login in staging: it is restricted to `APP_STAGE=integration` and loopback PG. |
| Providers | Razorpay test account/webhook, Resend test sender and sink, optional e-invoice test endpoint | Test keys only; no live capture, real email/SMS or statutory submission. Supabase-controlled OTP/SMS delivery must use provider sandbox/test settings and allowlisted synthetic numbers. |
| Operations | Separate logs/traces, alerts, access control, retention and backup destination | Redact tokens, payment details, patient data and connection strings. Initially disable scheduled triggers or point them only at isolated data and test sinks; authorize activation separately. |

Keep staging host, Supabase redirect allowlist, Razorpay webhook URL, cookie scope and CSP origins aligned. Record DNS/TLS ownership before routing traffic. Roll back by switching the staging route to the last known good Worker version and restoring **staging-only** database/object snapshots as needed; define data compatibility before rollback. Never route a previous Worker to newer incompatible schema without a reviewed recovery path.

## 3. Runtime variable inventory

The table covers `worker/index.ts`/`lib/runtime-env.ts`. “Declared” means a key is in source, **not** that a staging value exists. No values were examined. Bindings (`ASSETS`, `DB`, `BUCKET`, `IMAGES`) are platform bindings, not text environment variables.

| Variable | Consumer and purpose | Required for staging scope | Secret? | Scope and repository status |
| --- | --- | --- | --- | --- |
| `APP_STAGE` | Runtime stage label, test-auth gate | Yes: `staging` | No | Local/integration/staging/production; declared, no staging value verified |
| `URMED_USE_POSTGRES` | DB selector | Yes: `0`/unset for D1; `1` only for approved PG run | No | All scopes; declared, no staging value verified |
| `URMED_PG_DATABASE_URL` | Preferred PG connection | Only if PG selected | Yes | Staging-only distinct from production; declared, no staging value verified |
| `DATABASE_URL` | Alternate PG connection | Only if PG selected and preferred URL absent; avoid configuring both | Yes | Staging-only; declared, no staging value verified |
| `SUPABASE_URL` | Server/client auth tenant | Yes for provider-backed auth | No | Staging tenant; declared, no staging value verified |
| `SUPABASE_ANON_KEY` | Supabase public client credential | Yes for provider-backed auth | Public client key, restrict tenant and policy | Staging tenant; declared, no staging value verified |
| `RESEND_API_KEY` | Transactional email | Only for approved sandbox email tests | Yes | Staging sender/sink; declared, no staging value verified |
| `RESEND_FROM_EMAIL` | Sender identity | With Resend tests | No | Staging sender; declared, no staging value verified |
| `RAZORPAY_KEY_ID` | Checkout public key | With payment sandbox tests | Public identifier | Staging test account; declared, no staging value verified |
| `RAZORPAY_KEY_SECRET` | Payment server authentication | With payment sandbox tests | Yes | Staging test account; declared, no staging value verified |
| `RAZORPAY_WEBHOOK_SECRET` | Signed webhook verification | With webhook tests | Yes | Staging webhook; declared, no staging value verified |
| `DATA_ENCRYPTION_KEY` | Sensitive-field encryption | Yes for workflows using encryption | Yes | Unique staging key and recovery custody; declared, no staging value verified |
| `REMINDER_JOB_SECRET` | Manual reminder-processing endpoint | Only if that endpoint is enabled/tested | Yes | Staging-only; declared, no staging value verified |
| `EINVOICE_API_URL` | Optional e-invoice integration | Only for approved mock/sandbox | No, endpoint still controlled | Staging/test endpoint; declared, no staging value verified |
| `EINVOICE_API_KEY` | Optional e-invoice authentication | Only with sandbox endpoint | Yes | Staging-only; declared, no staging value verified |
| `INTEGRATION_TEST_AUTH_SECRET` | Integration-test auth | **Do not set in staging** | Yes | Integration/local only; declared |
| `URMED_LOCAL_TEST_AUTH` | Local test login | **Do not set in staging** | No | Integration/loopback only; declared |

| Platform binding | Requirement and current evidence |
| --- | --- |
| `ASSETS` | Required for packaged static assets and image source fetch; generated local build declares assets. Confirm deployed binding. |
| `DB` | Required D1 binding; generated local ID is a placeholder, not a staging ID. |
| `BUCKET` | Required R2 binding; generated local bucket is not staging proof. |
| `IMAGES` | Required by image route; absent from inspected generated config. Add only in approved staging configuration. |
| Hyperdrive/VPC | Not declared by inspected generated config or consumed directly by Worker code. Architecture and PG driver connection strategy require design validation before any staging PG claim. |

## 4. Database initialization and isolation plan

**D1 track:** provision a new staging D1, bind it as `DB`, validate the account/database identifier, then apply the packaged migrations in `dist/.openai/drizzle` in recorded order with the approved remote migration mechanism. The source migrations are under `drizzle/` and packaged by the build. Review seed-product volume, generated migration list, destructive statements and fixture needs before execution. The `--local` preview script and its placeholder ID are not a remote migration recipe. Record migration history, schema object counts and a staging backup/export before and after. Populate only synthetic actors and business fixtures through approved setup scripts or application flows.

**PostgreSQL track, if approved:** create a separate staging database and least-privilege runtime/migration roles. First identify and review the authoritative **base PG schema and migration history**: `drizzle.config.ts` points generation at `drizzle-pg`, but no ready-to-apply, versioned base migration set was established by this assessment. `db/pg/0001`–`0005` supply extensions/constraints, triggers, five views, search indexes and adjustment reason seed; they do not by themselves create the full base schema. Do not apply them against an empty database as if they did. After base schema is approved and applied, review order/dependencies for those supplements, then compare object definitions and required reference rows. Test no production hostname/DB ID is reachable from the staging role, prove explicit PG opt-in and fail-closed behavior, and prohibit D1 fallback. Use synthetic data only; no production snapshot, ETL, backfill or cutover.

Read-only validation after authorized setup: current database/account identity matched to the staging allowlist; migration ledger and expected tables; D1/PG foreign-key checks; the five PG views (`inventory_alerts`, `sellable_inventory`, `vendor_compliance_summary`, `v_cod_rider_custody_summary`, `v_razorpay_clearing_reconciliation`); eight inventory adjustment reason definitions; row counts and synthetic fixture IDs; `gl_enabled=0`, T0 null/unset and `journal_entries=0`; no real customer records. Capture sanitized query text and counts, never connection strings. Backup/recovery: agree point-in-time or snapshot capability, encryption, retention, restore owner and a staging-only restore drill before business writes. Validate both DB and R2 restoration where records reference objects.

## 5. Provider and security verification package

**Passive checks first:** compare source/lockfile/build hashes to deployed Worker ID; inspect deployed routes/binding names, CSP/security headers, logging redaction and dependency module graph. Re-run full and production-only audit on the exact lockfile. Preserve SECURITY-04 classification of all 30 findings; specific follow-ups are possible OG/Satori/fflate inlining, RSC handler reachability, `image-size` build-input parsing, local Miniflare Sharp, and live Images decoder behavior. A package-name absence or route 404 alone is insufficient proof of non-execution.

**Active probes require a separate approval and window:** bounded normal, invalid and malformed requests to discovered OG routes; trace whether OG/RSC modules are bundled, loaded and invoked. Probe `/_vinext/image` with small valid staging rasters, invalid parameters, external/traversal URLs, unsupported MIME, truncated and capped oversized inputs; verify no Sharp/native Worker path, unsafe fallback, cross-origin fetch or unbounded CPU/memory. Test synthetic Supabase sessions, role/ownership denials, invalid/replayed Razorpay sandbox webhooks, refund failure, Resend sink failure, R2 wrong-owner access, input limits, scheduled-job idempotency and redacted error logs. Capture request ID, timestamp, Worker version, route, status, latency, binding invocation and audit ID; stop on real egress, cross-tenant leak, DB fallback, GL journal or persistent corruption. No exploit payload against a shared service.

## 6. Execution checklist — **plan only; none executed**

| Step | Authorization and prerequisites | Expected result and evidence | Recovery |
| --- | --- | --- | --- |
| 1. Inventory and design sign-off | Resource owners approve account, host, region, scopes, cost ceiling and staging allowlist | Signed non-secret environment map and production denylist | Stop before provisioning if identifiers overlap |
| 2. Provision Worker route, D1, R2, Images, optional PG/network | Separate infrastructure authorization; dedicated accounts/permissions | Resource IDs/binding names, isolated IAM/network and DNS/TLS evidence | Delete or detach only newly created staging resources under a separate change plan |
| 3. Initialize DBs | Separate migration authorization; reviewed schema sequence, backups and fixture plan | Migration ledger, schema/view/reference counts, identity and GL baseline | Restore staging snapshot; never use production restore target |
| 4. Configure bindings and variables | Separate configuration authorization; secret owners inject values directly | Redacted binding inventory, stage label, no local-test auth, endpoint allowlist | Revert staging Worker version/config and rotate exposed staging credentials if necessary |
| 5. Prepare provider sandboxes and test users | Provider owner approval; allowlisted synthetic recipients/identities | Sandbox account identifiers, callbacks/webhook registration, test users | Revoke staging keys/users and disable callbacks |
| 6. Build and deploy immutable artifact | Separate deployment authorization; validated build and artifact digest | Deployed Worker ID/hash matches approved artifact; staging route only | Route to previous compatible staging Worker version |
| 7. Smoke test | Separate remote-test authorization; isolated data and provider mocks | Health/route/assets/image/auth baseline, no production egress, D1/PG selector proof | Disable staging route/cron; restore staging data if needed |
| 8. Security and business verification | Separate active-probe/provider-call authorization; limits and test window | Case-level traces, audit/DB checks, negative tests, disposition of residual findings | Stop probes, disable staging egress/cron, restore isolated fixtures |
| 9. Rollback drill and decision | Owner approval and preserved staging backup | Timed route rollback and DB/R2 recovery evidence; written go/no-go | Keep staging isolated; do not promote to production |

No cost quote is reliable from repository evidence. Before step 1, owners should estimate Worker requests/CPU, D1 reads/writes/storage, R2 storage/operations/egress, Images transformations, logs, Supabase/Resend/Razorpay sandbox limits, and optional RDS instance/storage/backup/Hyperdrive/VPC costs under the intended region and current account plans. Set alerts and a spending cap where supported; validate current provider pricing separately.

## 7. Decisions and authorization gate

Decide: existing versus new staging account; staging hostname and access policy; D1-only first or parallel isolated PG track; authoritative PG base schema and migration runner; private PG connectivity design; whether crons start disabled; Images provisioning; provider mocks versus real sandbox calls; retention/restore owners; and treatment of the 30 full-audit findings. These choices affect the actual configuration and cannot be inferred from local files.

Separate explicit approval is required for **each** provisioning, deployment, remote configuration or secret update, DB migration/write, provider sandbox operation, and active security probe. This document provides a reviewable plan, not that approval. No remote resource, provider, production database or business transaction was accessed or changed in this task. No commit or push occurred. D1 default and PG explicit opt-in were preserved in code; this task made no GL, T0 or journal change. The last local read-only verification of GL-off/T0-unset/zero journals is in SECURITY-04; no database query was performed here.
