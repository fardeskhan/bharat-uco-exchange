# v3.2 Specification Issue Register and Implementation-Level Requirements

Prepared 10 Nov 2026 after a full read of `cosmy-master-plan-v3.2.md` (§0–§22.7). Updated the same day with the project lead's recommended resolutions.

**The canonical v3.2 file is not edited.** Every resolution here is an implementation reading or a proposed wording fix for the next baseline revision. Where a resolution would change a business rule, a financial treatment or a legal obligation, it is marked **Explicit COSMY review required** and isn't built until approved.

**Status vocabulary:** *Recommended — pending formal COSMY approval* (selected, prefilled in the G0 pack Part D, not approved) · *Proposed — awaiting review* (my proposal; not yet selected) · *Approved* (signed; none today).

---

## Part 1. Specification issue register (SPEC-01 to SPEC-11)

| ID | Where in v3.2 | Issue | Resolution | Impact | Changes a business, financial or legal rule? | Owner | Needed by | Status |
|---|---|---|---|---|---|---|---|---|
| SPEC-01 | §15.1 e-way bill row; §4.3 step 4 | Text says dispatch "requires" an e-way bill number, contradicting P-10 / §11.13 / §13.8 / EWB-01 (`alert` default) | `eway_bill_mode = alert`: dispatch is never blocked; missing number above the threshold sets `eway_bill_missing_at`, stamps the mode, queues Compliance. `require` only after the CA confirms (G2-L3). §15.1 and §4.3 wording to be fixed in the next baseline revision | dealpass (dispatch), worker queue | No. Follows P-10 as already written | COSMY decision owner (approval); CA (G2-L3 for `require`) | G0 | Recommended — pending formal COSMY approval |
| SPEC-02 | §16.9 jobs | `founding-exception-deadline` and `founding-certificate-due` duplicate each other | Implement only `founding-certificate-due` (the name used in §11.3 and §12) | worker, aggregator-onboarding | No (editorial) | Delivery lead | Before M1 | Proposed — awaiting review (consistent with v3.2) |
| SPEC-03 | §13.1 common errors; S-01 | Unclear whether another org's resource returns 403 or 404 | Return **404 NOT_FOUND** for any org-owned resource outside the caller's scope, whether or not it exists; 403 only when the caller can see the resource but lacks the permission | platform policy guard, all modules, cross-tenant sweep | No | COSMY decision owner (approval) | G0 | Recommended — pending formal COSMY approval |
| SPEC-04 | §12 `commission_entry_coverage`; §9.8 | Coverage may point at an "invoice cancellation" that has no table | Add append-only `commission_invoice_cancellations` (invoice_id UNIQUE, admin_action_id, cancellation_ref, reason, at) with an audit event; it is the coverage target for `invoice_gst_reversal`. The original invoice and its lines are never deleted or edited; the invoice only moves to `cancelled` | commission schema, FIN-13–FIN-15 | No (schema addition; the CA still confirms cancellation vs credit note under G2-L2) | COSMY decision owner (approval); CA (treatment, G2) | Before M5 | Recommended — pending formal COSMY approval |
| SPEC-05 | §19.3 days 1–3; §19.5 | Schedule puts repository work and "staging live" before G0 on day 3; says "v3" | Day 1 begins only after G0 is signed. No repository, scaffolding or code before then. Staging exists only after CORP-04 verification, with synthetic data until G1. "v3" reads as v3.2 | delivery plan, schedule | No | COSMY decision owner | G0 | Recommended — pending formal COSMY approval |
| SPEC-06 | §19.1, §14.9 vs §9.10, §11.15, FIN-03/24/25/26, MC-08 | Write-offs are P1, but their schema and tests sit in Release A sets | Write-off functionality (endpoints and UI) stays **P1 within Release A**, exited by FIN-03, FIN-24–FIN-26. The schema (`commission_line_writeoffs`, entry types) and the B9 Director cumulative control are built in M5 so the control is consistent across waivers and write-offs. Until write-offs ship, nothing can be written off | commission, admin | No (matches v3.2 §19.1) | COSMY decision owner | Before M5 | Recommended — pending formal COSMY approval |
| SPEC-07 | §5.3 Director row; §21 go-live checklist | "If B9 is in-app" still reads as optional, though B9 makes the Director in-app | Treat the Director as a mandatory in-app role; fix wording in the next revision | admin, roles seed | No (follows B9) | Delivery lead | Informational | Proposed — awaiting review (consistent with v3.2) |
| SPEC-08 | §11.13 flags list | `eway_bill_missing_at` exists in §12 and P-10 but isn't in the §11.13 flags list | Add it to the DealPass lifecycle definition as a flag, not a state | packages/shared lifecycles | No (editorial) | Delivery lead | Before M4 | Proposed — awaiting review (consistent with v3.2) |
| SPEC-09 | §5.4 B9 note; §22.6 | "Gross; a write-off reversal doesn't reduce it" is marked as the author's interpretation | Gross total = Σ executed waivers + Σ executed write-offs (kind `apply`) + the proposed amount; **no reversal of any kind reduces it**. Waivers, write-offs and reversals stay separate records; the net balance is the ledger | commission, admin, MC-08, IMPL-01 | **Yes, financial control.** Explicit COSMY review required | COSMY decision owner | G0 (B9 model) | Recommended — pending formal COSMY approval (**explicit review required**) |
| SPEC-10 | `ucoex-development-plan.md` §1 (DEV-001) | Earlier plan proposed starting Milestone 0 before G0 | **DEV-001 withdrawn.** No code, migrations or scaffolding before formal approval and recorded G0 evidence | delivery plan | No | COSMY decision owner | Now | Recommended — pending formal COSMY approval (withdrawal already in effect) |
| SPEC-11 | Master prompt §6 vs v3.2 §16.1 | Prompt's sample folders (`apps/workers`, `database/`, `packages/validation`, `packages/contracts`) vs v3.2 (worker = same codebase, Prisma, `packages/shared`) | Keep v3.2 architecture; map the prompt's folders onto it: `apps/worker` is a thin entry importing API modules; migrations under `database/` via Prisma schema path (see `architecture.md` §2) | repository layout | No | Delivery lead | Repository setup (after G0) | Proposed — awaiting review (consistent with v3.2) |

