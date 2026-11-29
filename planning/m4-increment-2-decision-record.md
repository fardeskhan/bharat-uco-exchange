# M4 Increment 2 — COSMY decision record

**Prepared:** 19 November 2026  
**Repository:** `fardeskhan/bharat-uco-exchange`  
**Reviewed implementation baseline:** PR #2, `feat/m4-increment-2`, commit `3ea5e59f17965f71b16405ad2e51fbfb8f5fb932`  
**Specification:** `docs/spec/cosmy-master-plan-v3.2.md`  
**Status:** For COSMY decision. No decision is implied by the current implementation or by the proposed defaults below.
**Decided:** All nine items approved with their proposed defaults by the product owner on behalf of COSMY (23 Nov 2026, confirmed for these items on 28 Nov 2026). See the decision log at the end. The two that needed code changes, SPEC-44 and SVC-08 (DEC-IMPL-1, DEC-IMPL-2), were implemented on 29 Nov 2026. The "Current implementation" paragraphs below describe the code at review time; each changed item has an "Implemented" note.

> The identifiers SPEC-42 to SPEC-49 and SVC-08 are project issue-register identifiers. They are not clause numbers in v3.2. The clause and source-line references below point to the canonical v3.2 text and the code at the reviewed PR #2 head.

## How to use this record

For each item, COSMY should record **Approve proposed default**, **Choose alternative**, or **Defer**, then add the decision owner, date, rationale and any conditions. A proposed default is not formal approval. Until the decision is recorded, keep the implementation reading visible as provisional and do not silently broaden its scope.

---

## SPEC-42 — Dispatch quantity versus accepted reservation

**Question for COSMY:** May the seller dispatch more or less than the quantity reserved by the accepted DealPass version?

**Specification references**
- §4.3, steps 3–4 (source lines 297–305): acceptance atomically reserves inventory; the seller then dispatches.
- §11.13 (lines 1295–1315): accepted → dispatched is a seller action; the row requires quantity and evidence but does not explicitly describe partial dispatch or dispatch above reservation.
- §13.8 (lines 1739–1759): dispatch accepts `qty_kg`; it does not state the relationship to the reservation.
- §3.3, P-09 (line 205): a reservation-not-dispatched alert is not an automatic release.

**Current implementation**
- `apps/api/src/modules/dealpass/deal-fulfilment.service.ts`, `dispatch()`: dispatch is capped at the accepted reservation; dispatch above it is refused with `DISPATCH_QUANTITY_INVALID`. Any undispatched remainder is released in the same seller-initiated dispatch transaction.
- The release is not a timer- or job-triggered release. It is part of the seller's explicit dispatch action.

**Options and consequences**
1. **Cap dispatch at the reservation; release any undispatched remainder during the seller's dispatch action.** Preserves the accepted quantity ceiling and avoids stranded inventory after a partial consignment. It treats a partial dispatch as a final operational event for the remainder.
2. **Permit dispatch above the reservation.** Would require a separate, explicit source of additional stock and a corresponding accepted amendment or allocation. Otherwise the seller could ship quantity the buyer never accepted.
3. **Require dispatch of the entire reserved quantity.** Simplifies inventory accounting but prevents partial consignments and may not reflect real fulfilment.

**Proposed default:** Option 1. It respects the reservation, while making clear that the remainder is released only through an explicit seller dispatch action—not automatically by a background job.

**Work if changed:** Rework dispatch validation, reservation allocation/release and acceptance tests. Any over-reservation route must specify how additional inventory is authorised before dispatch.

---

## SPEC-43 — Who may initiate a DealPass

**Question for COSMY:** Can a seller initiate a DealPass, or is initiation limited to a buyer (including an eligible aggregator acting as buyer) responding to a published offer?

**Specification references**
- §4.3, step 2 (line 299): “The buyer or the seller proposes (version 1).”
- §11.13, create transition (line 1307): names a verified buyer / approved aggregator with `deal:propose`.
- §13.8 (line 1742): `POST /deals` accepts `offer_id`, quantity, price and terms; there is no counterparty field.

