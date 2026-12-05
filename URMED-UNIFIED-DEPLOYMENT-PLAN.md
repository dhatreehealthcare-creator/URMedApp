# URMedApp unified deployment plan

**Assessment date:** 4 December 2026 (Asia/Kolkata)  
**Scope:** Read-only inspection of the signed-in Hostinger hPanel, authenticated Cloudflare Wrangler session, repository and existing audit reports. **No service was bought or activated; no resource, DNS record, application file, secret, database or deployment was changed.** This document is an execution plan, not evidence of staging or production acceptance.

## Executive recommendation

Use **Cloudflare Workers + an isolated D1 database + an isolated R2 bucket** for the first business-capable staging deployment. This matches the current Vinext Worker and D1-default application with the fewest new operational components. Use `workers.dev` initially. Do **not** buy a Hostinger VPS for this phase: the account has no active VPS visible, and neither the existing Business Web Hosting allocation nor its phpMyAdmin database is a verified PostgreSQL service. Keep the PostgreSQL Worker as a **later isolated experiment** after private connectivity, backup/restore and historical-data migration are proven. Hostinger's existing domains or email could be reconsidered for eventual production use only after ownership and DNS/provider decisions; neither is needed for initial `workers.dev` staging.

The immediate gate is **R2 subscription/access**: `wrangler r2 bucket list` still fails with Cloudflare code **10042**, “Please enable R2 through the Cloudflare Dashboard.” R2 is needed for URMedApp's document/prescription/compliance upload and download paths. No staging resource has been provisioned, and the current staging renderer still targets a custom domain and mandatory Images binding. Account-specific Cloudflare billing, Images entitlement, staging authentication and approval to provision/migrate/deploy remain unverified.

## 1. Verified Hostinger inventory

Inspected the current signed-in hPanel read-only on 4 December 2026. Account identifiers, email addresses, payment details, server IPs, usernames and individual unrelated domain names are intentionally omitted here.

| Service | Observed capability / status | Deployment implication |
| --- | --- | --- |
| Web hosting | One active **Business Web Hosting** allocation, expiring **15 August 2028**; hPanel lists **10 websites** against the allocation and the Websites screen shows 11 site entries across two pages. Plan details show **2 CPU cores, 3,072 MB RAM, 200 GB disk, 600,000 inodes, 100 website/add-on limit, 120 max processes, 60 PHP workers, unlimited stated bandwidth**. Usage page showed **9.43 GB / 200 GB disk** and **162,043 / 600,000 inodes**. Hosted in India; backup location shown as Singapore. | Existing shared hosting is active but is not a drop-in replacement for the Cloudflare Worker runtime. The plan advertises Node 18/20/22/24 and Next.js/Express/Vite web-app support; actual Vinext Worker, D1 and R2 compatibility on this platform is **NOT VERIFIED**. |
| Websites | Existing WordPress, PHP/HTML and AI Builder sites are allocated. No URMedApp website was observed. | Do not alter unrelated sites or assume an available production slot is approved. |
| VPS | VPS hPanel presents **Set up VPS** / purchase offerings; no active VPS instance, CPU/RAM/disk/OS assignment or backup for an owned VPS was displayed. | A VPS would be a **new purchase and self-managed service**. Capacity and OS for this account are **NOT VERIFIED**. |
| Databases | Representative Business Web Hosting site's Databases page showed an assigned database with **phpMyAdmin**, external connections off. | This is evidence of MySQL-compatible tooling, **not PostgreSQL**. PostgreSQL availability on the existing shared plan is **NOT VERIFIED**; do not plan to host URMedApp's PostgreSQL there. No business records were opened. |
| Domains/DNS | hPanel lists **three active Hostinger-registered domains** and **nine external-domain entries** connected to services, with Manage DNS actions for several. One external entry is explicitly available to buy, so it is not an owned domain. | DNS management is present for some domains, but authority to use any for URMedApp is **NOT VERIFIED**. Initial staging needs no domain purchase or DNS change. |
| SSL | A representative hosted site's SSL page showed **Active Lifetime SSL**. | This does not verify TLS for a future URMedApp custom host. Cloudflare `workers.dev` supplies the initial hostname/TLS path, subject to deployment validation. |
| Backup/recovery | Business hosting Backups page showed **daily automated website backups**, a latest backup dated **4 December 2026**, manual backup creation once per 24 hours, and restore/download/history tabs. Backup plugin archives, cache and database export files are excluded. | These backups cover the existing Hostinger website allocation, **not future D1/R2 or a hypothetical VPS PostgreSQL database**. Restore was not tested. |
| Email | Five **Free Business Email** plan entries, expiring with hosting on **15 August 2028**, auto-renewal off. | Not a verified substitute for the app's Resend transactional email path. No mailbox contents were accessed. |
| Billing | Subscriptions lists Business Web Hosting and three domains. The displayed Business Web Hosting **renewal price is ₹23,952 excluding tax**, expiry **15 August 2028**. | The renewal *period*, current monthly charge and incremental URMedApp charge are **NOT VERIFIED**; do not divide this amount into a monthly estimate. No payment method/details were inspected. |

