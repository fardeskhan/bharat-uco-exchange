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
| GitHub CI | **not executed yet** — no checks have run on PR #1; no CI result is claimed | — |
| Dependency audit | not re-run (no dependency changes in this increment) | — |
| Browser UAT of the deal pages | **not run yet** | next step |

One full run is a single sample: it is not stability evidence (M4-STAB-01 and IMPL-30 stay open).

## Delivery checklist (M4 Increment 2 scope from `planning/m4-implementation-plan.md` §1)

| Area | API | Tests | Web |
|---|---|---|---|
| Propose / counter / reject / withdraw / P-01 expiry | Done | Done | Done |
| Accept with hash; atomic reservation + obligations + contacts (O-02) | Done | Done | Done |
| Counterparty contact (B20, audited) | Done | Done | Done |
| Related-party block (SPEC-37 provisional) + flag | Done | Done | n/a |
| Cancel request / agree (B19, SPEC-38) | Done | Done | Done |
| Dispatch with evidence, P-10 e-way modes | Done (`off`/`alert`/`require`) | alert mode tested; `require` mode not yet tested | Done |
| Receive, claim window, B7 tolerance, B6 provisional + auto dispute | Done | Done | Done |
| Quantity confirm → mutual_agreement | Done | Done | Done |
| Quality accept / dispute (claim window) | Done | Done | Done |
| Amendments (incl. price_adjustment in quantity_final) | Done | price amendment in quantity_final tested; quantity amendment before dispatch (reservation move) not yet tested | Done |
| Claim waiver and §9.7 completion | Done | Done | Done |
| Deal settlements (Category B), derived settlement_status | Done | Done | Done |
| Jobs: version expiry, P-03 non-response, P-09 alert, claim-window-close | Done (worker wired) | Done (called directly) | n/a |
| Staff queue entries (e-way missing, one-sided cancel) | As fraud flags in the existing Compliance flag queue | Done | existing flags page |
| P-03 reminders (days 2 and 5) | **Not done** (SPEC-49) | — | — |
| `statement.pdf` | Deferred to M7 (SPEC-36, AD-6) | — | — |
| Browser UAT | — | **Not run** | — |
| GitHub CI on Linux | — | **Not executed** | — |

## Not in this increment

M5 (invoices, payments, waivers, B8 restriction) and M6 (dispute review, resolution, appeals, returns, voids) are not started. No code decides, closes or withdraws a dispute; no deadline accrues commission; no reservation is released automatically.
