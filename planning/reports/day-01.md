# Day 1 Report — Foundation (Release A, Milestone 0)

Date: 10 Nov 2026 · Branch: `feat/m0-foundation` (commit `99218ae`) on top of `main` (`48c43bc`, spec and planning baseline)
Authorisation basis: project-owner attestation (`planning/authorisation-record.md`). Local environment only.

## Completed (verified by tests or a live run)

**Repository and tooling**
- Git repository at `D:\UCOEX` (none existed). pnpm workspace: `apps/api`, `apps/web`, `packages/shared`, `database`.
- Local Docker Compose: PostgreSQL 16 (MinIO and MailHog defined behind profiles, not started).
- CI workflow (`.github/workflows/ci.yml`): typecheck, shared and API tests against a Postgres 16 service, API and web builds, `pnpm audit --audit-level high`, gitleaks. **Not yet run on GitHub** (no remote).

**Database (3 migrations, applied to `ucoex` and `ucoex_test`)**
- Foundation tables from v3.2 §12 (identity, organizations and profiles, members, sites, audit, admin actions, settings and versions, idempotency, gate sign-offs).
- §11 status CHECKs; partial uniques (GSTIN; PAN with the operator/internal exemption only; one owner per org; active staff grants).
- §5.8 role and permission catalogue (11 roles, 57 mappings); Independent Reviewer and Director hold none.
- Append-only enforcement on `audit_logs`, `system_settings_versions`, `release_gate_signoffs` (revoked grants + trigger).
- `admin_actions`: maker/checker/director distinct; identity fields and `executed_at` write-once; **IMPL-01** `gross_total_tested` and `threshold_applied` write-once, paired, Director only above the threshold.
- Two DB roles: `ucoex_owner` (migrations) and `ucoex_app` (the API).

**API (NestJS 11): endpoints completed**
- `/auth`: register, verify-email, login, mfa/verify, mfa/setup, mfa/enable, refresh, logout, password/forgot, password/reset, health.
- `/me`, `/me/sessions`, `DELETE /me/sessions/{id}`.
- `/orgs` (create, Idempotency-Key), `/orgs/{id}` (view, edit), `/orgs/{id}/members` (list, invite, remove), `/orgs/invitations/accept`, `/orgs/{id}/sites` (list, create, edit, archive).
- `/admin/me` (staff + 2FA probe).
- Platform: env guard (production refused), uniform errors, request ids, Postgres-backed rate limits, idempotency, audit writer with redaction, field encryption, peppered PAN hash, policy guard (§5.1 order; cross-org = 404).

**Web (Next.js 15.5.29)**: home, register, verify email, sign in (with TOTP step), dashboard with organization creation.

**Live run (browser, local)**: registered a synthetic user → verified the email from the captured link → signed in → created a generator organization (shown as owner, "Draft").

## Testing

| Suite | Executed | Passed | Failed |
|---|---|---|---|
| API integration (real Postgres 16, as `ucoex_app`) | 34 | 34 | 0 |
| Shared unit | 7 | 7 | 0 |
| Web build and typecheck | 1 | 1 | 0 |
| Dependency audit (prod, high gate) | 1 | 1 (0 known vulnerabilities after upgrades) | 0 |

**Canonical test IDs covered (pass):** F-01, F-03, S-01 (Day 1 routes only), S-02, S-03, S-04, S-11, S-12, S-17, ORG-01, L-02 (users and organizations status only), M-01, M-02, M-11, MC-01 (database layer only).
**Implementation tests:** IMPL-01 write-once and Director CHECKs (DB layer). IMPL-01-T1/T2/T4 need the waiver workflow (M5).

**Outstanding defects:** none open.
**Issues fixed during the day:** 2 test-expectation errors; a dependency audit with 45 advisories (4 critical, 22 high), fixed by upgrading `next` and `zod` and overriding `postcss`, `sharp`, `multer`, `deepmerge-ts`.

## Security
- Permission checks: org permission + membership on every org route; staff routes need a platform role and a TOTP-verified session.
- Cross-tenant: every Day 1 org route returns 404 for another org's ID (S-01). The automatic sweep over *all* routes is not built yet.
- Audit: verified rows for registration, email verification, lockout, unlock, session reuse, org/member/site changes. Passwords, hashes and PAN never appear in audit rows (tested).
- Design gap found and closed: SPEC-13 (PAN exemption could have let one outside org reuse COSMY's PAN).

## Delivery
- **Milestone:** M0 Foundation, in progress.
- **Day 1 exit criteria:** application runs ✔, backend connects to PostgreSQL ✔, authentication works ✔, organisation isolation enforced ✔ (Day 1 routes), foundational tests pass ✔.
- **M0 remaining (carried to Day 2):** lifecycle engine with generated transition tests (L-01); admin_actions API with eligibility, conflicts, escalation and expiry (MC-01–MC-07, ADM-01–ADM-03); versioned settings service (SET-01, SET-02); gate sign-off endpoint and go-live flags (GATE-01–GATE-03); pg-boss worker; files and MinIO uploads; ESLint module-boundary rules; first COSMY staff bootstrap for local use.
- **Effort vs estimate:** M0 is estimated at 8 developer-days (v3.2-based plan). About half of M0's scope is done. Days 2–6 of the six-day target cannot absorb the remaining ~32 developer-days of Release A without more people; see the task board.

## Deployment
| Item | Status |
|---|---|
| Local environment | Running (Docker Postgres 16) |
| Build | API and web build clean |
| Migrations | 3 applied; `migrate status`: up to date |
| Staging / production | **Not created**: CORP-04 provider not verified |
| Release gates | G0: attestation only (signed evidence outstanding). G1, G2, G3: not met |

## Blockers and notes
1. No remote repository: create an empty private GitHub repository to push to and to run CI.
2. CORP-04 (hosting provider) blocks staging, the restore drill and all cloud work.
3. The agentforce-adlc plugin hook breaks Bash and logs an error after every file write (its script path isn't quoted, and the user folder name has a space). Work continues through PowerShell.
4. Prisma blocks `migrate reset` when run by an AI agent; the test setup uses non-destructive `migrate deploy` instead.