### Found during build (Day 1, 10 Nov 2026)

| ID | Where in v3.2 | Issue | Resolution implemented | Changes a business, financial or legal rule? | Status |
|---|---|---|---|---|---|
| SPEC-12 | §13.2 `POST /auth/register` | The row says "→ 201 `{user_id}`" and also "Generic response if the email already exists". Returning a user_id only for new emails would reveal which emails are registered | 201 with a generic message and no user_id, identical for new and existing emails; the existing owner gets an "account exists" email (F-01) | No | Implemented — pending COSMY acknowledgement |
| SPEC-13 | §12 `organizations` PAN partial unique | The index exempts COSMY's operator and internal orgs, so at the DB level one outside org could reuse COSMY's PAN | Kept the index exactly as specified, and added a service-level check: a participant org's PAN may not match **any** active org, including COSMY's. Tested through the API | No (closes a bypass; enforces "not a general PAN bypass") | Implemented — pending COSMY acknowledgement |
| IMPL-04 | §16.5 tokens; §14 TM-T13 | v3.2 requires single-use hashed tokens (email verification, password reset, MFA challenge) and a Postgres-backed rate-limit store, but §12 has no tables for them | Implementation tables `user_tokens` and `rate_limit_buckets` | No | Implemented |
| IMPL-05 | §16.5 "2FA-verified session" | `user_sessions` has no column recording that the session passed TOTP | Added `user_sessions.mfa_verified_at`. Enrolling TOTP does not upgrade the current session; staff must sign in again with the code | No | Implemented |
| IMPL-06 | §13.3 members | Invitations exist, but there's no endpoint to accept one | Added `POST /orgs/invitations/accept {token}`; the invitation is bound to the invited email and expires after 7 days (F-03) | No | Implemented |
| IMPL-07 | §16.1, `ucoex-development-plan.md` | Node 20 LTS named; Node 24 installed locally | CI uses Node 22; local Node 24. `engines` allows ≥20 | No | Implemented |

### Found during M0 completion (10 Nov 2026)

