# Platform readiness — audit, email delivery and deployment hardening

1 December 2026. Branch `feat/m4-increment-2`, on top of `24e5787`.

**The changes in this report are uncommitted:** the brief says not to commit or push without authorisation. Synthetic data only. Nothing here authorises real participant data, production, or any gate.

## A. Executive summary

| | |
|---|---|
| **Implemented** | Real e-mail delivery through Resend: an outbox, retries, branded HTML and text templates for all 16 messages, and a retry job. Forgot-password and reset-password pages. Readiness health endpoint. Graceful API shutdown. An environment and deployment guide |
| **Repaired** | `MAIL_MODE=smtp` was accepted but delivered nothing: verification and reset e-mails silently vanished on staging. It is now refused, and `resend` delivers. A deployed web build without `NEXT_PUBLIC_API_URL` silently called `localhost`; it now fails with a clear message. Health reported `ok` without checking the database |
| **Remains incomplete** | Release A: M5 commission finance (invoices, payment recording and verification, allocations, credit notes); M6 dispute workflow (staff review, resolution, appeals); M7 reports, audit viewer and integrity hardening. Release B (Academy) is deferred by your decision |
| **Overall** | **TECHNICALLY READY FOR INTERNAL TESTING** with synthetic data (§G). Not ready for a client pilot with genuine data |

## B. Feature matrix

Status labels:
- **Complete and verified:** built, with tests that ran and passed.
- **Partial:** some parts built.
- **Not implemented**
- **Blocked:** an external approval or provider is missing.

| Workstream | Feature | Status before this change | Change made now | Evidence | Status now |
|---|---|---|---|---|---|
| 1 Deployment | CI (typecheck, lint, tests, 5× Linux stability, build, audit, secrets scan) | Complete and verified | — | CI runs on every push (last: 46305551459) | Complete and verified |
| | Health checks | Partial: `auth/health` answered without checking anything | `GET /health` (liveness), `GET /health/ready` (database within 2 s, 503 otherwise, no secrets) | `mail-delivery.test.ts` health test; route sweep updated; manual check on the local API | Complete and verified |
| | Graceful shutdown | Defective: no shutdown hooks in the API process | `enableShutdownHooks()` in `main.ts` | Code review only; no signal test | Implemented, not tested |
| | Environment handling | Partial: no environment documentation; web silently fell back to localhost | `docs/deployment/environment.md`; web refuses an unconfigured API address on deployed hosts | Web test `api-base.test.ts` (3) | Complete and verified (docs reviewed, not executed on staging) |
| | Backups and restore drill | Not done | Procedure documented | — | **Not done** (spec §19.5 gate) |
| | Error monitoring | Not implemented | — | — | Not implemented |
| | Production hosting | Blocked (B23, CORP-04, G2) | — | Config guard refuses `production` | Blocked |
| 2 Identity | Registration, e-mail verification, login, lockout, refresh rotation, CSRF, logout, staff TOTP and recovery codes | Complete and verified (API) | — | `auth.test.ts`, `mfa-hardening.test.ts` | Complete and verified |
| | Password reset | API complete; **no web pages** | `/forgot-password`, `/reset-password`, "Forgot password?" on sign-in | Browser: request, link, mismatch caught, reset, reused link refused, sign-in with the new password; API tests | Complete and verified |
| | Mobile OTP sign-in | Not implemented (spec P1, G-01) | — | — | Not implemented (by spec) |
| 3 E-mail | Transactional delivery | **Defective**: nothing was ever delivered outside capture mode | Resend transport, `notifications` outbox (encrypted), bounded retries, idempotency key, atomic claim, payload cleared at final state | `mail-delivery.test.ts` (12 tests, real HTTP path against a local stand-in for Resend) | Complete and verified locally; **real Resend delivery not verified** (needs your key and a verified domain) |
| | Branded templates (HTML and text) | Not implemented | 16 templates: verification, reset, password changed, account exists, lock, recovery code used, invitation, verification decisions and expiry, collection and receipt reminders, three admin escalation notices | Template tests (escaping, no token in subject, unknown template refused) | Complete and verified |
| 4 Onboarding | Org registration, documents, counsel-gated checklists, verification decisions, aggregator application, founding exceptions, suspension and restriction (maker-checker) | Complete and verified (M1) | — | `orgs`, `verification`, `onboarding` tests; browser UAT | Complete and verified |
| | Government or registry verification | Not integrated | — | — | Not implemented (no provider; not claimed) |
| 5 UCO operations | Collections, inventory, offers, DealPass lifecycle | Complete and verified (M2–M4) | — | `collections`, `inventory`, `m4-*` tests | Complete and verified; a browser deal needs an approved commission rule in the data |
| 6 Payments and commissions | Rules (maker-checker), obligations, append-only ledger, accrual on determinations | Complete and verified (M4) | — | `m4-commission.test.ts` | Complete and verified |
| | Invoices, payment recording and verification, allocations, credit notes, overdue (B8) | Not implemented (M5) | — | — | **Not implemented** |
| | Party-reported offline settlement records (not money received) | Complete and verified | — | `collections`, `m4-dealflow` | Complete and verified |
| 7 Documents | Private storage, presigned upload, type, size, magic-byte and hash checks, signed and logged downloads, org isolation | Complete and verified (M0/M1) | — | `files.test.ts`, `security.test.ts` | Complete and verified |
| | Malware scanning | Not integrated | — | — | Not implemented |
| 8 Disputes and compliance | System and party disputes opened with holds; SPEC-44 bilateral closure; fraud flags | Partial | — | `m4-dealflow`, `collections` | Partial |
| | Staff review, evidence requests, proposals, resolution in one transaction, appeals, SLA jobs | Not implemented (M6) | — | — | **Not implemented** |
| 9 Academy | Courses, Razorpay checkout and webhooks, progress, certificates | Not implemented (Release B) | Deferred by your decision | — | Not implemented; blocked by gateway keys and CR3 |
| Admin | Console: KYC, applications, maker-checker approvals, dispatch queue, lots, fraud flags, staff roles and conflicts, settings history, gate sign-off | Complete and verified | — | `maker-checker`, `sweep` (every route) | Complete and verified |
| | Audit-log viewer, six essential reports, R1–R5 integrity view | Not implemented (M7) | — | — | Not implemented |

