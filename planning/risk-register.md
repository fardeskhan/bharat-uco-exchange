# UCOEX Delivery Risk Register

Covers delivery, dependency and technical-execution risks. The product threat model stays in v3.2 §14 (TM-*), and isn't duplicated here. L/I = likelihood / impact (H, M, L).

| ID | Risk | L/I | Mitigation | Owner | Trigger to act |
|---|---|---|---|---|---|
| R-01 | G0 sign-off is delayed; nothing can start | H/H | Gate register with per-item owners; G0 items are mostly yes/no on RECOMMENDED values, so one review meeting could clear most of them | COSMY decision owner | No G0 date set by 17 Nov |
| R-02 | CORP-04 provider verification takes weeks (backup, support-access and sub-processor answers come from providers) | H/H | Shortlist 2 providers now; send one written questionnaire per §16.1 list; code stays provider-neutral | Technical owner | No shortlist by G0 meeting |
| R-03 | Counsel and CA items (G2-L1/L2/L3, B14/B15, G1-L) arrive late | H/H | Send the §15.3 question list immediately; everything they decide is a setting, so code isn't blocked, but go-live is | COSMY | Not engaged by build day 3 |
| R-04 | Razorpay merchant activation lead time | M/H (Release B) | Start activation now (B21); needs live policy pages | COSMY | Not started at G0 |
| R-05 | Actual team smaller than 3 dev + QA (or only an AI implementer) | M/H | Re-plan per §19.2; sequence unchanged; no P0 cut | COSMY (B16) | B16 answer |
| R-06 | Ledger/coverage logic (R1–R5) has subtle bugs | M/H | Single posting function; FIN golden tests; nightly R1–R5 + R5 recompute; property tests | Dev C + QA | Any non-zero integrity diff |
| R-07 | Concurrency defects (double reservation, forked determinations, double B9 approvals) | M/H | Ordered `FOR UPDATE` locks, partial uniques, stale checks; O-02, CON-*, MC-08 run in parallel harness | Dev C + QA | Flaky concurrency test |
| R-08 | Not enough staff for maker-checker in UAT (Independent Reviewer, Director) | M/M | Named staff by build day 10 (§19.5); escalation path tested; temporary reviewer grant | COSMY (CORP-03) | No names by day 10 |
| R-09 | Scope creep from new business ideas during build | M/M | Change only through `docs/decisions/` deviation with approval; P1 parking list | Delivery lead | Any unapproved change request |
| R-10 | Spec ambiguities discovered mid-build (beyond SPEC-01–11) | M/M | Record in deviations as *proposed*; safest reading; don't block unrelated modules | Delivery lead | — |
| R-11 | Real participant data enters dev or CI | L/H | Synthetic seeds with invalid PAN/GSTIN ranges; env guard; gitleaks; no prod→staging copy | All | Any real identifier in a fixture |
| R-12 | Regulatory facts in §15 turn out different (e-way bill, aggregator licences, TCS/TDS) | M/M | All are settings or checklist items; `alert` default for e-way bills | Counsel/CA | CA answers |
| R-13 | Hosting cost higher than expected (LB, WAF, PITR) | M/L | Re-price after CORP-04 (§16.12) | Technical owner | Provider choice |
| R-14 | Estimate overrun (36 dd is an estimate, not measured) | M/M | Track estimated vs actual per milestone; 20% contingency; dates move, controls don't | Delivery lead | Any milestone > 20% over |
| R-15 | Agent mobile UI unusable on low-end Android or poor network | M/M | Offline draft + idempotent retry; device testing in M2 | Dev B + QA | Field test failures |
| R-16 | Single-point knowledge in Dev C for financial core | M/M | Pair reviews by Dev A; ledger design doc in `docs/database/` | Delivery lead | — |
