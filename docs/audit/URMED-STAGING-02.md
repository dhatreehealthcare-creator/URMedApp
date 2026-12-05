# URMED-STAGING-02 — Cloudflare staging resource provisioning preflight

**Date:** 4 December 2026 (Asia/Kolkata)  
**Decision: BLOCKED — APPROVAL OR CONFIGURATION REQUIRED.** Stopped at Step 1. No Cloudflare staging resource was provisioned, no configuration was rendered with real identifiers, and no remote resource was modified.

## Pre-provision evidence

Read [URMED-STAGING-01](URMED-STAGING-01.md), [URMED-STAGING-APPROVAL-01](URMED-STAGING-APPROVAL-01.md), `config/wrangler.staging.template.json`, `scripts/prepare-staging-config.mjs`, and `tests/staging-config.test.mjs`. The current branch is `codex/urmed-security-02`, HEAD `b5d9a06`. Existing six modified files and all pre-existing untracked files remain present. This report is the only new file in this stage.

| Required precondition | Observed state | Consequence |
| --- | --- | --- |
| Cloudflare account identity | Read-only `wrangler whoami` displayed **“You are not authenticated. Please run `wrangler login`.”** The CLI process reported exit code 0 despite that message, so the text, not exit status, determines the result. No `CLOUDFLARE*`/`CF_*` environment variable names were present. No token or secret value was read or printed. | Account ID and ownership **unverified**. |
| Permissions | Without an authenticated, named account, Workers, D1, R2, Images, DNS and Access permissions cannot be inspected. | **Unverified**; no write command permitted. |
| Zone ownership and hostname | Template still says `staging.<approved-domain>` and `<STAGING_ACCOUNT_ID>`. No zone or staging hostname has been nominated in an approved change record. | Domain ownership, route availability, DNS/TLS and production overlap **unverified**. No hostname was configured. |
| Conflicting resources | No authenticated Cloudflare inventory is available. | Whether `urmed-staging`, proposed D1/R2 names or the route already exist is **unverified**, not assumed absent. |
| Plan, account-specific costs and cost ceiling | The prior approval package contains conditional public planning rates, but it expressly says account/plan, included allowances, owner and cost ceiling remain open. Current account plan/usage and an approved spend cap were not available. | No reliable incremental cost or spending authorization established. |
| Owner authorization | The [approval matrix](URMED-STAGING-APPROVAL-01.md#6-approval-matrix--no-approval-granted) marks Cloudflare Worker/route provisioning and D1/R2/Images creation **NOT YET GRANTED**. The present request requires these prerequisites and owner authorization to be confirmed before creating anything; it does not identify the account, zone, approvers, budget or approved window. | Explicit prerequisite failed; provisioning stopped. |

The staging template remains a proposal: Worker name `urmed-staging`, dedicated `DB` and `BUCKET` bindings, `IMAGES`, `APP_STAGE=staging`, `URMED_USE_POSTGRES=0`, `workers_dev=false`, and `triggers.crons=[]`. The generated local Vinext config still has the all-zero D1 placeholder and its four local cron schedules. It must **not** be used for remote deployment. The renderer requires six verified nonsecret values (`URMED_STAGING_ACCOUNT_ID`, `URMED_STAGING_D1_DATABASE_ID`, `URMED_STAGING_D1_DATABASE_NAME`, `URMED_STAGING_R2_BUCKET_NAME`, `URMED_STAGING_APPROVED_ZONE`, `URMED_STAGING_HOSTNAME`); none was fabricated or inserted.

## Provisioning and isolation status

| Item | Status | Actual identifier / verification |
| --- | --- | --- |
| Worker `urmed-staging` | **Not created in this stage; remote existence unverified** | No account/Worker ID. No application deployment. |
| Dedicated staging D1 | **Not created; remote existence unverified** | No real D1 UUID or name. No D1 migration or data write. |
| Dedicated staging R2 | **Not created; remote existence unverified** | No real bucket name, object or access policy. |
| Cloudflare Images binding | **Not configured remotely** | Local template only; account entitlement unverified. |
| Staging hostname/Access restrictions | **Not configured** | Approved domain, zone, route and policy unverified. |
| Rendered staging manifest | **Not generated** | `--render` requires verified provisioned identifiers; no approved values exist. |

No read-only remote inventory could verify resource isolation. The local template guards against placeholder IDs, local test authentication and cron activation, but it cannot prove that an eventual D1 UUID, R2 bucket or account is separate from production. That proof must compare the authenticated account inventory, approved IDs, route and access policy after provisioning, without writing business data.

## Validation status

Step 5 validation was **not rerun in this stage** because Step 1 requires a stop when account, permission, domain or cost approval is missing. The preceding [STAGING-01](URMED-STAGING-01.md#6-local-validation-evidence-and-limits) recorded 2/2 staging configuration tests, TypeScript and ESLint passes, 411 passing unit tests with one skip, D1/R2 integration pass, 9/9 focused PG tests, and Vinext build/artifact pass. Those are prior local results, not new evidence of hosted resource readiness. No artifact was uploaded. No PostgreSQL or GL database query was made in this stage; D1-default/PG-opt-in application code and `URMED_USE_POSTGRES=0` template are unchanged. No action enabled GL, set T0 or created a journal entry; current remote/shared counts were not reverified.

## Exact prerequisites to unblock provisioning

1. **Named Cloudflare account and authorized operator:** identify the staging account (ID is nonsecret), confirm ownership, and authenticate through the operator's approved local method. Never provide a token or secret in chat or the repository. Verify read-only permissions for Workers, D1, R2, Images, DNS/zone and Access; grant write permissions only as approved.
2. **Approved domain and access design:** supply the owner-approved zone and exact `staging.<zone>` hostname, prove zone control and route availability, specify Access/ingress policy, and confirm no production route or resource name conflict through authenticated read-only inventory.
3. **Account-specific cost approval:** record current Cloudflare plan, included allowances/current usage, Images entitlement, expected Worker/D1/R2/Images/log/DNS/Access charges or caps, budget owner and explicit spending ceiling. Previous illustrative prices are not an account quote or approval.
4. **Recorded owner authorization:** obtain approvals from Cloudflare account, security, data-resource and cost owners for the exact staging account, `urmed-staging` Worker, D1 database, R2 bucket, Images binding, hostname/Access policy, names, costs, operator and execution window. The approval matrix currently grants none. Do not infer authorization from this report.
5. **Then resume in a new controlled execution:** inspect remote inventory first; create only approved resources that do not already exist; capture actual identifiers; render and validate the manifest; verify staging-only bindings and zero crons. Separate later approvals remain necessary for secrets, D1 migrations, application deployment, provider calls and probes.

## Boundary confirmation and final decision

**BLOCKED — APPROVAL OR CONFIGURATION REQUIRED.** No Cloudflare, AWS, RDS, Hyperdrive or PostgreSQL resource was created or changed; no application deployment, D1 migration, cron activation, payment/email call or active security probe occurred. No secret was printed or requested. No Git reset, clean, stash, commit or push occurred. The branch and existing worktree changes were preserved. D1 remains the default runtime; the staging template keeps PostgreSQL disabled and crons empty. GL was not enabled, T0 was not set, and no journal was created during this stage.
