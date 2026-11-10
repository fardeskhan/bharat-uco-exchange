# COSMY UCO Exchange: Master Plan v2 (refinement of v1, for approval)

Prepared for: Ikram, COSMY Group · Date: 7 Nov 2026 · Status: **Draft v2. Not approved. No code until COSMY gives explicit approval.**

**How v2 relates to v1**
- v2 **supersedes v1 wherever they differ**.
- These v1 sections stay in force unless amended here: §5 permission matrix (amended in §4.6), §11 threat analysis tables (extended in §10), §13 compliance table (re-categorised in §10.3), §14 system architecture, §19 admin dashboard, §20 UI/UX, and §23 deployment and operations.
- v1 file: `/mnt/project-files/plans/cosmy-master-plan-v1.md`.

**Labels used throughout**
- **Confirmed** means COSMY has stated it.
- **Proposed default (not approved)** means my recommendation, awaiting your decision.
- Compliance labels are ✅ Official source · 🟡 Secondary source · ⚪ Unverified assumption · 🔴 Requires counsel or CA.
- **States vs flags:** a *state* is a lifecycle position. A *flag* is a time or hold condition that can apply in several states, such as `overdue` or `dispute_hold`. v1 mixed these up, and that caused several of the contradictions below.

**Contents:** 1 Changes from v1 · 2 Contradictions and resolutions · 3 Decision register · 4 Revised business workflows · 5 Canonical state machines · 6 Revised database schema · 7 Revised API specification · 8 Revised Academy architecture · 9 Revised financial and commission architecture · 10 Updated risk register and compliance review · 11 Two-release pilot plan · 12 Acceptance and test criteria · 13 Unresolved questions and the decisions required before development

---

## 1. Summary of changes from v1

