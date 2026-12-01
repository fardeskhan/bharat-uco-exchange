# Bharat UCO Exchange: master implementation register

Started 1 December 2026 under the master implementation authorisation for M5, M6, M7 and Release B. This file is updated at every milestone commit.

Canonical source: `docs/spec/cosmy-master-plan-v3.2.md` and the decision registers. Statuses are kept separate on purpose:

| Status | Meaning |
|---|---|
| **Code** | Implemented |
| **Tested** | Automated tests ran and passed |
| **Integrated** | Works end to end with the rest of the platform |
| **Ops-verified** | Checked against real external services |
| **Gov** | Governance approval |
| **Deployable** | Can be deployed |
| **Deployed** | Is deployed |

Nothing is deployed. G0 to G3 are unsigned (`planning/gate-register.md`).

## 1. Baseline at the start (commit `3874e98`)

| Area | Spec | State |
|---|---|---|
| M0 foundation: auth, sessions, staff TOTP, policy guard, audit, idempotency, files, rate limits, maker-checker, lifecycles, jobs | §16, §5 | Code, Tested |
| M1 organizations and verification, aggregator onboarding, founding exceptions | §4, §11.2–11.3 | Code, Tested |
| M2 collections, evidence, confirmations, offline settlements, collection disputes (opened only) | §4.1, §10 | Code, Tested |
| M3 inventory and offers | §4.2, §10.3 | Code, Tested |
| M4 DealPass, determinations, commission rules, obligations, accrual ledger | §4.3, §9.1–9.7 | Code, Tested. Increment 1 not accepted; Increment 2 under acceptance review |
| E-mail delivery (Resend), password recovery, health, rebrand | — | Code, Tested. Real Resend delivery not Ops-verified |
| Mobile OTP (P1 brought forward, DEC-OTP-1) | TM-I4, TM-T11 | Code, Tested. SMS not Ops-verified; Gov pending |
| COSMY UI and responsive layouts | §18 | Code, browser-verified |

## 2. Outstanding scope and plan

| Milestone | Spec | Scope | Plan |
|---|---|---|---|
| **M5** commission finance — **Code, Tested, Integrated, browser-checked (1 Dec 2026); report `planning/reports/m5-commission-finance.md`**. Open: B8 overdue report and manual restriction (→ M7), payment evidence upload in the UI | §9.8–9.12, §11.15, §11.16, §11.20, §12, §13.11–13.12, FIN tests §20.4 and §20.7 | Full posting function (all entry types); obligation transitions; invoices (draft, add and remove lines, issue with a gapless number per financial year, cancel and reissue); supplementary lines; credit notes; coverage and releases; payments (record, verify by a different user, reject); allocations (apply, reverse); payment reversal; waivers, corrections and write-offs with the B9 Director rule; write-off reversal; credit refunds; R1–R5 reconciliation job; statements; receipt and invoice PDFs; overdue (B8) report with manual restriction | Phase 1 |
| **M6** disputes and appeals — **Code, Tested, Integrated, browser-checked (1 Dec 2026); report `planning/reports/m6-disputes.md`**. Open: cross-lot corrections, appeal withdrawal by agreement, dispute e-mails; DEC-M6-1..4 pending | §11.18, §10.4–10.5, §13.10, §13.12, P-04, P-05, B10 | Participant disputes on deals, collections and settlements; evidence; claim; request info; aggregator notice; proposal (maker) with evidence references; checker approval executing the outcome in one transaction (determination, ledger, inventory); appeal within the B10 window, decided by an uninvolved Super Admin or Independent Reviewer; SLA and evidence-overdue jobs (flags only); staff console with internal notes | Phase 2 |
| **M7** reports, audit, integrity — **Code, Tested, browser-checked (1 Dec 2026); report `planning/reports/m7-reports-integrity-security.md`** | §17, §9.12, §20.5 | Six essential reports plus CSV; audit-log viewer (access logged); R1–R5, D1–D3 and mass-balance integrity job; admin queues | Phase 3 |
| **M7** recovery and security — **local restore drill PASSED; security self-assessment done (SEC-01..05 open); `planning/reports/restore-drill-2026-12-01.md`, `planning/reports/security-assessment-2026-12-01.md`** | §19.5, §21 | Backup and restore runbook plus a local restore drill; security pass (cross-tenant sweep, headers, dependency audit); readiness report | Phase 4 |
| **Release B** Bharat UCO Academy — **Code, Tested, browser-checked with a capture gateway (1 Dec 2026); report `planning/reports/release-b-academy.md`. Paid enrolment NOT live (B21, G3-L1)** | §8, §11.4–11.9, §11.17, §12 Academy, §13.4, §19.4 | Courses, modules, lessons, terms versions (counsel gate), progress, quizzes (server scoring), certificates and the public verification page; payments through the B21 gateway (Razorpay) behind a provider abstraction with capture mode; refunds; Academy admin; aggregator application certificate prerequisite | Phase 5 |
| Integration and deployment readiness — **assessed: `planning/reports/final-readiness-2026-12-01.md`; docs `docs/architecture/as-built.md`, `docs/database/tables.md`, `docs/api/endpoints.md`, `docs/operations/runbooks.md`. Not deployable to production (gates, B23, external services)** | §19.6, §21 | Cross-module flows, runbooks, deployment plan | Phases 6 and 7 |

## 3. Decisions and blockers known at the start

| Item | Effect on implementation |
|---|---|
| B26 invoicing entity (BLOCKED: COSMY input, CORP-01, CA) | Invoices can be drafted; **issue is refused until the entity is configured** (setting `commission_invoicing_entity`, Super Admin maker-checker). Tests use a synthetic entity |
| GST rate, SAC and place of supply (CA, G2-L2) | Taken from the rule snapshot and the entity's state; a rule without a GST rate cannot even be drafted onto an invoice (`TAX_RATE_MISSING`). Tests use test-only rules |
| B8 due 15 days and restriction at 30 days (G2, CA) | Settings with these RECOMMENDED values, pending approval. Restriction stays manual (P0); automatic is P1 |
| B9 Director threshold ₹25,000 cumulative (G0 pending) | Implemented per §5.4 |
| B21 Razorpay (gateway) | Academy payments behind a provider abstraction; **live use blocked** on merchant activation, keys and terms |
| Academy offline enrolment (spec CR3 requires a gateway) | Not built; it would need a COSMY Group decision |
| P-04 and P-05 (G2), B10 appeal window 10 days (G0 pending) | Settings with RECOMMENDED values |