**Current implementation**
- `apps/api/src/modules/dealpass/deals.service.ts`, `requireEligibleBuyer()` and `propose()`: only a verified buyer or an approved aggregator can initiate against another organisation's published offer. The offer owner is the seller. The seller negotiates by countering.
- The request does not identify a second party independently of the offer.

**Options and consequences**
1. **Keep buyer-initiated proposals against seller-published offers.** Keeps the current request contract and marketplace flow. The seller can counter, reject or negotiate, but cannot originate a DealPass using this endpoint. This leaves §4.3's “buyer or seller” wording to be corrected or clarified.
2. **Allow either party to initiate.** Requires a defined seller-originated request shape, a nominated eligible buyer, offer ownership and publication rules, role/permission checks, related-party checks, and a decision about which party controls the offer and price terms.

**Proposed default:** Option 1 for the pilot. Record that this is a narrower implementation reading of §4.3, not a claim that the current wording is unambiguous.

**Work if changed:** Extend the API request and validation model, seller and buyer UI flows, authorization tests, and offer/deal invariants. Do not infer the counterparty from client-supplied IDs without verifying both parties and the offer.

---

## SPEC-44 — System-opened quantity dispute after bilateral agreement

**Question for COSMY:** When a tolerance breach automatically opens a quantity dispute, what should happen to that dispute after both parties confirm the same quantity and the platform posts a `mutual_agreement` determination?

**Specification references**
- §4.3, step 6 (line 303): outside tolerance, a quantity dispute opens automatically; the parties may then agree by `mutual_agreement`, or an admin may decide through `dispute_resolution`.
- §9.4 (lines 736 onward): `mutual_agreement` is a valid determination method; determinations are superseding records and drive commission.
- §9.7 (lines 804–824): an open or otherwise active deal-affecting dispute blocks completion.
- §11.18 (lines 1396–1416): defines dispute states and the available transitions. It has no explicit system transition for a system-raised quantity dispute closing when both parties agree.
- §11.18 (line 1409): a separate rule closes an **appeal** when a `mutual_agreement` determination is posted during that appeal. That rule concerns an appeal, not the original system-opened dispute.

**Current implementation**
- `DealFulfilmentService` opens a system-raised quantity dispute after a tolerance breach, sets the deal and commission-obligation holds, and—when B6 is enabled—posts a provisional `undisputed_minimum` determination.
- `confirmQuantity()` posts the `mutual_agreement` determination once both parties confirm the same figure. It does not close the original dispute. The source comment records this as SPEC-44 / M6.
- `openDisputeRow()` only creates an `open` dispute; M4 does not implement the M6 dispute-resolution workflow.

**Implemented 29 Nov 2026 (DEC-IMPL-1, commit `4fce373`):** `closeByAgreement()` runs in the transaction that posts the `mutual_agreement` determination and closes only system-opened `quantity` disputes in `open`, `under_review` or `awaiting_party` (outcome `mutual_agreement`, rationale naming the determination, audit `dispute.closed_by_agreement`); a concurrent status change returns 409 `DISPUTE_CHANGED` and rolls back the whole confirmation. Holds are released (audit `deal.hold_released`) only when no other deal-affecting dispute is active, resolved in its appeal window or appealed. Migration `20261129100000_spec44_dispute_agreement`; v3.2 §11.18 row; tests in `m4-dealflow.test.ts` (closure, one-sided confirmation, repeated confirmation, other dispute keeps the hold, `under_review` closes, `determination_pending` untouched, stale determination).

