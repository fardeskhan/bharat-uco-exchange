# M6 disputes and appeals: implementation report

Date: 1 December 2026. Branch `feat/m4-increment-2`. Spec: `docs/spec/cosmy-master-plan-v3.2.md` §11.18, §10.4, §10.5, §12 (disputes, dispute_evidence, dispute_appeals, dispute_notices), §13.10, §13.12, P-04, P-05, P-06, B10, AUD-03.
Synthetic data only. Nothing is deployed. The migration has been applied only to the local development database and to throwaway test databases.

## 1. Status

| Status | M6 |
|---|---|
| Code | Done for the scope in §2; exclusions in §5 |
| Tested | API 336 tests on Node 22.23.5: 335 passed in the full run; the one failure was the boundary lint tripping on uncommitted M7 files, which were fixed and the test re-run (4/4). 10 new M6 tests. Shared 856/856, web 49/49, API and web typecheck, API lint and both production builds clean |
| Integrated | Real deals, collections and lots through the API: a dispute's approved resolution posts the determination and the commission re-post, or the collection correction and the inventory movement, in one transaction |
| Browser-checked | Participant Disputes page (empty state) and the Admin Console Disputes tab (queue, detail, claim) against the local build, using one synthetic dev dispute |
| Ops-verified | Not applicable (no external service) |
| Gov | DEC-M6-1 to DEC-M6-4 pending (`planning/decision-register.md` §8); P-04, P-05, P-06 and B10 values pending G0/G2 |
| Deployable / Deployed | No / No |

## 2. What was built

**Database** (migration `20261203100000_m6_disputes`, additive):

- Workflow columns on `disputes`: `requested_from_org_id`, `claimed_at`, `sla_breached_at`, `party_response_missed_at`, `resolution`, `closed_at`.
- **Disputes guard trigger:**
  - Only the §11.18 status changes are allowed.
  - Subject, category, raiser and creation time are fixed.
  - An outcome is set only by a resolution or an appeal decision.
  - Disputes are never deleted.
- `dispute_evidence` 🔒: evidence, responses, information requests, notices, appeals and staff-only internal notes.
- `dispute_notices` 🔒: aggregator treatment notices (P-06).
- `dispute_appeals`: one per party; only the decision is ever recorded on it, once (guard).
- `inv_apply_movement()` restated with one change: a `dispute_resolution` correction record counts as confirmed for receipt (§10.4). Receipt uniqueness across the supersede chain is unchanged.

**Shared**: `DISPUTE_LIFECYCLE`, kept equal to the guard whitelist by a test.

**DealPass**: `DeterminationService.postResolution()` posts `dispute_resolution`, `appeal_outcome` and `return` determinations. They are posted only inside an approved admin action, carry that action's id (required by the database), and an appeal decision may post while the dispute is appealed. A `return` of 0 kg voids a `quantity_final` deal. A zero final quantity earns no commission (the minimum applies to a trade, not to none).

**Disputes service** (`apps/api/src/modules/disputes`):

- **Participants (§13.10):**
  - `POST /disputes`: quantity, non-delivery, other and commission disputes.
    - B24 claim window → `CLAIM_WINDOW_CLOSED`; completed deals → `DEAL_COMPLETED`; duplicates refused.
    - Holds: a deal-affecting dispute holds the deal and both obligations; a commission dispute holds that side only.
  - List and detail: parties only; internal notes are hidden.
  - Evidence: a response from the party asked returns the dispute to review.
  - Withdraw: raiser's owner; releases holds.
  - Appeal: owner, once per party, before the B10 deadline.
- **Staff (§13.12):**
  - Queue and detail; claim; request information; aggregator treatment notice; internal notes. Single-step actions with audit.
  - Reviewer: Compliance, or Finance for commission disputes; members of a party are refused.
