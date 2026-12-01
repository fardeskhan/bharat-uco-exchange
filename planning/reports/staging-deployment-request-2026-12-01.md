# Staging deployment request — Bharat UCO Exchange (existing Vercel + Render + Supabase staging)

Prepared 1–2 December 2026 for the COSMY Group decision owner. **Nothing in this request has been carried out.** No deployment, no
infrastructure change, no migration, no environment-variable change and no administrator role grant has been made. It asks for a
separate, explicit authorisation to deploy one release to the **existing interim staging environment, with synthetic data only**,
and to apply the listed migrations to its **staging** database.

The interim staging (Vercel, Render, Supabase) is **not** the B23 / CORP-04 production architecture (one approved Mumbai-region
provider). It must never hold real participant data and is never promoted to production. Production is refused by the API itself
(`APP_ENV=production` stops the process until G2).

## 1. Release

| Item | Value |
|---|---|
| Repository / branch | `fardeskhan/bharat-uco-exchange`, `feat/m4-increment-2` (PR #2 stays draft and unmerged) |
| Release candidate | The branch head at the time of authorisation, provided its CI run is green on all three jobs (`build-test`, `container-images`, `secrets-scan`). At the time of writing the head is `d91c4b2`, CI run [46734122664](https://github.com/fardeskhan/bharat-uco-exchange/actions/runs/46734122664): build-test, container-images and secrets-scan all **success**. A later head is used only if its run is also green, and it is named in the change record |
| Contents | M5 commission finance; M6 disputes and appeals (cross-lot corrections, e-mail outbox, appeal withdrawal by agreement); M7 reports, audit viewer and integrity; Release B Academy (authoring with PDF upload, QR certificates, watermarked PDF lessons, revenue, reconciliation and settlement import); forced password change; B8 overdue ladder (automatic restriction **off**); payment-evidence upload; report charts; proxy-aware rate limiting |
| Evidence | `planning/reports/deployment-readiness-2026-12-01.md` (tests, CI, migrations, security, eight-status matrix) |

## 2. Services (existing; names as documented in `docs/deployment/environment.md`, to be confirmed in each dashboard)

| Service | Platform | Documented identity | What it runs | To confirm before deploying |
|---|---|---|---|---|
| Web | Vercel project, root `apps/web` | `https://bharatucoex.vercel.app` (documented example) | Next.js build of `apps/web` | Project name, production branch setting, that the deployment is not indexed (no public promotion) |
| API | Render web service | `https://bharat-uco-exchange-api-staging.onrender.com` (documented example) | `node apps/api/dist/main.js` | Service name, region, instance plan, health-check path |
| Worker | Render background worker | Not documented by name | `node apps/api/dist/worker.js` (same build as the API) | Service name, region, that exactly one instance runs |
| Database | Supabase project (PostgreSQL) | Not documented | Owner role (migrations only) and the restricted `ucoex_app` role (API and worker) | Project, region, plan (backup/PITR availability), Data API exposure (§6 S3), connection mode (§3) |
| Object storage | Supabase Storage (S3-compatible endpoint) | Bucket prefix in `S3_BUCKET_PREFIX` | Private buckets `-kyc`, `-evidence`, `-academy`, `-certificates` | All buckets private, CORS limited to the staging web origin |

Builds (unchanged from `environment.md` §5):
- Render build command (API and worker): `pnpm install --frozen-lockfile && pnpm --filter @ucoex/database generate && pnpm --filter @ucoex/shared build && pnpm --filter @ucoex/api build`
- Render start: API `node apps/api/dist/main.js` (health check `/api/v1/health/ready`); worker `node apps/api/dist/worker.js`.
- Node: the Render runtime must be **Node 22 LTS ≥ 22.13** (pnpm 11.9.0 requires it; `engines` is `>=22.12 <23`). Confirm the
  `NODE_VERSION` setting or the `.nvmrc` (22) is honoured.
- Vercel: framework Next.js, root `apps/web`, `NEXT_PUBLIC_API_URL` set before the build.

## 3. Environment requirements

No value below is changed by this request; the operator applies them only after authorisation. Secrets stay in the Render and
Vercel secret settings and the operator's secret store, never in the repository or a chat.

### API and worker (Render) — same values on both, except where noted

| Variable | Required value on staging | Status / note |
|---|---|---|
| `APP_ENV` | `staging` | Production refused by the API |
| `API_PORT` | Render's `PORT` (default 10000) | API only |
| `WEB_ORIGIN` | The Vercel staging URL | CORS and e-mail links |
| `DATABASE_URL` | `ucoex_app` role, TLS (`sslmode=require`). **API:** Supabase pooler in transaction mode is acceptable only with `pgbouncer=true&connection_limit=5`; **worker:** a session-mode or direct connection (pg-boss needs session features) | Confirm which endpoint each service uses |
| `DATABASE_OWNER_URL` | **Not set on Render.** Used only in the operator's shell for the migration step | Owner rights never reach the running services |
| `FIELD_ENCRYPTION_KEY`, `IDENTIFIER_HASH_PEPPER` | Existing staging values, unchanged | Changing them makes existing encrypted data unreadable |
| `JWT_PRIVATE_KEY_PEM`, `JWT_PUBLIC_KEY_PEM` | Existing staging Ed25519 pair | Staging refuses to start without them |
| `ENFORCE_COUNSEL_CONFIRMATION` | `true` | Required on staging |
| `MAIL_MODE` | **`capture`** unless §9 box M is ticked (then `resend` with `RESEND_API_KEY` and `MAIL_FROM` on the verified domain) | No real e-mail without approval |
| `SMS_MODE` | `capture` (OTP sign-in answers 503 on staging) | MSG91/DLT not registered |
| `TURNSTILE_SECRET_KEY` | Empty unless the Turnstile widget is configured | — |
| `S3_*` | Existing Supabase storage values; buckets private | — |
| `ACADEMY_GATEWAY_MODE` | `off` | B21, G3-L1: paid checkout refused |
| `ACADEMY_ALLOW_UNAPPROVED_TERMS` | `false` (staging refuses `true`) | Counsel gate stays on |
| **`TRUST_PROXY_HOPS`** (new) | Start with `1`; confirm with smoke test T6 | Without it every client shares Render's proxy address and the per-IP sign-in limit throttles everyone |
| `RATE_LIMIT_AUTH_PER_MIN`, `RATE_LIMIT_USER_PER_MIN` | Defaults (10, 300) | Never raised for testing |

### Web (Vercel)

| Variable | Value |
|---|---|
| `NEXT_PUBLIC_API_URL` | The Render API URL including `/api/v1` (rebuild after any change; the CSP `connect-src` follows it) |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Empty unless Turnstile is configured |

### Database settings (by migration, not by hand)

`overdue_auto_restriction_enabled = false` (seeded by migration 8), `commission_invoicing_entity = null` (invoice issue refused,
B26). Any change is a maker-checker settings action in the application, never a direct database write.

## 4. Pending migrations

**Step 0 (read-only, no change):** with the owner URL in the operator's shell only,
`pnpm --filter @ucoex/database exec prisma migrate status --schema prisma/schema.prisma` (through `node scripts/with-owner-url.js`)
records exactly which migrations staging has. The last documented staging state is `20261201100000_mobile_otp`; if so, these nine
are pending. They are all additive (new tables, nullable or defaulted columns, new constraints on new data, re-stated functions) and
each ends by re-applying the restricted grants for `ucoex_app`:

| # | Migration | Adds |
|---|---|---|
| 1 | `20261202100000_m5_commission_finance` | Invoices, lines, payments, allocations, waivers, write-offs, credit refunds, coverage, reconciliation functions; B26 entity setting (empty) |
| 2 | `20261203100000_m6_disputes` | Dispute evidence, notices, appeals; dispute guard; inventory movement function restated |
| 3 | `20261204100000_academy` | Courses, terms, price history, modules, lessons, quizzes, enrollments, attempts, certificates, course payments, webhooks |
| 4 | `20261205100000_notifications_captured` | `captured` outbox status and provider rules |
| 5 | `20261206100000_academy_authoring` | Question replacement, content and assessment guards |
| 6 | `20261207100000_certificate_qr` | Certificate PDF layout version |
| 7 | `20261208100000_password_change_required` | Forced password change flag on users |
| 8 | `20261209100000_overdue_ladder` | B8 notice log; `overdue_auto_restriction_enabled = false` |
| 9 | `20261210100000_academy_settlement_import` | Settlement import tables |

If step 0 shows anything else (fewer applied, a failed migration, or a checksum difference), **the deployment stops** and the list
is re-confirmed with you. Afterwards `node database/scripts/install-pgboss.js` (owner role) creates the new queue
`commission-overdue-ladder` (20 queues in total). Never `prisma migrate reset`, `migrate dev` or a manual schema change on staging.

## 5. Backup

1. Immediately before step 0: a Supabase on-demand backup (dashboard → Database → Backups) **and** a `pg_dump --format=custom` with
   the owner URL to an encrypted location outside the repository. Record the backup id, the dump's SHA-256 and size in the change
   record (never its location's credentials).
2. Confirm the plan's backup retention and whether point-in-time recovery is enabled; record it. If neither an on-demand backup nor a
   dump can be taken, the deployment does not proceed.
3. Object storage: note the bucket object counts (the release adds new object purposes but changes no existing object).

## 6. Security checks (before traffic, all must pass)

| # | Check | How | Pass |
|---|---|---|---|
| S1 | Release candidate CI green | GitHub Actions: `build-test` (incl. 5× API stability runs), `container-images`, `secrets-scan` (gitleaks) | All green |
| S2 | No secrets in the repository or build logs | gitleaks job green; Render and Vercel build logs show no key values | Nothing found |
| S3 | **Supabase Data API exposure** | Owner SQL: `SELECT grantee, count(*) FROM information_schema.role_table_grants WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated') GROUP BY 1;` | **0 rows**, or the Data API disabled for the project. If rows appear: stop, and revoke (`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;` plus default privileges) as a separately authorised change |
| S4 | Restricted application role | Owner SQL: `ucoex_app` has no DELETE/TRUNCATE on append-only tables and cannot create objects (the restore-drill checks) | As the drill (25+ append-only triggers, grants re-applied) |
| S5 | Storage private | Supabase Storage: every bucket private; an unsigned object URL returns 400/403 | Private |
| S6 | Owner URL absent from Render | Render environment of API and worker lists no `DATABASE_OWNER_URL` | Absent |
| S7 | Response headers | `curl -I` on the API: `Strict-Transport-Security`, `X-Frame-Options: DENY`, `Content-Security-Policy`, `Cache-Control: no-store`; on the web: HSTS, `X-Frame-Options`, report-only CSP naming the Render API origin | Present |
| S8 | CORS | A request with `Origin: https://example.invalid` gets no `Access-Control-Allow-Origin` | Refused |
| S9 | Dependency audit | `pnpm audit --audit-level high --prod` in CI | No high/critical |
| S10 | Messaging and payments off | `/api/v1/health/ready` shows `mail_mode: capture` (unless box M); OTP request answers 503; Academy paid checkout refused | As configured |

## 7. Smoke tests (after deployment)

| # | Test | Expected |
|---|---|---|
| T1 | `GET /api/v1/health` | 200 |
| T2 | `GET /api/v1/health/ready` | 200, `checks.database = ok`, `checks.mail_mode` as configured |
| T3 | Worker log | "worker started" listing 20 queues including `commission-overdue-ladder`; no errors for 15 minutes |
| T4 | Web loads over HTTPS | No requests to `localhost` in the browser network panel; no CSP report for the API origin |
| T5 | Synthetic sign-up and sign-in | Registration 201; verification (capture: token from the Render API log by the operator; resend: the e-mail arrives); sign-in works |
| T6 | Client address behind Render's proxy | Register two synthetic accounts from two different networks (for example office broadband and a mobile hotspot); the two `user.registered` audit rows show two different client addresses (participants' addresses are stored truncated to /24), neither a Render or Cloudflare internal range. If both show the same proxy address, raise `TRUST_PROXY_HOPS` by one and repeat; never set it higher than the real hop count |
| T7 | Rate limit | 11 failed sign-ins from one client within a minute → the 11th is 429; a second client is unaffected |
| T8 | Forced password change | An account flagged for it lands on "Set your own password"; other pages redirect there |
| T9 | Staff access | A staff route without a 2FA session → 403 `MFA_REQUIRED`; a participant on `/api/v1/admin/...` → 403/404 |
| T10 | Cross-tenant | Participant A requesting participant B's deal or invoice → 404 |
| T11 | Reports | Reports tab lists 14 reports with category labels; financial reports refused to Compliance |
| T12 | Academy (free synthetic course, if §9 box T is ticked) | Course page, enrolment, lesson, watermarked PDF download, assessment, certificate, `/verify/<code>` shows Valid |

Any failed security check or smoke test T1–T10 triggers the rollback in §8.

## 8. Rollback

- **Application:** in Render, redeploy the previous successful deploy of the API and the worker; in Vercel, promote the previous
  deployment. Environment variables are backward compatible (the previous release ignores `TRUST_PROXY_HOPS`).
- **Database:** migrations 1–9 are additive and stay in place under the previous application (it ignores new tables and columns).
  They are not reverted by hand. If data is damaged: restore the §5 backup into a **new** Supabase project or database first, verify
  it with the restore-drill checks, then switch `DATABASE_URL` — a separately authorised step; writes since the backup are reconciled
  from the audit log.
- **Stop conditions:** step 0 differs from §4; a backup cannot be taken; any of S1–S10 fails; T1–T10 fail after one retry.

## 9. Authorisation checklist

Tick and return. Unticked items are not done.

**Required to proceed**
- ☐ **D1** Deploy the release candidate (§1) to the existing Vercel + Render + Supabase staging, synthetic data only.
- ☐ **D2** Run step 0 (read-only `migrate status`) and, if it matches §4, apply **only** the listed pending migrations to the staging
  database, then install the job queues.
- ☐ **D3** Take the §5 backups first; stop if impossible.
- ☐ **D4** Set `TRUST_PROXY_HOPS` on the Render API and worker (value confirmed by T6).
- ☐ **D5** Run security checks S1–S10 and stop on any failure (S3 remediation needs a separate approval).
- ☐ **D6** Run smoke tests T1–T11 and roll back on failure.

**Optional (each a separate decision)**
- ☐ **M** Resend for staging: the sending domain `________` is verified (SPF/DKIM/DMARC) and real e-mail to synthetic addresses is approved.
- ☐ **T** A synthetic, clearly labelled ("SYNTHETIC — NOT LEGAL TERMS") Academy terms version on staging, so the free demo course can enrol.
- ☐ **E** A synthetic invoicing entity on staging (marked synthetic), so demo commission invoices can be issued.
- ☐ **A** Staging administrator: create the internal account at `________` (`dev@bucoex.com` only once COSMY confirms it controls
  `bucoex.com`); it must change its password and enrol 2FA at first sign-in. The `super_admin` grant is made by maker-checker by
  two named staging Super Admins: `________` and `________`. (No role is granted by this request.)

**People**
- Operator with Render, Vercel and Supabase access: `________`
- Decision owner approving: `________` Date: `________`

Example reply: "Authorised D1–D6; M not approved (capture); T and E approved as synthetic; A: <mailbox>, Super Admins <name 1>,
<name 2>; operator <name>."

Until then, nothing is deployed, no migration is applied, no environment variable is changed and no role is granted.