**Options and consequences**
1. **Close the system-opened quantity dispute by recorded bilateral agreement.** Once both parties have confirmed the same quantity and the `mutual_agreement` determination has committed, close only the associated system-opened quantity dispute with a distinct audit reason/disposition. This is a consensual resolution, not an automated merits decision. The implementation must keep the deal on hold if any other deal-affecting dispute remains open.
2. **Keep the dispute open for Compliance/M6.** Preserves the current conservative rule and requires a staff dispute action before completion. It can leave a mutually agreed quantity deal blocked until the M6 workflow exists.
3. **Add a one-step staff closure action.** A Compliance user reviews the bilateral evidence and records closure. This adds an operational step and requires authority, audit and permission rules.

**Proposed default:** Option 1, but only after both parties have confirmed the same quantity and the final mutual determination has been successfully posted. Do not close on a one-sided confirmation. Add a specific dispute transition/disposition and audit event; do not represent it as a maker-checker dispute merits decision. Keep all other disputes and holds intact.

**Work if changed:** Extend the dispute lifecycle and service transaction, link the dispute to the determination, make closure idempotent, audit the reason, and test rollback, stale determination, duplicate confirmation and concurrent cases. Do not copy the appeal-withdrawal transition blindly; it has a different subject and meaning.

---

## SPEC-45 — Does the proposer also explicitly accept?

**Question for COSMY:** Is submitting version 1 itself acceptance, or must the proposer and counterparty each explicitly accept the same version and content hash?

**Specification references**
- §9.1, confirmation rules 1–3 (lines 700–703): binding acceptance needs `deal:accept`; acceptance checks the displayed hash; terms lock only when both parties have `terms_accept` on the same version.
- §4.3, step 3 (line 300): both owners accept the same version.
- §11.13 (line 1309): accepted transition requires both owners.
- §13.8 (lines 1742–1744): proposal and acceptance are separate endpoints.

**Current implementation**
- `DealsService.propose()` creates a negotiating deal and version.
- `DealsService.accept()` records a `terms_accept` for the acting organisation and waits until the other party has accepted the same version.

**Options and consequences**
1. **Require explicit acceptance by both owners.** Each party confirms the version and hash actually reviewed. Proposal is not a binding acceptance.
2. **Treat the proposer as having accepted by proposing.** Removes one action, but merges proposal and binding acceptance and does not match the explicit two-party confirmation model in §9.1.

**Proposed default:** Option 1. It is already implemented and is the clearest reading of §9.1 and §4.3.

**Work if changed:** Would require specification and data-model changes to the proposal confirmation, acceptance evidence and status transition. Do not infer acceptance from the act of proposing.

---

## SPEC-46 — Who must accept an amendment?

**Question for COSMY:** Must both parties' owners accept an amendment, or is the counterparty's acceptance alone sufficient?

**Specification references**
- §9.1, confirmation rule 4 (line 703): a new material-terms version must be accepted by both parties; the previous accepted version stays in force until both accept.
- §11.13, Amendments (lines 1328–1332): “Both parties then accept it”; previous accepted version remains in force until both accept.
- §13.8 (line 1753): endpoint is described as counterparty acceptance, which is narrower wording.

**Current implementation**
- `DealsService.proposeAmendment()` records the amendment proposal; acceptance confirmations are required from both parties before the new version takes effect. The previous accepted version remains in force until then.

**Options and consequences**
1. **Require both parties to accept the same amendment version and hash.** Makes both parties' assent explicit and follows §9.1 and §11.13.
2. **Require only the counterparty to accept.** Treats the proposer's amendment as implicitly accepted by submission; simpler, but conflicts with the “both parties” text.

**Proposed default:** Option 1. This is the stricter and more explicit reading already built.

**Work if changed:** Adjust amendment confirmation rules, stale-version handling, audit evidence and tests. Do not activate a new amendment on one party's acceptance unless COSMY explicitly approves that meaning.

---

## SPEC-47 — Hash included in a claim waiver

**Question for COSMY:** Which content hash must the owner echo in `POST /deals/{id}/claim-waiver {determination_id, content_hash}`?

