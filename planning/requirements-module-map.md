# UCOEX Requirements and Module Map

Source: `cosmy-master-plan-v3.2.md`. One row per module from §16.3. Table names (§12), endpoints (§13), permissions (§5.8), lifecycles (§11) and test IDs (§20) are copied exactly. Nothing is renamed.

Priority: P0 unless marked. Release A = Operational Pilot, Release B = Academy Pilot.

---

## 1. Platform foundation (cross-cutting, Release A, M0)

| Concern | v3.2 source | What it must do | Tables | Tests |
|---|---|---|---|---|
| Authorization order | §5.1, §16.6, §13.1 | Authenticated + `active` → permission → org scope via `X-Org-Id` membership (or platform role) → state allows it, no hold flag | roles, permissions, role_permissions, organization_members, platform_staff_roles | S-01–S-04, S-16 |
| Lifecycle engine | §11 intro | Lifecycles as data in `packages/shared/lifecycles/*.ts`; `lifecycle.transition(entity, event, actor, payload)`; `409 INVALID_STATE_TRANSITION` + `*.transition_rejected` | every `status` CHECK | L-01, L-02, generated transition tests |
| Audit | §16.7 | INSERT-only `audit_logs`, the field list in §16.7, redaction | audit_logs 🔒 | S-17 |
| Append-only enforcement | §0.2, §9.12 | No UPDATE/DELETE grant + trigger on every 🔒 table | all 🔒 tables | S-17, acceptance A2 |
| Idempotency | §12 conventions, §13.1 | `Idempotency-Key`, 24h, same key + different body → `409 IDEMPOTENCY_CONFLICT` | idempotency_keys | F-12, O-01 |
| Errors | §13.1, §16.7 | `{error:{code,message,request_id,details}}`; whitelisted DTOs; `400 UNKNOWN_FIELD` | — | S-03 |
| Versioned settings | §3.3, §12 | Reads take the version in force at the event time; binding values stamped on objects; sensitive keys through admin_actions | system_settings, system_settings_versions 🔒 | SET-01, SET-02, CMP-04 |
| Maker-checker | §5.4–§5.7, §11.19 | admin_actions lifecycle, eligibility snapshot, conflicts, 2FA re-auth, execute-in-same-transaction, escalation/expiry/stale | admin_actions, staff_conflicts, platform_staff_roles | MC-01–MC-08, ADM-01–ADM-03, F-10, Q-10, Q-11, Q-13, IMPL-01-T1–T4 |
| Gate sign-offs | §3.5, §12 | Go-live flags check signatures | release_gate_signoffs 🔒 | GATE-01–GATE-03 |
| Files | §16.10, TM-T8 | Presigned PUT/GET, magic bytes, allowlist, size limits, SHA-256 | files, document_access_log | S-09, S-10 |
| Rate limits | §16.7 | 300/min/user; auth 10/min/IP; cert verify 30/min/IP | — | S-12, S-14 |
| Jobs | §16.9 | pg-boss worker entry; all jobs listed in §16.9 (minus the SPEC-02 duplicate) | pg-boss schema | O-03, O-04 |

## 2. Modules