## C. Technical changes (uncommitted)

**New files**
- `database/prisma/migrations/20261130100000_notifications_email/migration.sql`
- `apps/api/src/platform/mail-templates.ts`
- `apps/api/src/platform/health.controller.ts`
- `apps/api/test/mail-delivery.test.ts`
- `apps/web/src/app/forgot-password/page.tsx`
- `apps/web/src/app/reset-password/page.tsx`
- `apps/web/test/api-base.test.ts`
- `docs/deployment/environment.md`
- this report

**Modified files**
- `database/prisma/schema.prisma`: the `Notification` model.
- API: `apps/api/src/platform/mail.service.ts`, `config.ts`, `main.ts`, `worker.ts`, `app.module.ts`.
- `packages/shared/src/jobs.ts`: new queue `send-notification-email`, every minute.
- Web: `apps/web/src/lib/api.ts`, `apps/web/src/lib/session.tsx`, `apps/web/src/components/shell.tsx`, `apps/web/src/app/login/page.tsx`.
- `apps/api/test/sweep.test.ts`
- `.env.example`

**Migration:** additive. It creates `notifications` with checks:
- a message is `sent` only with a provider id;
- a final state has no payload.

It re-states `ucoex_apply_grants()` so the app role cannot delete notifications. It has been applied to the local development database.

**Dependencies:** none added. Resend is called over its HTTP API with the platform `fetch`.

**Endpoints:** `GET /api/v1/health` and `GET /api/v1/health/ready`, both public.

**Environment variables:**
- New: `RESEND_API_KEY` (secret), `RESEND_API_URL`, `MAIL_REPLY_TO`.
- Changed: `MAIL_MODE` now accepts `capture` or `resend`.
- Removed from `.env.example`: `SMTP_HOST` and `SMTP_PORT`, which nothing read.