**Specification references**
- §9.7, early claim-window waiver (lines 826–834): each owner records a `claim_waiver` for the current determination; the request includes `determination_id` and `content_hash`.
- §9.1 (lines 691–703): `deal_versions.content_hash` is the SHA-256 hash of canonical version JSON, and acceptance validates the version/hash the party saw.
- §13.8 (line 1754): claim-waiver request has the same two fields and rejects stale determinations.

**Current implementation**
- The waiver is bound to the current accepted version's content hash and the current determination ID. A later determination makes earlier waivers stale.

**Options and consequences**
1. **Use the content hash of the accepted version currently in force.** Binds the waiver to the commercial terms that apply to the deal; reuses the established version hash.
2. **Define a separate hash of the determination.** Could bind the quantity result more directly, but the specification does not define a determination-hash format or canonicalisation contract. It would require a new versioned protocol.

**Proposed default:** Option 1. It uses the existing `deal_versions.content_hash` contract and avoids inventing a second hash format.

**Work if changed:** Define a canonical determination payload, version its hash scheme, update API/UI contracts, and test stale determinations and changed accepted versions.

---

## SPEC-48 — Formal approval of B6 provisional accrual

**Question for COSMY:** Approve or reject the recommended B6 rule: provisional commission accrues during a quantity dispute on the lower of dispatched and received quantities, then is adjusted or reversed by the final determination.

**Specification references**
- §3.1, B6 (line 149): “Yes”, on `min(dispatched, received)`, adjusted or reversed by the final determination; gate G0; status RECOMMENDED.
- §4.3, step 6 (line 303): provisional determination on the undisputed minimum if B6 is approved.
- §9.4 (lines 736 onward): the determination is the only basis for accrual; later determinations use the reversal/re-posting protocol.

**Current implementation**
- `provisional_accrual_on_quantity_dispute` is registered as a financial setting (`apps/api/src/modules/settings/registry.ts`, line 47).
- On a tolerance breach, `DealFulfilmentService` reads the setting; when true, it posts an `undisputed_minimum` provisional determination, and when false it records no provisional determination.
- The setting is versioned and changed through maker-checker. The current recommended seed is `true`.

**Options and consequences**
1. **Approve B6 = yes.** Commission begins on the provisional undisputed minimum; the eventual determination reconciles both sides through the posting protocol. This is the v3.2 recommended position.
2. **Approve B6 = no.** No commission accrues on the provisional minimum; obligations remain pending until a final determination is posted. This delays accrual until the dispute is resolved.

**Proposed default:** Option 1, matching the v3.2 RECOMMENDED value. This is a formal COSMY decision, not an engineering default.

**Work if changed:** If B6 is rejected, retain the setting and test the false branch explicitly. Whichever choice is made, add/retain tests for both values, the provisional basis, and subsequent adjustment/reversal. The implementation must never accrue from a deadline alone.

---

## SPEC-49 — Are P-03 reminder days configurable?

**Question for COSMY:** Should the day-2 and day-5 receipt reminders be independently versioned settings, or remain fixed as stated in P-03 while only the day-7 case threshold is configurable?

**Specification references**
- §3.3 opening paragraph (line 193): every operating parameter is described as configurable and stored in `system_settings_versions` with maker-checker.
- §3.3, P-03 (line 199): reminders on days 2 and 5; case opens day 7; silent party gets 5 more days.
- §11.13 (line 1322) and §3.3, P-03 (line 199): no automatic adverse decision for non-response; the job may open a case but does not decide merits.

**Current implementation**
- `DealFulfilmentService` defines `REMINDER_DAYS = [2, 5]` as constants (line 20).
- The case day is read from the versioned `deal_non_response_case_days` setting (`apps/api/src/modules/settings/registry.ts`, line 26; `deal-fulfilment.service.ts`, line 334).
- Each reminder is sent once and audited; it does not change deal status or decide a dispute.