| Module (§16.3) | Rel. | v3.2 sections | Tables (§12) | Endpoints (§13) | Permissions (§5.8) | Lifecycles (§11) | Tests (§20) | Depends on |
|---|---|---|---|---|---|---|---|---|
| **identity** | A | §5.1, §16.5, TM-I4, TM-T10, TM-T12 | users, user_sessions, consents, roles, permissions, role_permissions, platform_staff_roles | §13.2 (`/auth/*`, `/me*`) | — (session); staff TOTP | §11.1 | F-01, S-11, S-12 | audit |
| **organizations** | A | §4.1, §5.2, §6 eligibility, §11.2, TM-I1–I10 | organizations, organization_members, sites, generators, aggregators, buyers, organization_verifications 🔒, verification_checklists, documents, files, fraud_flags (duplicate identity) | §13.3; admin `/admin/orgs/*`, `/admin/settings/verification-checklists` | `org:manage`, `verify:org`, `org:suspend`, `compliance:manage` | §11.2 (verification + operating status) | F-02, F-03, G-01, ORG-01, ORG-02 | identity, admin, files |
| **aggregator-onboarding** | A (founding exception, capability) / B (application with certificate) | §8.3, §11.3, B13, P-16 | aggregator_applications, org_capability_grants 🔒 | §13.5; `/admin/aggregator-applications/*` incl. `clear-reapply-block`, `/admin/aggregators/{org}/*` | `aggregator:review` | §11.3 + capability states | F-09–F-11, A-06, APP-01, RAP-01, FND-01–FND-03 | organizations, academy (read cert, B), admin |
| **collections** | A | §4.1, §10.1–§10.5, §11.10, B25, P-02, P-11, P-12 | collection_requests, collection_request_routes 🔒, collection_assignments, collection_records 🔒, collection_confirmations 🔒, collection_record_voids 🔒, collection_evidence, collection_losses 🔒 | §13.6 | `collection:request`, `collection:confirm`, `collection:manage`, `collection:execute`, `collection:route` | §11.10 (+ derived record status) | F-12–F-14, C-01–C-03, COL-01–COL-05, O-01 | organizations, inventory (interface), files |
| **inventory** | A | §4.2, §10.3, §10.5, §11.11, P-08, P-09 | storage_locations, inventory_lots, inventory_movements 🔒 (+ `inv_apply_movement()`) | §13.7 (lots, receive, adjustments, quarantine/release/close) | `inventory:manage`, `inventory:quarantine` | §11.11 | F-14, C-02, O-02, XLOT-01–XLOT-10, LOT-01 | audit |
| **marketplace** | A | §6, §11.12 | marketplace_offers, buyer_requirements (P1) | §13.7 (`/offers`, `/marketplace/offers`) | `offer:manage` | §11.12 | (covered by F-15/F-16 setups) | inventory (read), organizations |
| **dealpass** | A | §4.3, §6, §9.1–§9.7, §11.13, B6, B7, B19, B20, B24, B27, P-01, P-03, P-10 | deal_passes, deal_versions 🔒, deal_confirmations 🔒, deal_items, deal_quantity_determinations 🔒 | §13.8 incl. `/counterparty-contact`, `/claim-waiver`, amendments | `deal:propose`, `deal:accept` | §11.13 | F-15–F-18, F-20, Q-01–Q-09, CON-01–CON-05, OUT-01–OUT-08, CLM-01–CLM-12, AMD-01, AMD-02, O-06, EWB-01, EWB-02, CTC-01, CAN-01 | inventory, commission (`commission_post_entry()` inside `post_determination`) |
| **settlements** | A | §7.1, §9.2, §11.14, P-15 | offline_settlement_records (no gateway FK) | §13.9 | `settlement:report` | §11.14 | F-19, M-07, SEP-01–SEP-04, CMP-01–CMP-04 | dealpass, collections; **lint ban on gateway SDK** |
| **commission** | A | §4.4, §7.1, §9.3, §9.8–§9.12, §11.15, §11.16, §11.20, B2, B3, B8, B9, B26 | commission_rules, commission_obligations, commission_ledger 🔒, commission_invoices, commission_invoice_lines, commission_credit_notes 🔒, commission_line_writeoffs 🔒, commission_entry_coverage 🔒, commission_coverage_releases 🔒, commission_payments, commission_payment_allocations 🔒, commission_credit_refunds (+ SPEC-04 cancellations) | §13.11; `/admin/commission/*` | `commission:read`, `finance:commission`, `finance:payment:verify` | §11.15, §11.16, §11.20 | M-01, M-02, M-04–M-06, M-08, M-10, M-11, PAY-01–PAY-04, Q-14–Q-17, FIN-01–FIN-26, INT-01, MC-04, MC-08 | audit; **lint ban on gateway SDK** |
| **disputes** | A | §9.5, §9.7, §10.4, §10.5, §11.18, B10, P-04, P-05, P-06 | disputes, dispute_evidence 🔒, dispute_appeals 🔒, dispute_notices 🔒 | §13.10; `/admin/disputes/*` | `dispute:resolve`, `dispute:resolve:approve`, `dispute:appeal:decide` | §11.18 | Q-01–Q-03, Q-12, DSP-01, DSP-02, XLOT-03, XLOT-09, O-07 | dealpass (`post_determination`), collections, inventory, commission (hold flags), admin |
| **compliance** | A | §10.2, §14, §17 | fraud_flags | `/admin/fraud-flags*` | `compliance:fraud` | — | (flag cases inside C/XLOT/ORG tests) | read-only on all |
| **notifications** | A | §16.9 | notifications | — | — | — | O-03 | email provider (CORP-04) |
| **admin** | A | §5.4–§5.7, §11.19, §17 | admin_actions, staff_conflicts, release_gate_signoffs | `/admin/actions*`, `/admin/staff/*`, `/admin/release-gates/*`, `/admin/settings` | `staff:manage`, `settings:manage`, `ops:read` | §11.19 | MC-*, ADM-*, GATE-* | service interfaces of every module |
| **audit** | A | §16.7 | audit_logs 🔒 | `/admin/audit-logs` | `audit:read` | — | S-17 | — |
| **reporting** | A (6 reports + R1–R5 view) | §17, §9.8 (d) | read-only views | `/admin/reports/{name}.csv`, `/admin/commission/reconciliation` | `reports:read`, `finance:*` | — | M-10, O-08 | read-only |
| **academy** | B | §4.5, §8.1, §8.2, §8.4, §11.6–§11.9, P-13 | academy_* tables | §13.4 | `academy:manage`, `academy:enrollment`, `academy:certificate` | §11.6–§11.9 | F-04–F-08, S-13–S-15, A-04, A-05 | academy-payments (read) |
| **academy-payments** | B | §7.2, §8.4, §8.5, §11.4, §11.5, §11.17, B11, B12, B21 | course_payment_orders, course_payment_transactions, course_payment_status_events 🔒, course_payment_refunds, gateway_webhook_events | §13.4 checkout/verify/webhook; `/admin/academy/*` | `finance:payments`, `finance:refund` | §11.4, §11.5, §11.17 | S-05–S-08, A-01–A-03, M-03, M-09, REF-01–REF-10, TXN-01, TXN-02, ACR-01, ACR-02 | **only module allowed to import the gateway SDK** |