**Background job:** `send-notification-email`, every minute. It retries due messages and recovers stale claims. The first attempt happens on the event.

## D. Test results (actually run, 30 Nov – 1 Dec 2026)

| Suite | Runtime | Result |
|---|---|---|
| API baseline before changes | Node 22.23.5 (installed for this work, separate from the system Node 24) | 284/284 passed, 22 files |
| `mail-delivery.test.ts` and `auth.test.ts` (first run) | Node 22.23.5 | 20/21: **S-12 rate-limit test failed** (`[401, 429]` instead of `[429, 429]`). This is the known timing-dependent IMPL-30, so the run counts as failed. `auth.test.ts` alone afterwards: 10/10 |
| Full API suite, run 1 | Node 22.23.5 | **9 failed**, 287 passed. Causes: (a) the run started before the health-endpoint edits, so it mixed old and new code; (b) a real defect, where a database clock ahead of the API clock skipped the immediate delivery attempt. Fixed: due times are now stamped from the API clock |
| Full API suite, run 2 (final code) | Node 22.23.5 | **296/296 passed**, 23 files |
| Web unit tests | Node 24 | 44/44 passed, 6 files |
| Typecheck (all packages), lint (API) | — | Clean |
| Web production build | — | Success, including the two new pages |
| Browser | Local production build | Forgot and reset flow, mismatch, reused link, sign-in with the new password; pages at 375 px with no overflow; `/health` and `/health/ready` |

Not run:
- GitHub CI on these changes (nothing pushed).
- Real Resend delivery.
- End-to-end browser automation (none exists; FE-R5).
- A restore drill.

## E. Deployment instructions

See `docs/deployment/environment.md`. It covers:
- every variable, whether it is secret, and which service uses it;
- Resend domain verification and keys;
- Supabase migrations: `migrate:deploy` and then `install-pgboss.js` with the owner URL, after a backup;
- Render API and worker commands, and the `/api/v1/health/ready` health check;
- Vercel `NEXT_PUBLIC_API_URL`;
- verification checks and rollback.

Deployment note: once deployed, the API refuses to start while `MAIL_MODE=smtp` is set. Switch staging to `resend`, or to `capture` until the Resend domain is verified.

## F. Outstanding blockers and limits

1. **Hosting and data (B23, CORP-04, G1, G2):** real participant data requires one verified Mumbai-region provider and signed gates. Vercel, Render and Supabase staging must stay synthetic. Resend is a non-Indian sub-processor and needs the same verification.
2. **Gates:** G0 is unsigned (gate register), and the v3.2 baseline is "pending formal approval". M4 Increment 1 is not accepted.
3. **Release A scope not built:** M5 commission finance, M6 disputes and appeals, M7 reports, audit viewer, integrity job, cross-tenant security pass and restore drill.
4. **Academy (Release B):** deferred. It needs Razorpay keys and the gateway terms, and must follow spec §8 and CR3.
5. **Resend:** needs your API key and a verified sending domain. Delivery to real inboxes has not been observed.
6. **Brief versus spec:** the brief's "seven-working-day dispute window" does not appear in v3.2. Dispute and claim windows there are configured day counts (P-parameters). Holiday-aware working days would be a spec change for COSMY to decide.
7. **Working tree:** `.staging-secrets-render.txt` is now in `.gitignore` (verified with `git check-ignore -v`). `.generate-staging-secrets.cjs` is untracked and is excluded from the commit.

## G. Client-pilot readiness verdict

**TECHNICALLY READY FOR INTERNAL TESTING**, on staging with synthetic data, once these changes are committed, pass CI and are deployed with a verified Resend sender.

Not "ready for controlled client pilot", because:
- genuine business data is barred by B23, CORP-04 and the unsigned G1 and G2 gates;
- the commission finance (M5) and dispute (M6) workflows a pilot needs are not built;
- the restore drill and security pass required by spec §19.5 have not been done.