Public Hostinger [VPS plans](https://www.hostinger.com/in/vps-hosting) are offers, **not owned resources or an account quote**. At inspection the public KVM 1 offer showed 1 vCPU, 4 GB RAM, 50 GB NVMe, weekly VPS backups, ₹599/month equivalent with **₹14,376 paid upfront for 24 months**, then ₹999/month equivalent on a 24-month renewal. KVM 2 showed 2 vCPU, 8 GB RAM, 100 GB NVMe, ₹779/month equivalent, **₹18,696 upfront for 24 months**, then ₹1,199/month equivalent renewal. Taxes, region availability and any necessary backup/monitoring add-ons are unverified. These public offers do not establish adequate sizing for URMedApp.

## 2. Verified Cloudflare inventory

Used Node **24.22.3** for installed Wrangler **4.92.0**. The default terminal Node was 20.20.2 and cannot run this Wrangler; this is a local tooling issue, not a Cloudflare account failure. `npx wrangler whoami` authenticated to the previously selected staging account ending **2ac3**. The session shows `workers (write)`, `workers_scripts (write)` and `d1 (write)` scopes; no explicit R2, Images or Billing scope. A displayed scope is not proof that a future write/deploy will succeed or that its cost is authorized.

| Capability | Result | Evidence / limit |
| --- | --- | --- |
| Workers / `workers.dev` | **VERIFIED from prior authenticated account GETs.** Existing account Workers subdomain is available; one unrelated Worker exists. `urmed-staging-d1` and `urmed-staging-pg` were absent at prior inventory. A current read-only deployments query for `urmed-staging-d1` returns Cloudflare **10007: Worker does not exist**. | Proposed URL shapes are `https://urmed-staging-d1.<account-subdomain>.workers.dev` and later `https://urmed-staging-pg.<account-subdomain>.workers.dev`. Neither is live. Recheck name and route before provisioning. The subdomain itself is omitted from this report to avoid publishing account-linked identifiers. |
| D1 | `npx wrangler d1 list` succeeded with **no databases listed** in the current session. Prior account GET also returned zero. | `urmed-staging-db` is not provisioned; actual UUID does not exist. `d1 (write)` is present but creation has not been tested or approved. |
| R2 | `npx wrangler r2 bucket list` exited **1**, error **10042**, instructing Dashboard activation. | R2 bucket inventory, `urmed-staging-files` name availability and create permission are **BLOCKED**. Per [Cloudflare R2 setup](https://developers.cloudflare.com/r2/get-started/), an account R2 subscription must be completed in Dashboard. The owner must personally review/accept terms; no checkout was performed here. After activation, an administrator must confirm R2 list and write grants. |
| Images | Prior Images API stats query returned **403/10000**; no Images grant appears in Wrangler scopes. | Entitlement, binding operation and account-specific charges are **NOT VERIFIED**. App's `/_vinext/image` route invokes `env.IMAGES`; without the binding, optimized-image requests can fail. Review actual rendered image use and either provision the binding with approval or explicitly disable/avoid image optimization for initial staging and verify the affected UI. |
| Billing / plan | Prior Billing API query returned **403/10000**; no Billing grant appears. | Current Workers plan, included usage, charges and payment state are **NOT VERIFIED**. An authorized billing owner must check hPanel-equivalent Cloudflare dashboard and set the spending ceiling. |
| Zones | Prior read-only inventory found no accessible Cloudflare zones. | No issue for initial `workers.dev`; no custom domain or DNS action is proposed. |

The selected account is approved **as the temporary staging account** by the user, but account ownership/role, named infrastructure/security/billing owners, spending ceiling, access policy and separate operation approvals are not recorded as complete. Existing staging evidence is in [the master report](docs/audit/URMED-STAGING-MASTER-01.md).

## 3. Application readiness and deployment dependencies

| Topic | Repository evidence | Consequence |
| --- | --- | --- |
| Git state | Branch `codex/urmed-security-02`; six tracked files already modified (`package.json`, lockfile, one integration script and three tests), plus untracked staging reports/config, PostgreSQL migrations, scripts and tests. | Preserve all work. This report is the only intended new file; no reset, clean, stash, commit or push. |
| Runtime | `vinext` **0.0.50**, React 19.2.9, Vite 8; `worker/index.ts` is the Worker entry point. `db/runtime.ts` selects D1 unless `URMED_USE_POSTGRES=1` with a PG URL. | D1-first Worker follows the current architecture; PG must remain explicit opt-in and fail if its URL is missing. |
| D1 migrations | `drizzle/` contains 59 numbered SQL migrations (prior staging audit). The generated Worker manifest points its migration directory to `../.openai/drizzle`; that directory is **not present in the current checkout/build output inspected here**. | Before remote migration, verify the authoritative migration source/package path, exact order, clean-database execution and backup/restore on an isolated local or disposable staging database. Do not run the current path blindly. |
| R2 | Worker requires `BUCKET`; document routes call `getR2().put/get/delete`. Prescriptions, vendor compliance and proof documents depend on storage. | For **business-capable** acceptance, dedicated R2 is mandatory. A page-rendering smoke test without it is not business acceptance. |
| Images | Worker calls Cloudflare Images in `/_vinext/image`; local SECURITY-04 tested a mocked binding, not live Images. | Binding entitlement and live behavior remain a separate acceptance item. Avoid treating all images as safe/working while unbound. |
| Staging config | `config/wrangler.staging.template.json` and `scripts/prepare-staging-config.mjs` hardcode `urmed-staging`, `workers_dev:false`, `staging.<approved-domain>`, mandatory `IMAGES`, D1 `DB`, R2 `BUCKET`, `URMED_USE_POSTGRES=0`, and empty cron list. The generated `dist/server/wrangler.json` has a placeholder D1 ID, non-staging R2 name and **four cron schedules**. | A reviewed **staging-only configuration/renderer change** is required for `urmed-staging-d1`, workers.dev, actual isolated resource IDs, optional Images treatment and `crons:[]`. Never deploy the generated default manifest as staging. This assessment did not edit code/config. |
| PostgreSQL | Local six-file PostgreSQL 16 clean bootstrap and idempotent second run were documented; historical 97-source-to-96-target migration, private Worker connectivity and staging restore remain unverified. | Later `urmed-staging-pg` only, separate database/storage/route and explicit opt-in. An active Hostinger VPS is absent and secure private connectivity from Workers to a hypothetical VPS is **NOT VERIFIED**. |
| Authentication | Supabase-backed authentication and RBAC; staging project, redirects/cookies and synthetic users are unverified. | Use a staging-only Supabase project/config and test identities. Do not put local test-auth switches on a public Worker. |
| Other config | Worker names `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `DATA_ENCRYPTION_KEY`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`; optional `REMINDER_JOB_SECRET`, `EINVOICE_API_URL`, `EINVOICE_API_KEY`. | Inject only staging-scoped values through approved secret/config workflow. Razorpay test mode and Resend sink/allowlist only; no live charges or customer communication. Values were not read or copied. |
| Cron / GL | Source supports four scheduled jobs; current generated artifact includes four crons. GL restrictions and prior local accounting checks are documented. | Staging manifest must have **zero crons**. Preserve `gl_enabled=0`, T0 unset, and zero GL journals; reverify on each created staging database. This read-only task did not query live accounting state. |
| Security | [SECURITY-04](docs/audit/URMED-SECURITY-04.md) reported 0 production-only npm advisories and 30 full-audit/toolchain findings; live Worker image/OG/RSC reachability remains to be tested. | No production security go/no-go from local results alone. |

## 4. Architecture comparison

| Criterion | 1. Workers + D1 + R2 | 2. Hostinger VPS + PostgreSQL | 3. Workers + D1/R2 + Hostinger VPS PostgreSQL |
| --- | --- | --- | --- |
| Fit with current code | **Best:** Vinext Worker and D1 default; needs staging manifest repair, R2 activation and auth. | **Poorer:** new Node hosting process, D1/R2 substitution, runtime and scheduler adaptation; PG coverage exists but does not make the whole app VPS-ready. | Keeps existing Worker, but PG test Worker and private DB connectivity require new design/proof. |
| Existing service | Workers account/subdomain exists; D1 absent; R2 blocked. | **No active VPS observed.** Current shared hosting/phpMyAdmin is not PostgreSQL evidence. | Same Cloudflare gaps plus a new VPS purchase. |
| Operations/security | Managed Worker/D1/R2, account permissions and public staging URL need controls. | Self-managed OS/PostgreSQL patching, firewall, TLS, process supervision, monitoring and separate backup. | Highest complexity: cross-provider network, DB exposure/TLS/pooling, credentials and failure domains; acceptable only after isolation testing. |
| Recovery | D1 backup/time-travel/export and R2 object recovery procedure still need an actual drill; Worker rollback via previous artifact. | Hostinger public VPS plans mention weekly backups, but database-consistent backup, PITR and restore are **not verified**. | Both recovery stacks plus cross-provider reconciliation; local clean bootstrap does not prove data migration. |
| Scale/cost | Usage-based; free limits may be inadequate for SSR. Workers Paid public floor $5/mo; R2/D1 overage variable. | Public discounted VPS needs upfront purchase, renewal rises; add admin and backup cost. | Cloudflare costs **plus** VPS and connectivity/backup cost; largest unknown total. |
| Recommendation | **Choose for initial staging.** | **Do not choose now.** Reassess only if measured constraints justify a replatform. | **Later PG experiment only** if private connectivity, budget and operational owner are approved. |

### Target diagram

```mermaid
flowchart LR
  T[Synthetic test users] --> W[urmed-staging-d1\nworkers.dev; no crons]
  W --> D[(urmed-staging-db\nD1 only)]
  W --> R[(urmed-staging-files\nR2 only)]
  W --> A[Staging Supabase auth]
  W -. approved sandbox tests only .-> P[Razorpay test / Resend sink]
  W -. optional after entitlement review .-> I[Cloudflare Images]
  W2[urmed-staging-pg\nlater, separate opt-in] -. approved private TLS/pooling .-> PG[(isolated staging PostgreSQL)]
```

The PG database location is **not selected**. A Hostinger VPS is one possible future candidate only if an approved private connectivity architecture and operated backup/restore can be demonstrated. No production or real customer data flows are part of this staging design.

## 5. Costs: verified prices versus unknown bill

All estimates below are **conditional public rates or displayed account renewal amounts**, not a Cloudflare invoice, approved budget or forecast. Usage, tax, exchange rate, optional services and current account plan are unknown. Annual figures simply multiply a stated monthly base by 12 where that is valid; they are not a 12-month commitment quote.

| Cost element | Verified price / arithmetic | Account-specific unknown |
| --- | --- | --- |
| Cloudflare Workers | [Public pricing](https://developers.cloudflare.com/workers/platform/pricing/): Free has 100,000 requests/day and 10 ms CPU/invocation; Paid minimum **US$5/month = US$60/year**, with included usage then overages. | Current plan, measured Vinext CPU/requests, shared account usage, need for Paid tier, observability charges and tax. A business-capable SSR deployment may exceed Free CPU; test it. |
| Cloudflare D1 | [Public pricing](https://developers.cloudflare.com/d1/platform/pricing/): Free 5 million rows read/day, 100,000 written/day, 5 GB total, 10 databases; Paid includes 25B reads/month, 50M writes/month and first 5 GB, then metered overage. | Workload size, indexes/row scans, plan and overages. Conditional base can be **US$0 additional** within available allowance; no guaranteed total. |
| Cloudflare R2 Standard | [Public pricing](https://developers.cloudflare.com/r2/pricing/): first 10 GB-month, 1M Class A and 10M Class B operations/month included; beyond that **US$0.015/GB-month**, **US$4.50/M Class A**, **US$0.36/M Class B**. Egress listed free. | **Subscription not active/access blocked**; actual usage, existing allowance consumption and tax. Conditional base can be US$0 within allowance after owner activation; this does not authorize checkout. |
| Images / Access / auth / providers | No account-specific charge established. | Images entitlement/pricing, Access policy costs, Supabase, Razorpay sandbox and Resend staging plan are **NOT VERIFIED**. |
| Hostinger existing Business hosting | hPanel shows **₹23,952 renewal price excluding tax**, expiry 15 August 2028. | Renewal period, current effective monthly/annual amount and any URMedApp incremental cost **NOT VERIFIED**. This is an existing unrelated subscription, not a reason to replatform. |
| Hostinger new VPS | [Public KVM 1 offer](https://www.hostinger.com/in/vps-hosting): ₹599/month equivalent, **₹14,376 upfront/24 months** (₹7,188/year arithmetic); listed renewal ₹999/month equivalent (₹11,988/year arithmetic). KVM 2: ₹779/month equivalent, **₹18,696 upfront/24 months** (₹9,348/year arithmetic); listed renewal ₹1,199/month equivalent (₹14,388/year arithmetic). | No owned VPS, final checkout quote, tax, sizing, backup/monitoring costs or private connectivity. Not an approved purchase. |

**Comparison:** Option 1 has no new fixed VPS charge and a conditional Workers base of Free or US$5/month Paid plus metered components; its actual monthly/annual total is **NOT VERIFIED**. Option 2 requires a new VPS purchase and application replatform; actual total is **NOT VERIFIED**. Option 3 adds that VPS to Option 1 and network/operations costs; actual total is **NOT VERIFIED**. The owner must review account billing and set an explicit monthly ceiling before provisioning.

## 6. Practical execution checklist and approval gates

Every item below is **PENDING** unless specifically identified as verified above. Later execution should record commands, actual resource IDs, artifact hash, URLs and test results in the existing staging master report.

### Phase 0 — unblock and prepare (read-only until approved change)

- [ ] Account owner personally finishes R2 Dashboard subscription activation after reviewing usage terms; administrator confirms R2 list and eventual write permission. Re-run `wrangler r2 bucket list` once and check the proposed name is free.
- [ ] Billing owner verifies Workers plan, Images availability/cost, R2 terms, expected account usage and a monthly spending ceiling; name infrastructure and security/data owners and execution window.
- [ ] Review staging-only config changes: Worker name `urmed-staging-d1`, `workers_dev:true`, no custom route, `DB`/`BUCKET` staging bindings, `URMED_USE_POSTGRES=0`, empty cron list, GL off. Decide whether to provision `IMAGES` or explicitly avoid/test optimized images. Validate no production IDs, placeholder UUID, local-test auth secret or PG URL are present.
- [ ] Verify D1 migration inventory/path and rehearse fresh initialization and rollback/restore in an isolated test setup; resolve the source-versus-rendered migrations directory discrepancy.
- [ ] Prepare staging-only Supabase users/redirects, encryption-key custody, safe provider mocks/sandboxes and public-URL access policy. No real customers, payments or emails.

### Phase 1 — Cloudflare D1 staging foundation (**separate provisioning approval**)

- [ ] Reconfirm account ending `2ac3`, resource-name availability and permissions.
- [ ] Create only D1 **`urmed-staging-db`** and R2 **`urmed-staging-files`** in that account. Record actual D1 UUID, R2 bucket identity/region and account billing terms. No production bindings.
- [ ] Configure a reviewed `urmed-staging-d1` manifest with the actual IDs and zero cron triggers. Record whether Images is provisioned or explicitly excluded.

### Phase 2 — schema and deploy (**separate migration and deployment approvals**)

- [ ] Take/verify an initial staging D1 export/backup where supported; apply only reviewed D1 schema migrations to the verified staging UUID. Verify tables, migration ledger and sample synthetic records; perform an isolated restore drill before accepting recovery claims.
- [ ] Inject only approved staging auth/encryption and optional provider sandbox values through a secure secret workflow. Keep `INTEGRATION_TEST_AUTH_SECRET`, `URMED_LOCAL_TEST_AUTH`, PG URL and real provider keys out of public staging.
- [ ] Build and validate the exact Vinext Worker artifact; capture checksum and config diff. Deploy **`urmed-staging-d1`** to its `workers.dev` URL with no cron. Record deployed version and test health, SSL, headers, D1 and R2 binding identities.
- [ ] Run synthetic UI/API/DB/R2 acceptance: auth and RBAC; catalog/vendor; inventory/FEFO; checkout without live charges; order/COD boundary; invoices/returns/refunds; prescriptions/documents upload-download; reports/audit; image route where enabled; OG/RSC negative reachability; cross-role/tenant denial; no PG fallback and no production data. Test rollback to the previous Worker artifact and restore from an isolated backup. Do not claim business acceptance from HTTP 200 alone.

### Phase 3 — separate PostgreSQL staging (**new infrastructure and migration approvals**)

- [ ] Select dedicated PG host only after a private Worker connectivity design, TLS, pooling, firewall, owner and cost review. A Hostinger VPS would require purchase and evidence of private connectivity; it is **not selected** by this report.
- [ ] Use a staging-compatible tracked runner; prove encrypted backup/restore, clean six-file bootstrap and synthetic historical-data rehearsal. Reconcile 97 D1 sources to 96 PG targets, sequences, constraints, views and triggers. Do not touch production data.
- [ ] Deploy only **`urmed-staging-pg`** with `URMED_USE_POSTGRES=1`, isolated PG credentials/database, separate staged URL, no silent D1 fallback and no cron. Run equivalent business and isolation tests. Keep GL off/T0 unset/journal zero.

### Phase 4 — production decision and rollback

- [ ] Obtain local and deployed staging acceptance evidence, provider sandbox results, SECURITY-04 runtime checks, measured costs/limits, backup/restore objectives and owner sign-off. Resolve any defects and residual security risk before a production go/no-go.
- [ ] Write a separately approved production migration/cutover plan with customer-data handling, DNS/domain ownership, privacy controls, rollback point, recovery time/data loss targets and operational monitoring. No production action is authorized by this report.
- [ ] For D1 staging deployment failure: halt traffic/test access, redeploy the previous immutable Worker version; restore D1 only via the **tested** isolated procedure if data changed, and recover R2 objects from a separately verified export/versioning process. For PG experiment failure: disable/withdraw the PG test Worker and restore its dedicated database; do not silently route it to D1. No untested rollback is claimed as verified.

## 7. Outstanding blockers and exact approval request

| Blocker | State / required resolution |
| --- | --- |
| R2 account activation | **BLOCKED:** Cloudflare 10042 on 4 December 2026. Owner must personally finish Dashboard subscription checkout if acceptable; then verify list/write access. |
| Cloudflare plan/budget | **NOT VERIFIED:** Billing API 403; named billing owner must inspect actual plan/usage/charges and approve a monthly ceiling. |
| Staging resources | **MISSING:** no D1 UUID, R2 bucket, D1 Worker or deployed URL. No write approval inferred from names or OAuth scopes. |
| Staging config | **BLOCKED for deployment:** renderer mandates custom domain and Images and names `urmed-staging`; built manifest has placeholder/other bindings and active crons. Review/fix in a separately authorized implementation task. |
| D1 schema/recovery | **NOT VERIFIED remotely:** 59 source migrations; rendered migration path needs reconciliation, fresh staging execution and restore drill need separate approval. |
| Images, auth, providers | **NOT VERIFIED:** Images API 403; staging Supabase and sandbox details unconfirmed. Keep affected features/test paths gated until configured. |
| Hostinger PG option | **NOT VERIFIED:** no active VPS, no account-specific VPS price/sizing/OS, no approved private connectivity or PG backup design. |
| GL/T0/journals | **Policy unchanged:** no GL activation, T0 setting or journal write was performed by this assessment. Current remote/shared counts were **not queried**, so zero is an acceptance invariant to verify on any created staging database, not a claimed live measurement. |

**Single consolidated approval request for the next execution batch:** confirm the named Cloudflare infrastructure, security/data and billing owners; approve use of account `…2ac3` and temporary public `workers.dev` staging access policy; personally complete R2 subscription activation after reviewing its terms; provide the verified Cloudflare plan/usage and an explicit monthly spending ceiling; and authorize a *staging-only configuration repair and read-only recheck*. After that evidence is reviewable, grant **separate explicit approvals** for (1) creating only `urmed-staging-db` and `urmed-staging-files`, (2) running only reviewed D1 staging schema migrations, and (3) deploying only `urmed-staging-d1` with zero crons. PostgreSQL/VPS purchase or provisioning, production cutover, provider sends/payments, scheduled jobs and active security probes are outside this approval request.

**Final recommendation:** proceed with **Cloudflare D1 + R2 staging after the R2 and configuration gates clear**; defer Hostinger VPS and PostgreSQL until a measured need and a secure, recoverable design justify their additional cost and complexity.