## 2a. Implementation status (updated end of M3, 12 Nov 2026)

| Module / concern | Status | Evidence |
|---|---|---|
| identity (auth, sessions, TOTP, re-auth) | Done for M0 scope | `test/auth.test.ts`, `test/security.test.ts` |
| organizations (orgs, members, sites) | Done for M0 scope; verification decisions, checklists and documents are M1 | `test/orgs.test.ts` |
| platform: lifecycle engine | Done (user, org verification, org status, admin action, capability) | `packages/shared/src/lifecycles/*`, 175 generated tests, DB CHECK alignment test |
| platform: versioned settings | Done | `test/settings-gates-jobs.test.ts` |
| admin: maker-checker engine | Done (eligibility, conflicts, re-auth, execution, Director phase, stale, escalation, expiry, external review) | `test/maker-checker.test.ts` |
| admin: actions registered | `staff.grant_role`, `setting.change`, `org.suspend` (+ single-step restrict/reinstate) | same |
| gates: sign-offs and go-live flags | Done (IMPL-09 additions pending M1 / Release B) | `test/settings-gates-jobs.test.ts` |
| platform: jobs (pg-boss) and worker | Done; one job (`admin-action-escalation`) | `test/settings-gates-jobs.test.ts`, worker boot check |
| platform: files | Done (upload, verify, download) | `test/files.test.ts` |
| security: route sweep | Done (every route: auth required, org-scoped 404, admin 403) | `test/sweep.test.ts` |
| ESLint module-boundary rules | Done (M1): §16.3 matrix + gateway-SDK ban, with failing fixtures | `test/lint-boundaries.test.ts` |
| organizations: documents, agreement, submission, verification decisions, revocation, expiry job, checklists, internal-unit flag | Done (M1) | `test/verification.test.ts` |
| compliance: fraud flags (duplicate identity, duplicate file hash) | Done (M1) | `test/verification.test.ts`, `test/files.test.ts` |
| aggregator-onboarding: founding exception (B13), applications (§11.3), capability grants, B13 job | Done for Release A (certificate basis in Release B) | `test/onboarding.test.ts` |
| collections: request, routing/decline/dispatch, accept, schedule/reassign, start, no-show, cancel, records + evidence, anomaly flags, aggregator review, generator confirmation, B25, ordinary supersede, dispute opening, disposal CSV, P-02 reminder job | Done (M2). Lot receipt (C-02, COL-04/05) is M3; dispute resolution, voids and dispute-resolution corrections are M6 | `test/collections.test.ts`, `test/sweep.test.ts` |
| settlements: collection-context report / confirm / contest / withdraw, duplicate-reference flag, TM-D7 stale flag | Done (M2) for the collection context; deal context arrives with DealPass (M4) | `test/collections.test.ts` |
| platform: jobs | 7 queues (M2 added `collection-confirmation-reminder`, `settlement-one-sided-flag`; M3 added `offer-expiry`, `inventory-mass-balance`) | worker boot check, `test/collections.test.ts`, `test/inventory.test.ts` |
| inventory: storage, lots, `inv_apply_movement()`, receipts (confirmed only, once per supersede chain), adjustments ≤/> P-08 (maker-checker), quarantine/release/close, depletion, provenance, reservation primitive with ordered locks, mass-balance check | Done (M3). Reservation path, dispatch, returns and the P-09 alert arrive with DealPass (M4); correction movements and collection losses with disputes (M6); split/merge/transfer are P1 | `test/inventory.test.ts` |
| marketplace: offers (draft/publish/pause/close, expiry, auto-close on depletion), masked browse | Done (M3). Proposing a deal from an offer is M4 | `test/inventory.test.ts` |