**Options and consequences**
1. **Keep days 2 and 5 fixed; keep the case day versioned.** Preserves the exact P-03 reminder schedule and avoids introducing extra operational knobs. This is a deliberate narrow reading of P-03, and COSMY must explicitly accept it against §3.3's general configurability statement.
2. **Make both reminder days versioned settings.** Aligns every P-03 timing value with §3.3's configurability rule, but adds setting keys, validation, migration/seed, maker-checker paths and tests. It allows operators to change reminder timing under governance.

**Proposed default:** Option 1, keeping the P-03 reminder days at 2 and 5 as written, with day 7 remaining configurable. Record this explicitly as a P-03-specific exception to the general §3.3 setting rule.

**Work if changed:** Add two versioned setting keys, migrations/seeds, validation and maker-checker tests; ensure already-dispatched deals follow the intended effective-date rule and that each reminder remains exactly-once per configured day.

---

## SVC-08 — Independent Reviewer visibility and escalation notifications

**Question for COSMY:** Should an Independent Reviewer be able to read all escalated / external-review actions, or only actions explicitly assigned to them as an eligible reviewer?

**Specification references**
- §5.7 (lines 439–445): Super Admins and the Independent Reviewer are notified after escalation; if nobody is eligible, COSMY appoints an external reviewer with a temporary Independent Reviewer account. No eligibility rule is relaxed.
- §5.8 (line 479): Independent Reviewers see only records attached to actions they're asked to decide.
- §11.19 (lines 1416–1427): `eligible_approver_ids` is captured/refreshed; an action can be `external_review_required` without expiring.
- §13.12 (line 1788): the escalated/external-review queue endpoint is available to Super Admin and Independent Reviewer.

**Current implementation**
- `AdminActionsController` permits Independent Reviewers to request the escalated/external-review queue, but returns their personal eligible inbox rather than the Super Admin's global queue (`apps/api/src/modules/admin/admin.controllers.ts`, lines 29–35).
- `AdminActionsService.inbox()` filters by `eligibleApproverIds` (`admin-actions.service.ts`, lines 200–205); `getVisible()` returns 404 unless the reviewer is the maker, is explicitly eligible, or is Super Admin (lines 218–222).
- The hourly `runEscalation()` refreshes eligibility (lines 227–250). Until the temporary reviewer has been granted the role and included in the eligible list, they cannot open the action.
- `notifyEscalation()` currently emails all active Super Admins and Independent Reviewers (lines 278–285), including reviewers who may not be allowed to open that particular action.

**Implemented 29 Nov 2026 (DEC-IMPL-2, commit `955e712`):** visibility unchanged (already least-privilege). `notifyEscalation()` now emails Super Admins and only the Independent Reviewers eligible for the action; the hourly refresh sends `admin_action_assigned` once to anyone newly recorded as eligible on an escalated or external-review action. v3.2 §5.7 step 2 note; tests in `maker-checker.test.ts` (conflicted reviewer neither emailed nor able to open; appointed reviewer 404 before refresh, notified once after, then sees the action).

**Options and consequences**
1. **Keep per-action visibility restricted to assigned/eligible reviewers.** Best matches §5.8. Notification recipients should be aligned with actual access, with an explicit notification when the appointed external reviewer becomes eligible. It avoids a notification that leads to a 404.
2. **Allow any Independent Reviewer read-only access to all escalated and external-review actions, while keeping approval restricted to eligible approvers.** Reads the queue wording in §13.12 broadly, but is a deliberate exception to §5.8's “only records attached” restriction and exposes more action information to the reviewer population.
3. **Allow Super Admin global queue access and Independent Reviewer access only after appointment/eligibility.** Preserves least privilege, but requires the UI and notification wording to distinguish the global queue from the reviewer's assigned inbox.