| ID | Where in v3.2 | Issue | Resolution implemented | Changes a business, financial or legal rule? | Status |
|---|---|---|---|---|---|
| SPEC-14 | §16.11 "MinIO locally" | MinIO no longer publishes public Docker images (pull denied on Docker Hub and quay.io) | Local and CI object storage uses SeaweedFS (S3 API, SigV4, private buckets, pinned `chrislusf/seaweedfs:4.53`). Production is unaffected: the provider's in-region storage (B23). The API speaks plain S3 | No | Implemented — pending acknowledgement |
| SPEC-15 | §5.7 / §11.19 | "Eligibility check (on create and hourly)" but `external_review_required` has no transition back to `pending` | The eligible-approver snapshot is refreshed hourly for every open action. An action in `external_review_required` stays in that state and can be approved directly once an eligible person exists (for example a temporary Independent Reviewer) | No | Implemented — pending acknowledgement |
| SPEC-16 | §5.4 Director row, §11.19 | The order of checker and Director approvals isn't stated | The checker approves first; the B9 total is computed under the lock; if it exceeds the threshold the action waits for a Director (a third person). The Director can't approve before the checker. Gross total and threshold are stored only when the action executes (IMPL-01) | No | Implemented — exercised by tests with M5 waivers |
| IMPL-08 | §12 `files`, §13.3 | Presigned upload needs a server-side completion step before a file can be referenced | `files.upload_status` (`pending/verified/rejected`) and `POST /files/{id}/complete`: checks declared size, magic bytes and computes SHA-256; rejected objects are deleted. A duplicate hash is recorded as `file.duplicate_hash` in the audit log until `fraud_flags` arrives with M1 | No | Implemented |
| IMPL-09 | §3.5 GATE-01/02 | Go-live flags must also check counsel-confirmed checklists (B14/B15) and, for Release B, counsel-approved terms and live keys; those tables don't exist yet | Implemented now: signed gates, CORP-01 evidence in G2, active staff in compliance, finance, super_admin, independent_reviewer and director. The checklist check is added in M1 and the Academy checks in Release B | No | Partially implemented (tracked) |
| IMPL-10 | §3.3 settings | Value types and change rules for settings aren't specified | Money values are integer paise stored as JSON strings (no floats); every registry key is treated as sensitive (maker-checker); `effective_from` can't be in the past; if approval lands after the requested time, the version applies from approval | No | Implemented |
| IMPL-11 | §16.5 TOTP | Clock drift at a 30-second boundary caused intermittent failures | TOTP accepts the adjacent time step (RFC 6238 drift tolerance) | No | Implemented |
| IMPL-12 | §16.9, pg-boss | pg-boss migrates its own schema at start, which needs DDL rights | The owner role installs the pg-boss schema and queues (`database/scripts/install-pgboss.js`) and grants DML only; the API and worker start pg-boss with `migrate: false` as the app role | No | Implemented |
| IMPL-13 | §19.8 | The first platform role can't be granted through maker-checker (nobody can approve yet) | Local-only `bootstrap-staff.js` (refuses unless `APP_ENV=local`, audited). A production equivalent will be a reviewed runbook step | No | Implemented (local only) |

### Found during M1 (10 Nov 2026)