| # | Change | Why |
|---|---|---|
| 1 | All of v1's "defaults" are now **proposals in a decision register (§3)**, each with an approval status and the exact question for COSMY. Nothing in v2 is treated as a confirmed business rule unless COSMY stated it. | Your review: defaults must not read as decisions. |
| 2 | New **Final Quantity Determination** record (`deal_quantity_determinations`). Commission accrues only against a determination, never against a deadline. Eight financial scenarios now have exact outcomes, ledger entries and appeal routes (§9.3). | v1 had a dispute workflow without an unambiguous financial outcome. |
| 3 | New **commission obligation** per deal and side (`commission_obligations`), with its own canonical lifecycle. The ledger stays the source of truth for amounts. | v1 derived commission status inconsistently from three tables. |
| 4 | **DealPass status split.** A single commercial and fulfilment `status` now sits alongside a separate `quality_status`, a `dispute_hold` flag, a `confirmation_overdue_at` flag and a derived `settlement_status`. "Disputed" and "overdue" are no longer states. | In v1, a dispute erased the state the deal was in before it, and two status columns overlapped. |
| 5 | **Canonical state machines (§5)**: one table per lifecycle listing states, transitions, actor, endpoint, evidence, reversibility, DB constraint and audit event. Names match the schema, API and tests exactly. | Your review, item 3. |
| 6 | **Collection lifecycle cleaned up.** `assigned` is merged into `scheduled`, `voided` is added as a terminal state, and record outcomes are recorded through confirmations and voids rather than a status on an immutable row. Routing history is added. | v1 naming conflicts. |
| 7 | **Academy payment model cleaned up.** Order states cover only order creation and payment. Refund and chargeback states live on the transaction and refund tables. `course_payment_transactions` is no longer marked immutable (it has a status). A new append-only `course_payment_status_events` table holds its history. | Immutable table with a status column in v1. |
| 8 | **Certificates and enrollments** gain `suspended` (reversible) alongside `revoked` (terminal). Public verification shows "Suspended – under review". | Your review, item 5: a clear suspend or revoke policy. |
| 9 | **Commission invoicing made precise.** Invoice lines are per obligation. A payment-to-invoice allocation is mandatory (P0). Credit notes and cancel-and-reissue are defined. Duplicate-invoice prevention is a database constraint. | v1 deferred allocations while also supporting partial payment, which was a contradiction. |
| 10 | **Two release gates.** Release A is Operational Pilot and Release B is Academy Pilot, with honest per-team-size estimates. **v1's claim that 3 people could deliver everything in 15 days is withdrawn as optimistic** (§11). | Your review, item 6. |
| 11 | **Compliance applicability matrix** per participant type and activity, with the four-level evidence labels (§10.3). | Your review, item 7. |
| 12 | **Dedicated gateway account and webhook for the Academy**, with a purpose tag checked on every event, so the Academy gateway can't become a marketplace gateway. | Your review, item 4. |
| 13 | Eligibility for buyers and aggregators is now **"pending counsel confirmation"**, and verification checklists are configurable data, not code. No approvals can be made against an unconfirmed checklist in production (it's a launch gate). | Your review, item 1. |

---

## 2. Contradictions found in v1 and their resolutions

I haven't silently fixed anything. Each row shows where v1 conflicted and what v2 does.

| # | Where (v1) | Contradiction | v2 resolution |
|---|---|---|---|
| X1 | §9 rule 7, §18 #14 | The deal had a `confirmation_overdue` *state* that an admin could move to `delivery_confirmed`. That could read as accrual triggered by a deadline, and it lost the state the deal was in. | `confirmation_overdue_at` is now a **flag**. Passing the deadline only opens a determination case (§9.3 S1). Accrual needs a maker-checker-approved determination. |
| X2 | §9, §16 `deal_passes`, §18 #14 | `status` included dispatched and delivered, while `fulfilment_status`, `dispute_status` and `settlement_status` also existed. "Disputed" was a state, so the prior state was lost. | One canonical `status`, plus `quality_status`, plus a `dispute_hold` flag. `settlement_status` is derived and cached. `fulfilment_status` and `dispute_status` are removed. |
| X3 | §9 vs §18 | The terms `delivered`, `delivery_confirmed`, `completed` and `closed` were used interchangeably. | Canonical states are `received` (buyer recorded receipt), `quantity_final` (a determination exists) and `completed` (quantity final, quality resolved, and settlement confirmed by both). |
| X4 | §10, §18 #9, #11 | Collection states: `assigned` was separate from `scheduled`, `discrepancy` appeared in §10 but `disputed` in §18, `voided` appeared only in §18, and the immutable `collection_records` table was given a status. | Request states: requested, accepted, scheduled, in_progress, collected, confirmed, disputed, voided, cancelled, no_show. Record status is **derived** from `collection_confirmations`, `supersedes_id` and `collection_record_voids` (all append-only). |
| X5 | §10 data flow 1 vs J3 | It wasn't clear whether oil can be received into a lot before the generator confirms. | Receipt into a lot is allowed **only for confirmed records** (confirmed by the generator, or by a dispute resolution). Before that, the oil sits as "unconfirmed intake" and **can't be sold**. Shown on the aggregator dashboard. |
| X6 | §16 `course_payment_transactions` 🔒 with a status column | An immutable table can't hold a changing status. | The table is mutable through the payment service only. Every change is written to `course_payment_status_events` 🔒. |
| X7 | §18 #4 | The payment *order* state machine contained refund and dispute states. Those belong to the captured payment and to the refund. | Order: `created, attempted, paid, failed, expired, mismatch_review`. Transaction: `authorized, captured, failed, partially_refunded, refunded, disputed`. Refund: its own lifecycle (§5.15). |
| X8 | §7 vs §18 #8 | A refund auto-revoked the certificate, yet revocation required maker-checker approval. | Revocation is a **consequence of an approved refund** (the refund was already maker-checker approved). The certificate links to `refund_id`. Any revocation not tied to a refund still needs its own maker-checker approval. |
| X9 | §16 `academy_enrollments` (revoked_at) vs §18 #5 (no revoked state) | Missing state. | `revoked` added (terminal, for fraud or policy breach). `suspended` stays reversible. |
| X10 | §16 `organization_verifications.decision = approved` vs §18 `verified` | Naming mismatch. | Decisions are `verified, rejected, info_requested, revoked, expired`. |
| X11 | §16 `organizations` UNIQUE(gstin) WHERE status <> 'rejected' | `rejected` isn't a value of `status`; it's a value of `verification_status`. | `UNIQUE(gstin) WHERE verification_status NOT IN ('rejected') AND status <> 'closed'`. |
| X12 | §16 `aggregators.capability_status` vs `org_capability_grants.action` | Grant actions included `revoke`, but the capability status had no `revoked`. The API matrix referred to an "aggregator-applicant" org type that doesn't exist. | Capability statuses: none, applicant, approved, restricted, suspended, revoked. `org_type` stays `aggregator` from creation, and capability starts at `none`. |
| X13 | §9 vs §16 | Commission status values (estimated, due) weren't stored anywhere. `estimated` isn't a ledger concept. | `commission_obligations.status` is canonical (§5.13). The estimate is shown on the deal version only. |
| X14 | §16 `commission_ledger` UNIQUE(deal, side) "where … not reversed" | A partial unique index can't refer to other rows. | One accrual per (obligation, determination): `UNIQUE(obligation_id, determination_id) WHERE entry_type = 'accrual'`. A re-determination creates a reversal and a new accrual. |
| X15 | §16 allocations deferred, and the ledger has a `payment_allocation` type | Risk of double counting payments, and partial payments weren't supported. | Allocations are P0. **Each allocation produces exactly one ledger `payment` entry** that references the allocation ID (1:1, unique). |
| X16 | §16 invoice lines per ledger entry | Adjustments after invoicing would create orphan lines. | Lines are per **obligation**. A change after issue means a credit note or a cancel-and-reissue (§9.5). |
| X17 | §8 "reported by buyer ₹X, by seller ₹Y" vs one settlement record with a counterparty confirmation | Two different models. | One record per reported payment (instalments allowed). The counterparty **confirms or contests with its own figure** (`counter_reported_amount_paise`). |
| X18 | §16 `commission_payments` "verified by second finance user (P0 if two exist)" | A control that may not exist. | Verification by a **different staff user** (Finance or Super Admin) is mandatory. The DB has `CHECK(verified_by <> recorded_by)`. |
| X19 | §16 refunds "CHECK sum of refunds ≤ captured" | A CHECK constraint can't sum across rows. | The refund service locks the transaction row (`FOR UPDATE`) and checks `refunded_amount_paise + new ≤ amount_paise`, plus `CHECK(refunded_amount_paise <= amount_paise)` on the transaction. |
| X20 | §5 matrix column "Unverified account" | Unclear whether this meant email-unverified or org-unverified. | Two separate concepts: **account** (email verified or not) and **organization** (verification status). The matrix is restated in §4.6. |
| X21 | §21 "3 people deliver full P0 in 15 days" | Too optimistic given the expanded controls. | Withdrawn. The new estimates are in §11. |
| X22 | §18 dispute: resolution `withdrawn` vs status `withdrawn`. No appeal path. | Mismatch, and appeals were missing. | Dispute states include `appealed` and `closed`. Resolution outcome codes are listed separately (§5.16). |
| X23 | §17 `/collections/{id}/assign` vs state `assigned` | Endpoint named after a state that's been removed. | `/schedule` sets the slot and the agent. `/reassign` changes the agent and stays in `scheduled`. |
| X24 | §10 inventory lot states `open, available, reserved_partial` | These are derived from quantities, not lifecycle positions. | Lot states: `active, quarantined, depleted, closed`. "Partially reserved" is shown as a quantity. |
| X26 | §16 `offline_settlement_records` UNIQUE(payer_org_id, reference_no), described as "flags reuse" | A unique constraint *blocks* a duplicate instead of flagging it, and a party could be blocked by a typo | Non-unique index. A duplicate reference raises a fraud flag for review |
| X25 | Missing FKs and fields | Several were missing: `currency` on settlements and ledger, `dispute_id` on settlements, `refund_id` on certificates, routing history for declined collections, the return movement for rejected goods, a quality assessment record, and an appeal link. | Added in §6. |

---

## 3. Decision register

**Approval status:** every item below is **⏳ Pending COSMY**. I've marked which ones *block* development, and for which release.

| ID | Decision | Proposed default (not approved) | Impact if unresolved | Blocks | Exact decision required from COSMY | Status |
|---|---|---|---|---|---|---|
| B1 | Does COSMY operate as an aggregator in the pilot? | Yes, as a **separate org** ("COSMY Aggregation") with separate staff memberships, ledgers and reports, and the conflict-of-interest rule (staff with both roles can't approve, waive or resolve anything involving it) | Supply strategy unclear. COI controls may be unnecessary, or missing when needed | A (seed data, COI rules) | "Yes, as a separate org" / "No" / "Later" | ⏳ |
| B2 | Commission rates | Buyer **__ bps**, Seller **__ bps** (COSMY to fill in). Optional minimum per side: none | Can't configure rules, test calculations, or draft agreements | A | Two numbers (and minimums, if any) | ⏳ |
| B3 | Commission calculation base | Final determined quantity (kg) × accepted price per kg, **excluding GST**, after quality price adjustments | Over- or under-charging and disputes | A | "Excl. GST" / "Incl. GST" / other formula | ⏳ |
| B4 | Commission on generator-to-aggregator collections? | **No** in the pilot. Collections are recorded, but no commission obligation is created | That leg sits outside the revenue model | A | "No" / "Yes, at rate __ on side __" | ⏳ |
| B5 | Commission accrual event | Accrue when a **Final Quantity Determination** exists: mutual agreement, the tolerance rule, or an admin determination with maker-checker. **Never on deadline expiry alone.** | No defined revenue point | A | Approve, or specify another event | ⏳ |
| B6 | Accrue on the undisputed minimum during a quantity dispute? | **Yes:** accrue provisionally on min(dispatched, received), since both parties' own figures support at least that amount, then adjust after resolution | Without it, disputes delay all commission. With it, more ledger entries | A | Yes / No | ⏳ |
| B7 | Quantity tolerance and which figure wins within tolerance | ±0.5%. Within tolerance, the **buyer's received kg** is final | Ambiguous final quantity | A | Tolerance %, and buyer received / seller dispatched / weighbridge | ⏳ |
| B8 | Commission invoicing and credit terms | COSMY issues GST invoices from its accounting system and the platform records them. Due 15 days after issue. New deals restricted at 30 days overdue | Overdue rules can't run. Agreement terms incomplete | A | Days due, restriction day, and who issues invoices | ⏳ |
| B9 | Waiver authority | Finance maker plus Super Admin checker, with reason codes. Waivers above ₹__ need a director (offline sign-off reference recorded) | Uncontrolled waivers | A | Approve, and set the threshold | ⏳ |
| B10 | Appeal of admin determinations | One appeal per party, within 10 days, decided by a Super Admin who wasn't maker or checker on the original. Platform outcome is final after that; legal remedies remain | Endless disputes, or none | A | Approve the window and decider | ⏳ |
| B11 | Course price and tax treatment | Price ₹__. GST treatment per the CA (inclusive or exclusive). Receipt format per the CA | Can't sell. Gateway activation needs pricing | B | Price, and the CA's tax confirmation | ⏳ |
| B12 | Course refund policy | Drafted by COSMY and counsel. The system supports: full refund before X% progress, partial or none after, none after final assessment attempted **if legally permitted**. Full refund revokes the certificate | Legal and consumer risk. Gateway activation needs a refund policy | B | A counsel-approved policy text, plus parameters | ⏳ |
| B13 | Academy requirement and founding-aggregator exception | Certificate **required** for all new aggregators. **Exception**: COSMY Aggregation (if B1 is yes) plus at most **2 named founding partners**, each approved through maker-checker with a recorded reason. Founding partners must earn the certificate within 60 days of Release B, or their capability becomes `restricted` | Release A can't onboard any aggregator before the Academy exists. An unlimited exception would weaken the gate | **A** | Allow the exception? Who are the named partners? What deadline? | ⏳ |
| B14 | Aggregator eligibility (Maharashtra) | Checklist: GSTIN, PAN, FSSAI licence or registration, recognition or enrolment with a body named in FSSAI guidance (state biodiesel board, BDAI or a state-nominated agency) **where applicable**, local permits **as counsel advises**, storage address, scale details | Approvals made against an unverified checklist | A (production approvals) | A counsel-confirmed document list | ⏳ |
| B15 | Buyer eligibility (Maharashtra) | Checklist: GSTIN, company registration, factory or plant details, pollution-control consent **as counsel advises**, product standard declaration (e.g. BIS IS 15607 if a biodiesel producer) | Same as above | A | A counsel-confirmed list | ⏳ |
| B16 | Pilot team size and release scope | 2 developers plus 1 QA. Release A first, Release B when its dependencies are ready (§11) | No credible dates | A | The team you'll actually staff | ⏳ |
| B17 | COSMY staff for maker and checker roles | At least 3 named people: Compliance, Finance, Super Admin. Ideally a second Finance person | Maker-checker can't be enforced | A | Names and roles | ⏳ |
| B18 | Can verified generators sell directly to buyers? | No (pilot) | Scope creep | — | Yes / No | ⏳ |
| B19 | Late cancellation fee after acceptance | None (pilot) | — | — | Yes / No / amount | ⏳ |
| B20 | Contact reveal timing | After both parties accept the DealPass | — | A | Approve | ⏳ |
| B21 | Gateway | Razorpay, with a **dedicated account or webhook used only for the Academy** | Release B blocked | B | Approve, and start merchant activation | ⏳ |
| B22 | Data retention | Financial and deal records 8 years, KYC for the relationship plus 8 years (CA and counsel to confirm) | Retention jobs undefined (P1) | — | Confirm | ⏳ |
| B23 | API hosting region | DB and files in Mumbai. API on Render (Singapore) unless counsel prefers all-India hosting | Hosting setup | A | Approve | ⏳ |

---

## 4. Revised business workflows

### 4.1 Generator collection (Release A)
1. The generator registers and verifies email. They create an org (type `generator`), add sites, upload documents and accept the Generator Agreement (versioned), then submit for verification.
2. Compliance verifies using the configurable checklist and portal checks, recording evidence. The org's `verification_status` becomes `verified`.
3. The generator raises a request (`requested`). It's routed to the site's assigned aggregator, or to the COSMY dispatch queue. Each routing writes `collection_request_routes`.
4. The aggregator accepts it (`accepted`), or declines it, which reroutes it and keeps it in `requested` with the new aggregator. They then schedule it with a slot and an agent (`scheduled`). If the agent changes, the request stays `scheduled`.
5. The agent starts the job (`in_progress`). They submit the record with kg, method, quality, GPS and scale photo, using an idempotency key, and the request becomes `collected`.
6. The aggregator owner or staff reviews it (`aggregator` confirmation). The generator then confirms (`confirmed`) or disputes (`disputed`) within 48h.
   - If the generator is silent, a `confirmation_overdue_at` flag is set and a reminder is sent. **Nothing is auto-confirmed**, and the oil stays unsellable.
7. When a dispute is resolved, the request becomes `confirmed`, possibly with a superseding record created by the resolution, or `voided`.
8. A confirmed record can be received into a lot.
9. Generator payout (optional, B4-independent): the aggregator or the generator reports an offline settlement, and the other side confirms it.

### 4.2 Inventory (Release A)
- Lots are `active`. A receipt movement brings in a confirmed record, and each record can be received once.
- Reservations, dispatches, returns and adjustments are all movements. Adjustments above the threshold need approval.
- Quality issues put a lot in `quarantined`, which blocks new reservations.
- A lot becomes `depleted` automatically when available and reserved are both zero. It's `closed` manually.

### 4.3 DealPass (Release A)
1. The aggregator publishes an offer.
2. The buyer or the seller proposes (version 1). Counters create new versions. Every version expires after 72h.
3. Both parties `terms_accept` the same version, with a hash check. In one transaction, inventory is reserved, the deal becomes `accepted`, and contacts are revealed.
4. The seller dispatches, recording kg, evidence and the e-way bill number if above the threshold. The deal becomes `dispatched`.
5. The buyer records receipt (received kg, evidence). The deal becomes `received`.
6. **Quantity:**
   - If both figures are within tolerance, a determination is created with method `tolerance_rule`. The deal becomes `quantity_final` and commission accrues.
   - If they're outside tolerance, a quantity dispute opens automatically. If B6 is approved, a provisional accrual is made on the undisputed minimum. Then the parties either agree a figure (`mutual_agreement`) or an admin decides (`admin_determination`).
7. **Quality:** the buyer accepts quality (`quality_status = accepted`), or disputes it (§9.3 S3).
8. **Settlement:** recorded offline and confirmed by both.
9. The deal becomes `completed` when the quantity is final, quality is accepted or adjusted, and the settlement is `confirmed`.

### 4.4 Commission (Release A)
- Commission obligations are created when the deal is accepted (status `pending`, with the estimate shown).
- On a determination, the obligation is accrued.
- Finance adds it to an invoice draft, issues the invoice (status `due` until paid), records the payer's payment (verified by a second user), and allocates it.
- Waivers, reversals and adjustments all need maker-checker approval.
- **Each side is independent.**

### 4.5 Academy to aggregator (Release B)
1. Register, then view the course, then accept the terms and refund policy (versions stored).
2. Checkout: the server prices the order and creates the gateway order.
3. The payment is verified on the server by signature, fetch and webhook. Only then does the enrollment become `active`.
4. Lessons: progress is enforced on the server. Quizzes are scored on the server, with attempts and cooldowns enforced.
5. When the completion rule is met, the certificate is issued as `valid`.
6. The student submits an aggregator application.
7. Compliance (maker) proposes approval and the checker approves. That creates an `org_capability_grant`, and the capability becomes `approved`.

### 4.6 Permission matrix amendments (to v1 §5)
- **Account vs org.** "Email-unverified account" can only complete its profile. "Email-verified account without a verified org" can buy and take courses, edit its profile and upload documents. It **can't** take any marketplace, collection or application action, except submitting an aggregator application, which requires a certificate or a B13 exception.
- **Determinations.** New permission `deal:determine` (Compliance maker) and `deal:determine:approve` (Super Admin checker). The checker must not be the maker, and must not hold the COI flag for either party.
- **Appeals.** New permission `dispute:appeal:decide`, Super Admin only. The decider must not have been the maker or checker on the original decision.
- **Commission payment verification.** New permission `finance:payment:verify`, held by Finance and Super Admin, with verifier ≠ recorder.
- **Collection agents.** They can't see quantities from other jobs, prices, deals or commission (unchanged from v1).

---

## 5. Canonical state machines (single source of truth)

**Implementation rule:** each lifecycle below is defined once in `packages/shared/lifecycles/*.ts` as data: states, transitions, required permission, guard and audit event.
- The API applies transitions only through `lifecycle.transition(entity, event, actor, payload)`.
- Every status column has a DB `CHECK (status IN (...))` with exactly these names.
- P1 adds a DB trigger that rejects any transition not in a `allowed_transitions` table, as defence in depth.
- The UI labels and test IDs use the same codes.
- An invalid transition returns `409 INVALID_STATE_TRANSITION` and writes an audit event `*.transition_rejected`.

**How to read the tables:** "Rev." means reversible (Y/N). "Sys" is the system (a job or event handler). The audit event name is `<entity>.<event>`.

### 5.1 User (`users.status`)
States: `pending_verification`, `active`, `locked`, `suspended`, `closed`

| From → To | Actor | Endpoint | Guard / evidence | Rev. | Audit |
|---|---|---|---|---|---|
| pending_verification → active | User | POST /auth/verify-email | Valid single-use token | N | user.email_verified |
| active → locked | Sys | (login) | 5 failed attempts | Y | user.locked |
| locked → active | Sys / user | timer / POST /auth/password/reset | Backoff expired, or reset completed | — | user.unlocked |
| active, locked → suspended | Compliance | POST /admin/users/{id}/suspend | Reason required | Y | user.suspended |
| suspended → active | Compliance | POST /admin/users/{id}/reinstate | Reason required | — | user.reinstated |
| any → closed | User or Super Admin | POST /me/close, POST /admin/users/{id}/close | No open obligations as owner. PII is anonymised where the law allows | N | user.closed |

### 5.2 Organization verification (`organizations.verification_status`)
States: `draft`, `pending_review`, `info_requested`, `verified`, `rejected`, `expired`, `revoked`

Separately, org operating status (`organizations.status`) has the states `active`, `restricted`, `suspended`, `closed`.

| From → To | Actor | Endpoint | Guard / evidence | Rev. | Audit |
|---|---|---|---|---|---|
| draft → pending_review | Org owner | POST /orgs/{id}/submit-verification | Required doc types present, agreement accepted | — | org.verification_submitted |
| pending_review → info_requested | Compliance | POST /admin/orgs/{id}/verification {decision:info_requested} | Note | Y | org.info_requested |
| info_requested → pending_review | Owner | POST /orgs/{id}/submit-verification | — | — | org.verification_resubmitted |
| pending_review → verified | Compliance | {decision:verified} | Checklist complete, portal-check evidence attached, no unresolved duplicate flag. **In production, the checklist version must be marked "counsel-confirmed" (B14/B15)** | via revoke | org.verified |
| pending_review → rejected | Compliance | {decision:rejected} | Reason code. Sets `reapply_after` | N (new submission later) | org.rejected |
| verified → expired | Sys | daily job | A required document is past its expiry date | Y (re-upload, then pending_review) | org.verification_expired |
| verified → revoked | Compliance maker + Super Admin checker | POST /admin/actions (type org.revoke) | Reason, evidence | N | org.verification_revoked |

DB: `CHECK(verification_status IN (...))`. A new `organization_verifications` row is written for each decision.

### 5.3 Aggregator application (`aggregator_applications.status`)
States: `draft`, `submitted`, `under_review`, `info_requested`, `approval_pending`, `approved`, `rejected`, `withdrawn`

| From → To | Actor | Endpoint | Guard / evidence | Rev. | Audit |
|---|---|---|---|---|---|
| draft → submitted | Org owner | POST /aggregator-applications/{id}/submit | Org verified. A `valid` certificate **or** an approved B13 exception. Required docs. Cooldown passed | — | aggapp.submitted |
| submitted → under_review | Compliance | POST /admin/aggregator-applications/{id}/claim | — | — | aggapp.claimed |
| under_review → info_requested | Compliance | …/request-info | Note | Y | aggapp.info_requested |
| info_requested → under_review | Owner | POST /aggregator-applications/{id}/respond | — | — | aggapp.responded |
| under_review → approval_pending | Compliance (maker) | …/recommend-approve | Checklist complete. Creates an `admin_actions` row | Y (checker returns it) | aggapp.approval_recommended |
| approval_pending → approved | Super Admin (checker ≠ maker) | POST /admin/actions/{id}/approve | Re-authentication with 2FA. **Writes `org_capability_grants(action=approve)`** | via capability revoke | aggapp.approved, capability.granted |
| approval_pending → under_review | Checker | POST /admin/actions/{id}/reject | Reason | — | aggapp.returned |
| under_review → rejected | Compliance | …/reject | Reason code. Sets `reapply_after` (default 30 days; blocked if the reason is fraud) | N | aggapp.rejected |
| draft, submitted, info_requested → withdrawn | Owner | POST /aggregator-applications/{id}/withdraw | — | N | aggapp.withdrawn |

**Aggregator capability** (`aggregators.capability_status`) is derived from the latest grant. Its states are `none`, `applicant`, `approved`, `restricted`, `suspended`, `revoked`.
- `none → applicant` happens on application submit.
- `applicant → approved` needs a grant.
- `approved ↔ restricted` and `approved ↔ suspended` are admin actions with a reason (suspend uses maker-checker).
- `* → revoked` uses maker-checker and is terminal.
- `restricted` blocks new offers and deals. `suspended` blocks everything except viewing and fulfilling deals that are already accepted.

### 5.4 Academy payment order (`course_payment_orders.status`)
States: `created`, `attempted`, `paid`, `failed`, `expired`, `mismatch_review`

| From → To | Actor | Trigger | Guard | Rev. | Audit |
|---|---|---|---|---|---|
| created → attempted | Sys | checkout opened (client ping) or the first gateway event | — | — | payorder.attempted |
| created, attempted → paid | Sys | verified capture, through POST /academy/payments/verify (signature check plus API fetch) or the webhook job (signature check plus API fetch) | `amount_paise`, currency and `gateway_order_id` all match, and `notes.purpose = 'academy'` | N | payorder.paid |
| attempted → failed | Sys | payment.failed event, confirmed by fetch | — | Y (a retry creates a new attempt, which can go back to attempted) | payorder.failed |
| created, attempted, failed → expired | Sys | job after 24h | No captured payment | N | payorder.expired |
| any → mismatch_review | Sys | captured, but the amount, currency, order or purpose doesn't match | — | Y | payorder.mismatch |
| mismatch_review → paid | Finance maker + checker | POST /admin/actions (payorder.resolve) | Evidence that the amount was correct (for example a rounding issue at the gateway) | N | payorder.mismatch_resolved |
| mismatch_review → (refund flow) | Finance | refund request | — | — | refund.requested |

### 5.5 Academy payment transaction (`course_payment_transactions.status`)
States: `authorized`, `captured`, `failed`, `partially_refunded`, `refunded`, `disputed`

Every change is written to `course_payment_status_events` 🔒.

| From → To | Trigger | Guard | Audit |
|---|---|---|---|
| authorized → captured | webhook or fetch | — | paytxn.captured |
| authorized → failed | webhook or fetch | — | paytxn.failed |
| captured → partially_refunded | refund.processed event | `refunded_amount_paise < amount_paise` | paytxn.partially_refunded |
| captured, partially_refunded → refunded | refund.processed | `refunded_amount_paise = amount_paise` | paytxn.refunded |
| captured → disputed | gateway dispute event (verify current event names during build) | Enrollment and certificate are suspended | paytxn.disputed |
| disputed → captured | dispute won | Reinstate, per policy | paytxn.dispute_won |
| disputed → refunded | dispute lost | Enrollment revoked or refunded | paytxn.dispute_lost |

**Duplicate capture:** a second captured payment for the same enrollment is stored with `is_duplicate = true`. It doesn't activate anything, and a refund request is created automatically for Finance approval.

### 5.6 Academy enrollment (`academy_enrollments.status`)
States: `pending_payment`, `active`, `completed`, `suspended`, `revoked`, `refunded`, `cancelled`

| From → To | Actor | Trigger / endpoint | Guard | Rev. | Audit |
|---|---|---|---|---|---|
| pending_payment → active | Sys | order → paid (or price = 0) | — | — | enrollment.activated |
| active → completed | Sys | completion rule met | All required lessons completed, final assessment passed | N | enrollment.completed |
| active, completed → suspended | Sys (dispute event, refund approval) / Academy Admin (reason) | POST /admin/academy/enrollments/{id}/suspend | Reason | Y | enrollment.suspended |
| suspended → active / completed (prior state) | Academy Admin (reason) / Sys (dispute won) | …/reinstate | Not refunded | — | enrollment.reinstated |
| active, completed, suspended → refunded | Sys | full refund processed | — | N | enrollment.refunded |
| active, completed, suspended → revoked | Academy Admin maker + Super Admin checker | admin action | Fraud or policy breach. Reason | N | enrollment.revoked |
| pending_payment → cancelled | User / Sys | user cancels, or order expired | — | N | enrollment.cancelled |

Access rule: lessons and quizzes are served only when the status is `active` or `completed`. A suspended enrollment shows the reason, but no content.

### 5.7 Lesson progress
States: `not_started`, `in_progress`, `completed`

- Completion is set **only by the server** when the rule passes (minimum time, or video coverage).
- An admin reset requires a reason and is audited (`progress.reset`).

### 5.8 Quiz attempt
States: `in_progress`, `submitted`, `expired`, plus a score result of `passed` or `failed`.

- `in_progress → submitted` happens when the user submits before `deadline_at`.
- `in_progress → expired` happens by job at the deadline; the answers given so far are scored.
- An attempt is immutable once it's scored.
- An admin can grant an extra attempt (reason, audited `attempt.extra_granted`).

### 5.9 Certificate (`academy_certificates.status`)
States: `valid`, `suspended`, `revoked`

| From → To | Actor | Trigger | Rev. | Audit |
|---|---|---|---|---|
| (issue) → valid | Sys only | enrollment → completed | — | certificate.issued |
| valid → suspended | Sys (payment dispute, enrollment suspended) / Academy Admin (reason) | | Y | certificate.suspended |
| suspended → valid | Sys / Academy Admin (reason) | dispute won, or review cleared | — | certificate.reinstated |
| valid, suspended → revoked | Sys (as a consequence of an approved full refund, with `refund_id` recorded) / maker-checker (any other reason) | | N | certificate.revoked |

What the public page shows for each status:
- **Valid:** "Valid".
- **Suspended:** "Suspended – under review".
- **Revoked:** "Revoked" plus the date.

### 5.10 Collection request (`collection_requests.status`)
States: `requested`, `accepted`, `scheduled`, `in_progress`, `collected`, `confirmed`, `disputed`, `voided`, `cancelled`, `no_show`

Flag: `confirmation_overdue_at`.

| From → To | Actor | Endpoint | Guard / evidence | Rev. | Audit |
|---|---|---|---|---|---|
| (create) → requested | Verified generator | POST /collections | Org verified and active. Site belongs to the org | — | collection.requested |
| requested → requested (reroute) | Aggregator (decline) / COSMY dispatch | POST /collections/{id}/decline, POST /admin/collections/{id}/route | Writes `collection_request_routes` | — | collection.routed |
| requested → accepted | Routed aggregator (`collection:manage`) | POST /collections/{id}/accept | Capability approved | — | collection.accepted |
| accepted → scheduled | Aggregator | POST /collections/{id}/schedule {slot, agent_user_id} | Agent is an active member with the `collection_agent` role | — | collection.scheduled |
| scheduled → scheduled | Aggregator | POST /collections/{id}/reassign | New assignment row; the old one becomes `reassigned` | — | collection.reassigned |
| scheduled → in_progress | Assigned agent | POST /collections/{id}/start | — | — | collection.started |
| in_progress → collected | Assigned agent / aggregator owner | POST /collections/{id}/records | Idempotency key. kg > 0. At least one `scale_photo`. GPS optional but recorded | — | collection.record_submitted |
| collected → confirmed | Generator (`collection:confirm`) | POST /collections/{id}/records/{rid}/confirm | The aggregator review confirmation exists | N | collection.confirmed |
| collected → disputed | Generator | …/dispute | Reason, optional evidence. Opens a dispute | — | collection.disputed |
| disputed → confirmed | Dispute resolution (maker-checker if the quantity changes) | via the dispute | A superseding record may be written by the resolution | N | collection.dispute_resolved |
| disputed → voided | Dispute resolution | via the dispute | `collection_record_voids` row | N | collection.voided |
| requested, accepted, scheduled → cancelled | Generator or aggregator | POST /collections/{id}/cancel | Reason | N | collection.cancelled |
| scheduled, in_progress → no_show | Agent | POST /collections/{id}/no-show | Note or photo | Y (→ scheduled via /schedule) | collection.no_show |

**Record status** (derived, not stored) is one of `pending_confirmation`, `confirmed`, `disputed`, `superseded` or `voided`. A record can be superseded (a correction) only **before** the generator confirms it, by the aggregator owner with a reason (`collection.record_superseded`).

### 5.11 Inventory lot (`inventory_lots.status`)
States: `active`, `quarantined`, `depleted`, `closed`

| From → To | Actor | Trigger | Rev. | Audit |
|---|---|---|---|---|
| (create) → active | Aggregator | POST /lots | — | lot.created |
| active → quarantined | Aggregator / Compliance | POST /lots/{id}/quarantine (reason) | Y | lot.quarantined |
| quarantined → active | Compliance (or the aggregator, if they quarantined it) | …/release (reason) | — | lot.released |
| active → depleted | Sys | available = 0 and reserved = 0 | Y (a receipt brings it back to active) | lot.depleted |
| active, depleted → closed | Aggregator | POST /lots/{id}/close | Requires available = 0 and reserved = 0 | N | lot.closed |

Quantities change only through `inventory_movements` (§6). A new reservation needs `status = active` and enough available quantity.

### 5.12 Marketplace offer (`marketplace_offers.status`)
States: `draft`, `published`, `paused`, `expired`, `closed`

- `draft → published`: the aggregator publishes. Guard: capability approved and not restricted, lot `active`, `qty_offered ≤ qty_available`.
- `published ↔ paused`: the aggregator.
- `published → expired`: the system, at `valid_until`.
- `* → closed`: the aggregator, or the system when the lot becomes depleted.
- Audit events: `offer.*`.

### 5.13 DealPass (`deal_passes.status`)
States: `negotiating`, `accepted`, `dispatched`, `received`, `quantity_final`, `completed`. Terminal states: `rejected`, `expired`, `withdrawn`, `cancelled`, `voided`.

Separate fields:
- `quality_status`: `pending`, `accepted`, `disputed`, `adjusted`, `rejected`
- Flags: `dispute_hold`, `confirmation_overdue_at`
- Derived: `settlement_status` (`not_reported`, `reported`, `partially_confirmed`, `confirmed`, `contested`)
- Derived: `amendment_pending`

| From → To | Actor | Endpoint | Guard / evidence | Rev. | Audit |
|---|---|---|---|---|---|
| (create) → negotiating | Verified buyer / approved aggregator (`deal:propose`) | POST /deals | Related-party block. Neither org restricted. Offer published | — | deal.proposed |
| negotiating → negotiating | Counterparty | POST /deals/{id}/counter | Only on the latest pending version. A new version is created | — | deal.countered |
| negotiating → accepted | Both owners (`deal:accept`) | POST /deals/{id}/accept {version_id, content_hash} | Latest version, not expired, hash matches. **Atomic**: lot locks, availability check, reserve movements, obligations created as `pending`, contacts revealed | via cancel | deal.terms_accepted (×2), deal.accepted |
| negotiating → rejected | Counterparty | POST /deals/{id}/reject | — | N | deal.rejected |
| negotiating → expired | Sys | version `expires_at` passed | — | N | deal.expired |
| negotiating → withdrawn | Proposer | POST /deals/{id}/withdraw | Before the counterparty accepts | N | deal.withdrawn |
| accepted → cancelled | Both (request plus agree) | POST /deals/{id}/cancel-request, /cancel-agree | Before dispatch. Reservation released. Obligations `reversed` (they were never accrued) | N | deal.cancelled |
| accepted → dispatched | Seller | POST /deals/{id}/dispatch {qty_kg, evidence, eway_bill_no?} | Evidence required. E-way bill number required if value ≥ threshold (setting) | N | deal.dispatched |
| dispatched → received | Buyer | POST /deals/{id}/receive {qty_kg, evidence} | — | N | deal.received |
| received → quantity_final | Sys | a determination is created (§9.3) | Determination row exists | N (later changes come only from new determinations) | deal.quantity_final |
| quantity_final → completed | Sys | quality is `accepted` or `adjusted`, **and** settlement is `confirmed` | — | N | deal.completed |
| dispatched, received, quantity_final → voided | Dispute resolution (maker-checker) | via the dispute | Outcome "not delivered" or "rejected goods returned" | N | deal.voided |
| (flag) dispute_hold = true | Sys | a dispute is opened on the deal | Blocks all transitions except evidence and the resolution | — | deal.hold_set |
| (flag) confirmation_overdue_at set | Sys | 7 days after one party's action with no counterpart action | **Opens a determination case only. No status change, no accrual.** | — | deal.confirmation_overdue |

**Amendments:**
- `POST /deals/{id}/amendments` creates a version of kind `amendment`, which makes `amendment_pending` true.
- Both parties then accept it (`/amendments/{vid}/accept`), or either declines it.
- **The previous accepted version stays in force until both have accepted the amendment.**
- Allowed only in `accepted`, `dispatched` or `received` (for example a quality price adjustment).
- Audit events: `deal.amendment_proposed`, `deal.amendment_accepted`, `deal.amendment_declined`.

### 5.14 Offline settlement record (`offline_settlement_records.status`)
States: `reported`, `confirmed`, `contested`, `voided`. Flag: `unconfirmed_overdue` (derived, 7 days).

| From → To | Actor | Endpoint | Guard | Rev. | Audit |
|---|---|---|---|---|---|
| (create) → reported | Payer or payee party | POST /deals/{id}/settlements, POST /collections/{id}/records/{rid}/settlements | Amount > 0, method, date. Optional evidence and reference | — | settlement.reported |
| reported → confirmed | Counterparty | POST /settlements/{id}/confirm | — | N | settlement.confirmed |
| reported → contested | Counterparty | POST /settlements/{id}/contest {counter_reported_amount_paise?, note} | Opens a dispute (category settlement) | — | settlement.contested |
| contested → confirmed / voided | Dispute resolution | via the dispute | — | N | settlement.resolved |
| reported → voided | Reporter | POST /settlements/{id}/withdraw | Before the counterparty acts | N | settlement.withdrawn |

The UI label stays the same in every state: "Offline settlement, reported by {org}. COSMY does not process or hold these funds."

### 5.15 Commission obligation (`commission_obligations.status`, one per deal and side)
States: `pending`, `accrued`, `invoiced`, `due`, `partially_paid`, `paid`, `waived`, `reversed`, `written_off`

Flags: `dispute_hold`, plus derived `overdue` (due and past the invoice due date with a balance above 0), `provisional` (accrued on the undisputed minimum) and `credit_balance` (balance below 0).

| From → To | Actor | Trigger | Ledger effect | Rev. | Audit |
|---|---|---|---|---|---|
| (create) → pending | Sys | deal accepted | none (estimate only) | — | commission.obligation_created |
| pending → reversed | Sys | deal cancelled, rejected or voided before accrual | none | N | commission.reversed |
| pending → accrued | Sys | determination created | `accrual` (+) | — | commission.accrued |
| accrued → accrued | Sys / Finance maker-checker | re-determination, or correction | `reversal` (−) plus a new `accrual` (+), or an `adjustment` (±) | — | commission.adjusted |
| accrued → invoiced | Finance | line added to a draft invoice | none | Y (removed from the draft) | commission.invoiced |
| invoiced → due | Finance | invoice issued | none | — | commission.due |
| due → partially_paid → paid | Finance (record) + second user (verify) | payment allocation verified | `payment` (−) per allocation | via payment_reversal | commission.payment_applied |
| any open state → waived | Finance maker + Super Admin checker | admin action | `waiver` (−) for the full or partial amount (if partial, the status stays put) | N | commission.waived |
| accrued, invoiced, due, partially_paid → reversed | maker-checker / Sys (deal voided) | admin action / dispute outcome | `reversal` (−) of the net accrual. A credit note if invoiced | N | commission.reversed |
| due, partially_paid → written_off | Finance maker + Super Admin checker | admin action (uncollectable) | `write_off` (−) | N | commission.written_off |
| (flag) dispute_hold | Sys | dispute with `affects_commission = true` on this side or deal | none. Excluded from overdue escalation until the SLA is breached | — | commission.hold_set / cleared |

### 5.16 Commission invoice (`commission_invoices.status`)
States: `draft`, `issued`, `partially_paid`, `paid`, `cancelled`. Flag: derived `overdue`.

- `draft → issued`: Finance. It gets a unique invoice number per financial year, and the external accounting reference is recorded.
- `issued → partially_paid → paid`: payment allocations.
- `issued → cancelled`: maker-checker. It needs a credit-note reference if the invoice was already reported for tax, and the lines are released back to `accrued`.
- **There's no editing after issue.** A correction means a cancellation plus a reissue (`replaces_invoice_id`), or a credit note.
- Audit events: `invoice.*`.

### 5.17 Academy refund (`course_payment_refunds.status`)
States: `requested`, `approved`, `rejected`, `processing`, `processed`, `failed`

- `requested → approved | rejected`: the checker (≠ the requester). On `approved`, the enrollment and certificate are suspended immediately.
- `approved → processing`: the system calls the gateway refund API with an idempotency key, which is the refund ID.
- `processing → processed | failed`: the `refund.processed` or `refund.failed` webhook, confirmed by a fetch.
- `failed → processing`: Finance retries.
- On a full refund being processed, the enrollment becomes `refunded` and the certificate `revoked`.

### 5.18 Dispute (`disputes.status`)
States: `open`, `under_review`, `awaiting_party`, `determination_pending`, `resolved`, `appealed`, `closed`, `withdrawn`

Outcome codes (`disputes.outcome`): `upheld`, `rejected`, `adjusted`, `voided`, `insufficient_evidence`

| From → To | Actor | Endpoint | Guard | Rev. | Audit |
|---|---|---|---|---|---|
| (create) → open | Party / Sys (auto: tolerance breach, settlement contest, confirmation overdue) | POST /disputes | Category, subject, description. Sets `sla_due_at` (7 days) | — | dispute.opened |
| open → under_review | Compliance / Finance | POST /admin/disputes/{id}/claim | — | — | dispute.claimed |
| under_review ↔ awaiting_party | Reviewer / party | …/request-info, POST /disputes/{id}/evidence | Party response window (default 5 days) | — | dispute.info_requested / responded |
| under_review → determination_pending | Reviewer (maker) | POST /admin/disputes/{id}/propose {outcome, determination?, evidence_refs[], rationale} | **At least one evidence reference** is required for an outcome other than `insufficient_evidence` | Y (checker returns it) | dispute.determination_proposed |
| determination_pending → resolved | Checker (≠ maker, no COI) | POST /admin/actions/{id}/approve | Re-authentication with 2FA. Executes the effects (determination row, ledger entries, inventory movements) **in one transaction** | via appeal | dispute.resolved |
| resolved → appealed | A party | POST /disputes/{id}/appeal {grounds, evidence} | Within 10 days (B10). Once per party | — | dispute.appealed |
| appealed → closed | Super Admin (not involved before) | POST /admin/disputes/{id}/appeal-decision | Outcome confirmed or changed. A change executes new effects (reversal plus new entries) | N | dispute.appeal_decided |
| resolved → closed | Sys | appeal window expired | — | N | dispute.closed |
| open, under_review, awaiting_party → withdrawn | Raiser | POST /disputes/{id}/withdraw | — | N | dispute.withdrawn |
| (SLA breach) | Sys | `sla_due_at` passed | Escalate to the Super Admin. Commission `dispute_hold` **stays on** while the delay is on COSMY's side. If the *party* misses its response window in `awaiting_party`, the hold on *that party's* obligation is lifted (overdue handling resumes) | — | dispute.sla_breached |

---

## 6. Revised database schema

This section is the v1 §16 schema with every v2 change applied. It replaces v1 §16 in full. Rows marked **[v2]** are new or changed. Status values match §5 exactly.

**Conventions (they apply to every table unless stated otherwise)**
- **Primary keys:** `id UUID` (UUIDv7, sortable), plus `created_at timestamptz NOT NULL DEFAULT now()` and `updated_at timestamptz`. Everything is stored in **UTC** and displayed in **Asia/Kolkata**.
- **Money:** `*_paise BIGINT` with `currency CHAR(3) NOT NULL DEFAULT 'INR'`. No floats anywhere.
- **Quantities:** `NUMERIC(14,3)` with `unit` in (`kg`, `l`). **kg is canonical.** If litres are entered, store `qty_l`, the conversion `density_kg_per_l` (setting, recorded on the row), and the resulting `qty_kg`.
- **Rates:** basis points `INTEGER`, or `NUMERIC(7,4)` for quality percentages.
- **Immutable (INSERT-only)** tables are marked 🔒. The app DB role has no UPDATE or DELETE on them, and a trigger raises an exception on UPDATE or DELETE as defence in depth.
- **Soft delete** is only used on `sites`, `storage_locations` and academy content (`archived_at`). It's never used on financial, deal, collection, audit or verification records.
- **Tenant scope** is shown as **org** (owned by `org_id`), **user**, **platform** (COSMY only) or **public**.
- **Sensitivity:** **S3** is high (KYC, PII, financial), **S2** is confidential business data, **S1** is internal, **S0** is public.
- **[v2] Status columns:** every `status` column has `CHECK (status IN (…))` using the §5 names. Only lifecycle functions in the API write status (P1: an `allowed_transitions` trigger). **Flags** (`dispute_hold`, `confirmation_overdue_at`, `is_duplicate`, `is_provisional`) are separate columns, never status values.
- **[v2] Cached values:** cached balances and quantities are written only inside the same transaction as their ledger or movement row, by a stored function, and checked every night.
- **Idempotency:** the `idempotency_keys` table (key, user_id, endpoint, request_hash, response, expires_at) is unique on (user_id, key).

### Identity and access
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States / validation |
|---|---|---|---|---|---|
| users | Login identities | email (citext), email_verified_at, mobile_e164, mobile_verified_at, password_hash, totp_secret_enc, status, failed_login_count, locked_until, last_login_at | UNIQUE(email). UNIQUE(mobile_e164) where not null. idx(status) | user / S3 | §5.1: `pending_verification, active, locked, suspended, closed` |
| user_sessions | Refresh-token sessions | user_id FK, family_id, refresh_hash, ip, ua_hash, created_at, last_used_at, expires_at, revoked_at, revoke_reason | UNIQUE(refresh_hash). idx(user_id, revoked_at) | user / S3 | rotated on use; reuse revokes the family |
| consents | DPDP consent records | user_id, purpose, notice_version, granted_at, withdrawn_at | idx(user_id, purpose) | user / S2 | append, withdraw |
| roles | Role catalogue | code, scope (`platform`/`org`), org_type (nullable), description | UNIQUE(code) | platform / S1 | seeded |
| permissions | Permission catalogue | code (`deal:accept`) | UNIQUE(code) | platform / S1 | seeded |
| role_permissions | Mapping | role_id, permission_id | PK(role_id, permission_id) | platform / S1 | changed only through migration or maker-checker |
| platform_staff_roles | COSMY staff role grants | user_id, role_id, granted_by, approved_by, granted_at, revoked_at | UNIQUE(user_id, role_id) where revoked_at null | platform / S2 | grant needs approval |

### Organizations and verification
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States / validation |
|---|---|---|---|---|---|
| organizations **[v2]** | Participant businesses (including COSMY Aggregation as its own row, and COSMY operator as `operator`) | org_type (`generator`/`aggregator`/`buyer`/`operator`), subtype, legal_name, trade_name, gstin, pan_enc, pan_hash, udyam_no, fssai_no, address fields, pincode, district, state, lat/lng, status, verification_status, verification_checklist_version, reapply_after, risk_level, coi_flag, beneficial_owner_name, beneficial_owner_pan_hash | **UNIQUE(gstin) WHERE verification_status <> 'rejected' AND status <> 'closed'**. idx(pan_hash), idx(org_type, verification_status), idx(pincode) | org / S3 | status §5.2 (`active, restricted, suspended, closed`). verification_status §5.2 (`draft, pending_review, info_requested, verified, rejected, expired, revoked`) |
| organization_members | Membership and org role | org_id, user_id, role_id, status, invited_by, invited_email, invite_token_hash, invite_expires_at, joined_at, removed_at | UNIQUE(org_id, user_id) where removed_at null. **Partial unique index: one `owner` per org** | org / S2 | `invited → active → removed` |
| sites | Generator pickup sites | org_id, name, address, pincode, lat/lng, contact_name, contact_mobile, est_kg_per_week, frying_oil_per_day_band (`<=50`/`>50`), collection_frequency, assigned_aggregator_org_id | idx(org_id), idx(pincode), idx(assigned_aggregator_org_id) | org / S2 | archived, not deleted |
| generators | Generator profile | org_id PK/FK, agreement_version, agreement_accepted_at | | org / S2 | |
| aggregators **[v2]** | Aggregator profile and capability | org_id PK/FK, capability_status (`none/applicant/approved/restricted/suspended/revoked`), approved_at, approved_application_id, exception_type (`founding`, nullable), certificate_due_by (for founding exceptions), service_pincodes text[], fssai_recognition_ref | GIN(service_pincodes) | org / S2 | derived from the latest `org_capability_grants` row; written only by the capability service |
| buyers | Buyer profile | org_id PK/FK, eligibility_status, requirements_note | | org / S2 | |
| organization_verifications 🔒 **[v2]** | Verification decisions | org_id, decision (`verified/rejected/info_requested/revoked/expired`), checklist_version, checklist jsonb (item, result, evidence_file_id), reason_code, note, reviewer_id, admin_action_id (for revoke), decided_at | idx(org_id, decided_at) | platform / S2 | append-only |
| verification_checklists **[v2]** | Configurable checklists per org type and subtype | org_type, version, items jsonb (doc types, portal checks), counsel_confirmed_at, counsel_ref, status (`draft/active/retired`) | UNIQUE(org_type, version) | platform / S1 | **production verification requires `counsel_confirmed_at` (B14/B15 gate)** |
| documents | KYC and compliance documents | org_id, doc_type, file_id FK files, doc_number, issued_on, expires_on, status (`uploaded/accepted/rejected/expired/superseded`), reviewed_by, reviewed_at, review_note, supersedes_id | idx(org_id, doc_type, status), idx(expires_on) | org / S3 | new upload supersedes; never overwritten |
| files | Stored objects | bucket, object_key, sha256, mime, size_bytes, uploaded_by, purpose, exif_taken_at, scan_status | UNIQUE(object_key). idx(sha256) | per owner / S2–S3 | `pending_scan → clean/quarantined` (scan in P1) |
| document_access_log 🔒 | Who viewed which document and why | file_id, viewer_id, reason_code, viewed_at | idx(file_id) | platform / S2 | (can be merged into audit_logs in the pilot) |
| fraud_flags | Detected anomalies | rule_code, severity, resource_type, resource_id, org_id, details jsonb, status (`open/dismissed/actioned`), handled_by, note | idx(status, severity) | platform / S2 | |

### Aggregator onboarding
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States |
|---|---|---|---|---|---|
| aggregator_applications **[v2]** | Application for aggregator capability | org_id, applicant_user_id, certificate_id FK (nullable only if exception), exception_type (`founding`), exception_admin_action_id, practical_training_status, service_pincodes, storage_summary, vehicles jsonb, declaration_version, status, reason_code, review_note, reviewer_id, admin_action_id, submitted_at, decided_at, reapply_after | Partial UNIQUE(org_id) where status in (`submitted`,`under_review`,`info_requested`,`approval_pending`). `CHECK(certificate_id IS NOT NULL OR exception_admin_action_id IS NOT NULL)` on submit | org / S2 | §5.3 |
| org_capability_grants 🔒 **[v2]** | Capability history | org_id, capability (`aggregator`), action (`approve/restrict/suspend/reinstate/revoke`), resulting_status, application_id, admin_action_id, maker_id, checker_id, reason, at | idx(org_id, at) | platform / S2 | append-only; drives `aggregators.capability_status` |

### Academy
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States / validation |
|---|---|---|---|---|---|
| academy_courses | Course catalogue | slug, title, summary, syllabus, duration_hours, price_paise, gst_mode, price_version, status (`draft/published/archived`), terms_version, refund_policy_version, pass_mark_pct, max_attempts, cooldown_hours | UNIQUE(slug) | public (published) / S0 | price changed by maker-checker; changes bump `price_version` |
| academy_terms_versions **[v2]** | Course terms and refund policy versions | course_id (nullable = global), kind (`course_terms/refund_policy`), version, body, counsel_approved_at, counsel_ref, effective_from | UNIQUE(kind, course_id, version) | public / S0 | **checkout is blocked in production unless the current version has `counsel_approved_at`** |
| academy_course_price_history 🔒 | Price audit | course_id, price_paise, price_version, maker_id, checker_id, effective_at | | platform / S1 | |
| academy_modules | Modules | course_id, position, title | UNIQUE(course_id, position) | public / S0 | |
| academy_lessons | Lessons | module_id, position, type (`text/pdf/video`), body_sanitized, file_id, video_ref, est_minutes, required bool | UNIQUE(module_id, position) | enrolled / S1 | |
| academy_quizzes | Quizzes and assessments | lesson_id or module_id or course_id, is_final, questions_per_attempt, time_limit_min | | enrolled / S1 | |
| academy_questions | Question bank | quiz_id, stem, options jsonb, correct_option_ids (**never serialized to clients**), active | idx(quiz_id, active) | platform / S2 | |
| academy_enrollments **[v2]** | User enrolled in a course | user_id, course_id, status, status_before_suspension, price_paise_snapshot, price_version, course_terms_version_id, refund_policy_version_id, terms_accepted_at, activated_at, completed_at, suspended_at, suspension_reason, revoked_at, revocation_admin_action_id, refunded_at | Partial UNIQUE(user_id, course_id) where status not in (`cancelled`,`refunded`,`revoked`) | user / S2 | §5.6: `pending_payment, active, completed, suspended, revoked, refunded, cancelled` |
| academy_lesson_progress | Lesson progress | enrollment_id, lesson_id, first_opened_at, last_heartbeat_at, video_seconds, completed_at | UNIQUE(enrollment_id, lesson_id) | user / S1 | completion only when the server-side rules pass |
| academy_quiz_attempts | Quiz attempts | enrollment_id, quiz_id, attempt_no, questions_snapshot jsonb, answers jsonb, started_at, deadline_at, submitted_at, score_pct, passed | UNIQUE(enrollment_id, quiz_id, attempt_no) | user / S1 | `in_progress → submitted/expired`; immutable after submit |
| academy_certificates **[v2]** | Issued certificates | enrollment_id UNIQUE, user_id, verification_code UNIQUE, holder_name_snapshot, course_title_snapshot, issued_at, pdf_file_id, pdf_sha256, status, suspended_at, revoked_at, revoke_reason, refund_id FK (nullable), revocation_admin_action_id (nullable) | UNIQUE(verification_code). `CHECK(status <> 'revoked' OR refund_id IS NOT NULL OR revocation_admin_action_id IS NOT NULL)` | public (verify page) / S1 | §5.9: `valid, suspended, revoked` |
| academy_certificate_verifications | Lookup log (abuse detection) | code_tried, found bool, ip_hash, at | idx(at) | platform / S1 | P1 (rate-limit only in the pilot) |
| academy_practical_trainings | Optional field training | enrollment_id, trainer_id, date, result, evidence_file_id | | user / S1 | P1 |

### Course payments (Category A only) [v2]
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States |
|---|---|---|---|---|---|
| course_payment_orders | Our order and the gateway order | enrollment_id, amount_paise, currency, price_version, gateway (`razorpay`), gateway_account (`academy`), gateway_order_id, receipt, purpose (`academy`, CHECK), status, idempotency_key, created_by, expires_at | UNIQUE(gateway_order_id). Partial UNIQUE(enrollment_id) WHERE status in (`created`,`attempted`) | user / S2 | §5.4: `created, attempted, paid, failed, expired, mismatch_review` |
| course_payment_transactions **[v2: mutable through the service; history in events]** | Gateway payment facts | order_id, enrollment_id, gateway_payment_id, amount_paise, currency, method (informational), status, refunded_amount_paise, is_duplicate, gateway_fee_paise, gateway_tax_paise, captured_at | UNIQUE(gateway_payment_id). `CHECK(refunded_amount_paise BETWEEN 0 AND amount_paise)` | user / S2 | §5.5: `authorized, captured, failed, partially_refunded, refunded, disputed` |
| course_payment_status_events 🔒 **[v2]** | Status history for orders and transactions | subject (`order`/`transaction`), subject_id, from_status, to_status, source (`verify_endpoint/webhook/reconcile/admin`), gateway_event_id, admin_action_id, at | idx(subject, subject_id, at) | platform / S2 | append-only |
| course_payment_refunds **[v2]** | Refunds | transaction_id, amount_paise, reason_code, note, requested_by, admin_action_id, approved_by, gateway_refund_id, status, processed_at, failure_reason | UNIQUE(gateway_refund_id). `CHECK(approved_by <> requested_by)`. Cumulative limit enforced with a `FOR UPDATE` lock on the transaction | platform / S2 | §5.17: `requested, approved, rejected, processing, processed, failed` |
| gateway_webhook_events 🔒 (processing columns updatable) | Raw received events | gateway, gateway_account, event_id, event_type, signature_valid, purpose_tag, payload jsonb, received_at, processed_at, process_status (`received/processed/ignored/failed`), error | UNIQUE(gateway, event_id) | platform / S2 | events without `purpose_tag = academy` are stored as `ignored` and alerted |

### Collections and inventory
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States / validation |
|---|---|---|---|---|---|
| collection_requests **[v2]** | Generator asks for a pickup | generator_org_id, site_id, est_qty, unit, uco_type, preferred_date, window, instructions, aggregator_org_id (current route), status, status_before_dispute, confirmation_overdue_at, cancelled_reason | idx(aggregator_org_id, status), idx(generator_org_id, status), idx(preferred_date) | org (generator and routed aggregator) / S2 | §5.10: `requested, accepted, scheduled, in_progress, collected, confirmed, disputed, voided, cancelled, no_show`. `est_qty > 0` and ≤ 5000 kg (setting) |
| collection_request_routes 🔒 **[v2]** | Routing and decline history | request_id, aggregator_org_id, action (`routed/declined/rerouted`), actor_id, reason, at | idx(request_id) | org / S2 | append-only |
| collection_assignments **[v2]** | Agent and time slot | request_id, agent_user_id, vehicle_no, scheduled_start, scheduled_end, status, assigned_by, replaced_by_id | Partial UNIQUE(request_id) where status = `active` | org / S2 | `active → completed / reassigned / cancelled / no_show` |
| collection_records 🔒 **[v2]** | What was actually collected | assignment_id, request_id, qty_kg, qty_l, density, measurement_method, scale_ref, scale_stamping_ref, quality jsonb (colour, water, debris, smell, tpc_pct), contamination bool, lat, lng, gps_accuracy_m, client_submitted_at, server_received_at, agent_user_id, supersedes_id, supersede_reason, created_by_dispute_id, idempotency_key | UNIQUE(idempotency_key). UNIQUE(supersedes_id) (a record can be superseded only once) | org / S2 | no status column; record status is **derived** (§5.10). `qty_kg > 0` |
| collection_confirmations 🔒 | Generator and aggregator confirmations | record_id, party (`generator/aggregator`), decision (`confirm/dispute`), user_id, at, note | UNIQUE(record_id, party) | org / S2 | |
| collection_record_voids 🔒 **[v2]** | Voided records | record_id UNIQUE, dispute_id, admin_action_id, reason, at | | org / S2 | |
| collection_evidence | Evidence files | record_id, file_id, kind (`scale_photo/container/weighbridge/signature`) | idx(file_id). Duplicate-hash flag through `files.sha256` | org / S2 | at least one `scale_photo` required |
| storage_locations | Aggregator storage | org_id, name, address, pincode, capacity_kg, ownership | idx(org_id) | org / S2 | archive only |
| inventory_lots **[v2]** | Stock unit | org_id, lot_code, storage_location_id, uco_grade, quality jsonb, qty_received, qty_reserved, qty_sold, qty_adjusted, qty_returned_in, qty_available, status, parent_lot_ids uuid[] | UNIQUE(org_id, lot_code). `CHECK(qty_available >= 0 AND qty_reserved >= 0)`, `CHECK(qty_available = qty_received + qty_returned_in - qty_reserved - qty_sold - qty_adjusted)` | org / S2 | §5.11: `active, quarantined, depleted, closed`; quantities changed only by `inv_apply_movement()` |
| inventory_movements 🔒 **[v2]** | Inventory ledger | lot_id, type (`receipt/reserve/release/dispatch/return_in/adjust_loss/adjust_gain/transfer_out/transfer_in/split/merge`), qty_kg, collection_record_id, deal_item_id, dispute_id, reason, evidence_file_id, admin_action_id, actor_id, at | idx(lot_id, at). UNIQUE(collection_record_id) where type = `receipt`. Receipt allowed only if the record's derived status is `confirmed` | org / S2 | adjustments above the threshold need `admin_action_id` |

### Marketplace and DealPass
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States / validation |
|---|---|---|---|---|---|
| marketplace_offers | Published availability | seller_org_id, lot_id, qty_offered, min_order_kg, indicative_price_paise_per_kg, quality jsonb, delivery_terms, district, valid_until, status | idx(status, district) | public to verified buyers (masked) / S2 | `draft → published → paused/expired/closed`; `qty_offered ≤ lot.qty_available` checked at publish |
| buyer_requirements | Buyer demand (P1) | buyer_org_id, qty_kg, quality_min jsonb, price_max, districts, valid_until, status | | public to approved aggregators / S2 | P1 |
| deal_passes **[v2]** | Deal identity and status | deal_code, buyer_org_id, seller_org_id, aggregator_org_id, offer_id, current_version_id, accepted_version_id, status, quality_status, dispute_hold bool, confirmation_overdue_at, settlement_status (cached, derived), current_determination_id, final_qty_kg (cached), accepted_at, dispatched_at, received_at, quantity_final_at, completed_at | UNIQUE(deal_code). idx(buyer_org_id, status), idx(seller_org_id, status). `CHECK(buyer_org_id <> seller_org_id)` | org (both parties) / S2 | §5.13: status `negotiating, accepted, dispatched, received, quantity_final, completed, rejected, expired, withdrawn, cancelled, voided`; quality_status `pending, accepted, disputed, adjusted, rejected` |
| deal_versions 🔒 | Immutable terms | deal_id, version_no, proposed_by_org_id, proposed_by_user_id, terms jsonb (specs, delivery, dates), qty_kg, tolerance_bps, price_paise_per_kg, taxable_value_paise, gst_fields jsonb, buyer_commission_rule_snapshot jsonb, seller_commission_rule_snapshot jsonb, est_buyer_commission_paise, est_seller_commission_paise, expires_at, content_hash, kind (`proposal/counter/amendment`) | UNIQUE(deal_id, version_no) | org / S2 | `qty_kg > 0`; price within the configured sanity band. **[v2]** `kind` adds `amendment`; version state (pending/accepted/superseded/expired/rejected) is **derived** from confirmations |
| deal_confirmations 🔒 **[v2]** | Each party action | deal_id, deal_version_id, org_id, user_id, type (`terms_accept/terms_reject/withdraw/dispatch/receipt/quantity_confirm/quality_accept/quality_dispute/cancel_request/cancel_agree/amendment_accept/amendment_decline`), confirmed_values jsonb, content_hash_seen, terms_version, ip, ua_hash, at | idx(deal_id, type). UNIQUE(deal_version_id, org_id, type) | org / S2 | |
| deal_items | Lot allocations | deal_id, deal_version_id, lot_id, qty_kg, reserve_movement_id, dispatch_movement_id | idx(lot_id) | org / S2 | sum = version qty_kg |
| deal_quantity_determinations 🔒 **[v2]** | The only basis for commission accrual | deal_id, method (`tolerance_rule/mutual_agreement/undisputed_minimum/admin_determination/dispute_resolution/appeal_outcome/return`), final_qty_kg, dispatched_qty_kg, received_qty_kg, is_provisional, evidence_refs uuid[], rationale, dispute_id, admin_action_id, supersedes_id, at | UNIQUE(supersedes_id). idx(deal_id, at). `CHECK(method NOT IN ('admin_determination','dispute_resolution','appeal_outcome') OR admin_action_id IS NOT NULL)` | org / S2 | append-only; the current one is `deal_passes.current_determination_id` |
| offline_settlement_records **[v2]** | Category B (and generator payouts) | context (`deal`/`collection`), deal_id or collection_record_id, payer_org_id, payee_org_id, reported_amount_paise, currency, method (informational: UPI/NEFT/RTGS/IMPS/cheque/cash/other), reference_no, settled_on, reported_by_org_id, reported_by_user_id, evidence_file_id, status, counter_reported_amount_paise, counterparty_user_id, counterparty_acted_at, dispute_id | idx(deal_id), idx(collection_record_id), **idx(payer_org_id, reference_no)**, non-unique. A duplicate reference raises a fraud flag rather than blocking | org / S2 | §5.14: `reported, confirmed, contested, voided`; **no FK or code path to any gateway table** |

### Commission (Category C) [v2]
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States / validation |
|---|---|---|---|---|---|
| commission_rules | Versioned rules | side (`buyer/seller`), scope (`default/org/deal`), org_id, basis (`taxable_value_excl_gst`), rate_bps, min_paise, max_paise, gst_rate_bps, sac_code, effective_from, effective_to, status (`draft/pending_approval/active/retired`), admin_action_id | Exclusion constraint: no overlapping active rules for the same (side, scope, org) | platform / S2 | maker-checker to activate |
| commission_obligations **[v2]** | One per deal × side | deal_id, side, obligor_org_id, rule_snapshot jsonb, status, dispute_hold bool, accrued_paise (cache), balance_paise (cache), active_invoice_line_id | **UNIQUE(deal_id, side)**. idx(obligor_org_id, status) | org (obligor) / S2 | §5.15: `pending, accrued, invoiced, due, partially_paid, paid, waived, reversed, written_off`; caches written only by `commission_post_entry()` |
| commission_ledger 🔒 **[v2]** | Receivable ledger (source of truth) | obligation_id, deal_id, side, obligor_org_id, entry_type (`accrual/adjustment/reversal/waiver/write_off/payment/payment_reversal/credit_refund`), amount_paise (signed: + increases the receivable), currency, gst_paise, basis_paise, determination_id, reverses_entry_id, allocation_id, admin_action_id, reason_code, note, at | **UNIQUE(obligation_id, determination_id) WHERE entry_type = 'accrual'**. UNIQUE(allocation_id) WHERE entry_type IN ('payment','payment_reversal'). UNIQUE(reverses_entry_id). `CHECK(entry_type NOT IN ('adjustment','waiver','write_off','credit_refund') OR admin_action_id IS NOT NULL)` | org (obligor read) / S2 | balance = sum(amount_paise) |
| commission_invoices **[v2]** | COSMY invoices | org_id, fy, invoice_no, invoice_date, due_date, subtotal_paise, gst_paise, total_paise, currency, status, external_ref, pdf_file_id, replaces_invoice_id, credit_note_ref, cancel_admin_action_id, issued_by | UNIQUE(fy, invoice_no) (gapless sequence per fy) | org / S2 | §5.16: `draft, issued, partially_paid, paid, cancelled`; overdue is derived |
| commission_invoice_lines **[v2]** | One line per obligation | invoice_id, obligation_id, amount_paise, gst_paise, status (`active/released`) | **Partial UNIQUE(obligation_id) WHERE status = 'active'** (no duplicate invoicing) | org / S2 | released when its invoice is cancelled |
| commission_payments **[v2]** | Money received by COSMY | payer_org_id, amount_paise, currency, received_on, method, bank_reference, evidence_file_id, recorded_by, verified_by, status (`recorded/verified/rejected/reversed`), unallocated_paise (cache) | UNIQUE(payer_org_id, bank_reference, received_on). **`CHECK(verified_by IS NULL OR verified_by <> recorded_by)`** | org / S2 | only `verified` payments can be allocated |
| commission_payment_allocations 🔒 **[v2: P0]** | Payment to invoice (and its lines) | payment_id, invoice_id, invoice_line_id, amount_paise, reverses_allocation_id, at | Sum per payment ≤ payment amount, and sum per line ≤ line balance (locked check) | org / S2 | each allocation produces exactly one ledger `payment` entry |

### Disputes, notifications, audit, admin, settings
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States |
|---|---|---|---|---|---|
| disputes **[v2]** | Disputes on any object | subject_type (`deal/collection/settlement/commission/course_payment`), subject_id, category (`quantity/quality/non_delivery/non_response/settlement/commission_calculation/commission_rate/collection_quantity/course_payment/other`), affects_commission bool, affected_sides text[], raised_by_org_id, raised_by_user_id, description, status, outcome (`upheld/rejected/adjusted/voided/insufficient_evidence`), outcome_rationale, evidence_refs uuid[], sla_due_at, party_response_due_at, assigned_to, admin_action_id, resolved_at, appeal_deadline | idx(status, sla_due_at), idx(subject_type, subject_id) | org (parties) / S2 | §5.18: `open, under_review, awaiting_party, determination_pending, resolved, appealed, closed, withdrawn` |
| dispute_evidence 🔒 | Evidence and comments | dispute_id, org_id, user_id, file_id, comment, at | idx(dispute_id) | org / S2 | |
| dispute_appeals 🔒 **[v2]** | Appeals | dispute_id, appellant_org_id, grounds, evidence_refs, decided_by, decision (`upheld_original/changed`), new_admin_action_id, decided_at | UNIQUE(dispute_id, appellant_org_id) (one per party) | org / S2 | decider ≠ the original maker or checker (enforced in the service, recorded) |
| notifications | In-app and email | user_id, type, payload jsonb, channel, sent_at, read_at, status, attempts | idx(user_id, read_at) | user / S1 | |
| audit_logs 🔒 | See v1 §14.7 (fields unchanged) | | idx(resource_type, resource_id), idx(actor_user_id, occurred_at), idx(occurred_at) | platform / S2 | INSERT only |
| admin_actions | Maker-checker requests | action_type, target_type, target_id, payload jsonb, reason, maker_id, maker_at, checker_id, checker_at, decision (`pending/approved/rejected/expired`), executed_at | `CHECK(maker_id <> checker_id)`. idx(decision) | platform / S2 | `pending → approved (executes) / rejected / expired (72h)` |
| system_settings | Configuration and feature flags | key, value jsonb, updated_by, version | UNIQUE(key) | platform / S1 | sensitive keys (commission defaults, refund window) through admin_actions |
| idempotency_keys | API idempotency | user_id, key, endpoint, request_hash, response_status, response_body, expires_at | UNIQUE(user_id, key) | user / S1 | 24h TTL |

**Can be deferred [v2]:** `buyer_requirements`, `academy_certificate_verifications`, `academy_practical_trainings`, `document_access_log` (use audit_logs), separate `generators`/`buyers` profile tables (columns can live on `organizations`), field-level encryption beyond PAN, and the `allowed_transitions` trigger. **No longer deferred:** `commission_payment_allocations` (P0).

**Release mapping:** Release A needs every table except the Academy and course-payment groups, `academy_terms_versions` and `aggregator_applications.certificate_id` enforcement (founding exceptions only). Release B adds those.

**[v2] ER additions (new and changed relationships)**

```mermaid
erDiagram
  deal_passes ||--o{ deal_quantity_determinations : "determined by"
  deal_quantity_determinations ||--o{ commission_ledger : "accrual basis"
  deal_passes ||--|{ commission_obligations : "buyer side, seller side"
  commission_obligations ||--o{ commission_ledger : entries
  commission_obligations ||--o| commission_invoice_lines : "active line"
  commission_invoices ||--o{ commission_invoice_lines : has
  commission_payments ||--o{ commission_payment_allocations : allocated
  commission_payment_allocations ||--|| commission_ledger : "payment entry"
  commission_invoice_lines ||--o{ commission_payment_allocations : receives
  disputes ||--o{ dispute_appeals : "appealed by"
  disputes ||--o{ deal_quantity_determinations : produces
  admin_actions ||--o{ deal_quantity_determinations : approves
  collection_requests ||--o{ collection_request_routes : routing
  collection_records ||--o| collection_record_voids : "voided by"
  course_payment_transactions ||--o{ course_payment_status_events : history
  academy_terms_versions ||--o{ academy_enrollments : "accepted"
  course_payment_refunds ||--o| academy_certificates : "revokes"
  verification_checklists ||--o{ organization_verifications : "used in"
```

---

## 7. Revised API specification

The **global rules from v1 §17 still apply**: base path, server-owned fields, idempotency, error model, and admin isolation. Endpoint names below match the §5 transitions exactly. Modules not listed here (auth, organization profile, files) are unchanged from v1.

**[v2] Additional global rules**
- Every state-changing endpoint maps to exactly one §5 transition. It returns `409 INVALID_STATE_TRANSITION` if the current state doesn't allow it, and `423 ON_HOLD` if `dispute_hold` blocks it.
- Every admin endpoint with a financial, capability or inventory effect **creates an `admin_actions` request** (maker) and returns `202 {admin_action_id}`. The effect runs only on `POST /admin/actions/{id}/approve` by a checker. The checker must not be the maker, must re-authenticate with 2FA, and must have no COI with the parties.
- Bodies **never** include amounts the server computes: commission, base, price on accept, or refund maximum. A refund amount is requested, then validated on the server against the refundable remainder.

### 7.1 Collections
| Method | Endpoint | Transition / purpose | Permission | Idem | Key validation / errors |
|---|---|---|---|---|---|
| POST | /collections | → requested | Verified generator `collection:request` | ✓ | 422 ORG_NOT_VERIFIED. Site must belong to the org |
| POST | /collections/{id}/accept | requested → accepted | Routed aggregator `collection:manage` | — | 403 if not routed to this org |
| POST | /collections/{id}/decline | reroute (stays requested) | Routed aggregator | — | Reason required |
| POST | /collections/{id}/schedule | accepted / no_show → scheduled | Aggregator | ✓ | Body `{slot_start, slot_end, agent_user_id, vehicle_no}`. Agent must be an active `collection_agent` member |
| POST | /collections/{id}/reassign | scheduled → scheduled | Aggregator | ✓ | New agent |
| POST | /collections/{id}/start | scheduled → in_progress | Assigned agent | — | |
| POST | /collections/{id}/no-show | scheduled / in_progress → no_show | Assigned agent | ✓ | Note or photo |
| POST | /collections/{id}/records | in_progress → collected | Assigned agent / aggregator owner | ✓ (required) | kg > 0. At least one scale_photo file_id. A duplicate photo hash raises a flag but isn't blocked |
| POST | /collections/{id}/records/{rid}/aggregator-confirm | review step (precondition for the generator's confirm) | Aggregator owner or staff | ✓ | |
| POST | /collections/{id}/records/{rid}/supersede | correction before generator confirmation | Aggregator owner | ✓ | Reason. 409 if already confirmed |
| POST | /collections/{id}/records/{rid}/confirm | collected → confirmed | Generator `collection:confirm` | ✓ | Requires the aggregator-confirm |
| POST | /collections/{id}/records/{rid}/dispute | collected → disputed (opens a dispute) | Generator | ✓ | Reason |
| POST | /collections/{id}/cancel | requested / accepted / scheduled → cancelled | Generator or aggregator | — | Reason |
| POST | /admin/collections/{id}/route | dispatch routing | COSMY ops `collection:route` | — | Writes a route row |
| GET | /orgs/{id}/exports/uco-disposal.csv | FSSAI-format disposal register | Generator owner | — | Columns per §10.3 |

### 7.2 Inventory and offers
These are unchanged from v1, with the following v2 changes:
- `POST /lots/{id}/receive` rejects records whose derived status isn't `confirmed` (`422 RECORD_NOT_CONFIRMED`).
- `POST /lots/{id}/quarantine` and `/release` are added (§5.11).
- `POST /lots/{id}/close` is added (requires zero available and zero reserved).
- Adjustments above the threshold return `202 {admin_action_id}`.

### 7.3 DealPass
| Method | Endpoint | Transition | Permission | Idem | Request → response / errors |
|---|---|---|---|---|---|
| POST | /deals | → negotiating | `deal:propose` | ✓ | `{offer_id, qty_kg, price_paise_per_kg, terms}` → `201 {deal_id, version_id, content_hash, est_commission:{buyer, seller}}`. 422 RELATED_PARTY / ORG_RESTRICTED |
| POST | /deals/{id}/counter | negotiating → negotiating | `deal:propose` (counterparty) | ✓ | 409 VERSION_CONFLICT if not on the latest version |
| POST | /deals/{id}/accept | negotiating → accepted (when both have accepted) | `deal:accept` | ✓ | `{version_id, content_hash}`. 409 VERSION_CONFLICT / INSUFFICIENT_QUANTITY. 410 VERSION_EXPIRED |
| POST | /deals/{id}/reject · /withdraw | → rejected / withdrawn | party / proposer | — | |
| POST | /deals/{id}/cancel-request · /cancel-agree | accepted → cancelled | parties | ✓ | 409 after dispatch |
| POST | /deals/{id}/dispatch | accepted → dispatched | seller | ✓ | `{qty_kg, evidence_file_ids[], eway_bill_no?}`. 422 EWAY_BILL_REQUIRED |
| POST | /deals/{id}/receive | dispatched → received | buyer | ✓ | `{qty_kg, evidence_file_ids[]}`. The server then evaluates tolerance and creates a `tolerance_rule` determination, or opens a quantity dispute (plus a provisional determination if B6 is approved) |
| POST | /deals/{id}/quantity/confirm | creates a `mutual_agreement` determination when both confirm the same figure | parties | ✓ | `{qty_kg}`. Used to settle a quantity dispute by agreement |
| POST | /deals/{id}/quality/accept | quality_status → accepted | buyer | ✓ | |
| POST | /deals/{id}/quality/dispute | quality_status → disputed (opens a dispute) | buyer | ✓ | Reason, evidence |
| POST | /deals/{id}/amendments | proposes an amendment version | party | ✓ | Allowed in accepted / dispatched / received |
| POST | /deals/{id}/amendments/{vid}/accept · /decline | amendment in force / declined | counterparty | ✓ | Hash check |
| GET | /deals/{id}, /deals/{id}/versions, /deals/{id}/determinations, /deals/{id}/statement.pdf | read | parties | — | The statement includes determinations and the offline-settlement label |

### 7.4 Offline settlement
| Method | Endpoint | Transition | Permission | Idem |
|---|---|---|---|---|
| POST | /deals/{id}/settlements · /collections/{id}/records/{rid}/settlements | → reported | payer or payee party | ✓ |
| POST | /settlements/{id}/confirm | reported → confirmed | counterparty | ✓ |
| POST | /settlements/{id}/contest | reported → contested (opens a dispute) | counterparty, `{counter_reported_amount_paise?, note}` | ✓ |
| POST | /settlements/{id}/withdraw | reported → voided | reporter (before the counterparty acts) | — |

### 7.5 Disputes (participant)
| Method | Endpoint | Transition | Permission | Idem |
|---|---|---|---|---|
| POST | /disputes | → open | party to the subject | ✓ |
| POST | /disputes/{id}/evidence | awaiting_party → under_review (if it's a response) | party | ✓ |
| POST | /disputes/{id}/withdraw | → withdrawn | raiser | — |
| POST | /disputes/{id}/appeal | resolved → appealed | party (once, within the window) | ✓ |

### 7.6 Commission (participant)
| Method | Endpoint | Purpose | Permission |
|---|---|---|---|
| GET | /commission/obligations?status | My org's obligations, per deal and side, with status, balance and hold flag | owner / finance staff |
| GET | /commission/statement?from&to | Ledger entries, invoices, payments, credit balance | owner / finance staff |
| GET | /commission/invoices/{id}/pdf, /commission/payments/{id}/receipt.pdf | Documents | obligor org |

### 7.7 Admin (platform roles; financial and capability effects go through `admin_actions`)
| Method | Endpoint | Purpose | Maker permission → checker |
|---|---|---|---|
| GET | /admin/actions?mine_to_approve | Maker-checker inbox | any staff |
| POST | /admin/actions/{id}/approve · /reject | Checker decision (2FA re-authentication) | per action type |
| POST | /admin/orgs/{id}/verification | verified / rejected / info_requested | `verify:org` (no checker; revoke needs one) |
| POST | /admin/orgs/{id}/revoke-verification | → admin_action | `verify:org` → Super Admin |
| POST | /admin/aggregator-applications/{id}/claim · /request-info · /recommend-approve · /reject | §5.3 | `aggregator:review` → Super Admin (approve) |
| POST | /admin/aggregators/{org}/exception | Founding exception (B13) | `aggregator:review` → Super Admin |
| POST | /admin/aggregators/{org}/restrict · /suspend · /reinstate · /revoke | Capability | `aggregator:review` (restrict: no checker; others → Super Admin) |
| POST | /admin/disputes/{id}/claim · /request-info · /propose | §5.18 | `dispute:resolve` → `dispute:resolve:approve` |
| POST | /admin/disputes/{id}/appeal-decision | appealed → closed | `dispute:appeal:decide` (Super Admin, not involved before) |
| POST | /admin/commission/rules | Create a rule → admin_action | `finance:commission` → Super Admin |
| POST | /admin/commission/obligations/{id}/correct · /waive · /reverse · /write-off | S6, S7 | `finance:commission` → Super Admin |
| POST | /admin/commission/invoices (draft) · /{id}/add-lines · /{id}/issue · /{id}/cancel | §5.16 (cancel → admin_action) | `finance:commission` |
| POST | /admin/commission/payments · /{id}/verify · /{id}/reject · /{id}/allocate · /{id}/reverse | Receipts | record `finance:commission`. Verify needs `finance:payment:verify` and verifier ≠ recorder. Reverse → admin_action |
| POST | /admin/academy/refunds `{transaction_id, amount_paise, reason_code, note}` | Refund request → admin_action | `finance:refund` → Super Admin / second Finance user |
| POST | /admin/academy/payments/{id}/reconcile | Re-fetch from the gateway | `finance:payments` |
| POST | /admin/academy/payments/{id}/resolve-mismatch | mismatch_review → paid / refund | `finance:payments` → checker |
| POST | /admin/academy/enrollments/{id}/suspend · /reinstate · /revoke | §5.6 (revoke → admin_action) | `academy:enrollment` → Super Admin |
| POST | /admin/academy/certificates/{id}/suspend · /reinstate · /revoke | §5.9 (revoke → admin_action) | `academy:certificate` → Super Admin |
| POST | /admin/academy/courses/{id}/price | Price change → admin_action | `academy:manage` → Finance / Super Admin |
| POST | /admin/academy/terms-versions | New terms or refund version (`counsel_ref` required to activate) | `academy:manage` → Super Admin |
| POST | /admin/settings/verification-checklists | New checklist version (`counsel_ref` required to activate) | `compliance:manage` → Super Admin |
| GET | /admin/reports/{name}.csv | Reports (financial buckets kept separate) | `reports:read` / `finance:*` |

**Academy participant endpoints:** unchanged from v1, except that `POST /academy/courses/{id}/checkout` returns `422 TERMS_NOT_APPROVED` in production if the current terms or refund version isn't counsel-approved.

---

## 8. Revised Academy architecture (Release B)

The v1 §7 content model and certificate wording still apply. The changes and controls below are marked **P0** (essential before Academy launch) or **Later** (P1/P2).

| Control | Design | Priority |
|---|---|---|
| Enrollment only after server-side verification | The order is priced by the server (`academy_courses.price_paise` at `price_version`). Activation needs (a) a valid checkout signature (HMAC of `order_id|payment_id` with the key secret) **and** (b) a server fetch of the payment showing `captured` with an exact match on amount, currency and order, **or** a verified webhook (HMAC over the raw body with the webhook secret) followed by the same fetch. Redirects, client callbacks and screenshots are ignored | P0 |
| Dedicated gateway scope | A separate Razorpay account, or at least a dedicated webhook endpoint and secret, used **only** for the Academy. Every order carries `notes.purpose = "academy"` and `notes.cpo_id`. An event without that purpose, or with an unknown order, is stored as `ignored` and alerted. Only `academy-payments` can import the SDK (lint rule) | P0 |
| Duplicate and idempotent processing | Unique `gateway_webhook_events(gateway, event_id)`. Unique `gateway_payment_id`. Conditional activation `WHERE status = 'pending_payment'`. `Idempotency-Key` on checkout and verify. A second capture for the same enrollment is flagged `is_duplicate` and an auto refund request goes to Finance | P0 |
| Reconciliation | A job every 15 minutes picks up orders over 30 minutes old that aren't paid, fetches them from the gateway and applies the result. A nightly comparison runs between captured payments and active enrollments, and between enrollments and payments; any difference raises an alert. Settlement-report import is Later | P0 / Later |
| Course completion ≠ approval | The certificate is a prerequisite input to an application. Approval is a separate maker-checker `org_capability_grant`. The capability is never changed by the Academy module | P0 |
| Suspension and revocation policy | **Enrollment:** suspended on a payment dispute, on refund approval, or by an admin with a reason. Revoked (terminal) for fraud or breach, with maker-checker. **Certificate:** suspended alongside the enrollment. Revoked on a processed full refund (automatically, linked to the refund) or by maker-checker. **Aggregator capability is unaffected automatically**; Compliance gets a task to review it | P0 |
| Content protection | Lessons are served only to `active` or `completed` enrollments. Signed URLs last 5 minutes. PDFs are watermarked with the student's name and email on download. Video uses a provider with signed playback (Later; the pilot uses private signed files). Content can still be screen-recorded (a stated residual risk) | P0 (signed and watermarked) / Later (DRM-lite video) |
| Quiz answer protection | Correct answers are stored in `academy_questions.correct_option_ids` and are **never** serialized; a response-schema test asserts this. Each attempt stores the snapshot of questions and option order it was served. The server scores it | P0 |
| Progress, pass mark, attempts, cooldown | All enforced on the server in transactions. Attempts are counted with `SELECT … FOR UPDATE` on the enrollment row. Pass mark, max attempts and cooldown come from `academy_courses` (settings, B12) | P0 |
| Lesson completion spoofing | A minimum read time per text or PDF lesson. Video heartbeats must be monotonic and fit wall-clock time. These deter, but don't prove, that the student studied | P0 (basic) |
| Account sharing | One active session family per user for Academy content (Later), concurrent-session alerts (Later), and the watermark (P0) | P0 / Later |
| Certificate verification exposes minimum data | `/public/certificates/verify/{code}` returns only the holder's name, course title, issue date and status. Codes are random 16-character Crockford base32. Rate limit 30/min/IP. No search by name | P0 |
| Certificate forgery | The QR code links to the live verification page. A SHA-256 hash of the issued PDF is stored. The verification page is the authority, not the PDF | P0 |
| Versioned, legally reviewed terms | `academy_terms_versions` (course terms, refund policy) with `counsel_approved_at`. **Checkout is blocked in production unless the current versions are counsel-approved** (launch gate). The enrollment stores the accepted versions and the time | P0 |
| Admin can't issue certificates arbitrarily | No manual-issue endpoint in the pilot. A manual issue (Later) would need maker-checker plus a reason | P0 |
| Course fee changes | Price change needs Academy Admin maker plus Finance or Super Admin checker. It's versioned, and existing orders keep their snapshot | P0 |
| Refunds | Maker-checker. Partial refunds allowed up to the remaining amount (locked check). Access is suspended on approval. A full refund revokes the certificate. Refund parameters come from B12 | P0 |
| Analytics | Counts (enrolments, paid, completed, pass rate, refunds, net revenue) in P0. Funnels Later | P0 / Later |

---

## 9. Revised financial and commission architecture

### 9.1 The three categories (reconfirmed, enforced in schema, code, UI and reports)
- **A. Academy fees** go online through the Academy-only gateway and are COSMY revenue. Tables: `course_payment_*`, `gateway_webhook_events`. Module: `academy-payments`.
- **B. Buyer-seller UCO settlement** happens **offline**, directly between the parties. COSMY doesn't process, hold or route these funds. Table: `offline_settlement_records`, which has **no foreign key or code path to any gateway table or SDK**. Module: `settlements`.
- **C. COSMY commissions** (buyer side and seller side, independent) are receivables. They're collected **outside** the deal settlement (bank or UPI transfer to COSMY's account, recorded by Finance). Tables: `commission_*`. Module: `commission`. **The Academy gateway is never used for commission** unless a separately approved, legally reviewed model is added later.

**Reports keep separate buckets:**
- Academy gross revenue, refunds, gateway fees and net settlement
- Gross deal value facilitated, labelled "not COSMY revenue"
- Commission accrued, invoiced, collected and outstanding

### 9.2 Calculation (pending B2, B3)
- `base_paise = round_half_up(final_qty_kg × price_paise_per_kg)`, using the price from the version in force, **excluding GST** (B3).
- `commission_paise(side) = clamp(round_half_up(base_paise × rate_bps(side) / 10000), min(side), max(side))`
- GST on commission is computed on the invoice, using the rate and SAC that the CA confirms. It's stored separately from the commission amount.
- The rule is snapshotted onto each deal version. Later rule changes never alter existing deals.
- All arithmetic uses integer paise and NUMERIC quantities. One function does it (`calcCommission`), covered by golden tests.

### 9.3 Final Quantity Determination and exact outcomes for the eight scenarios

**The determination record** (`deal_quantity_determinations`, append-only) is the **only** basis for accrual. It contains:
- `method`: `tolerance_rule`, `mutual_agreement`, `undisputed_minimum` (provisional), `admin_determination`, `dispute_resolution` or `appeal_outcome`
- `final_qty_kg`, plus the inputs: dispatched kg, received kg and any agreed figures
- `evidence_refs[]`, `admin_action_id` (for admin methods), `supersedes_id`, `is_provisional`

**The ledger rule:** for each obligation, the **current** determination defines the target accrued amount. When a new determination supersedes an old one, the ledger writes a `reversal` of the previous net accrual, then a new `accrual`. Both reference the new determination, so the history is fully traceable.

**No accrual ever happens because a deadline passed.** Deadlines only open cases and send reminders.

| # | Scenario | Exact handling | Ledger entries | Final status |
|---|---|---|---|---|
| **S1** | One party confirms delivery (or records receipt). The other stays silent | Day 0: the action is recorded. Reminders go out on days 2 and 5. Day 7: the `confirmation_overdue_at` flag is set and a dispute of category `non_response` opens automatically, assigned to Compliance. The silent party gets 5 more days to respond with evidence. Compliance (maker) reviews the dispatch evidence, receipt evidence, weighbridge slip, e-way bill and any messages, then proposes either a determination (`admin_determination`, with evidence refs) or `insufficient_evidence`. The checker approves. The appeal window is 10 days | On an approved determination, one `accrual` per side. On `insufficient_evidence`, nothing | With a determination: deal `quantity_final`, obligations `accrued`, and the silent party's obligation marked "determined" in the UI. With insufficient evidence: the deal stays `received` (or `dispatched`), the obligation stays `pending`, the dispute escalates to the Super Admin and counsel, and Compliance may restrict the silent org |
| **S2** | Buyer and seller report different quantities | **Within tolerance (B7):** a `tolerance_rule` determination is created right away, using the B7 figure. **Outside tolerance:** a `quantity` dispute opens automatically. If B6 is approved, a **provisional** `undisputed_minimum` determination is created at min(dispatched, received). The parties can then agree a figure (both confirm, giving `mutual_agreement`), or Compliance decides (`dispute_resolution`, maker-checker) | Within tolerance: `accrual`. Outside with B6: provisional `accrual` on the minimum, then at resolution `reversal` plus a new `accrual` on the final figure. Outside without B6: nothing until resolution | `quantity_final` after resolution. The obligation is `accrued` (`provisional` flag until resolved), and the hold is set on both sides while the dispute is open |
| **S3** | Quantity accepted, quality disputed | The quantity is final (determination as S2). `quality_status = disputed` and a dispute of category `quality` opens, with `affects_commission = true`. Possible outcomes: **(a) quality accepted:** `quality_status = accepted`, hold cleared. **(b) price adjusted:** the parties agree an **amendment** version with the new price (both accept), or an admin determines an adjusted price (maker-checker); `quality_status = adjusted`. **(c) goods rejected and returned:** an `inventory_movements(return_in)` brings the oil back to the seller's lot, a `return` determination sets final qty to 0 (or the kept quantity), and `quality_status = rejected` | (a) none. (b) `adjustment` (−) for each side, equal to the difference between the old and new base. (c) `reversal` of the accrual (or a partial adjustment) | (a) and (b): moves toward `completed` once settlement is confirmed. (c): deal `voided` if everything is returned, or `quantity_final` with the reduced quantity |
| **S3′** | Quality accepted, quantity disputed | Handled as S2 | As S2 | As S2 |
| **S4** | Deal disputed after dispatch (non-delivery, wrong goods, short delivery) | `dispute_hold` is set on the deal and the commission is held. The possible outcomes are: **delivered as recorded** (a determination is created); **partially delivered** (a determination at the delivered kg, and the undelivered reserved or dispatched quantity is returned with `return_in` or `release` movements); **not delivered** (deal `voided`, dispatch reversed by a `return_in` to the seller's lot, or a recorded loss on the seller's side if the goods are lost) | Delivered or partial: `accrual` (or a correction if one was provisional). Not delivered: if an accrual existed, a `reversal`; otherwise the obligations become `reversed` with no entries | `quantity_final` / `voided` |
| **S5** | Admin determines the final quantity | **Process:** (1) the reviewer collects evidence and attaches references. (2) The maker proposes `final_qty_kg` with a written rationale. (3) The checker (a different user, no COI with either party, re-authenticated with 2FA) approves. (4) In one transaction: insert the determination, write the ledger entries, update the deal status, write the audit log, and notify both parties with the determination letter (PDF statement). (5) The appeal window is 10 days (B10). An appeal goes to a Super Admin who wasn't involved, and their decision is final on the platform; legal remedies remain | As S1 and S2 | `quantity_final`. The dispute is `resolved`, then `closed` after the window or the appeal |
| **S6** | Commission accrued incorrectly (wrong rule, rate, base or arithmetic) | Finance (maker) raises a `commission.correct` action with the cause and the recalculation. The checker approves. **Not yet invoiced:** reversal plus a correct accrual. **Invoiced but not paid:** reversal plus accrual, the invoice is cancelled and reissued (`replaces_invoice_id`) or a credit note is issued (per the CA). **Already paid:** reversal plus accrual. If the result is over-payment, the obligation shows a **credit balance**, which is applied to the next invoice (an allocation of the credit) or refunded offline and recorded as `credit_refund` | `reversal` (−), `accrual` (+), and optionally `credit_refund` | The correct status for the new amount. The history shows the error and its correction |
| **S7** | Commission waived or reversed | **Waiver:** the obligation was valid but COSMY forgives all or part of it. Reason codes: goodwill, pilot promotion, dispute settlement, other with a note. Finance maker plus Super Admin checker, with a threshold for director sign-off (B9). **Reversal:** the obligation shouldn't exist (deal voided, duplicate, wrong party). Maker-checker, or the system when it follows from an approved dispute outcome. **If invoiced:** a credit note reference is required before the waiver or reversal executes. They're reported separately: waivers count as a revenue concession, reversals as a correction | `waiver` (−) / `reversal` (−) | `waived` (full) / `reversed`. A partial waiver keeps the status, with a lower balance |
| **S8** | One party pays its commission while the other disputes theirs | The **sides are independent obligations.** The paying side's payment is allocated and verified, and its obligation becomes `paid`. The disputing side has `dispute_hold` set and is excluded from overdue escalation while COSMY's review is within the SLA. If the dispute concerns the **deal quantity**, which affects both sides, and the outcome lowers the quantity, the paying side gets an `adjustment` (−), which creates a **credit balance** handled as in S6. If the outcome raises the quantity, the paying side gets an `adjustment` (+) on a new invoice | Paying side: `payment` (−) per allocation, and possibly an `adjustment` later. Disputing side: no change until resolution | Paying side `paid` (or `partially_paid` after an upward adjustment). Disputing side keeps its status and has the hold flag set |

**Further rules**
- **Disputes used to avoid commission:** a dispute needs a category, a description and, for quantity or quality disputes, evidence within 5 days, or it auto-closes as `rejected` (maker-checker). The count of disputes rejected per org feeds a risk flag. Overdue handling resumes once a party's response window lapses.
- **Cancelled after acceptance, before dispatch:** obligations become `reversed` with no ledger entries, because nothing was accrued.
- **A determination can never be edited.** Changing one means writing a new determination that supersedes it.

### 9.4 Payment and status discrepancies

| Case | Handling |
|---|---|
| Duplicate course payment | Flagged `is_duplicate`, with an automatic refund request (maker-checker). The enrollment isn't affected |
| Partial refunds | Cumulative refunds can't exceed the captured amount (locked check plus CHECK). Each refund has its own lifecycle. Access is suspended on the first approved refund, unless the policy (B12) says that partial refunds keep access. **Decision needed under B12** |
| Gateway status vs our status disagree | The reconciliation job treats the gateway API as the source of truth for Category A. It applies the transition through the lifecycle, or flags `mismatch_review` when it can't (for example, captured with the wrong amount) |
| Commission payment received without an invoice reference | Recorded as an *unallocated* payment (`commission_payments.status = verified`, allocation pending). Finance allocates it manually. Unallocated payments are shown in an "Unapplied receipts" report |
| Commission payment that doesn't match the invoice amount | Allocated partially, so the invoice becomes `partially_paid`. Any excess stays unallocated, shown as a credit for that org |
| Commission payment later bounces or is reversed (for example a cheque) | `payment_reversal` (+) entries cancel the allocations. The invoice goes back to `issued` or `partially_paid` |
| Settlement reported amounts differ (buyer vs seller) | The record becomes `contested` and a settlement dispute opens. **This has no effect on commission**, which is based on quantity and price, not on the reported settlement |

### 9.5 Commission invoicing, receipts and tax
1. **Invoice drafting:** Finance selects `accrued` obligations for one org. Lines are per obligation. A **unique index means an obligation can be on only one active (non-cancelled) invoice line**, which prevents duplicate invoices.
2. **Issue:** invoice numbers are a gapless sequence per financial year (`fy` + `invoice_no`), created inside the transaction. In the pilot, COSMY's accounting system issues the tax invoice, and its reference and PDF are recorded (`external_ref`). P1 is generating it on the platform. GST lines use the CA-confirmed rate, SAC and place of supply (CGST and SGST for Maharashtra participants, IGST for out-of-state participants, **subject to the CA's confirmation**).
3. **Receipts:** Finance records a `commission_payment` (bank reference, date, amount, method). A **different user verifies it against the bank statement**. Allocations to invoices create the ledger `payment` entries (1:1). A receipt acknowledgement PDF is available to the payer.
4. **Corrections after issue:** cancel and reissue, or a credit note, per the CA. The platform never edits an issued invoice.
5. **Tax mistakes:** the CA signs off sample invoices before launch (launch gate). Rates live in settings with effective dates, and a rate change never touches issued invoices.
6. **Month-end:** a reconciliation report shows ledger balances against invoices, against allocated receipts, against unallocated receipts. Differences must be zero.

### 9.6 Ledger integrity controls (all P0)
- `commission_ledger`, `deal_quantity_determinations`, `commission_payment_allocations`, `deal_versions`, `deal_confirmations`, `inventory_movements`, `collection_records`, `audit_logs` and the status-event tables are INSERT-only. The app DB role has no UPDATE or DELETE grant, and a trigger raises an exception if one is attempted.
- **Cached balances** (`commission_obligations.balance_paise`, lot quantities) are updated only inside the same transaction as the ledger or movement insert, by a stored function.
- A nightly integrity job recalculates every cache from the ledger and movements and alerts on any difference.
- Every manual financial change goes through `admin_actions` (maker-checker, reason, 2FA re-authentication). **There's no endpoint that edits an amount directly.**

---

## 10. Updated risk register and compliance review

### 10.1 New or changed risks (adds to v1 §11)

| ID | Threat scenario | Impact | L/S | Preventive | Detective | Response | Audit | Pri / Release |
|---|---|---|---|---|---|---|---|---|
| N1 | A party stays silent to stall commission | Revenue delay | H/H | Determination case at day 7. Evidence-based admin determination with maker-checker. **No accrual by deadline alone** | Overdue-confirmation report | Determination, possible restriction | determination, admin_action | P0 / A |
| N2 | A party abuses quantity disputes to cut or delay commission | Revenue loss | M/H | Provisional accrual on the undisputed minimum (if B6). Evidence required within 5 days or auto-reject. SLA | Disputes per org, rejected-dispute ratio | Risk flag, restriction | dispute lifecycle | P0 / A |
| N3 | A quality dispute is used to renegotiate the price after delivery | Revenue and fairness | M/M | A price change needs an amendment accepted by both parties, or an admin determination with evidence (lab report, photos) | Quality-dispute rate per buyer | | amendment versions | P0 / A |
| N4 | An admin colludes with a party on a determination | Revenue loss, insider fraud | L/H | Maker-checker, COI check (shared org membership or COI flag blocks the checker), evidence refs mandatory, appeal to an uninvolved Super Admin | Monthly review of determinations | Reverse through an appeal, disciplinary action | admin_actions | P0 / A |
| N5 | A fake `return_in` is recorded to reverse commission | Revenue loss | L/M | `return_in` only through a dispute resolution (maker-checker) with evidence | Return rate per deal pair | | movement plus admin_action | P0 / A |
| N6 | The founding-aggregator exception becomes a back door | Weak onboarding gate | M/M | Max 2 named orgs plus COSMY. Maker-checker. Certificate due within 60 days of Release B, otherwise automatically `restricted` | Exception report | Restrict | capability grant | P0 / A |
| N7 | Participants are approved against an unconfirmed eligibility checklist | Regulatory exposure | M/H | Production verification needs an active checklist with `counsel_confirmed_at` | | | checklist version on each decision | P0 / A (launch gate) |
| N8 | A credit balance is used for fraud (refund to the wrong account) | Financial loss | L/M | `credit_refund` needs maker-checker and the payee bank details verified offline | | | ledger plus admin_action | P0 / A |
| N9 | Unallocated or misallocated commission receipts | Wrong balances | M/M | Verify by a second user, allocations locked against balances | Unapplied-receipts report, month-end reconciliation | Reallocate (reverse plus allocate) | allocation rows | P0 / A |
| N10 | The Academy gateway is used for marketplace payments | Regulatory risk (payment aggregation), breach of C4 | L/H | Dedicated Academy account or webhook, purpose tag check, SDK import restricted by lint, no gateway FK from settlements | Ignored-event alerts | Investigate | webhook event | P0 / B |
| N11 | Approval and checkout happen against outdated or unreviewed terms | Consumer-law exposure | M/M | `counsel_approved_at` gate on terms and refund versions | | | enrollment stores versions | P0 / B |
| N12 | A payment dispute or chargeback after the certificate is issued | Unearned certificate | M/M | Enrollment and certificate suspended automatically on the dispute event | | Revoke if the dispute is lost | status events | P0 / B |
| N13 | Inconsistent status logic between modules (the v1 contradictions) | Data integrity | H/H | Single lifecycle definitions, CHECK constraints, transition tests generated from §5 | Nightly integrity job | Fix forward | `*.transition_rejected` | P0 / A |

**Residual risks** (unchanged from v1, plus one): an evidence-based determination can still be wrong, and the appeal and legal routes are the only remedy. COSMY should expect occasional contested determinations.

### 10.2 P0 / P1 / P2 by release

- **P0, Release A** (must exist before live operational transactions):
  - Tenant isolation and server-side authorization with a cross-tenant test sweep
  - Staff 2FA, session security and rate limits
  - Upload controls
  - Append-only financial, deal, collection and inventory records (role grants plus triggers)
  - Inventory concurrency (row locks plus CHECK constraints)
  - Determinations and the commission obligation and ledger, including allocations
  - Maker-checker framework
  - Disputes with appeal
  - Audit log
  - Backup with a **restore drill**
  - Verification checklists confirmed by counsel
  - Participant agreements reviewed by counsel
  - CA sign-off on commission invoices
  - Related-party block, duplicate-identity and duplicate-hash flags
- **P0, Release B:**
  - Server-side payment verification (signature check plus fetch, webhook HMAC on the raw body)
  - Idempotency, reconciliation, duplicate-capture handling
  - Refunds with maker-checker and access suspension
  - Dedicated gateway scope
  - Quiz answer protection, server-side attempts and progress
  - Certificate lifecycle and minimum public verification
  - Counsel-approved terms and refund policy
  - Capability grant kept separate from certificates
- **P1 and P2:** as in v1 §12, plus (P1) lot merge, split and transfer, partial waivers above the threshold with director sign-off captured in-app, write-offs, the `allowed_transitions` DB trigger, and perceptual-hash checks.

### 10.3 Compliance review: applicability by participant and activity

Labels: ✅ verified by official source · 🟡 secondary-source information · ⚪ unverified assumption · 🔴 requires counsel or CA confirmation. **COSMY's internal verification, certificate or approval is never a government licence**, and the UI says so wherever those statuses appear.

| Applies to | Requirement / topic | Label | What we know | Platform implication | Confirm with |
|---|---|---|---|---|---|
| **UCO generators** (FBOs) | TPC limit for cooking oil | ✅ | FSSAI Guidance Note 06/2018: oil with TPC above 25% is unsafe and must be discarded. The note states it has no force of law by itself | Optional TPC field on collection records | Counsel: which binding regulation underlies it |
| Generators | Record-keeping above 50 kg or L/day of frying oil | ✅ (guidance) / 🟡 (2022 revised format) | The guidance requires records for FBOs above 50 kg or L/day. A revised record format, including whether the "collection agency/aggregator is FSSAI recognized", was reported in Mar 2022, citing an FSSAI direction of about 23 Feb 2022 | The generator disposal-register export uses those columns. A site field records the ≤50 or >50 band | Obtain the official FSSAI direction |
| Generators | Disposal to authorised aggregators | ✅ (guidance, "preferably") | Guidance says "preferably" to aggregators registered with State Biodiesel Boards, BDAI or state-nominated agencies | The aggregator profile shows its recognition reference, and generators see whether their aggregator is recognised | Counsel: current status in Maharashtra |
| Generators | FSSAI licence or registration as an FBO | ⚪ | Generators are FBOs and normally hold an FSSAI licence or registration | The checklist requests the FSSAI number (verified on the FoSCoS portal) | Counsel |
| **Aggregators** | Recognition or registration for UCO collection | 🔴 | The body and process applicable in Maharashtra aren't verified | Checklist item "where applicable" (B14) | Regulatory consultant |
| Aggregators | Storage, transport and pollution-control permissions | 🔴 | Unknown whether MPCB consent, trade licences, or the hazardous or solid waste rules apply to UCO | Configurable document types | Counsel and MPCB |
| Aggregators | Weighing instruments used in trade | ⚪ / 🔴 | Legal Metrology Act 2009 generally requires verified and stamped scales | Scale reference and stamping-reference fields | Counsel |
| Aggregators | E-way bills for movement of goods | 🟡 / 🔴 | CGST Rule 138: generally above ₹50,000 consignment value. State intra-state thresholds vary | Dispatch requires an e-way bill number above the configured threshold | CA (Maharashtra rule) |
| **Buyers** | Eligibility to buy or process UCO (biodiesel production) | 🔴 | Factory, pollution-control and product-standard requirements aren't verified for Maharashtra | Checklist (B15). Deals blocked until the buyer is verified | Counsel |
| Buyers and aggregators | GST on UCO sales | 🔴 | HSN and rate **not verified**. The ruling checked (KAR ADRG 11/2019) doesn't cover UCO | The platform records the parties' invoices and doesn't compute UCO tax in the pilot | CA |
| **Academy course sales** | GST on training fees, SAC, receipt format | 🔴 | Not verified | Price stored with `gst_mode`. Receipt template per the CA (B11) | CA |
| Academy | Consumer protection and e-commerce rules for sales to individuals | 🟡 / 🔴 | Consumer Protection (E-Commerce) Rules 2020 cover disclosures, grievance redressal and refund terms. Dark-pattern guidelines (2023) | Total price shown, refund policy, grievance officer contact, no pre-ticked boxes | Counsel |
| Academy | Certificate wording | — (COSMY policy) | Not a government licence or statutory certificate | Fixed disclaimer text on the certificate, course page and verification page | Counsel reviews the wording |
| Academy | Gateway onboarding requirements | ⚪ | Gateways usually require published terms, privacy, refund and contact pages | Public pages in Release B | Razorpay during activation |
| **Commission invoicing** | GST on COSMY's commission (rate, SAC, place of supply, e-invoicing) | 🔴 | Not verified | Separate GST columns. Invoices from COSMY's accounting system in the pilot | CA |
| Commission | E-commerce operator TCS (CGST s.52) and TDS (IT s.194-O) | 🔴 | May not apply if COSMY never collects the deal consideration. Must be confirmed | Strengthens keeping Category B offline | CA (high priority) |
| Commission | Enforceability of commission-on-introduction and non-circumvention | 🔴 | Indian Contract Act s.27 restricts restraint of trade | Rely on introduction-based commission clauses plus evidence trails | Counsel (high priority) |
| **Platform operations** | DPDP Act 2023 and DPDP Rules 2025 | 🟡 | Rules notified 13 Nov 2025 with phased commencement. The core obligations (notice, consent, security, breach notification, retention and erasure, rights) apply from about May 2027 (AZB & Partners summary) | Built now: privacy notice, `consents`, retention schedule, breach runbook, manual rights handling | Counsel (check against the Gazette) |
| Platform | Payment aggregation (holding or routing third-party funds) | 🔴 | Holding or routing others' funds may require RBI authorisation | The Category B design never touches deal funds. Academy fees are COSMY's own revenue | Counsel |
| Platform | IT Act 2000: e-contracts, click-acceptance evidence | 🔴 | e-contracts generally recognised (s.10A). Click-accept isn't an "electronic signature" (s.3A) | Acceptance evidence pack (user, time, IP, hash, terms version) | Counsel |
| Platform | CERT-In Directions (28 Apr 2022): incident reporting, log retention | 🔴 | 6-hour reporting and 180-day log retention for covered entities. Applicability to be confirmed | Runbook step, log retention of at least 180 days | Counsel |
| Platform | Intermediary obligations (IT Rules 2021) | 🔴 | Applicability unknown | Grievance officer published | Counsel |
| Platform | Record retention | ⚪ | Assumed 8 years for financial records | B22 | CA |

Sources (accessed 7 Nov 2026) are listed in v1 §13 and are unchanged.

---

## 11. Two-release pilot plan

### 11.1 Scope

**Release A: Operational Pilot (invite-only)**
- Foundation: auth with staff 2FA, the policy layer, audit, idempotency, files, maker-checker framework, lifecycle engine
- Organizations, verification (configurable checklists), and founding-aggregator exceptions (B13)
- Collections with evidence, confirmations, disputes, routing and the disposal export
- Inventory: lots, movements, receive, reserve, dispatch, return, adjustments with approval, quarantine
- Offers, DealPass (versions, accept, dispatch, receive, determinations, quality, amendments), offline settlement records
- Commission: rules, obligations, ledger, invoices (recorded), payments with verification, allocations, corrections, waivers, reversals
- Disputes with appeal
- Essential admin queues, plus 6 essential reports (verification, collections, inventory mass balance, gross deal value facilitated, commission receivables and collection, disputes)

**Deferred within Release A** (P1, to protect the schedule without weakening controls): lot merge, split and transfer; write-offs; partial waivers above the threshold (these go through manual director sign-off instead); charts; most fraud analytics except the hash, related-party and duplicate-identity flags; extra exports.

**Release B: Academy Pilot**
- Course catalogue, terms versions with counsel gating, Razorpay checkout and verification, webhooks, reconciliation, duplicates, refunds
- Learning progress, quizzes and assessment, certificates and the verification page
- Aggregator application, document review, approval through a capability grant
- Academy admin, plus the public policy pages that the gateway needs

### 11.2 Effort and feasibility (honest)

| | Release A | Release B | Total |
|---|---|---|---|
| Estimated developer-days (including tests) | about 27 | about 12 | about 39 |

| Team | Release A | Release B | Can it be done in 10–15 days? |
|---|---|---|---|
| **1 developer** | about 32–35 working days | +14 days | **No.** Neither release fits in 15 days safely. Release A in about 7 weeks |
| **2 developers** | about 17–18 working days | +7–8 days (about day 25) | **Release A: not within 15** unless scope drops below the P0 line, which I don't recommend. Close to 15 if both developers already know NestJS, Next.js and Prisma |
| **3-person team (2 developers + 1 QA)** | **about 14–15 working days** | +6–7 days (about day 21–22) | **Release A: yes, at 15 days**, if the B-decisions in §13 are made by day 3 and the dependencies are met. **Release B: no** (about 3 weeks in total) |
| 4-person team (3 developers + 1 QA) | about 13–14 days | in parallel, about day 15–16 | Both in about 15–16 days |
| **Any team, 10 days** | **No** without removing P0 controls | **No** | 10 days isn't realistic for either release at the required control level |

The estimates assume developers who already know the stack, decisions made on time, and no major scope changes. A reasonable contingency is 20%.

### 11.3 Release A day-by-day (3-person team)

| Day | Dev A (backend) | Dev B (frontend) | QA | Exit criterion |
|---|---|---|---|---|
| 1 | Repo, CI, environments, lifecycle engine skeleton generated from §5, Prisma schema v2 | App shell, auth pages | Test harness. Transition test generator from §5 | CI green, staging live |
| 2 | Auth, sessions, staff TOTP, policy guard, audit, idempotency | Auth and 2FA UI, org wizard | Auth and lockout tests | Cross-tenant sweep scaffold |
| 3 | Orgs, checklists, documents, files, verification, admin_actions (maker-checker) | Wizard (documents, agreement), verification queue | Upload abuse tests | Org verified end to end. **B-decisions for coding received** |
| 4 | Collections: request, route, accept, schedule, reassign, start, no-show | Generator and aggregator collection UI | Collection permission tests | |
| 5 | Records (idempotent), evidence, aggregator-confirm, confirm or dispute, voids, settlement records (collection) | Agent mobile UI (camera, offline draft), confirm UI, disposal CSV | Low-end Android tests | **A-M1: collection end to end** |
| 6 | Inventory: lots, movements, receive (confirmed only), adjustments through admin_action, quarantine, concurrency | Inventory UI | Parallel-reservation test | No negative stock (proven by test) |
| 7 | Offers, deals: propose, counter, accept (atomic reserve), obligations `pending`, related-party block | Marketplace, DealPass detail, accept dialog | Version-conflict tests | |
| 8 | Dispatch, receive, tolerance determination, quantity dispute and provisional determination, quantity confirm, quality accept or dispute, amendments, cancel | Dispatch, receive, quality and amendment UI | Determination tests S1–S3 | |
| 9 | Commission ledger and obligations, `commission_post_entry`, accrual on determination, corrections, waivers, reversals | Participant commission pages | Golden calculation tests. Ledger immutability tests | **A-M2: deal end to end** to `quantity_final` with accrual |
| 10 | Invoices (draft, issue, cancel), payments (record, verify, allocate, reverse), credit balance, overdue job | Finance admin UI | Allocation and duplicate-invoice tests | |
| 11 | Disputes with appeal, determination execution in one transaction, SLA jobs | Disputes UI (party and admin) | Scenario tests S4–S8 | **A-M3: dispute → determination → ledger** |
| 12 | 6 reports, integrity job, settings, feature flags | Admin overview, reports, public basics | Full regression | **Feature freeze** |
| 13 | Security pass, production environment, **backup restore drill** | Fixes, empty, loading and error states | Security suite (cross-tenant on every endpoint) | Zero open P0 bugs |
| 14 | UAT support | UAT fixes | UAT with invited generators, aggregators, buyers and COSMY staff on real phones | COSMY UAT sign-off |
| 15 | Production deploy, go/no-go | Onboarding | Production smoke tests | **Release A live (invite-only)** |

### 11.4 Release B day-by-day (same team, days 16–22)

| Day | Work | Exit criterion |
|---|---|---|
| 16 | Courses, modules, lessons, terms versions (counsel gate), progress rules | Course playable on staging |
| 17 | Quiz engine (server scoring, snapshots, attempts, cooldown), certificate issue and PDF, verification page | Certificate verifies publicly |
| 18 | Checkout, verify endpoint, webhook (raw-body HMAC, deduplication, purpose tag), reconciliation job, duplicate capture | Webhook spoof, replay and mismatch tests pass in Razorpay test mode |
| 19 | Refunds (maker-checker, suspension, certificate revocation), payment disputes, Academy admin | Refund flow end to end in test mode |
| 20 | Aggregator application (certificate prerequisite), review, capability grant | **B-M1: pay → learn → pass → certificate → apply → approve** |
| 21 | Security and regression, public policy pages, live keys (if activated), ₹1 live test then refund | Live webhook received and verified |
| 22 | UAT with 3–5 students, production deploy | **Release B live** |

### 11.5 External dependencies and gates

| Dependency | Needed for | By |
|---|---|---|
| Coding-shaping decisions (B1, B5, B6, B7, B10, B13, B16, B17) | Release A build | Day 3 |
| Commission rates and terms (B2, B3, B4, B8, B9) | A configuration and agreements | Day 8 |
| Counsel-confirmed checklists (B14, B15) | A production approvals | Day 12 |
| Counsel-reviewed participant agreements | A go-live | Day 12 |
| CA sign-off on commission invoices and GST fields | A go-live | Day 12 |
| Founding aggregator names (B13) | A UAT | Day 10 |
| Razorpay merchant activation (dedicated Academy scope) | B go-live | Start **now**. Target day 15 |
| Course content and a question bank of at least 40 questions | B build | Day 16 |
| Counsel-approved course terms and refund policy (B12), course price and tax (B11) | B go-live | Day 19 |

### 11.6 Acceptance criteria

**Release A go-live requires all of the following:**
1. A user from another org can't read or change any org-owned resource (automated sweep across every endpoint is green).
2. UPDATE and DELETE on every append-only table fail under the app role.
3. A parallel test of two buyers reserving the last stock shows exactly one success and no negative inventory.
4. No accrual exists without a determination. Every admin determination has evidence refs and a checker who isn't the maker.
5. Ledger balance = invoice lines − allocations − waivers − reversals ± adjustments for every obligation (nightly integrity job shows 0 differences).
6. The offline-settlement label is present on every settlement view and statement. There's no gateway code path from settlements or commission (lint rule passes).
7. Restore drill completed within the RTO. Staff 2FA is enforced.
8. Counsel-confirmed checklists and agreements are active. The CA has signed off sample invoices.
9. UAT sign-off by COSMY.

**Release B go-live requires:**
1. Webhook spoof, replay and mismatch tests pass, and no enrollment is `active` without a captured, matched payment (integrity job).
2. Quiz responses contain no answers (schema test).
3. Refund, suspension and revocation chain works end to end.
4. Terms and refund versions are counsel-approved.
5. The live webhook has been verified.
6. Aggregator approval happens only through a capability grant (test).

### 11.7 Pilot success metrics
These are unchanged from v1 §21.5, split by release. Release B adds: payment-verification failures = 0, reconciliation differences = 0, refund turnaround ≤ 5 working days.

---

## 12. Updated acceptance and test criteria

**The v1 §22 tests remain**, renamed to the §5 state codes:
- "delivery confirmed" is now `received`, then `quantity_final`.
- "discrepancy" is now `disputed`.
- "assigned" is now `scheduled`.
- F-17 and F-18 now call `POST /deals/{id}/receive`.

**Lifecycle tests are generated from §5**, so every allowed transition succeeds with the right actor, and every disallowed transition and wrong actor is rejected with 409 or 403.

**New tests**

| ID | Case | Expected result |
|---|---|---|
| L-01 | For each lifecycle, try every (state, event) pair not in §5 | 409 INVALID_STATE_TRANSITION. Audit `*.transition_rejected` |
| L-02 | Write a status value not in the CHECK list directly in the DB | Constraint violation |
| C-01 | Generator silent 7 days after a collection record | `confirmation_overdue_at` set. Request stays `collected`. The lot can't receive it |
| C-02 | Receive an unconfirmed record into a lot | 422 RECORD_NOT_CONFIRMED |
| C-03 | Aggregator declines, then reroute | Request stays `requested`, with a new route row |
| Q-01 (S1) | Buyer records receipt, seller silent 7 days | Flag set, `non_response` dispute opened, **no ledger entries**. After an approved admin determination: one accrual per side |
| Q-02 (S1) | Determination proposed without evidence refs | 422. Can't be submitted |
| Q-03 (S1) | Outcome `insufficient_evidence` | No accrual. Obligation `pending`. Escalation to the Super Admin |
| Q-04 (S2) | 1000 kg dispatched, 998 received, tolerance 0.5% | `tolerance_rule` determination at 998. Accrual on 998 |
| Q-05 (S2) | 1000 dispatched, 900 received, B6 = yes | Provisional determination at 900 and a provisional accrual. Resolution at 950: reversal of 900, accrual of 950. Net accrual = 950 basis |
| Q-06 (S2) | Same, B6 = no | No accrual until resolution |
| Q-07 (S3) | Quantity final, quality disputed, then price reduced by an amendment | Adjustment (−) on both sides equal to the difference in base. `quality_status = adjusted` |
| Q-08 (S3) | Goods rejected and fully returned | `return_in` movement, lot quantity restored, deal `voided`, accruals reversed |
| Q-09 (S4) | Dispute after dispatch, outcome not delivered | Deal `voided`, stock returned, obligations reversed (or never accrued) |
| Q-10 (S5) | Checker = maker | 403. Action stays `pending` |
| Q-11 (S5) | Checker shares an org membership with a party | 403 COI |
| Q-12 (S5) | Appeal by the same party twice | Second appeal rejected (unique) |
| Q-13 (S5) | Appeal decided by the original checker | 403 |
| Q-14 (S6) | Wrong rate corrected after the invoice was paid | Reversal plus correct accrual. Credit balance shown. Applied to the next invoice via allocation |
| Q-15 (S7) | Full waiver on an issued invoice without a credit-note reference | 422 CREDIT_NOTE_REQUIRED |
| Q-16 (S8) | Seller pays, buyer disputes their own commission | Seller obligation `paid`. Buyer obligation has the hold and isn't marked overdue during the SLA |
| Q-17 (S8) | Later quantity reduction | Seller side gets an adjustment (−) and a credit balance |
| P-01 | Same obligation added to two invoices | Second add fails (partial unique) |
| P-02 | Allocation larger than the invoice line balance | Rejected |
| P-03 | Payment verified by the person who recorded it | CHECK violation / 403 |
| P-04 | Cheque reversal after allocation | `payment_reversal` entries. Invoice reopens |
| A-01 | Webhook without `purpose_tag = academy` | Stored as `ignored`, alert raised, no state change |
| A-02 | Second capture for the same enrollment | `is_duplicate`, automatic refund request, enrollment unchanged |
| A-03 | Partial refunds totalling more than captured | Second refund rejected |
| A-04 | Gateway dispute event | Enrollment and certificate `suspended`. Public page shows "Suspended – under review" |
| A-05 | Checkout with unapproved terms (production configuration) | 422 TERMS_NOT_APPROVED |
| A-06 | Aggregator application without a certificate or exception | 422 |
| G-01 | Verify an org against a checklist with no counsel confirmation (production configuration) | 422 CHECKLIST_NOT_CONFIRMED |

---

## 13. Unresolved questions and decisions required before development

**Required before coding starts.** These shape the data model and workflows, and are needed by day 3 of Release A:
1. **B1:** Does COSMY operate as an aggregator in the pilot, as a separate org?
2. **B5 and B6:** Do you approve accrual only on a Final Quantity Determination, and the provisional accrual on the undisputed minimum?
3. **B7:** What quantity tolerance, and which figure wins within it?
4. **B10:** Do you approve the appeal rule (one per party, 10 days, decided by an uninvolved Super Admin)?
5. **B13:** Do you allow the founding-aggregator exception? If so, which organizations, and what is the certificate deadline?
6. **B16:** What team size will you actually staff: 1, 2, 3 or 4 people? Do you accept the two-release plan?
7. **B17:** Who are the named COSMY staff for Compliance, Finance and Super Admin, and is there a second Finance person?

**Required before Release A goes live:**
8. **B2 and B3:** What are the buyer and seller commission rates, and what is the calculation base (excluding or including GST)?
9. **B4:** Does commission apply to generator collections?
10. **B8 and B9:** What are the invoice credit terms and the overdue restriction day? What is the waiver threshold for director sign-off?
11. **B14 and B15:** Counsel's confirmed eligibility checklists for aggregators and buyers in Maharashtra.
12. Counsel-reviewed participant agreements, including commission and introduction clauses.
13. The CA's confirmation of commission GST (rate, SAC, place of supply), TCS/TDS applicability, and e-way bill handling.
14. **B20 and B23:** contact reveal timing, and the API hosting region.

**Required before Release B goes live:**
15. **B11:** Course price and the CA's tax treatment.
16. **B12:** Counsel-approved refund policy and its parameters, including whether access continues after a partial refund.
17. **B21:** Razorpay approval, with a dedicated Academy account or webhook. Has merchant activation started, and under which legal entity?
18. Course content and question bank owner, and the delivery date.

**My recommendation:** approve v2's structure now, and answer questions 1–7 so Release A can start. Questions 8–18 can be answered while the build runs, but each one is a hard launch gate for its release.

*End of v2. Awaiting explicit approval before any code is written.*
