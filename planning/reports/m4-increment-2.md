# M4 Increment 2 — implementation log and delivery checklist

Branch `feat/m4-increment-2` (on top of `import/ucoex-source`) · Repository `fardeskhan/bharat-uco-exchange` (private) · Authorisation: product owner, 18 Nov 2026 (M4 Increment 2 development; target 24 Nov 2026). Synthetic data only; no deployment, real participant data or release-gate bypass. **This is a progress log, not an acceptance, release or production-readiness statement. M4 Increment 1 remains not accepted.**

Open issues and specification readings: [m4-increment-2-open-issues.md](../m4-increment-2-open-issues.md).

## Implementation log

| Date | Commit | What |
|---|---|---|
| 18 Nov | `c59129a` | Source import: UCOEX history merged into the new repository without rewriting (record: `docs/governance/source-import.md`). PR #1 |
| 18 Nov | `1edb01d` | SVC-09: reject needs password + TOTP (§13.12 line 1789); SVC-12 follow-up test |
| 18 Nov | `cbbe435` | HASH-01: NFC key collisions refused; keys sorted by NFC form |
| 18 Nov | `56411c0` | Integrity migration: confirmation and deal-item guards (DB3-01/02/05), repeatable quantity confirmations, B6 setting |
| 18 Nov | `8645c94` | Participant DealPass API: negotiation, atomic acceptance, contacts, cancellation, dispatch, receipt, tolerance/B6, mutual quantity, quality, amendments, claim waiver, completion, deal settlements, four jobs |
| 18 Nov | `cfbd305` | Web: propose from the marketplace, deals list, deal page with the three fixed badges |
| 18 Nov | `af76e01` | CI: the workflow file had never parsed (unquoted `: ` in a step name); fixed so GitHub CI runs at all |
| 19 Nov | (UAT push) | Browser UAT of the deal pages ([report](m4-increment-2-uat.md)): 8/8 areas PASS. Fixed during UAT: concurrent token refreshes after a full page load (UAT-D1, high), acceptance status on the deal page (UAT-D2), e-way-missing chip (UAT-D3). Local-only UAT seed and job scripts in `apps/api/uat/` |
| 19 Nov | `b9b6e86`…`9a0f95e` | **Defect found by the first Linux CI run, fixed:** two concurrent acceptances on the same lot could deadlock (PostgreSQL 40P01 → HTTP 500) because the deal item's foreign key took a KEY SHARE lock on the lot before the reservation asked for FOR UPDATE. The lot is now locked first (acceptance and quantity amendments). The O-02 test repeats the race five times. Also: P-03 receipt reminders (days 2 and 5); tests for e-way `require` mode and for a quantity amendment before dispatch; gitleaks job given `pull-requests: read` |

