# Deployment-readiness report — 1 December 2026

Branch `feat/m4-increment-2` (PR #2, draft, not merged). Spec: Master Plan v3.2. Synthetic data only. **Nothing is deployed; no
staging or production migration was run; no real e-mail, SMS or payment was sent.** This builds on
`final-completion-2026-12-01.md` (features through `51be0cf`).

**Verdict: technically deployment-ready for an authorised staging deployment of synthetic data on an approved Mumbai-region host.
Not production-deployable:** the governance, legal, tax, provider and security conditions in §10 are unmet, and the API itself
refuses `APP_ENV=production` until G2.

## 1. Completed in this phase

| # | Feature | Commit |
|---|---|---|
| 1 | Forced password change at first sign-in + signed-in password change (API, guard, web page) | `58b1267` |
| 2 | B8 overdue-commission ladder: reminders D+0/D+7/D+15; automatic restriction behind a switch **seeded off** | `fdf66fa` |
| 3 | Payment-evidence upload in the Finance console (+ logged evidence view) | `d4e3b31` |
| 4 | P1 report charts | `defa684` |
| 5 | Academy settlement-report import and reconciliation (P1) | `4b3f234` |
| 6 | Container images, Mumbai provider-neutral topology, TLS proxy, proxy-aware client IP, CI image build, deployment/DR runbook | `6cc7592` |
| 7 | PDF lesson upload in the course editor | `11d3622` |
| 8 | Internal administrator account (local) — runbook `docs/operations/internal-admin-account.md`, DEC-ADMIN-1 | this report's commit |

Found and fixed while preparing deployment: behind any reverse proxy every client shared the proxy's address, so the 10/min
sign-in limit would have throttled all users together (`TRUST_PROXY_HOPS`, test `proxy-trust.test.ts`). The web CSP pointed at a
hard-coded `localhost` API origin (now follows `NEXT_PUBLIC_API_URL`). Corepack in the pinned Node image could not verify pnpm
(images now install the pinned pnpm with npm).

## 2. Outstanding

| Item | Why it is not built | Needs |
|---|---|---|
| Video lesson upload | Upload service accepts PDF and images only; video needs size limits, transcoding and signed playback (§8.4 "Later" for provider playback) | Product decision on video hosting (B23/CORP-04) |
| Automatic settlement-report download from the gateway | Needs the live Razorpay Academy account (B21) | B21 |
| Academy offline enrolment | Spec requires a gateway (CR3) | COSMY decision |
| Rich-text lessons | Plain text by decision DEC-RB-3 | — |
| Enforcing web CSP (SEC-02) | Report-only until a clean staging run shows no violations | Staging run |
| Dev-tooling upgrade (SEC-01) | vitest/eslint majors, separate regression | Separate change |
| Smaller runtime images | Images keep dev dependencies (≈216 MB API) for the one-off migration command; works, not minimal | Optional optimisation |

## 3. Commits and CI (GitHub Actions, verified on GitHub)

| Commit | Content | Run | Result |
|---|---|---|---|
| `32a0e9a` | Final documentation | 46634873058 | success |
| `9e9c45b` | Cross-lot corrections | 46637002115 | **failure** — pre-existing flaky rate-limit test, fixed in `41ae75d` |
| `c4b8553` | Dispute notifications | 46638425619 | success |
| `41ae75d` | Test stability fix | 46673380511 | success |
| `8e515ef` | Academy course editing | 46676358980 | success |
| `02ddf4f` | Certificate QR | 46678067601 | success |
| `b10ba26` | Academy revenue reports | 46678132547 | success |
| `d1beffa` | Completion report | 46681875521 | success |
| `b14990c` | Appeal withdrawal | (no separate run; included in `0e1dee2`) | — |
| `0e1dee2` | PDF watermark | 46685226391 | success |
| `51be0cf` | Report update | 46688093918 | success |
| `58b1267` | Forced password change | 46694629618 | success |
| `fdf66fa` | B8 ladder | 46695960348 | success |
| `d4e3b31` | Payment evidence upload | 46696419594 | success |
| `defa684` | Report charts | 46696903255 | success |
| `4b3f234` | Settlement import | 46697592191 | success |
| `6cc7592` | Deployment readiness (incl. new `container-images` job) | 46700473484 | success (build-test, container-images, secrets-scan) |
| `11d3622` | Editor PDF upload | 46701331399 | success (build-test, container-images, secrets-scan) |
| `91134c8`, `84bf8f2` | Readiness report, staging request | 46703866413, 46706165761 | success |
| `9bb57eb` | Appeal-withdrawal message fix, keep-DB option | 46732969840 | **failure** — the B8 ladder test set its due date from the UTC calendar date while overdue days are counted in IST; run at 20:04 UTC (next day in IST) it saw 17 days instead of 16. Test fixed in `d91c4b2`; the service was correct |
| `ee9ef67` | Readiness report note (docs only, before the test fix) | 46733022033 | **failure** — the same B8 timezone assertion (`'17'` vs `'16'`) |
| `d91c4b2` | B8 test: due date set as an IST calendar date | [46734122664](https://github.com/fardeskhan/bharat-uco-exchange/actions/runs/46734122664) | **success** (build-test incl. 5× stability, container-images, secrets-scan) |

## 4. Test results (local, Node 22.23.5, PostgreSQL 16, Windows)

| Check | Result |
|---|---|
| API (integration, throwaway DB per run, all migrations applied fresh) | **368 / 368** in 29 files |
| Shared | **999 / 999** |
| Web | **49 / 49** |
| `pnpm -r typecheck` / `pnpm -r lint` | clean / clean |
| `pnpm -r build` | pass (with the local API server stopped: Windows locks the Prisma engine file while it runs) |
| `pnpm audit --audit-level high --prod` | no known vulnerabilities |
| Container images | both build; API container runs read-only, all capabilities dropped, uid 1000, healthy and ready against the database; production refused; no `.env` or secret files inside |
| Restore drill (`ops/restore-drill.ps1`, local dev DB) | **PASSED**: 89 tables, 0 row-count mismatches, 26 migrations equal, R1/D1–D3/mass balance 0 |

What the suites prove (selection): no unauthorised access (403/404 on every staff and cross-org route tested, incl. the new ones);
no cross-tenant leakage (org-scoped 404s, sweep test); no duplicate financial transactions (idempotency keys, unique constraints,
atomic claims, settlement file SHA-256, B8 notices unique per stage); no duplicate notifications (outbox rows created in the business
transaction, one claim per attempt, idempotency key per notification, unique ladder stages); audit events asserted per feature;
database guards against the application role (append-only tables, served questions, certificates, inventory, ledger).

Browser checks on the local production builds: forced password change for `dev@bucoex.com`; Academy end to end (PDF lesson added
in the editor → learner enrols → lessons with the minimum-time rule → watermarked PDF downloaded, the learner's e-mail found on the
page → server-scored assessment passed → certificate issued → its QR decodes to `/verify/<code>` → the verification page shows
Valid); course editor; settlement import and report charts; Academy revenue and reconciliation reports.

Added 2 December: the appeal withdrawal by mutual agreement, on a synthetic scenario built by the M6 fixtures in a kept local test
database (`UCOEX_KEEP_TEST_DB=1`, local diagnostics only; dropped afterwards). A quantity dispute resolved at 950 kg was appealed by
the seller; the buyer confirmed 980 kg on the deal page, then the seller confirmed 980 kg and the page reported "the pending appeal is
withdrawn by agreement (§11.18)". In the database: dispute `closed` with its outcome `adjusted` kept, appeal `withdrawn`,
determination `mutual_agreement` 980 kg, deal hold released, one `dispute.appeal_withdrawn` audit entry. The page previously showed
the SPEC-44 message for this case; corrected in `9bb57eb`.

## 5. Migration status

26 migrations, all additive, applied in filename order by `prisma migrate deploy`. Validated by: every API test run (fresh database,
all 26), the local dev database (applied incrementally), a schema diff showing no drift for objects added in these phases, and the
restore drill (migrations equal after restore). New in this phase: `20261208100000_password_change_required`,
`20261209100000_overdue_ladder`, `20261210100000_academy_settlement_import`. **Not applied to any staging or production database.**
Rollback: application rollback by image (migrations are additive); schema problems are forward-fixed or restored to a new instance
(`docs/deployment/mumbai-hosting.md` §5) — there are no down migrations, by design.

## 6. Security findings

| ID | Finding | Status |
|---|---|---|
| NEW | Reverse proxy collapsed all clients into one rate-limit bucket | **Fixed** (`TRUST_PROXY_HOPS`) |
| NEW | Initial passwords had no forced change | **Fixed** (`password_change_required`) |
| NEW | Owner DB credentials would have been visible to running services in a single env file | **Designed out** (separate `migrate.env`) |
| SEC-01 | Dev-tooling advisories | Open (separate upgrade) |
| SEC-02 | Web CSP report-only | Open (enforce after a clean staging run) |
| SEC-03 | No independent penetration test | **Open — gate** |
| SEC-04 | Hosting protections (WAF, DDoS, TLS policy, private networking, backup encryption) depend on the B23 provider | **Open — gate** |
| SEC-05 | E-mail and SMS not verified with real delivery; SPF/DKIM/DMARC and DLT not configured | Open |
| Note | The requested initial admin password is short and guessable; acceptable only because the first sign-in forces a change | Documented |

## 7. Infrastructure requirements (one approved provider, Mumbai region — B23)

Managed PostgreSQL 16 with PITR (RPO ≤ 15 min proposed), daily backups (35 days), private networking, TLS; S3-compatible private
object storage with encryption and versioning; one VM or container service (2 vCPU / 4 GB for synthetic staging) running the
web, API and worker images behind the Caddy TLS proxy; a secret manager; DNS for the web and API hosts; log shipping (90 days);
uptime checks on `/api/v1/health` and `/api/v1/health/ready`; a container registry. Details: `docs/deployment/mumbai-hosting.md`,
`infrastructure/environments/mumbai/`.

## 8. Internal administrator account

| Item | Status |
|---|---|
| Identity model inspected | The application's own identity service (argon2id, rotating sessions, TOTP). **Not** Supabase Auth |
| `dev@bucoex.com` created through the existing services | **Done — local development database only** (registration API, e-mail verification) |
| Display name | COSMY Group Internal Development Administrator |
| Password change required at first sign-in | **Yes** (enforced by the API; browser-checked) |
| MFA | Required for every staff screen; the holder enrols TOTP after changing the password |
| Credentials stored | Only the argon2id hash in the database; never printed, logged or committed |
| Staff role (`super_admin`) | **Not granted** — the local DB already has Super Admins, so a grant must go through `staff.grant_role` (two different Super Admins). Steps in the runbook |
| All admin modules | `super_admin` covers approvals, settings, staff, audit, reports, finance verification, dispute approvals and appeals, monitoring; Finance/Compliance/Academy **maker** work are separate roles by the spec — combining them needs DEC-ADMIN-1 approval |
| Domain `bucoex.com` | Control **not verified**; nothing sent to it (capture mode) |
| Staging / production account | Not created (no deployment authorisation; production identity policy not approved) |

## 9. Staging deployment instructions

Follow `docs/deployment/mumbai-hosting.md` §3 (first deployment) and §4 (each release): provision the Mumbai-region resources,
create the database roles and buckets, generate secrets in the secret manager, build the images in CI from a tagged commit, run the
one-off `migrate` job (owner role from `migrate.env`), start `api worker web proxy`, and verify health, readiness, headers and a
synthetic sign-in. Demonstration data must be synthetic and created through the application (registration, onboarding, listings,
deals) — no imports of real participant data. **This needs a separate authorisation; nothing was deployed.**

## 10. Production blockers and required approvals

- **Governance:** G2 and G3 sign-off; all decisions pending in `planning/decision-register.md` (DEC-M5-1..3, DEC-M6-1..6,
  DEC-RB-1..7, DEC-RB-AUTH-1, DEC-ADMIN-1, DEC-OTP-1..4, SPEC-37) and the RECOMMENDED settings (B6–B12, B24–B27, P-01..P-17).
- **B23 / CORP-04:** choose the one Mumbai-region provider; until then, no production infrastructure exists.
- **B26:** COSMY invoicing entity (BLOCKED) and accounting-system integration.
- **Legal and tax:** counsel approval of participant agreements, Academy terms and refund policy (G3-L1), consumer-protection
  disclosures, SMS wording; CA advice on GST for commission and training fees (B11), SAC and invoice formats; B8 terms.
- **Providers:** Resend domain verification; MSG91 DLT entity, sender and template; Turnstile keys; Razorpay Academy activation (B21).
- **Security:** independent penetration test (SEC-03), hosting protections (SEC-04), enforcing CSP (SEC-02), dev-tooling upgrade
  (SEC-01).
- **People:** named Compliance, Finance, Super Admin, Independent Reviewer and Director staff (B17, CORP-03); approved production
  identity and authorisation policy.

## 11. Status per feature

Legend: ✅ yes · ⚠️ partial · ❌ no. "External" = verified against the real third-party service.

| Feature | Implemented | Locally tested | CI verified | Browser verified | External integration | Governance approved | Prod deployable | Prod deployed |
|---|---|---|---|---|---|---|---|---|
| M5 commission finance (core) | ✅ | ✅ | ✅ | ✅ (earlier phase) | n/a | ❌ (B26, DEC-M5) | ❌ | ❌ |
| B8 overdue ladder | ✅ | ✅ | ✅ | ❌ (job, no screen) | n/a | ❌ DEC-M5-3 / B8 | ❌ | ❌ |
| Payment-evidence upload | ✅ | ✅ | ✅ | ❌ | n/a | n/a | ❌ | ❌ |
| M6 disputes, appeals, cross-lot | ✅ | ✅ | ✅ | ⚠️ (screens earlier; cross-lot not clicked) | n/a | ❌ DEC-M6 | ❌ | ❌ |
| Appeal withdrawal by agreement | ✅ | ✅ | ✅ | ✅ (2 Dec, synthetic scenario) | n/a | ❌ DEC-M6-6 | ❌ | ❌ |
| Dispute e-mails | ✅ | ✅ | ✅ | n/a | ❌ (Resend not configured) | ❌ DEC-M6-5 | ❌ | ❌ |
| M7 reports, audit viewer, integrity | ✅ | ✅ | ✅ | ✅ | n/a | ❌ | ❌ | ❌ |
| P1 report charts | ✅ | ⚠️ (build/typecheck; no unit test) | ✅ | ✅ | n/a | n/a | ❌ | ❌ |
| Academy authoring + PDF upload | ✅ | ✅ | ✅ (`11d3622` pending at writing) | ✅ | n/a | ❌ DEC-RB-AUTH-1 | ❌ | ❌ |
| Assessments, certificates, QR, verification | ✅ | ✅ | ✅ | ✅ | n/a | ❌ DEC-RB-4 | ❌ | ❌ |
| Lesson PDF watermark | ✅ | ✅ | ✅ | ✅ | n/a | ❌ DEC-RB-6 | ❌ | ❌ |
| Academy payments and refunds | ✅ (fail closed) | ✅ (simulator) | ✅ | ⚠️ (free flow only) | ❌ (B21) | ❌ G3-L1 | ❌ | ❌ |
| Academy revenue + reconciliation reports | ✅ | ✅ | ✅ | ✅ | ❌ (simulator data) | ❌ DEC-RB-5, B11 | ❌ | ❌ |
| Settlement-report import | ✅ | ✅ | ✅ | ❌ | ❌ (format to confirm) | ❌ DEC-RB-7 | ❌ | ❌ |
| Forced password change | ✅ | ✅ | ✅ | ✅ | n/a | n/a | ❌ | ❌ |
| Internal admin account | ⚠️ (local, no role) | ✅ | n/a | ✅ | n/a | ❌ DEC-ADMIN-1 | ❌ | ❌ |
| Container images and Mumbai topology | ✅ | ✅ (images built, container smoke) | ✅ (`container-images`) | n/a | ❌ (no provider) | ❌ B23 | ❌ | ❌ |
| Proxy-aware rate limiting | ✅ | ✅ | ✅ | n/a | n/a | n/a | ❌ | ❌ |
| Backup and restore | ✅ (scripts, runbook) | ✅ (drill PASSED) | n/a | n/a | ❌ (provider PITR) | ❌ RPO/RTO | ❌ | ❌ |

**Not 100% ready.** Every requested engineering item is built and tested or explicitly listed in §2; production depends on §10.