**Proposed default:** Option 3. Super Admin retains the global queue. An Independent Reviewer—including an appointed temporary reviewer—can see an action only after they are explicitly attached as an eligible reviewer; approval/rejection remains subject to §5.4 and all conflict checks. Notify the assigned reviewer once eligibility has been recorded, rather than notifying every reviewer who cannot open the record. This is a least-privilege proposal, but it narrows §5.7's literal notification wording: §5.7 says Super Admins and the Independent Reviewer are notified after escalation. COSMY must expressly decide whether to approve narrower notifications to assigned/eligible reviewers, or retain broader notifications while keeping access restricted under §5.8. Do not treat Option 3 as fully reconciling all three clauses.

**Work if changed:** Update notification recipient selection and the external-reviewer assignment/refresh path; provide a notification at the moment an appointed reviewer becomes eligible; test eligible and ineligible reviewers, cross-action access, stale eligibility, temporary grants and approval denial when not eligible. Do not grant approval rights merely because a user can read the action.

---

## COSMY decision log

| ID | Decision | COSMY response | Decision owner | Date | Rationale / conditions |
|---|---|---|---|---|---|
| SPEC-42 | Dispatch versus reserved quantity | **Approved — proposed default (option 1)** | Product owner for COSMY | 23–28 Nov 2026 | Approval of "all pending COSMY decisions" (23 Nov), confirmed for SPEC-42–49 and SVC-08 on 28 Nov. Already implemented; no change |
| SPEC-43 | Buyer-only or either-party initiation | **Approved — proposed default (option 1)** | Product owner for COSMY | 23–28 Nov 2026 | Buyer-initiated proposals for the pilot; recorded as a narrower reading of §4.3 step 2. Already implemented |
| SPEC-44 | Closure of system-opened quantity dispute after mutual agreement | **Approved — proposed default (option 1)** | Product owner for COSMY | 23–28 Nov 2026 | Close only the system-opened quantity dispute, only after both parties confirm the same figure and the `mutual_agreement` determination is posted; distinct disposition and audit event; other disputes and holds unchanged. **Implemented 29 Nov 2026** (DEC-IMPL-1, `4fce373`) |
| SPEC-45 | Explicit acceptance by proposer | **Approved — proposed default (option 1)** | Product owner for COSMY | 23–28 Nov 2026 | Already implemented |
| SPEC-46 | Both-party amendment acceptance | **Approved — proposed default (option 1)** | Product owner for COSMY | 23–28 Nov 2026 | Already implemented |
| SPEC-47 | Hash used in claim waiver | **Approved — proposed default (option 1)** | Product owner for COSMY | 23–28 Nov 2026 | Already implemented |
| SPEC-48 | B6 provisional accrual | **Approved — proposed default (option 1, B6 = yes)** | Product owner for COSMY | 23–28 Nov 2026 | Setting seeded `true` stays; both branches stay tested. Already implemented |
| SPEC-49 | Configurability of P-03 reminder days | **Approved — proposed default (option 1)** | Product owner for COSMY | 23–28 Nov 2026 | Days 2 and 5 fixed, day 7 versioned: recorded as a P-03-specific exception to the general §3.3 configurability rule. Already implemented |
| SVC-08 | Independent Reviewer visibility / notifications | **Approved — proposed default (option 3)** | Product owner for COSMY | 23–28 Nov 2026 | Super Admin keeps the global queue; an Independent Reviewer sees an action only once attached as eligible. The approval of the proposed default is read as approving the **narrower notification** it describes (notify assigned/eligible reviewers when eligibility is recorded, not every reviewer). **Implemented 29 Nov 2026** (DEC-IMPL-2, `955e712`) |

## Governance and implementation notes

- This record does not accept M4 Increment 1, approve a release, satisfy G0–G3, or authorise real participant data.
- PR #2 remains a draft. No policy-sensitive code change should be treated as approved solely because it appears in the current implementation.
- M4-STAB-01, IMPL-30, the three Increment 1 documentation inconsistencies and other outstanding test findings remain tracked separately in `planning/m4-increment-2-open-issues.md`.
- No options in this record authorise a silent exception to the financial separation, append-only ledger, maker-checker, organisation-isolation or release-gate controls.