- **`dispute.resolve` (maker-checker):**
  - Needs at least one evidence reference that is on the dispute (except `insufficient_evidence`).
  - The proposal moves the dispute to `determination_pending`.
  - A rejection returns it to `under_review`.
  - Approval executes, in one transaction:
    - **Deal:** a `dispute_resolution` determination with the commission re-post; or quality accepted / adjusted / rejected; or void (dispatched / received → voided; `quantity_final` → `return`; obligations reversed; refused if commission is invoiced).
    - **Collection:** the corrected record R′ (`dispute_resolution`) and the request confirmed or voided. §10.5 same-lot `adjust_gain` / `adjust_loss` on the receiving lot; if the lot is short, a `collection_losses` row and a high `collection_overstatement` flag, but only after an aggregator treatment notice (`AGGREGATOR_NOTICE_REQUIRED`). Inventory never goes negative.
    - **Settlement:** the contested record is confirmed or voided.
    - **Commission:** the decision only; Finance documents money with a commission correction.
  - The B10 appeal deadline is stamped from `appeal_window_days`.
- **`dispute.appeal_decide` (DEC-M6-1):**
  - Proposed by a Super Admin who was neither maker nor checker of the resolution and is not a party member.
  - Confirmed by an Independent Reviewer or another uninvolved Super Admin; the original maker and checker are excluded.
  - A changed outcome posts an `appeal_outcome` determination (deal) or a further correction (collection).
  - Every appeal is decided once, the dispute closes, and holds are released.
- **Jobs (flags only, AUD-03):**
  - `dispute-deadlines` (hourly):
    - SLA breach → `dispute_sla_breached` flag for Super Admin escalation.
    - Evidence overdue (P-05) → flag; never a rejection.
    - Missed party response (P-04) → that party's obligation hold is lifted.
  - `dispute-close` (hourly): resolved disputes past the appeal window close and holds are released.

**Web**:

- Participant **Disputes** page (nav entry for members): list, thread, response, withdraw, appeal with evidence upload.
- Admin Console **Disputes** tab: queues, detail and thread with internal notes, claim, information requests, aggregator notices, resolution proposal with evidence selection and effects, appeal decision form.

## 3. Tests (`apps/api/test/m6-disputes.test.ts`, 10)

| Scenario | Result |
|---|---|
| System quantity dispute → claim → info request → seller response → internal note hidden from parties → outsider 404 → proposal refused without evidence → maker cannot approve → checker returns it → second Compliance user approves: `dispute_resolution` at 950 kg, commission re-posted (₹570), hold kept through the appeal window | Pass |
| Appeal once per party; original checker cannot propose the decision (403) nor confirm it; uninvolved Super Admin proposes, Independent Reviewer confirms; `appeal_outcome` at 1,000 kg; dispute closed; hold released; decided appeal immutable | Pass |
| Voided outcome voids the deal and reverses both obligations; after the appeal window the close job closes it and releases the hold | Pass |
| Party `other` dispute sets the hold; duplicate refused; quality via `POST /disputes` refused; withdraw releases the hold | Pass |
| Outside the B24 window `CLAIM_WINDOW_CLOSED`; a commission dispute is still possible and holds only that side | Pass |
| Collection correction: R′ `dispute_resolution` 90 kg, request confirmed, same-lot `adjust_loss` with full provenance, R′ cannot be received again | Pass |
| Short lot: proposal refused without the aggregator notice; with it, a 35 kg collection loss and a high flag; lot at 0, never negative | Pass |
| SLA and evidence deadlines set flags only; status and outcome unchanged | Pass |
| App role cannot skip states, set an outcome, change the category or delete | Pass |
| `DISPUTE_LIFECYCLE` equals the guard whitelist | Pass |

## 4. Pending COSMY Group decisions

DEC-M6-1 (appeal decision as maker-checker), DEC-M6-2 (collection records re-issued as decided), DEC-M6-3 (which endpoint raises which dispute) and DEC-M6-4 (no void with invoiced commission; cross-lot not built). All are in `planning/decision-register.md` §8. The settings P-04 (7 / 5 days), P-05 (5 days), P-06 and B10 (10 days) keep their RECOMMENDED values.

## 5. Not done in M6 (carried forward)

- Cross-lot inventory corrections (§10.5 row "Cross-lot adjustment"): a short lot becomes a collection loss instead.
- An appeal closed as `withdrawn` by a `mutual_agreement` during the appeal (§11.18 row): M4 still refuses M4 determinations while an appeal is pending (`APPEAL_PENDING`).
- E-mail notifications for dispute events (claim, information request, resolution, appeal): status is visible in the app; mail templates are not added.
- Disputes on Academy course payments (`course_payment`): Release B.
