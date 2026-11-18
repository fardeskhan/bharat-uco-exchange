# UCOEX Testing and Quality Strategy

Source: `cosmy-master-plan-v3.2.md` §20 (214 canonical test IDs) and §19.6. Canonical IDs are used unchanged; implementation-level tests use `IMPL-nn-Tn`.

## 1. Layers

| Layer | Tooling | Scope | Gate |
|---|---|---|---|
| Unit | Vitest | Lifecycles, `calcCommission` (golden M-01, M-11; property M-02), money/kg utilities, eligibility rules, settings resolution, quiz scoring | Every PR |
| Integration | Vitest + Supertest + real Postgres 16 (CI service container) | API + DB constraints, triggers, CHECKs, posting functions, transactions, jobs (pg-boss in-process), webhooks (Release B, recorded fixtures) | Every PR |
| Generated lifecycle | Generator over `packages/shared/lifecycles` | Every allowed transition with the right actor succeeds; every other (state, event, actor) gets 409/403 (L-01), raw invalid status rejected (L-02) | Every PR |
| Concurrency | Parallel-connection harness | O-02, CON-01–CON-03, MC-08, M-04, deal accept races | Every PR (tagged), nightly repeat ×20 |
| Security | Cross-tenant sweep over the route registry; S-01–S-17 | Every endpoint as a user of another org; body-field injection; admin without 2FA; append-only grants | Every PR |
| Financial | FIN-01–FIN-26, PAY-*, Q-14–Q-17, INT-01 with R1–R5 asserted after every step | Ledger correctness | Every PR |
| E2E | Playwright, mobile viewport | 3 core journeys: collection end to end, deal to `quantity_final` with accrual, dispute → determination → ledger (Release B adds pay → certificate → apply → approve) | Pre-merge to main + nightly |
| Regression | Every fixed defect gets a test in `tests/regression/` named after the defect | — | Every PR |
| Operational | O-03–O-08, restore drill (O-05) | Job retries, crash recovery, backup restore, integrity report | Nightly / pre-release |
| Manual | Exploratory, device (low-end Android), accessibility pass | — | Per milestone |

## 2. Rules
- A feature is done only when its canonical test IDs pass, its authorization is in the cross-tenant sweep, and traceability is updated.
- Every P0 test must pass before go-live (§20.1). Zero open P0 defects is a G2 condition.
- Tests use synthetic data only.
- Each milestone report lists results **by test ID** (pass, fail, not yet implemented), never as "all good".
- Defects: P0 = control, data integrity, security or money; P1 = workflow broken with workaround; P2 = cosmetic.

## 3. Coverage map
See the module table in `requirements-module-map.md`, which assigns every canonical ID from the §20.9 index to a module and milestone in `delivery-plan.md`. Write-off tests (FIN-03, FIN-24–FIN-26) ship with the P1 write-off endpoints inside Release A (SPEC-06).