## 3. Cross-module invariants (owner → checked by)

| Invariant | Owner | Enforced by | Nightly check |
|---|---|---|---|
| R1–R5 ledger/invoice reconciliation (§9.8) | commission | `commission_post_entry()`, coverage rule, CHECKs | `integrity-R1-R5-D1-D3-mass-balance` |
| D1–D4 determination chain (§9.4) | dealpass | partial uniques, `post_determination` lock protocol, `UNIQUE(admin_action_id)` | same |
| Lot mass balance, no negative stock (§10.3) | inventory | CHECKs, `inv_apply_movement()`, ordered row locks | same |
| Three money categories never mix (§7.1, CR4) | settlements, commission, academy-payments | schema (no FKs), lint boundaries, separate report buckets | M-10 |
| Contact reveal only after both accept (B20) | dealpass | dedicated endpoint + audit per view | CTC-01 |
| No auto-decision by deadline (guardrail 9) | dealpass, collections, disputes, inventory | jobs only set flags and open cases | O-06, C-01, DSP-01 |

## 4. Release A P0 coverage check

Every Release A P0 item in §14.9 maps to a module above. The deferred P1 items within Release A are lot merge/split/transfer, write-off endpoints (SPEC-06), charts, most fraud analytics, extra exports, the `allowed_transitions` trigger, RLS and pgaudit.