| 23 Nov | `1f1af65` | SPEC-50 (`my_permissions` per membership in `GET /me`) and SPEC-51 (`GET /orgs/:id/collection-agents`; scheduling uses the same active-agent rule), approved 23 Nov; `spec50-51.test.ts` |
| 23 Nov | `801b369` | v3.2 §0.5, §13.2, §13.3, §13.6; decision register §5; spec-issues rows SPEC-50/51; open-issues B2 and E (frontend findings FE-01 to FE-18, residual FE-R1 to FE-R5) |
| 23 Nov | `f81fa86` | Web shared layer (session, org context, permissions, API client, actions, section loading, uploads, formatting, labels); web unit tests in CI |
| 23 Nov | `16c48e8` | Permission-aware participant pages on the shared layer; agent picker; uploads after validation |
| 23 Nov | `e3e2099` | Test fixture fix (SPEC-51 exclusion test reused an org owner as that org's agent) |

## Validation run at the 18 Nov checkpoint (local, Windows 11, Node 22.23.5, PostgreSQL 16 in Docker)

| Check | Result | Evidence |
|---|---|---|
| `@ucoex/shared` unit tests | 582/582 passed | run on Node 22 (includes the new HASH-01 tests) |
| API typecheck (src + tests) | passed, no errors | `tsc -p tsconfig.json --noEmit` |
| API lint (incl. §16.3 module boundaries) | passed, no findings | `eslint src` |
| API integration suite, full | **20 files, 259/259 passed**, one run | `planning/reports/evidence/inc2-full-run-1.log` (gitignored) |
| New test files in isolation (first run) | 35/36; the failure was the test's own assertion text (Prisma reports the unique violation by column names); assertion made exact, then passed in the full run | — |
| Web typecheck, lint and production build | passed (15 routes incl. `/deals`, `/deals/[id]`) | `next build` |
| Migrations | applied cleanly from scratch by every test run (`migrate deploy` into a fresh `ucoex_run_*` database) | test global setup |
| GitHub CI, first execution (PR #2, run 44292659337, Linux, 18 Nov) | **Failed.** Typecheck, lint, shared tests and the first full API run passed (20/20 files). In the 5-run stability loop, runs 1–4 passed and run 5 failed on the O-02 race (deadlock, see the 19 Nov log row). The build and audit steps were skipped after it. The secrets-scan job failed before scanning (missing `pull-requests: read`) | GitHub Actions log |
| Dependency audit | not re-run locally (no dependency changes); the CI audit step has not run yet | — |
| Browser UAT of the deal pages | run on 19 Nov: 8/8 areas PASS after three fixes | [m4-increment-2-uat.md](m4-increment-2-uat.md) |

### 19 Nov re-validation (local, after the deadlock fix)

| Check | Result |
|---|---|
| API typecheck and lint | passed |
| `m4-dealflow.test.ts` alone | 23/23 passed |
| API suite, full | first attempt: 2 failures in `m4-dealflow` caused by the test itself (more than 300 requests/min as one user → 429 from the per-user limit, working as designed); the file now raises that limit in its own test app (as `sweep.test.ts` does for the auth limit). Re-run: **20 files, 262/262 passed** (`inc2-full-run-3.log`, gitignored) |
| Shared unit tests | 582/582 passed |
| GitHub CI after the fix (run 44486730331 on `9a0f95e`, 19 Nov) | **Success**: typecheck, lint, shared and API tests, the 5-run Linux stability loop (5/5), build, dependency audit, gitleaks secrets scan |

### 23 Nov: SPEC-50/51 and the frontend architecture

| Check | Result |
|---|---|
| API typecheck and lint | passed (local) |
| Web typecheck and production build | passed (local; 15 routes) |
| Web unit tests | 31/31 passed (local and in CI) |
| API integration suite | **not run locally**: Node 22 is not installed on this machine and the test setup refuses other majors. Run in CI only |
| GitHub CI run 45140405283 on `16c48e8` | **Failed**: 272/273 API tests passed; 1 failure in the new `spec50-51.test.ts` caused by its own fixture (unique `(org_id, user_id)`), fixed in `e3e2099` |
| GitHub CI run 45141043617 on `e3e2099` | Typecheck, lint, shared + web + API tests, the 5-run Linux stability loop, build and secrets scan **passed**. **Job failed at the dependency audit**: new advisory GHSA-7589-6fvf-x4pw (high) on `effect` ≤3.22.0 via `@prisma/client > prisma > @prisma/config`. Pre-existing dependency path, not changed by this work; fix pending authorisation |
| Browser check (local API and web, synthetic UAT accounts) | Buyer staff: no accept or cancel controls, commission "Not visible to your role", empty amendment refused without a request, one shared refresh per full reload. Aggregator owner: agent lookup returns `user_id` and name only; inventory sections load; Close lot shown for a zero lot. Collection agent: dashboard shows Collections only; Inventory refused with an explanation; `?org=` kept. Sign-out and a different user's sign-in reset the session |

Single local runs are not stability evidence (M4-STAB-01 and IMPL-30 stay open). The first Linux CI run is the first Linux evidence for IMPL-17; it is one run and it failed for an unrelated, now-fixed defect.

## Delivery checklist (M4 Increment 2 scope from `planning/m4-implementation-plan.md` §1)

| Area | API | Tests | Web |
|---|---|---|---|
| Propose / counter / reject / withdraw / P-01 expiry | Done | Done | Done |
| Accept with hash; atomic reservation + obligations + contacts (O-02) | Done | Done | Done |
| Counterparty contact (B20, audited) | Done | Done | Done |
| Related-party block (SPEC-37 provisional) + flag | Done | Done | n/a |
| Cancel request / agree (B19, SPEC-38) | Done | Done | Done |
| Dispatch with evidence, P-10 e-way modes | Done (`off`/`alert`/`require`) | `alert` and `require` tested (`require` set through maker-checker, then restored) | Done |
| Receive, claim window, B7 tolerance, B6 provisional + auto dispute | Done | Done | Done |
| Quantity confirm → mutual_agreement | Done | Done | Done |
| Quality accept / dispute (claim window) | Done | Done | Done |
| Amendments (incl. price_adjustment in quantity_final) | Done | price amendment in quantity_final and quantity amendment before dispatch (reservation moves) tested | Done |
| Claim waiver and §9.7 completion | Done | Done | Done |
| Deal settlements (Category B), derived settlement_status | Done | Done | Done |
| Jobs: version expiry, P-03 non-response, P-09 alert, claim-window-close | Done (worker wired) | Done (called directly) | n/a |
| Staff queue entries (e-way missing, one-sided cancel) | As fraud flags in the existing Compliance flag queue | Done | existing flags page |
| P-03 reminders (days 2 and 5) | Done (daily job, once each, audited) | Done | n/a |
| `statement.pdf` | Deferred to M7 (SPEC-36, AD-6) | — | — |
| Browser UAT | — | 8/8 areas PASS (19 Nov); defects UAT-D1 to D3 fixed and re-tested | Done |
| GitHub CI on Linux | — | First run failed (deadlock, fixed); run 44486730331 on `9a0f95e` succeeded end to end; the UAT-fix commit is pending | — |

## Not in this increment

M5 (invoices, payments, waivers, B8 restriction) and M6 (dispute review, resolution, appeals, returns, voids) are not started. No code decides, closes or withdraws a dispute; no deadline accrues commission; no reservation is released automatically.
