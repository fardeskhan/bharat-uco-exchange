# UCOEX Implementation Task Board (Release A)

Order follows the owner's six-day sequence, mapped onto the v3.2 milestones in `delivery-plan.md`. Status values: `todo` · `in progress` · `done (verified by tests)` · `blocked`. Nothing is marked done without passing tests.

**Honest capacity note.** v3.2 estimates Release A at about 36 developer-days (§19.2). Six calendar days is the owner's target. Each day's report states what is verified and what carries over. No P0 control is skipped to hit a date.

| Day | Milestone | Tasks | Canonical exit tests | Status |
|---|---|---|---|---|
| 1 | M0 Foundation | git repo; pnpm monorepo; Docker Postgres 16; Prisma schema + raw-SQL constraints, triggers and app-role grants for foundation tables; NestJS API (config + env guard, errors, request id, audit writer, idempotency); auth (register, verify email, login, refresh rotation with family revocation, logout, lockout, password reset, staff TOTP); roles and permissions seed (§5.8); organizations (create, view, edit, members, sites) with org-scoped policy guard (404 cross-org); Next.js shell with login/register; CI workflow | F-01, S-03, S-04, S-11, S-12, S-17, cross-tenant sweep (M0 routes), IMPL-01 schema | **done (verified by tests)**, except the automatic all-route cross-tenant sweep and ESLint boundaries (moved to the next row). See `reports/day-01.md` |
| 1→2 | M0 controls | admin_actions lifecycle, eligibility, staff_conflicts, escalation job (pg-boss), versioned settings, gate sign-offs, lifecycle engine + generated tests, files (S3), all-route cross-tenant sweep | MC-01–MC-07, ADM-01–ADM-03, SET-01, SET-02, GATE-01–GATE-03, L-01, L-02 | **done (verified by tests)** — see `reports/m0.md`. ESLint boundaries moved to M1 |
| 2 | M1 + M2 | Verification and checklists, PAN/GSTIN rules, founding exception, capability grants; collections (request → route → accept → schedule → start → record → aggregator review → confirm/dispute), evidence and files, ordinary supersede, B25 | F-02, F-03, G-01, ORG-01, ORG-02, F-12, F-13, C-01, C-03, COL-01, COL-03, O-01 | todo |
| 3 | M3 | Storage, lots, `inv_apply_movement()`, receive confirmed only, reserve with ordered locks, adjustments ≤/> P-08, quarantine, offers | F-14, C-02, O-02, LOT-01 | todo |
| 4 | M4 | DealPass propose/counter/accept (hash, atomic reserve, obligations), counterparty-contact endpoint, dispatch (`alert` e-way), receive + tolerance, `post_determination`, amendments, claim window, completion, settlements | F-15–F-20, CON-*, OUT-*, CLM-*, EWB-*, CTC-01, CAN-01, SEP-*, CMP-* | todo |
| 5 | M5 + M6 | Commission ledger, invoices, payments, allocations, credit refunds, waivers with B9 + IMPL-01; disputes, notices, resolutions, appeals | FIN-*, PAY-*, M-*, Q-*, MC-08, INT-01, DSP-*, XLOT-* | todo |
| 6 | M7 | Reports, integrity job, full security sweep, E2E, restore drill (local), deployment readiness review | M-10, O-03–O-08, S-01–S-16 | todo |
| — | Cloud staging/production | **blocked** until CORP-04 provider verification | — | blocked |
| — | Real participant data / UAT / go-live | **blocked** until G1 / G2 evidence | — | blocked |
