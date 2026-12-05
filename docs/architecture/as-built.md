# As-built architecture (1 December 2026)

Bharat UCO Exchange, operated by COSMY Group. The approved-in-principle design is `planning/architecture.md` (from spec v3.2 §1, §5.1, §7, §16, §21). This page records what is actually built on `feat/m4-increment-2`. References: generated API reference `docs/api/endpoints.md` (263 routes); generated table reference `docs/database/tables.md` (85 tables).

## 1. Runtime

| Process | Code | Role |
|---|---|---|
| Web | `apps/web` (Next.js 15, App Router, client components) | Participant app, Admin Console, public pages (landing, sign-in, certificate verification) |
| API | `apps/api` (NestJS 10, `src/main.ts`) | REST under `/api/v1`; JSON, CSV and PDF only |
| Worker | `apps/api/src/worker.ts` (same code, no HTTP) | pg-boss jobs on a cron in Asia/Kolkata (`packages/shared/src/jobs.ts`: 19 queues) |
| Database | PostgreSQL 16 | System of record, job queue (`pgboss` schema), audit, ledgers, settings history |
| Files | S3-compatible private buckets (`kyc`, `evidence`, `academy`, `certificates`) | 10-min presigned PUT, 5-min signed GET, server-side size / magic-byte / SHA-256 verification |

External services, each behind a mode switch that fails closed:

- E-mail: Resend; `capture` locally.
- SMS: MSG91; `capture` locally.
- CAPTCHA: Turnstile.
- Academy gateway: Razorpay; `capture` simulator locally; live keys refused.

None of these is ops-verified.

## 2. Request path and authorization

`IpRateLimitGuard`, then `AuthGuard`, then `PolicyGuard`, then the idempotency interceptor, then the controller.

- **IpRateLimitGuard:** per-IP fixed one-minute windows in Postgres (`rate_limit_buckets`). Two buckets (decision D6, 5 Dec 2026): `auth` for registration, e-mail verification, login, MFA verify, password forgot/change/reset and mobile OTP (`RATE_LIMIT_AUTH_PER_MIN`, 10); `refresh` for `POST /auth/refresh` (`RATE_LIMIT_REFRESH_PER_MIN`, 30). Renewal is also limited per session family inside `AuthService.refresh` (`RATE_LIMIT_REFRESH_PER_SESSION_PER_MIN`, 10), counted after refresh-token reuse detection and before rotation, so a refused renewal leaves the presented token valid. Every limit answers `429 RATE_LIMITED` with `Retry-After` (seconds to the end of the window). This departs from the v3.2 rate-limiting table ("auth endpoints 10/min per IP") for renewal only; see `planning/frontend-audit-2026-12-02.md` D6.

- **AuthGuard:** a bearer access token (Ed25519 JWT in memory); a live session row; e-mail verified unless the route allows otherwise; a per-user rate limit.
- **PolicyGuard:**
  - `@OrgPermission(p)`: the X-Org-Id membership and role permission; anything outside the org is a 404 (SPEC-03).
  - `@Staff(p)`: a platform role plus a 2FA-verified session.
  - `@Public()`: only the routes listed in `test/sweep.test.ts`.
- Route sweep tests prove three things: every non-public route needs authentication; every org route refuses another org; every `/admin` route refuses participants.

## 3. Modules and boundaries (§16.3, ESLint-enforced)

`identity`, `organizations`, `aggregator-onboarding`, `admin` (maker-checker engine, staff, settings UI), `gates`, `settings`, `files`, `compliance` (fraud flags), `collections`, `inventory`, `marketplace`, `dealpass`, `settlements`, `commission` (M4 accrual, M5 finance), `disputes` (M6), `reporting` (M7), `academy` and `academy-payments` (Release B). A module may import only the modules §16.3 allows; only `academy-payments` may touch a gateway.

## 4. Controls that live in the database

- **Restricted role.** The application connects as `ucoex_app`; migrations and the jobs installer use the owner.
- **Append-only tables.** 25 tables via `ucoex_make_append_only`: ledgers, audit, evidence, movements, versions, coverage, allocations, notices, price history, terms versions, payment status events, and others.
- **Guard triggers.** 21 tables, each holding the lifecycle graph or immutability for the app role: obligations, invoices, payments, lots, deals, disputes, appeals, enrollments, attempts, certificates, courses, webhook events, and others. Tests keep these graphs equal to the shared lifecycle definitions (L-02).
- **SECURITY DEFINER writers.** Four functions, each with a fixed `search_path`:
  - `commission_post_entry`: the only writer of the commission ledger.
  - `commission_obligation_transition`: obligation status.
  - `inv_apply_movement`: lot quantities.
  - `ucoex_commission_coverage_guard`.
- **Maker-checker.** Every amount-changing or decision action is an `admin_actions` row executed only on approval by an eligible checker (maker excluded, conflicts and party members excluded, 2FA step-up). This covers commission rules, invoice cancellation, waivers, write-offs, refunds, dispute resolutions and appeal decisions, course prices, terms and revocations. B9 adds a Director above ₹25,000.

## 5. Money flows (§7)

| Category | Flow | Platform role |
|---|---|---|
| A. Academy fees (COSMY revenue) | Student → Razorpay (dedicated Academy account) → COSMY Group | Orders, two-confirmation capture, refunds, chargebacks; never commission |
| B. Deal value (not COSMY revenue) | Buyer ↔ seller directly | Records reported settlements only; never processes them |
| C. Commission (COSMY revenue on collection) | Obligor → COSMY Group bank account | Accrual ledger, invoices (entity B26), verified receipts, allocations, reconciliation R1–R5 |

## 6. Jobs (worker)

- **Escalation and expiry:** admin actions, document expiry, founding certificates.
- **Collections:** collection reminders.
- **Settlements:** one-sided settlement flags.
- **Marketplace and DealPass:** offer and deal-version expiry, deal non-response, reservation alerts, claim-window completion.
- **E-mail:** outbox delivery.
- **Integrity:** commission reconciliation, inventory mass balance, `integrity-nightly` (R1–R5, D1–D3, mass balance).
- **Disputes:** deadlines and close.
- **Academy:** payment reconciliation, refund dispatch, attempt expiry.

Every job sets flags or applies already-approved decisions. None decides a dispute or corrects a ledger automatically.

## 7. What is not built or not verified

See `planning/reports/final-readiness-2026-12-01.md` §5–§6:

- Not built: cross-lot inventory corrections, dispute e-mails, the certificate QR image, lesson and question authoring UI, settlement-report import, P1 reports.
- Not verified: every external service. Production hosting is not chosen (B23).