| ID | Where in v3.2 | Issue | Resolution implemented | Changes a business, financial or legal rule? | Status |
|---|---|---|---|---|---|
| SPEC-17 | §11.2 `pending_review → rejected` "Sets reapply_after" | No cooldown value is given for organization rejections (P-16 covers aggregator applications) | Org rejection uses the P-16 value (30 days) until COSMY sets a dedicated parameter; re-registration with the same PAN is refused until then (`422 REAPPLY_COOLDOWN`) | **Yes (an operating parameter). Explicit COSMY review required** | Implemented — pending review |
| SPEC-18 | §13.12 checklist versions ("counsel_ref required to activate"); B14/B15 BLOCKED on counsel | Without counsel, no checklist could ever be active, so nothing could be verified even in development | Migration seeds **provisional v1 checklists** (from B14, B15, §4.1), active but not counsel-confirmed and clearly labelled. Any new version needs `counsel_ref` (strict, as §13.12 says). In the production configuration (`ENFORCE_COUNSEL_CONFIRMATION=true`, mandatory on staging) verification with an unconfirmed checklist is refused (G-01), and Release A go-live is refused until all three types are counsel-confirmed | No (production stays blocked on counsel) | Implemented — pending acknowledgement |
| SPEC-19 | §12 release mapping, §19.1 | Release A needs approved aggregators, but the application path is described under the Academy (Release B) | Release A implements `aggregator_applications` with the B13 founding-exception basis only; the certificate basis returns `422 CERTIFICATE_REQUIRED` until Release B. Capability approval is a maker-checker grant (CR6) | No | Implemented |
| SPEC-20 | §4.1 "accept the versioned Generator Agreement" | No endpoint or version store for participant agreements | `POST /orgs/{id}/agreement {version}` (owner only) and setting `participant_agreement_version` (seeded `pilot-draft-1`, pending counsel G2-L1); submission requires the current version | No | Implemented |
| IMPL-14 | §5.3 Support/Compliance "view with reason"; §11.2 "portal-check evidence attached" | Staff need to upload portal-check evidence for an org and view participant documents | `POST /admin/orgs/{id}/evidence/upload-url`, `POST /admin/files/{id}/complete` (verify:org) and `POST /admin/files/{id}/view {reason_code}` (ops:read; every view audited as `document.viewed`) | No | Implemented |
| IMPL-15 | §11.3 B13 job | Certificates arrive in Release B | Until then the daily `founding-certificate-due` job treats every founding partner as having no valid certificate; reinstating a partner restricted for that reason returns `422 CERTIFICATE_REQUIRED` | No | Implemented |
| IMPL-16 | §11.3 `approval_pending → under_review` (checker returns) | The generic admin-action reject had no way to move the application back | Actions may declare an `onReject` effect, run in the reject transaction | No | Implemented |
| SPEC-21 | §4.1 step 7 "before any confirmation" vs §10.4 "derived status pending_confirmation" | Unclear whether the aggregator's own review confirmation ends the ordinary-correction window | Ordinary supersede is allowed while the record is `pending_confirmation` (no generator confirmation or dispute yet), even after the aggregator's review; the superseding record needs a fresh aggregator review and generator confirmation | No | Implemented (M2) — pending acknowledgement |
| SPEC-22 | §11.10 "Opens a dispute"; disputes are M6 | M2 needs to open disputes before the dispute workflow exists | M2 creates the §12 `disputes` row (`open`, SLA and party-response dates stamped from settings). Claim, review, resolution, appeal and the `disputed → confirmed/voided` transitions arrive with M6 | No | Implemented (M2 part) |
| SPEC-23 | §11.10 B25 window; §3.3 stamping rule | `collection_requests` has no column for the window end | Added `collection_requests.claim_window_ends_at` and `confirmed_at`, stamped at generator confirmation from `collection_claim_window_days` in force then | No | Implemented (M2) |
| SPEC-24 | §11.10 `requested → accepted` guard "Capability approved" | Whether a `restricted` aggregator may still accept collections (restriction blocks "new offers and deals") | Strict reading: only `approved` capability accepts collections; restricted, suspended and revoked aggregators get 422 | **Possibly (operational).** Explicit COSMY review | Implemented (M2) — pending review |
| IMPL-18 | §13.6 decline | "Reroutes the request" but no target is given | A decline sends the request to the COSMY dispatch queue (`aggregator_org_id = NULL`, route row `declined`); Compliance or a Super Admin routes it with `POST /admin/collections/{id}/route` | No | Implemented (M2) |
| IMPL-17 | Test infrastructure | Windows: vitest's forked workers lose their IPC channel; many Prisma engine instances in one process aborted natively (0xC0000409); PowerShell 5.1 stderr piping killed the run | Tests run in one worker **thread**, reuse one owner and one app-role Prisma client per process, and are run via `cmd` (or a normal terminal). 3 consecutive full runs green. To re-check on Linux CI | No | Implemented |
| SPEC-25 | §10.2 "impossible time or distance" anomaly | No speed or distance threshold is given (P-11 covers only site distance and GPS accuracy) | Provisional: flag `agent_impossible_travel` when one agent's consecutive records are > 1 km apart at an implied speed > 80 km/h. Flag only (never blocks or decides). Constants in `collections.service.ts`; to become a P-11 setting once COSMY confirms values | **Yes — COSMY to confirm values** | Implemented (provisional) |
| IMPL-19 | §15.2 TM-C4 "Unique (assignment_id) for the active record" | Not expressible in the Prisma schema | Migration `20261110160100_m2_record_unique`: partial unique index, one original record (`supersedes_id IS NULL`) per assignment; corrections chain through the unique `supersedes_id` | No | Implemented |
| IMPL-20 | §16.3 boundaries vs. fraud flags and disputes | `settlements` may call only dealpass/collections, but must raise flags and open settlement disputes; the disputes module (M6) does not exist yet | The flag writer moved to `platform/flag-writer.ts` (cross-cutting like audit; handling flags stays in compliance). M2 disputes are opened through `CollectionsService.openDispute()`; ownership moves to the disputes module in M6 | No | Implemented |
| IMPL-21 | §13.3 site → assigned aggregator | No endpoint assigns `sites.assigned_aggregator_org_id` | Routing reads the column; tests set it with the owner client as a fixture. A Compliance/ops assignment endpoint (with audit) is needed before UAT | Confirm the actor (Compliance or ops) | Open |
| IMPL-22 | Dev dependency audit | `pnpm audit` (all deps): vitest 3 / tinypool and minimatch (via `@typescript-eslint` in eslint-plugin-boundaries) advisories; dev/test tooling only, not shipped. `pnpm audit --prod`: 0 | handlebars overridden to ^4.7.10. Upgrade vitest to ≥ 4.1.12 as a separate change and re-run the Windows stability checks (IMPL-17) | No | Open |

