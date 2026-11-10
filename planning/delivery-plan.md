# UCOEX Delivery Plan: Release A and Release B

Source: `cosmy-master-plan-v3.2.md` §19. Day numbers count **working days after G0 is signed**. No day 1 exists until then (SPEC-05). Estimates are developer-days including tests (v3.2 author's estimates, not measured).

## 1. Team responsibility allocation (assumption until B16 is confirmed)

| Role | Owns | Shared-module rule |
|---|---|---|
| **Dev A: backend and domain** | identity, organizations, collections, inventory, marketplace, dealpass (lifecycle side), settlements, payments | Owns `packages/shared/lifecycles` and `platform/` |
| **Dev B: frontend and UX** | `apps/web`: participant UIs, agent mobile UI, admin console, three-badge rule, confirmation dialogs (§18) | Owns `packages/validation` consumers; no backend writes |
| **Dev C: controls, infra, supporting modules** | admin_actions/eligibility/conflicts/escalation, settings versioning, gate sign-offs, commission ledger and posting functions, `post_determination`, corrections and provenance, integrity job, IaC (after CORP-04) | Owns `database/migrations` SQL functions and triggers; Dev A reviews |
| **QA** | Test harness, lifecycle test generator, cross-tenant sweep, financial suites, concurrency tests, regression, UAT script | Owns `tests/` structure and canonical ID mapping |

Rules: one owner per shared module, and changes to another owner's module go through a PR they review. Schema migrations are serialised through Dev C.

If COSMY confirms a different team (B16), this table and the timeline are re-planned. **If I am the only implementer**, the same sequence runs one milestone at a time, so elapsed time is closer to the "1 developer" row in §19.2 (about 42–54 working days for Release A).

## 2. Release A roadmap (about 36 developer-days)

| Milestone | Scope | Owner(s) | Est. dd | Depends on | Exit criteria (tests) |
|---|---|---|---|---|---|
| **M0 Foundation** | Repo, CI, local env, lifecycle engine + generator, auth (sessions, refresh rotation, lockout, staff TOTP), policy guard, audit, idempotency, error format, files, rate limits, versioned settings + stamping helpers, admin_actions lifecycle + eligibility + conflicts + escalation/expiry job, Director role + IMPL-01 fields, release_gate_signoffs + go-live flag checks, env guard | A, C, B (shell + auth UI), QA (harness) | 8.0 | **G0 signed** | CI green; S-04, S-11, S-12, S-17, L-01/L-02 (for M0 lifecycles), MC-01–MC-07, ADM-01–ADM-03, SET-01, SET-02, GATE-01–GATE-03 (flag logic), IMPL-01 schema tests; cross-tenant sweep scaffold |
| **M1 Organizations** | Orgs, members/invites, sites, documents, checklists (counsel gate in prod config), verification decisions, PAN/GSTIN rules, duplicate-identity flags, org status, founding exception (B13), capability grants, COSMY Aggregation internal flag via maker-checker | A, B, C | 3.5 | M0 | F-01–F-03, G-01, ORG-01, ORG-02, F-10/F-11 (capability via grant), FND logic for exceptions |
| **M2 Collections → A-M1** | Requests, routing, accept/decline, schedule/reassign, start, no-show, idempotent records + evidence + hash flags, aggregator review, generator confirm/dispute, ordinary supersede, B25 window, voids, collection settlements, disposal CSV | A, B, C | 4.0 | M1 | **A-M1**: F-12, F-13, C-01, C-03, COL-01, COL-03, O-01 |
| **M3 Inventory + offers** | Storage, lots, `inv_apply_movement()`, receive (confirmed only, once per chain), reserve with ordered locks, adjustments ≤/> P-08, quarantine/release/close, offers | A, B, C | 3.0 | M2 | F-14, C-02, O-02 (parallel last-stock), LOT-01; no-negative-stock proof |
| **M4 DealPass → A-M2** | Propose/counter/accept (hash, atomic reserve, obligations `pending`, contact reveal endpoint), related-party block, dispatch (e-way `alert` mode, stamping), receive + tolerance, `post_determination` (D1–D4), provisional (B6), quantity confirm, quality, amendments incl. `quantity_final`, cancel with reason, claim window + waivers, completion check (B27 setting), settlements, three badges | A, B, C | 6.0 | M3 (+ M5 posting function stub) | **A-M2**: F-15–F-20, Q-04–Q-08, CON-01–CON-05, OUT-01–OUT-08, CLM-01–CLM-12, AMD-01/02, EWB-01/02, CTC-01, CAN-01, SEP-01–SEP-04, CMP-01–CMP-04 |
| **M5 Commission finance** | Rules (maker-checker), `calcCommission`, `commission_post_entry()`, accrual/reversal, invoices (draft/issue/supplementary/credit notes/cancel + SPEC-04 table), payments (record, verify ≠ recorder), allocations and reversals, reallocation, credit refunds, corrections, waivers with B9 cumulative check + IMPL-01, internal obligations, overdue marking, invoice-correction queue; write-off schema (endpoints P1, SPEC-06) | C, A, B | 6.0 | M4 | M-01, M-02, M-04–M-06, M-08, M-11, PAY-01–PAY-04, FIN-01, FIN-02, FIN-04–FIN-23, Q-14–Q-17, INT-01, MC-04, MC-08, IMPL-01-T1–T4 |
| **M6 Disputes → A-M3** | Dispute lifecycle, evidence, SLA and evidence-overdue jobs (flags only), aggregator notices, proposals with evidence refs, resolution execution in one transaction (determinations, corrections, cross-lot, losses), appeals + guard, non-response flow (S1) | A, C, B | 3.0 | M5 | **A-M3**: Q-01–Q-03, Q-09–Q-13, DSP-01, DSP-02, XLOT-01–XLOT-10, COL-02, COL-04, COL-05, O-06, O-07 |
| **M7 Freeze and hardening** | 6 essential reports + R1–R5 view, admin queues, settings UI, integrity job complete (R1–R5, D1–D3, mass balance), security pass (cross-tenant on every endpoint), restore drill (once a provider exists), write-off endpoints (P1: FIN-03, FIN-24–FIN-26) | all | 2.5 | M6 | Feature freeze; M-10, O-03–O-05, O-08, S-01–S-03, S-09, S-10, S-15, S-16; zero open P0; R1–R5 and D2 green |
| **Total** | | | **36.0** | | |

**After M7 (not development):** G1 → UAT with real participants on staging → G2 → production. Each needs COSMY, counsel or CA evidence (see `gate-register.md`).

## 3. Release B roadmap (about 13.5 developer-days; starts after the Release A feature freeze)

| Step | Scope | Est. dd | Exit criteria |
|---|---|---|---|
| B1 | Courses, modules, lessons, terms versions (counsel gate), progress rules, `first_accessed_at`, signed media | 2.5 | F-06; course playable on staging |
| B2 | Quiz engine (server scoring, snapshots, attempts, cooldown), certificate issue, PDF + hash + QR, public verification | 2.5 | F-07, F-08, S-13, S-14 |
| B3 | Checkout (server price), verify (signature + fetch), webhook (raw-body HMAC, dedupe, purpose tag), reconciliation jobs, duplicate capture, mismatch review | 3.0 | F-04, F-05, S-05–S-08, A-01, A-02, A-05, M-09 |
| B4 | Refunds (§8.5 model incl. deductions, cancellation, restoration), chargebacks, Academy admin | 2.5 | M-03, A-03, A-04, REF-01–REF-10, TXN-01, TXN-02, ACR-01, ACR-02 |
| B5 | Aggregator application with certificate prerequisite, review, capability grant, founding `certificate_due_by` on G3 + daily job | 1.5 | **B-M1**: F-09–F-11, A-06, APP-01, RAP-01, FND-01–FND-03 |
| B6 | Public policy pages, security and regression, test-mode end to end | 1.5 | Release B acceptance §19.6 items 1–6 (test mode) |
| **Total** | | **13.5** | Live keys and the live ₹1 test only after G3 |

## 4. Timeline and assumptions

| Team | Release A (target → +20%) | Release B |
|---|---|---|
| 3 dev + QA (B16) | 16–17 → about 20 working days after G0 | ends about day 18–22 (Dev C starts B1 after the freeze) |
| 2 dev + QA | 19–20 → about 24 | +7–8 |
| 1 developer | 42–45 → about 54 | +15–18 |

Assumptions: developers know the stack; G0 decisions arrive together; no scope change; CORP-04 is verified at G0 so staging and the restore drill aren't blocked; counsel and CA items arrive by the §19.5 dates. **None of these dates is a commitment. If a gate fails, the date moves, and no P0 control is cut.**

## 5. First milestone (M0) acceptance criteria

M0 is complete only when **all** of these are true, with evidence in `docs/testing/`:
1. G0 is signed and recorded before the first commit (gate register reference in the first PR).
2. `pnpm install && pnpm test` runs from a clean clone with Docker Compose (Postgres 16, MinIO, MailHog). README setup steps are verified on a second machine or a clean container.
3. CI runs typecheck, lint (boundary rules active, with a deliberately failing fixture proving the gateway-SDK ban), unit, integration on real Postgres, `npm audit` (high gate), gitleaks and build, and is green on `main`.
4. `APP_ENV=production` refuses to start.
5. Foundation tables are migrated with CHECKs, and every 🔒 table rejects UPDATE/DELETE under the app role (S-17 pattern applied to `audit_logs`, `admin_actions` write-once fields, `system_settings_versions`, `release_gate_signoffs`, `org_capability_grants`).
6. Auth: register, verify email, login, refresh rotation with family revocation (S-11), lockout and rate limits (S-12), staff TOTP and re-auth, logout, password reset. Staff without 2FA get 403 on `/admin/*` (S-04).
7. Policy guard enforces the §5.1 order; the cross-tenant sweep harness runs against every registered route (initially the M0 routes) and fails the build on any leak.
8. Lifecycle engine loads §11 definitions from `packages/shared`; the generator produces transition tests; L-01 and L-02 pass for users and admin actions.
9. Maker-checker: MC-01 to MC-07 and ADM-01 to ADM-03 pass; eligibility snapshot stored; conflict exclusions (membership in the last 12 months, active `staff_conflicts`, prior involvement) tested; Director role exists; IMPL-01 columns, CHECKs and write-once trigger exist and are tested.
10. Settings: SET-01 and SET-02 pass; sensitive keys can only change through an admin action; all §3.3 keys are seeded as CONFIGURABLE with their RECOMMENDED values marked as not yet approved.
11. Gate sign-offs: GATE-01 to GATE-03 flag logic passes on synthetic sign-off rows.
12. Seeds contain only synthetic data (PAN/GSTIN in an invalid range); gitleaks is clean.
13. `docs/requirements/traceability-matrix.md` lists every M0 requirement → file → test ID → status, and `docs/project-status.md` reports results by test ID, open blockers and pending deviations.
