# Staging deployment request — Bharat UCO Exchange

Prepared 1 December 2026 for the COSMY Group decision owner. **Nothing in this request has been carried out.** It asks for a
separate, explicit authorisation to deploy one release to **staging with synthetic data only** and to apply the listed migrations to
the **staging** database. Production is out of scope (the API refuses `APP_ENV=production` until G2).

## 1. What would be deployed

| Item | Value |
|---|---|
| Repository / branch | `fardeskhan/bharat-uco-exchange`, `feat/m4-increment-2` (PR #2 stays draft and unmerged) |
| Release candidate | `11d3622` (last code commit; CI run 46701331399: build-test, container-images, secrets-scan all green). `91134c8` adds documents only; it is used if its CI run (46703866413) is green at deployment time |
| Contents | M5 commission finance, M6 disputes and appeals (cross-lot, e-mails, appeal withdrawal), M7 reports, audit and integrity, Release B Academy (authoring, QR certificates, watermarked PDFs, revenue and settlement reconciliation), forced password change, B8 ladder (restriction OFF), payment-evidence upload, report charts, proxy-aware rate limiting |
| Evidence | `planning/reports/deployment-readiness-2026-12-01.md` (tests, CI, migrations, security, eight-status matrix) |

## 2. Decision 1 — which staging target

| Option | What it is | Pros | Cons / conditions |
|---|---|---|---|
| **A. Existing interim staging** (recommended for the client demonstration) | Web on Vercel, API and worker on Render, Postgres and storage on Supabase (`docs/deployment/environment.md`) | Already provisioned; fastest; procedures documented | **Not** the B23 architecture: synthetic data only, never real participant data, never promoted to production. Hosting region must be confirmed in the dashboards |
| B. Mumbai-region container staging | `infrastructure/environments/mumbai/` + `docs/deployment/mumbai-hosting.md` | Matches B23 / CORP-04; rehearses the production topology | Needs the B23 provider chosen, an account, DNS, a registry and secrets first (not available today) |

☐ Option A ☐ Option B (provider: ________)

## 3. Decision 2 — database migrations on staging

Step 0 (read-only, no change): `prisma migrate status` against staging with the owner role, to record which migrations are already
applied. Based on the last documented staging state, these are expected to be **pending** (all additive; each ends by re-applying
the restricted grants):

| # | Migration | What it adds |
|---|---|---|
| 1 | `20261202100000_m5_commission_finance` | Invoices, payments, allocations, waivers, write-offs, refunds, reconciliation; B26 entity setting (empty → invoice issue refused) |
| 2 | `20261203100000_m6_disputes` | Dispute evidence, notices, appeals; dispute guard |
| 3 | `20261204100000_academy` | Courses, terms, enrollments, attempts, certificates, course payments (gateway off) |
| 4 | `20261205100000_notifications_captured` | `captured` outbox status for capture mode |
| 5 | `20261206100000_academy_authoring` | Question replacement, content and assessment guards |
| 6 | `20261207100000_certificate_qr` | Certificate PDF layout version |
| 7 | `20261208100000_password_change_required` | Forced password change flag |
| 8 | `20261209100000_overdue_ladder` | B8 notice log; `overdue_auto_restriction_enabled = false` |
| 9 | `20261210100000_academy_settlement_import` | Settlement import tables |

If step 0 shows a different set, the deployment stops and the list is re-confirmed with you before anything is applied.
Then `install-pgboss.js` adds the new job queue (`commission-overdue-ladder`).

☐ Authorise applying the pending migrations above (and only those) to the **staging** database.

## 4. Configuration on staging (no real messaging, no payments)

| Setting | Value | Reason |
|---|---|---|
| `APP_ENV` | `staging` | Production refused |
| `MAIL_MODE` | **`capture`** unless ☐ you approve Resend for the staging domain (domain verified, SPF/DKIM/DMARC) | "No real e-mail without provider configuration and approval" |
| `SMS_MODE` | `capture` (OTP sign-in answers 503 on staging) | MSG91 DLT not registered |
| `ACADEMY_GATEWAY_MODE` | `off` (paid checkout refused; free courses only) | B21, G3-L1 |
| `ACADEMY_ALLOW_UNAPPROVED_TERMS` | `false` | Counsel gate stays on: a free demonstration course needs terms published with a **synthetic, clearly marked** counsel reference, or enrolment stays closed — ☐ allow a synthetic demo terms version on staging |
| `TRUST_PROXY_HOPS` | `1` (Render and the Mumbai proxy each put one proxy in front of the API) | Per-client rate limits |
| `overdue_auto_restriction_enabled` | stays `false` | B8 not approved |
| `ENFORCE_COUNSEL_CONFIRMATION` | `true` | Required on staging |

With `MAIL_MODE=capture` on staging, e-mail verification links appear only in the API log; an operator with Render log access
completes verification for the demo accounts.

## 5. Deployment steps (Option A)

1. Confirm CI green on the release candidate (§1).
2. **Backup:** Supabase on-demand backup (or `pg_dump` with the owner URL to an encrypted location); record its id.
3. Step 0 `migrate status` (read-only) → compare with §3 → stop if different.
4. `pnpm --filter @ucoex/database migrate:deploy`, then `node database/scripts/install-pgboss.js` (owner URL from the secret store,
   set only in the operator's shell for these two commands).
5. Render API and worker: deploy the release candidate; set `TRUST_PROXY_HOPS=1` and the §4 values; health check `/api/v1/health/ready`.
6. Vercel: deploy `apps/web` with `NEXT_PUBLIC_API_URL` = the staging API URL.
7. Verify (`environment.md` "Verifying a deployment"): health 200, ready 200 with `database: ok`, headers present, no
   `localhost` requests from the web, worker log lists the 20 queues including `commission-overdue-ladder`.

Option B follows `docs/deployment/mumbai-hosting.md` §3 instead.

## 6. Demonstration data (synthetic only)

Created through the application's own screens and APIs after deployment, never imported: a synthetic aggregator, buyer and
generator organisation with owners; verification by a staging Compliance user; listings, a deal through dispatch, receipt and
quantity final; a commission invoice (needs a **synthetic** invoicing entity on staging — ☐ allow), a recorded and verified payment;
a quantity dispute resolved, appealed and withdrawn by agreement; reports and the audit history; a free Academy course with a PDF
lesson, enrolment, assessment, certificate and QR verification. All names use the "Synthetic" prefix and `example.test` /
an authorised internal mailbox domain. Removed or left clearly labelled after the demonstration.

Staff accounts: staging role grants follow maker-checker (`staff.grant_role`, two different Super Admins). Please name the two
staging Super Admins: ________ / ________.

## 7. Internal administrator on staging

`dev@bucoex.com`: control of `bucoex.com` is unverified, so no credentials or verification mail will be sent there. Please choose:
☐ use `dev@bucoex.com` after confirming COSMY controls the domain ☐ use an authorised internal mailbox: ________.
The account is created through registration, must change its password and enrol 2FA at first sign-in, and receives `super_admin`
only through a maker-checker grant by the two named Super Admins (`docs/operations/internal-admin-account.md`).

## 8. Rollback

Application: redeploy the previous Render and Vercel builds (the migrations are additive and stay in place). Database: restore the
§5 step 2 backup only if data is damaged, into a new instance first; never `migrate reset` or drop tables on staging.

## 9. Risks

| Risk | Mitigation |
|---|---|
| Interim staging is not the approved Mumbai architecture | Synthetic data only; labelled; never promoted |
| Real e-mail sent by mistake | `MAIL_MODE=capture` unless explicitly approved |
| Demo terms mistaken for approved legal terms | Synthetic counsel reference, "SYNTHETIC — NOT LEGAL TERMS" in the text |
| Migration surprise | Read-only status check first; backup before; additive migrations |

## 10. Authorisation

To proceed, reply with the selected boxes and names, for example:

> "Authorised: Option A; apply the 9 listed migrations to staging; MAIL_MODE capture; synthetic demo terms and synthetic invoicing
> entity allowed on staging; staging Super Admins: <name 1>, <name 2>; internal admin mailbox: <address>."

Until then, nothing is deployed and no migration is applied.