**Summary.** Six items (SPEC-01, 03, 04, 05, 06, 10) carry recommended resolutions and are prefilled in the G0 pack Part D. SPEC-09 is also in Part D because it is the B9 model, and it is the one item that needs explicit review as a financial control. SPEC-02, 07, 08 and 11 are editorial or structural, consistent with v3.2, and need only acknowledgement.

---

## Part 2. Implementation-level requirements (not baseline changes)

### IMPL-01. Immutable Director approval audit fields (master prompt §8.3)

**Requirement.** Every executed waiver or write-off admin action stores two immutable values, captured at the moment of execution:

| Column (on `admin_actions`) | Type | Value |
|---|---|---|
| `gross_total_tested` | BIGINT (paise), nullable | Σ executed waivers + Σ executed write-offs (kind `apply`) on the obligation, plus this action's amount, computed under the obligation lock |
| `threshold_applied` | BIGINT (paise), nullable | The `b9_director_threshold_paise` version in force at execution time (from `system_settings_versions`) |

**Rules**
1. Written in the same transaction that executes the action, after `SELECT … FOR UPDATE` on the obligation (§5.4).
2. Written for **every** executed waiver or write-off, not only those above the threshold, so an audit shows why a Director was or wasn't required. `director_id` is non-null exactly when `gross_total_tested > threshold_applied`.
3. Write-once: a trigger rejects any UPDATE that changes either column once set (same mechanism as `executed_at`, D4).
4. `CHECK((gross_total_tested IS NULL) = (threshold_applied IS NULL))`.
5. `CHECK(director_id IS NULL OR (gross_total_tested IS NOT NULL AND gross_total_tested > threshold_applied))`.
6. The gross total never decreases because of a waiver reversal, write-off reversal, credit note or payment (SPEC-09).
7. Waivers, write-offs and reversals stay separate records. The net balance is the ledger (LB), kept apart from the gross approval total.
8. The values are available for audit without reconstructing history from current balances.

**Tests (implementation-level IDs).** `IMPL-01-T1` (below-threshold waiver: both fields written, director null); `IMPL-01-T2` (above-threshold waiver: fields written, Director required and recorded); `IMPL-01-T3` (UPDATE of either field rejected); `IMPL-01-T4` (write-off, write-off reversal, new write-off: gross total still includes the reversed write-off). These extend MC-04 and MC-08.

**Baseline status.** Specification-level requirement, as the master prompt directs. Canonical §12 is not edited. Built in M0 (schema, trigger) and M5 (computation).

### IMPL-02. Gate evidence before the system exists
Until `release_gate_signoffs` exists, `planning/gate-register.md` is the evidence record. After M0, each recorded gate is entered into the table with the same evidence references.

### IMPL-03. Test ID convention
Canonical v3.2 IDs (214) are used unchanged. Implementation-requirement tests use the `IMPL-nn-Tn` prefix.
