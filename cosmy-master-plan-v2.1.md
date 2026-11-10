# COSMY UCO Exchange: Master Plan v2.1 (correction pass)

Prepared for: Ikram, COSMY Group · Date: 7 Nov 2026 · Status: **Correction pass on v2. Not approved. No code, migrations or scaffolding until COSMY gives explicit approval.**

**Scope.** This document corrects `cosmy-master-plan-v2.md`. It keeps v2's structure and terminology and doesn't rewrite it. Each correction lists:
- the v2 section affected
- the contradiction or missing invariant
- the v2.1 wording, schema or API change
- the acceptance tests affected
- what it blocks: **Coding**, **Release A go-live**, or **Release B go-live**

**What this pass doesn't change.** None of COSMY's confirmed rules change, and no pending decision is treated as approved. Where a fix needs a new business choice, it's added to the decision register as a new item (B24 onward) and marked ⏳.

**Conventions introduced here**
- **Money:** all amounts are integer paise.
- **Sign convention for the commission ledger:** a **positive** `amount_paise` or `gst_paise` *increases* what the obligor owes COSMY. A **negative** value *decreases* it.
- **"Invariant":** a condition the system must keep true after every committed transaction. Each one is checked by a constraint, by the posting function, and by the nightly integrity job.

---

## C1. Commission reconciliation without double-counting

**v2 sections affected:** §9.5 item 6, §9.6, §11.6 Release A acceptance criterion 5, §6 (`commission_ledger`, `commission_invoice_lines`), §5.15.

**Issue.** Criterion 5 read: "Ledger balance = invoice lines − allocations − waivers − reversals ± adjustments". Allocations already create ledger `payment` entries (X15), so subtracting allocations again from a ledger-derived balance counts each payment twice. v2 also never defined how GST, credit notes, write-offs, or entries posted *after* an invoice was issued enter either balance.

**v2.1 change: two independent balances, computed from different tables, plus a reconciliation between them.**

**(a) Ledger entry types and signs (replaces the entry-type list in v2 §6)**

| entry_type | amount_paise | gst_paise | Posted when | Covered by (see (c)) |
|---|---|---|---|---|
| `accrual` | + | 0 | determination posted | invoice line or supplementary line |
| `adjustment` | ± | 0 | correction, price adjustment, re-determination (maker-checker) | line, supplementary line or credit note |
| `reversal` | − (exact negation of the reversed entry) | − (negation) | re-determination, voided deal, correction | credit note if the reversed entry was covered, otherwise uncovered (it nets against an uncovered accrual) |
| `waiver` | − | 0 | maker-checker waiver | credit note (required if the obligation has an issued line) |
| `write_off` | − | − (GST share, per the CA) | maker-checker write-off | write-off record against the line |
| `invoice_gst` | 0 | + | invoice line issued | the line itself |
| `credit_note_gst` | 0 | − | credit note issued | the credit note itself |
| `payment` | − (commission share) | − (GST share) | allocation of kind `apply` | the allocation |
| `payment_reversal` | + | + | allocation of kind `reverse` | the allocation |
| `credit_refund` | + | 0 | offline refund of a credit balance (maker-checker) | the refund record |

**GST split rule for payments.** An allocation to a line is split between commission and GST in proportion to the line's *outstanding* commission and GST. Any rounding remainder goes to commission. This keeps the split stable.

**(b) Ledger balance** (the source of truth for what is owed)

> **LB(o) = Σ over all ledger entries e of obligation o of (e.amount_paise + e.gst_paise)**
>
> **LB_net(o) = Σ e.amount_paise**, which is the commission excluding GST, used for revenue reporting.

**(c) Invoice-side balance** (computed **only** from invoice tables, never from the ledger)

> **IB(line) = line.amount_paise + line.gst_paise**
>   **− Σ active allocations to the line** (kind `apply` minus kind `reverse`)
>   **− Σ credit notes issued against the line** (amount + GST)
>   **− Σ write-off records against the line** (amount + GST)
  **+ Σ credit refunds recorded against the line** (an overpaid line has a negative IB, and a refund brings it back toward zero)

**Uninvoiced delta.** These are ledger commission entries not yet covered by any invoice line, supplementary line or credit note. Coverage lives in a new append-only table `commission_entry_coverage(entry_id UNIQUE, line_id | credit_note_id | writeoff_id | refund_id)`. The ledger stays immutable, so entries are never updated to mark coverage.

> **Δ(o) = Σ e.amount_paise for entries e of o of types {accrual, adjustment, reversal, waiver} that have no coverage row**

**(d) Reconciliation invariants** (checked nightly; any non-zero difference raises an alert)

| ID | Invariant | Meaning |
|---|---|---|
| R1 | **LB(o) = Σ IB(issued, active lines of o) + Δ(o)** | The ledger agrees with the invoices plus whatever hasn't been invoiced yet |
| R2 | For each verified payment p: **p.amount = Σ active allocations(p) + p.unallocated_paise** | Every rupee received is either allocated or visible as unallocated |
| R3 | For each allocation a: **exactly one ledger entry** (`payment` for kind `apply`, `payment_reversal` for kind `reverse`), where **amount + GST of that entry = −a.amount** for apply and **+a.amount** for reverse | Allocations and ledger payment entries correspond one to one |
| R4 | **Σ_o LB(o)** (portfolio receivable) **= Σ IB(all issued active lines) + Σ_o Δ(o)** | Control total for month-end |
| R5 | **LB_net(o) = target accrual(current determination) − Σ waivers − Σ write-offs (commission share) + Σ adjustments not caused by determinations − Σ payments (commission share) + Σ payment reversals (commission share) + Σ credit refunds** | Recomputes the whole ledger from first principles. This catches posting-function bugs |

**Replacement for Release A acceptance criterion 5 (v2 §11.6):**
> "R1–R5 hold for every obligation and payment in the nightly integrity job and in the financial test suite, with zero differences."

**Worked example (GST shown at an *illustrative* 10%; the real rate awaits the CA)**

| Step | Ledger entries for obligation o | LB(o) | Line gross | IB(line) | Δ(o) | R1 |
|---|---|---|---|---|---|---|
| 1. Accrual ₹1,000 | accrual +100000 | 100000 | — | — | 100000 | ✓ 0+100000 |
| 2. Invoice issued | invoice_gst +10000. Coverage(accrual → line) | 110000 | 110000 | 110000 | 0 | ✓ |
| 3. Payment ₹500 allocated | payment −45455 / −4545 | 60000 | | 60000 | 0 | ✓ |
| 4. Cheque bounces (allocation reversed) | payment_reversal +45455 / +4545 | 110000 | | 110000 | 0 | ✓ |
| 5. Re-determination lowers commission to ₹900 | reversal −100000, accrual +90000, credit_note_gst −1000. **One credit note (₹100 + ₹10 GST) covers both commission entries** (net −10000) | 99000 | | 110000 − 11000 = 99000 | 0 | ✓ |
| 6. Full payment ₹990 | payment −90000 / −9000 | 0 | | 0 | 0 | ✓ |

**Coverage rule:** a covering document can cover several entries. The sum of the covered entries must equal the document: −(credit note amount) for a credit note, and +(line amount) for a primary or supplementary line. The posting function checks this.

**Posting rule that makes R1 hold:** a ledger entry that changes the commission of an obligation **with an issued active line** must commit **in the same transaction** as its covering document. That document is a credit note for decreases, or a supplementary line for increases. If the covering document can't be created yet (for example, it needs an external accounting reference), the entry stays **uncovered** in Δ(o), and the obligation is flagged `invoice_correction_required`. R1 still holds. Finance's "Invoice corrections pending" queue lists those obligations.

**Schema changes**
- Add `commission_credit_notes` (invoice_id, line_id, amount_paise, gst_paise, external_ref, admin_action_id, issued_at).
- Add `commission_line_writeoffs` (line_id, amount_paise, gst_paise, admin_action_id).
- Add `commission_entry_coverage` 🔒.
- `commission_invoice_lines` gains `kind` (`primary` / `supplementary`). The partial unique becomes **UNIQUE(obligation_id) WHERE status = 'active' AND kind = 'primary'**.
- `commission_obligations` gains the flag `invoice_correction_required`.

**Tests added:** FIN-01 to FIN-08 (§C12) replay the worked example and its variants (partial payment, write-off, waiver with credit note, upward adjustment with a supplementary line, credit refund, unallocated receipt). In each, R1–R5 must hold.

**Blocks:** **Coding** (ledger design) and **Release A go-live**.

---

## C2. Allocation reversal uniqueness

**v2 sections affected:** §6 `commission_ledger` constraint `UNIQUE(allocation_id) WHERE entry_type IN ('payment','payment_reversal')`, and `commission_payment_allocations` (`reverses_allocation_id`).

**Issue.** If a reversal ledger entry carried the *original* allocation's ID, that constraint would block the reversal from existing alongside the original payment entry.

**v2.1 change: a reversal is its own allocation row.**
- `commission_payment_allocations` 🔒 gets the columns `id`, `payment_id`, `invoice_id`, `line_id`, `kind` (`apply` / `reverse`), `amount_paise` (always positive), `reverses_allocation_id`, `admin_action_id` and `at`.
  - `CHECK((kind = 'apply' AND reverses_allocation_id IS NULL) OR (kind = 'reverse' AND reverses_allocation_id IS NOT NULL AND admin_action_id IS NOT NULL))`
  - `UNIQUE(reverses_allocation_id)`: an allocation can be reversed at most once.
  - The posting function checks that the target has kind `apply` (a reversal can't itself be reversed) and that `reverse.amount = target.amount`. Partial reversal isn't allowed; to correct a figure, reverse and then re-apply.
- `commission_ledger` constraints:
  - **`UNIQUE(allocation_id) WHERE allocation_id IS NOT NULL`**. Every allocation, apply or reverse, has its own ID, so each one maps to exactly one entry.
  - `CHECK(entry_type NOT IN ('payment','payment_reversal') OR allocation_id IS NOT NULL)`
  - `payment_reversal` entries also set `reverses_entry_id` to the original `payment` entry. `UNIQUE(reverses_entry_id)` stays, so an entry can be reversed at most once.
  - The posting function checks that the entry type matches the allocation kind (`payment` ⇔ `apply`, `payment_reversal` ⇔ `reverse`).
- **Payment reversal** (for example a bounced cheque): `commission_payments.status → reversed` creates a `reverse` allocation for each active `apply` allocation of that payment, in one transaction.

**API:** `POST /admin/commission/payments/{id}/reverse` creates an admin action. On approval it executes the reversal (one reverse allocation and one ledger entry per active allocation). `POST /admin/commission/allocations/{id}/reverse` reverses a single misallocation.

**Tests:** FIN-09 (apply then reverse: both rows exist, R3 holds); FIN-10 (reverse twice: the second fails on UNIQUE(reverses_allocation_id)); FIN-11 (reverse a reverse: rejected); FIN-12 (payment reversal with three allocations: three reverse rows and three ledger entries, atomically).

**Blocks:** **Coding**.

---

## C3. Determination concurrency invariant

**v2 sections affected:** §9.3 (ledger rule), §6 `deal_quantity_determinations`, `deal_passes.current_determination_id`, §5.18 (appeals), §7.7.

**Issue.** v2 didn't guarantee a single current determination when two admin actions, an appeal decision, or a mutual agreement race each other. The existing constraints alone allow a chain to fork, or the "current" pointer to point at a non-tip determination.

**v2.1 change: invariants and the posting protocol.**

**Invariants**
- **D1 (linear chain):** for each deal, determinations form one linear chain. Two constraints enforce it:
  - `UNIQUE(deal_id) WHERE supersedes_id IS NULL` (only one root)
  - `UNIQUE(supersedes_id)` (no fork)
- **D2 (pointer = tip):** `deal_passes.current_determination_id` always points to the determination that no other determination supersedes. This is checked nightly, and the protocol below maintains it.
- **D3 (one accrual basis):** for each obligation, the net accrual equals the target computed from the current determination:
  > Σ(accrual + reversal + determination-caused adjustment entries) = target(current determination)
- **D4 (idempotent execution):** `UNIQUE(admin_action_id)` on determinations, and `admin_actions.executed_at` is set once. Replaying an approval doesn't create a second determination.

**Protocol (single function `post_determination(deal_id, expected_current_id, payload, source)`)**, run in one transaction:
1. `SELECT … FROM deal_passes WHERE id = $deal FOR UPDATE`. This lock serialises all determination writers for the deal.
2. If `current_determination_id IS DISTINCT FROM expected_current_id`, raise `STALE_DETERMINATION`. The API returns 409, and the admin action fails and is marked `stale`.
3. **Appeal guard:** if the deal has a dispute in `appealed`, reject any source other than `appeal_outcome` or `mutual_agreement` (`APPEAL_PENDING`). A `mutual_agreement` closes the appeal as `withdrawn` in the same transaction.
4. Insert the determination with `supersedes_id = expected_current_id`.
5. Lock both commission obligations (`FOR UPDATE`, buyer side first, then seller side, a fixed order). For each one, post `reversal` entries for the accrual entries tied to the previous determination, then a new `accrual` for the new target, applying the C1 coverage rule.
6. Update `deal_passes.current_determination_id`, `final_qty_kg` and status (§C4). Write the audit log and the outbox notifications. Commit.

**Where `expected_current_id` comes from**
- For an **admin action**, it's captured when the maker proposes, and stored in the action payload. If something else lands before the checker approves, the approval fails as stale, and the maker has to re-propose against the new current determination. The checker can't "approve anyway".
- For **party actions** (receipt that triggers the tolerance rule, a mutual `quantity/confirm`), the API reads the current ID under the same lock in step 1.

**Tests:** CON-01 (two approved admin determinations for one deal at the same moment: exactly one succeeds, the other is `stale`, and the ledger has exactly one new accrual pair); CON-02 (appeal decision against a mutual agreement in parallel: one succeeds, and the other gets 409 `STALE_DETERMINATION` or `APPEAL_PENDING`); CON-03 (the same admin action approved twice, by double click or retry: one determination, D4); CON-04 (nightly check finds a pointer that isn't the tip: alert raised, which should never happen in tests); CON-05 (a new determination while the obligation has an issued invoice line: entries are uncovered and the `invoice_correction_required` flag is set, R1 holds).

**Blocks:** **Coding**.

---

## C4. Quantity and quality outcomes after `quantity_final`

**v2 sections affected:** §5.13 (DealPass), §9.3 S3, S4 and S5, §6 `deal_quantity_determinations`, §4.3.

**Issues**
- `quantity_final` was marked "N (later changes come only from new determinations)", which reads as never changing, yet S3 and S4 allow returns and price changes afterwards.
- Price adjustments had no determination record, even though the commission base is quantity × price.
- The final state for a partial return with rejected quality wasn't defined.

**v2.1 change**

1. **Definition.** `quantity_final` means **"a current determination exists for this deal."** It doesn't mean the quantity can never change. Any later change is a *superseding* determination (§C3), never an edit. The table name `deal_quantity_determinations` is kept for continuity, but each row now records the **full commission basis**. New columns: `basis_version_id` (the deal version whose price applies), `price_paise_per_kg`, `kept_qty_kg`, `returned_qty_kg`, and `quality_outcome`. New `method` values: `price_adjustment` and `return`.
2. **Price adjustments are determinations too.** A price change agreed by amendment (both parties accept) posts a `price_adjustment` determination referencing the amendment version. An admin-decided price change (maker-checker) creates a version of kind `admin_adjustment` and a `price_adjustment` determination in one transaction. Commission is then re-posted per §C3.
3. **Completion conditions** (replaces the `quantity_final → completed` row in §5.13). The system moves a deal to `completed` only when **all** of these hold:
   - (a) a current determination exists
   - (b) `quality_status ∈ {accepted, adjusted}`
   - (c) `settlement_status = confirmed` (see §C5)
   - (d) no dispute on the deal is `open`, `under_review`, `awaiting_party`, `determination_pending` or `appealed`
   - (e) the appeal window of the last resolved dispute has expired

   **Once `completed`, the deal isn't reopened.** After completion, only commission-calculation disputes are accepted (they affect obligations, not the deal). Quantity and quality disputes must be raised before completion. The window for raising them is the B7/B24 quality claim window, default 7 days from receipt.

**Outcome table**

| Outcome | Deal status | quality_status | Determination | Inventory | Offline settlement (B) | Commission (C) |
|---|---|---|---|---|---|---|
| Quality accepted | stays `quantity_final`, then `completed` when §C4.3 holds | `accepted` | none new | none | unchanged | unchanged |
| Price reduced by amendment (both accept) | `quantity_final` | `adjusted` | `price_adjustment` (same qty, new price, basis = amendment version) | none | The parties settle the new value. If the buyer already paid more, the seller's refund is reported as a settlement with `payer = seller` | §C3 re-post: reversal plus new accrual on both sides. §C1 coverage rule applies |
| Price reduced by admin decision | `quantity_final` | `adjusted` | `price_adjustment` (admin_adjustment version, maker-checker) | none | as above | as above |
| **Partial return** (part rejected, the rest kept) | `quantity_final` | `adjusted` (the kept portion is accepted, possibly at an adjusted price) | `return` (kept_qty = final qty, returned_qty recorded) | `return_in` movement of returned_qty into a **quarantined** lot of the seller (new lot or an existing quarantine lot) | Settlement for the kept value. Refund of any excess is reported seller → buyer | Re-post on kept_qty × price |
| **Full return** | `voided` (terminal) | `rejected` | `return` (final qty 0) | `return_in` of the full quantity into a quarantined lot | Any amount the buyer already paid is refunded seller → buyer, reported and confirmed as a settlement. The voided deal's settlement view shows the net | Re-post to target 0 (reversal). Obligations → `reversed`. Credit note if invoiced |
| Later quantity change (dispute resolution or appeal) before completion | `quantity_final` | unchanged | superseding `dispute_resolution` / `appeal_outcome` | Movements only if goods physically moved (return_in / adjust with an admin action) | Parties adjust offline | Re-post per §C3 |
| Non-delivery after dispatch (S4) | `voided` | `rejected` (or unchanged if quality was never assessed) | `return` with qty 0, or none if no determination existed | `return_in` of the dispatched quantity to the seller's lot, or `adjust_loss` on the seller's lot if the goods were lost (admin action) | Refund, if any, reported seller → buyer | Reversal to 0, or obligations `reversed` with no entries |

**§5.13 rows replaced or added**
- `received | quantity_final → quantity_final` (Sys, a superseding determination). Reversible: yes, by a further determination. Audit: `deal.determination_superseded`.
- `quantity_final → voided` (Sys, when a `return` determination with qty 0 is posted through an approved dispute resolution). Not reversible.
- `quantity_final → completed` (Sys, when the §C4.3 conditions are met). Not reversible.

**Schema:** `deal_quantity_determinations` gains the columns above. `deal_versions.kind` adds `admin_adjustment` with `CHECK(kind <> 'admin_adjustment' OR admin_action_id IS NOT NULL)`. `inventory_lots` return lots: `status = quarantined` on creation when `source = return`.

**API:** `POST /deals/{id}/quality/dispute` must fall within the quality claim window (otherwise `422 CLAIM_WINDOW_CLOSED`). Admin dispute proposals accept `{outcome, determination: {method, kept_qty_kg, returned_qty_kg, price_paise_per_kg?}, inventory_actions[], evidence_refs[]}`.

**Tests:** OUT-01 to OUT-07, one per row of the outcome table. Each checks the deal status, quality_status, determination chain, movements, settlement view and commission net. OUT-08: no transition out of `completed` except commission-only disputes.

**New decision:** **B24**, the quality claim window (proposed: 7 days from `received`). ⏳

**Blocks:** **Coding**.

---

## C5. Three separate status concepts

**v2 sections affected:** §5.13, §5.14, §5.15, §4.3, §4.4, and UI (v1 §20).

**Issue.** v2 didn't say explicitly whether deal completion, buyer-seller settlement and commission collection depend on each other.

**v2.1 change (normative text, added as §5.0):**

| Concept | Field | Controlled by | Depends on | Never depends on |
|---|---|---|---|---|
| **Deal operational status** | `deal_passes.status` | DealPass lifecycle (§5.13 plus §C4) | Determinations, quality outcome, **settlement confirmed** (for `completed` only), and dispute state | Commission status or payment |
| **Buyer–seller offline settlement (Category B)** | `deal_passes.settlement_status`, derived from `offline_settlement_records` | The parties' reports and confirmations (§5.14) | Nothing else | Commission. COSMY never treats settlement as proof of anything financial for COSMY |
| **COSMY commission (Category C), buyer side and seller side** | `commission_obligations.status` ×2 | Determinations (accrual), invoices, verified payments, maker-checker corrections | Determinations only, for the amount | Settlement status. Deal completion |

**Explicit rules**
1. Commission accrues on a determination, even if settlement hasn't been reported.
2. Settlement confirmation **never** marks commission as paid, and commission payment **never** implies settlement.
3. A deal can be `completed` while commission is unpaid or overdue. Commission can be `paid` while the deal is still `quantity_final`.
4. **Overdue commission affects only the obligor org's *future* activity** (B8 restriction on new offers and deals). It doesn't change any existing deal's status.
5. A settlement dispute doesn't touch commission. A commission dispute doesn't touch the deal or settlement.
6. **UI:** the deal detail page shows three separate badges with fixed labels:
   - "Deal: …"
   - "Settlement (offline, between parties): …"
   - "COSMY commission, your side: …"

   No combined "fully paid" indicator is allowed.

**Tests:** SEP-01 (settlement confirmed and commission unpaid: deal `completed`, obligation `due`); SEP-02 (commission paid and settlement contested: obligation `paid`, deal `quantity_final`); SEP-03 (overdue commission: existing deal transitions still allowed, while new `POST /deals` is rejected with `ORG_RESTRICTED`); SEP-04 (UI snapshot test: three separate badges, no combined status).

**Blocks:** **Coding** (status logic) and **Release A go-live** (UI wording).

---

## C6. Maker-checker eligibility, conflict exclusions, and the no-bypass fallback

**v2 sections affected:** §3 B9 and B17, §4.6, §5.3, §5.15, §5.18, §7.7. Also inherited v1 §5 (the "Resolve dispute" row had no checker).

**Issue.** Several controls need a *different, uninvolved* person:
- the appeal decider
- the checker on a COI-affected item
- the verifier of a commission payment
- the director sign-off on a large waiver

v2 asked for only three named staff. With three, some actions can have no eligible approver, and v2 didn't define what happens then.

**v2.1 change**

**(a) Platform roles (revised).** Compliance, Finance, Academy Admin, Support, Super Admin, plus two new roles:
- **Independent Reviewer:** a checker and appeal decider of last resort. It's held by a COSMY director or an appointed external professional (for example COSMY's CA or counsel), with 2FA. It **can never be a maker**, and it has no other permissions.
- **Director:** an approval step for waivers and write-offs above the B9 threshold. Recommended as an **in-app role**, so the sign-off is part of the audited workflow. The alternative, an external sign-off recorded as evidence, is weaker; see B9.

**(b) Eligibility matrix**

| Action | Maker (eligible roles) | Checker / decider (eligible roles) | Additional approver | Exclusions (apply to every approver) |
|---|---|---|---|---|
| Org verification decision | Compliance | — (single step) | — | Membership of the org. A declared conflict |
| Revoke org verification | Compliance | Super Admin, Independent Reviewer | — | As above, plus the maker |
| Aggregator approval / founding exception | Compliance | Super Admin, Independent Reviewer | — | As above. Anyone holding a COSMY Aggregation membership when the applicant is COSMY Aggregation (always excluded) |
| Capability suspend or revoke | Compliance | Super Admin, Independent Reviewer | — | As above |
| Admin determination / dispute resolution with financial or inventory effect | Compliance or Finance | Super Admin, Independent Reviewer, or a second Compliance user | — | Membership of either party. Declared conflicts. The maker |
| **Appeal decision** | (no maker) | Super Admin, Independent Reviewer | — | Membership of either party. Declared conflicts. **The maker or checker of the decision under appeal** |
| Commission rule activation | Finance | Super Admin, Independent Reviewer | — | The maker |
| Commission correction, reversal | Finance | Super Admin, Independent Reviewer | — | Membership of the obligor. The maker |
| Commission waiver / write-off ≤ B9 threshold | Finance | Super Admin, Independent Reviewer | — | As above |
| Commission waiver / write-off > B9 threshold | Finance | Super Admin, Independent Reviewer | **Director** (a different person from the maker and checker) | As above |
| Commission payment verification | Finance (records) | Finance, Super Admin (verifies) | — | The recorder |
| Payment or allocation reversal | Finance | Super Admin, Independent Reviewer | — | The maker |
| Academy refund | Finance | Super Admin, Independent Reviewer, second Finance user | — | The requester. The student (if staff) |
| Course price change, terms version activation | Academy Admin | Finance, Super Admin | — | The maker |
| Certificate or enrollment revoke | Academy Admin or Compliance | Super Admin, Independent Reviewer | — | The maker. The certificate holder |
| Platform staff role grant | Super Admin | **a different** Super Admin, or Independent Reviewer | — | The grantee. The maker |

**Conflict exclusion data:** new table `staff_conflicts` (user_id, org_id, kind: `membership`, `family`, `financial`, `other`, declared_at, ended_at, declared_by). Every approval checks:
- current or past-12-month membership of a party org
- any active `staff_conflicts` row for a party org
- earlier involvement with the same subject (maker or checker of the decision being appealed)

**(c) Minimum staffing**

| COSMY staff available | What works | What doesn't |
|---|---|---|
| 3 (Compliance, Finance, Super Admin) | All maker-checker pairs, except: **appeals** (the Super Admin was usually the checker); **anything where the Super Admin is conflicted**; payment verification while Finance is absent | Needs an Independent Reviewer for appeals and conflicts |
| **3 + Independent Reviewer (recommended minimum for Release A)** | Everything, including appeals and the large-waiver director step if the Reviewer is also the Director (allowed only if they're neither maker nor checker on the same action) | Throughput depends on the Reviewer's availability |
| 5 or more (2 Compliance or Finance, 2 Super Admin, 1 Reviewer) | Comfortable separation | — |

**(d) Fallback when no eligible approver exists: escalation, never a bypass**
1. The action stays `pending`. **The system never relaxes an eligibility rule.**
2. After 48h, the action is marked `escalated`. The Super Admin(s) and the Independent Reviewer are notified with the list of eligible-but-unavailable people.
3. If *nobody* is eligible (for example, everyone is conflicted), the action becomes `external_review_required`. COSMY appoints an external reviewer, who is given a temporary Independent Reviewer account (time-boxed, 2FA, maker-checker on the grant itself). There's no offline approval without an in-app action.
4. While an action is pending, the affected record stays in its current state. For example, no accrual happens without an approved determination, and overdue escalation on held obligations stays paused while the delay is on COSMY's side (v2 §5.18 SLA rule).

**Schema:** `admin_actions` gains `status` values `escalated` and `external_review_required`, plus `eligible_approver_ids` (snapshot) and `director_id`, `director_at`. There's a CHECK that maker, checker and director are pairwise distinct when set.

**Tests:** MC-01 (checker = maker: 403); MC-02 (a checker who is a member of a party: 403 COI); MC-03 (appeal decided by the original checker: 403); MC-04 (large waiver without a director step: not executed); MC-05 (nobody eligible: `external_review_required`, record unchanged); MC-06 (escalation after 48h: notifications sent, no change to the record); MC-07 (temporary reviewer grant expires: they can no longer approve).

**Decisions:** B17 is revised to "named staff for each role, **including an Independent Reviewer**". B9 is revised to "threshold amount, and whether the Director is an in-app role (recommended) or external evidence". Both ⏳.

**Blocks:** **Coding** (roles and admin_actions model) and **Release A go-live** (named staff, including the Reviewer).

---

## C7. Collection record correction: before confirmation vs through a dispute

**v2 sections affected:** §5.10 (record status note), §4.1 step 7, §6 `collection_records`, §7.1.

**Issue.** §5.10 allowed a supersede *only before* generator confirmation, while §4.1 let a dispute resolution create a superseding record. And there was no route for an error found after confirmation.

**v2.1 change: two distinct, separately authorised kinds of correction.**

| | Ordinary correction | Dispute-resolution correction |
|---|---|---|
| When | Derived record status is `pending_confirmation` (not yet confirmed or disputed) | Request status is `disputed` (raised before confirmation, or after confirmation within the claim window, see below) |
| Who | Aggregator owner | The system, as part of an **approved** dispute resolution (maker-checker per §C6) |
| Endpoint | `POST /collections/{id}/records/{rid}/supersede` | Executed by `POST /admin/actions/{id}/approve` for a dispute proposal containing `corrected_record` |
| Record fields | `supersedes_id`, `supersede_reason`, `correction_kind = 'ordinary'` | `supersedes_id`, `correction_kind = 'dispute_resolution'`, `created_by_dispute_id`, `admin_action_id`, `evidence_refs` |
| Constraints | `CHECK(correction_kind <> 'ordinary' OR (created_by_dispute_id IS NULL AND admin_action_id IS NULL))` | `CHECK(correction_kind <> 'dispute_resolution' OR (created_by_dispute_id IS NOT NULL AND admin_action_id IS NOT NULL))`. `UNIQUE(supersedes_id)` applies to both |
| Generator confirmation | Needed again for the new record | Not needed. The approved resolution is the decision, and it can be appealed (§5.18) |

**Disputes after confirmation:** a generator or aggregator can dispute a **confirmed** record within **B25**, the collection claim window (proposed 7 days). New §5.10 transition: `confirmed → disputed`.
- If the record was **already received into a lot**, a correction must include an inventory action in the same transaction: an `adjust_gain` or `adjust_loss` movement on the receiving lot, linked to the dispute and the admin action.
- If the lot doesn't have enough *available* quantity for a downward correction (it's already sold or reserved), the adjustment goes against **another active lot of the same aggregator**, chosen by Compliance, or the quantity difference is recorded as a **collection loss** against the aggregator with an integrity flag. Inventory never goes negative.
- Any change to a generator payout is recorded as a new settlement report between the parties, because Category B stays offline.

**Tests:** COL-01 (ordinary supersede after confirmation: 409); COL-02 (dispute-resolution correction without an approved action: rejected by the CHECK); COL-03 (confirmed → disputed within the window: allowed; after the window: 422 CLAIM_WINDOW_CLOSED); COL-04 (correction on a received record: adjustment movement posted, mass balance holds); COL-05 (downward correction larger than available: no negative stock, loss path taken with a flag).

**New decision:** **B25**, the collection claim window. ⏳

**Blocks:** **Coding**.

---

## C8. Academy refund, chargeback and access consequences (one consistent model)

**v2 sections affected:** §8 (refunds, suspension), §5.5, §5.6, §5.9, §5.17, §9.4, B12.

**Issue.** The full and partial refund paths, chargebacks before or after a refund, failed and pending refunds, and reversing a refund decision weren't specified together.

**v2.1 change**

**New policy parameters** (set under B12, legally reviewed):
- `partial_refund_access`: `keep` or `suspend`. Proposed: `keep`. A partial refund is a goodwill or discount gesture; access and the certificate are unchanged.
- `refund_after_completion_allowed`: `yes` or `no`, per counsel.
- `reenrol_after_full_refund`: `paid_only` (proposed) or `admin_free_reenrol` (maker-checker, ₹0 order).

**§5.17 refund states (revised):** `requested`, `approved`, `rejected`, `processing`, `processed`, `failed`, **`cancelled`**.
- `approved | failed → cancelled` requires maker-checker. **Once a refund is `processing` or `processed`, it can't be cancelled.**

**Rules**
1. **Suspension timing.** A **full** refund suspends the enrollment and certificate on `approved`, storing `status_before_suspension`. A **partial** refund suspends only if `partial_refund_access = suspend`.
2. **Restoration.** If a refund is `rejected` or `cancelled`, the enrollment and certificate go back to `status_before_suspension`. Audit events: `enrollment.reinstated`, `certificate.reinstated`.
3. **Finalisation.** A full refund that reaches `processed` moves the enrollment to `refunded` and the certificate to `revoked` (with `refund_id`). These are terminal.
4. **Pending or failed refunds.** Access stays suspended while a full refund is `approved`, `processing` or `failed`. After 7 days in `processing`, Finance gets an alert. For a `failed` refund, Finance either retries it (back to `processing`) or cancels it (maker-checker), which triggers restoration.
5. **Chargeback before any refund.** The transaction moves to `disputed`. The enrollment and certificate are suspended (storing their prior state). **A refund request on a disputed transaction is rejected** (`422 PAYMENT_DISPUTED`), so the student can't be paid back twice.
   - **Dispute won:** the transaction goes back to `captured`, and the enrollment and certificate are restored.
   - **Dispute lost:** this is treated as a full refund. The enrollment becomes `refunded`, and the certificate becomes `revoked` with `payment_dispute_ref`.
6. **Chargeback after a processed refund.** The transaction stays `refunded` and the flag `dispute_after_refund` is set. Finance contests the chargeback with the refund evidence. There's no access change, because access was already revoked. If COSMY loses anyway, a recovery is recorded as a loss (Finance report).
7. **Refund after completion.** This is allowed only if `refund_after_completion_allowed = yes`. If the certificate is revoked, **the aggregator capability isn't changed automatically.** Compliance gets a review task, because approval was a separate decision.
8. **Reversing a processed refund** isn't possible on the platform. The student re-enrolls under `reenrol_after_full_refund`.

**Schema:**
- `course_payment_refunds.status` adds `cancelled`, plus `kind` (`full` / `partial`).
- `academy_certificates` gains `payment_dispute_ref`. Its CHECK becomes `status <> 'revoked' OR refund_id IS NOT NULL OR payment_dispute_ref IS NOT NULL OR revocation_admin_action_id IS NOT NULL`. It also gains `status_before_suspension`.
- `course_payment_transactions` gains the flag `dispute_after_refund`.

**Tests:** REF-01 (partial refund with `keep`: access unchanged); REF-02 (partial with `suspend`: suspended, then restored if cancelled); REF-03 (full refund approved, then processed: refunded and revoked); REF-04 (full refund failed, then cancelled: restored to the prior state); REF-05 (cancel a refund that's processing: 409); REF-06 (chargeback, then refund request: 422 PAYMENT_DISPUTED); REF-07 (chargeback won: restored); REF-08 (chargeback lost: refunded and revoked with `payment_dispute_ref`); REF-09 (chargeback after a processed refund: flag set, no access change); REF-10 (refund after completion with an approved aggregator: capability unchanged, Compliance task created).

**Blocks:** **Release B go-live** (B12 parameters). The model itself is needed before Release B coding.

---

## C9. Decision gates: when each decision must be made

**v2 sections affected:** §3 (decision register), §11.5, §13.

**Issue.** v2 named seven "before coding" questions. Others (B18, B20, B21, B22, B23) also shape architecture, data exposure or payments, and they were left to "during the build" without a clear gate.

**v2.1 change: four gates. A decision must be made before its gate is passed.**
- **G0, before coding starts:** it shapes the data model, roles, workflow or infrastructure.
- **G1, before production data is loaded:** this includes **any real participant data, even on staging for UAT**. These decisions shape how personal and business data is exposed, kept or hosted.
- **G2, before Release A go-live:** commercial terms and legal or tax readiness for live operations.
- **G3, before Release B go-live and before any live payment:** course commercial, legal and payment readiness.

| ID | Decision (short) | Gate | Why this gate |
|---|---|---|---|
| B1 | COSMY as a separate aggregator org | **G0** | Seed data, COI exclusions, reports |
| B5 | Accrual only on a determination | **G0** | Core ledger logic |
| B6 | Provisional accrual on the undisputed minimum | **G0** | Determination methods, ledger postings |
| B7 | Quantity tolerance and the figure used within it | **G0** (the rule) / G2 (the value) | The rule shapes logic; the value is a setting |
| B9 | Waiver and write-off threshold, **Director in-app or external** | **G0** (Director model) / G2 (amount) | Roles and the admin_actions model (§C6) |
| B10 | Appeal rule | **G0** | Dispute lifecycle and eligibility |
| B13 | Founding-aggregator exception | **G0** | Release A onboarding path |
| B16 | Team size and release plan | **G0** | Schedule |
| B17 | Named staff **including an Independent Reviewer** (§C6) | **G0** (roles exist) / G2 (names) | Maker-checker can't be enforced without them |
| **B18** | Generators selling directly to buyers | **G0** | If "yes", it adds a generator selling capability, offer and DealPass permissions, and inventory for generators to Release A. If "no" (proposed), the design keeps it additive for later |
| **B23** | API and DB hosting region | **G0** | Infrastructure is set up on day 1. Moving the DB region after real data is costly |
| B24 (new) | Quality claim window | **G0** | Lifecycle guard (§C4) |
| B25 (new) | Collection claim window | **G0** | Lifecycle guard (§C7) |
| **B20** | Contact reveal timing | **G1** | Decides what personal and business contact data is exposed, and to whom. It must be fixed before real participants' data is in the system |
| **B22** | Retention periods | **G1** | Stated in the privacy notice that participants accept, and it drives the deletion design |
| G1-L (new) | Counsel-reviewed **privacy notice and consent text** | **G1** | Needed before collecting real personal data (DPDP readiness) |
| B2, B3 | Commission rates and base | G2 | Configuration and agreements |
| B4 | Commission on collections | G2 | Configuration (the design supports both) |
| B8 | Credit terms, overdue restriction | G2 | Jobs and agreements |
| B14, B15 | Counsel-confirmed eligibility checklists | G2 | Production verification gate |
| B19 | Late cancellation fee | G2 | Agreements |
| **B26 (new)** | **Which COSMY legal entity issues commission invoices**, its GSTIN, and the bank account shown for commission payment | G2 | Invoices and payment instructions |
| G2-L | Participant agreements (counsel), CA sign-off on commission invoices and GST fields, TCS/TDS view | G2 | Legal and tax readiness |
| B11 | Course price and tax | G3 | Checkout |
| B12 | Refund policy and the §C8 parameters | G3 (policy) / before Release B coding (parameters can be defaults) | Refund behaviour |
| **B21** | Gateway, **legal entity for the Academy merchant account**, dedicated Academy scope | G3, **but start merchant activation now** | Activation lead time is outside our control |

**Tests:** GATE-01 (in a production configuration, the app refuses to start the Release A go-live feature flag unless the G2 settings, active checklists and named staff exist); GATE-02 (the same for Release B, with terms approved and live gateway keys).

**Blocks:** this section defines what blocks what.

---

## C10. Inherited v1 sections: what must be reviewed alongside v2

**v2 sections affected:** the v2 header ("these v1 sections stay in force …").

**Issue.** v2 relied on v1 sections it didn't reproduce, and a reference alone doesn't show the two are consistent.

**What I did:**
- I **inspected the v1 file** (`/mnt/project-files/plans/cosmy-master-plan-v1.md`) by searching it for every state name, endpoint and rule that v2 or v2.1 renamed or changed.
- I read each matching passage and the retained sections' tables.

**This was a targeted consistency check, not a line-by-line re-verification of every v1 sentence.** I'm not claiming the retained sections are fully verified.

**v1 sections that stay in force, and the mismatches found (each one is patched by this v2.1 text)**

| v1 section (retained or referenced by v2) | Mismatch found | v2.1 patch |
|---|---|---|
| §5 Permission matrix | (1) "Unverified account" column is ambiguous. (2) "Resolve dispute" row has no checker. (3) No Independent Reviewer or Director roles. (4) Aggregator application endpoint refers to a non-existent "aggregator-applicant" org type | (1) v2 §4.6. (2)–(3) the §C6 eligibility matrix **supersedes the approval columns of v1 §5**. (4) v2 X12 |
| §8 Payment separation (incl. Razorpay sequence) | Refund described as an order-level state `refund_pending` | Superseded by v2 §5.4, §5.5 and §C8. The sequence diagram is otherwise consistent |
| §10 Collections and inventory | States `assigned`, `discrepancy` and `reserved_partial` | Superseded by v2 §5.10 and §5.11. Correction rules by §C7 |
| §11 Threat model (all tables) | D14 says commission "stays a receivable while disputed", but under v2 nothing may be accrued during a quantity dispute unless B6 applies | Reword D14: "Commission accrued on the current determination (including any provisional amount under B6) stays a receivable while disputed. Unaccrued amounts await determination." |
| §13 Compliance and sources | None (re-categorised in v2 §10.3) | — |
| §14.3 Module boundaries | Doesn't show that disputes call `post_determination`, or the invoice-coverage dependency | Add: disputes → dealpass (`post_determination`). commission → invoices (coverage) |
| §14.4 Data flows | Flow 3: "Delivery confirmed by both parties: writes the dispatch movement and two accruals" | **Replace:** "Dispatch writes the `dispatch` movement. Receipt evaluates tolerance. A determination (§C3) posts the accruals." |
| §14.9 Background jobs | No reconciliation-invariant job. "Confirmation-overdue escalation" was described as moving deal status | Add jobs `integrity-R1-R5-D2` (nightly), `admin-action-escalation` (hourly, §C6) and `claim-window-close` (hourly). Overdue escalation **only opens a determination case** |
| §17 API (global rules, Auth, Org profile, Files, Academy participant endpoints) | v1 endpoints `/collections/{id}/assign` and `/deals/{id}/confirm-delivery` | Superseded by v2 §7. The global rules stay |
| §19 Admin dashboard | "Discrepancy queue" and "Discrepancy rate". No "Escalated actions" or "Invoice corrections pending" queues | Rename to "Disputed collections" and "dispute rate". Add both queues |
| §20 UI/UX | Status labels "Delivered · Delivery confirmed". Dialog 2: "This is final and will trigger commission" | Labels: "Received · Quantity final". **Dialog 2 replaced:** "Record received quantity. If it's within the agreed tolerance of the dispatched quantity, it sets the final quantity used for COSMY commission. Otherwise a quantity review opens." Add the §C5 three-badge rule |
| §21.5 Metrics | "DealPasses reaching delivery_confirmed" | "… reaching `quantity_final`" |
| §22 Tests | F-17/F-18 call `confirm-delivery`. M-05 "quantity amendment after accrual". O-06 expects a `confirmation_overdue` status | Use `/receive`. M-05 becomes "re-determination after accrual" (§C3). O-06 expects the flag plus a `non_response` dispute, with no status change |
| §23 Deployment and operations | Go-live checklist lacks the v2.1 gates | Add: R1–R5 and D2 integrity green on staging, an Independent Reviewer named, G1 met before UAT with real participants |

**Recommendation (documentation only, not code):** once you approve v2.1's content, I'll produce **one consolidated baseline document (v3)** that merges the retained v1 sections, v2 and v2.1. The build would then reference a single source with no cross-document patching. **You should review that consolidated document before coding, because it's what implementation will follow.**

**Blocks:** **Coding** (the consolidated baseline is the reference for implementation).

---

## C11. Release schedule: conditional targets and absolute gates

**v2 sections affected:** §11.2, §11.3, §11.4, §11.6.

**Issues**
- The 14–15 day Release A figure had almost no contingency.
- **The v2.1 corrections add work:** coverage and credit notes, supplementary lines, eligibility and escalation, return outcomes, claim windows, and the refund model.

**Revised estimates**
- **Release A** is about **30 developer-days**, up from about 27.
- **Release B** is about **13**, up from about 12.

**v2.1 change: revised feasibility (replaces the v2 §11.2 team table)**

| Team | Release A (target → with 20% contingency) | Release B (after A) | Within 15 working days? |
|---|---|---|---|
| 1 developer | 36–39 → up to about 46 days | +15–18 | No |
| 2 developers | 19–20 → up to about 24 | +8–9 | No |
| **2 developers + QA** | **16–17 → up to about 20** | +7–8 | **No, not as a commitment.** 15 only if everything goes right |
| **3 developers + QA** | **14–15 → up to about 18** | runs in parallel, about day 16–18 | **Release A: 15 days is a realistic *target*, not a guarantee** |

**15 days is a conditional target for a tightly controlled, invite-only pilot. It's not a committed date.**

**Absolute gates.** None of these can be waived. If a gate fails, **the date moves.** No P0 control is removed or deferred to meet a date.

| Gate | When (3 developers + QA plan) | Pass condition | If it fails |
|---|---|---|---|
| G0 decisions | Day 3 | Every G0 item in §C9 decided | Start slips day for day |
| Consolidated baseline approved | Day 3 | v3 baseline approved by COSMY | Coding of affected modules waits |
| Feature freeze | Day 12 | Every Release A P0 feature complete, with tests | Launch moves. No P0 scope cut |
| G1 | Before UAT with real participants (day 13) | B20, B22, privacy notice | UAT uses synthetic data only. Launch moves |
| Quality and security gate | Day 13 | Zero open P0 bugs. Cross-tenant and security suites green. **Restore drill passed.** R1–R5 and D2 green | Launch moves |
| UAT sign-off | Day 14 | COSMY sign-off on the UAT script | Launch moves |
| G2 | Before go-live | Every G2 item met | Launch moves |
| G3 (Release B) | Before live payments | Every G3 item met, live webhook verified | Release B moves. Release A is unaffected |

**Tests:** GATE-01 and GATE-02 (§C9). A release checklist artefact is signed by COSMY for each gate.

**Blocks:** **Release A go-live** and **Release B go-live**. Planning starts once B16 is answered.

---

## C12. Test index for v2.1

| Area | New tests | v2 tests changed |
|---|---|---|
| Reconciliation (C1) | FIN-01 to FIN-08 | v2 §11.6 criterion 5 replaced by R1–R5. Q-14 and Q-17 must also assert R1–R5 |
| Allocations (C2) | FIN-09 to FIN-12 | P-04 now asserts reverse-allocation rows |
| Concurrency (C3) | CON-01 to CON-05 | Q-05 asserts the linear chain (D1) and the D2 pointer |
| Outcomes (C4) | OUT-01 to OUT-08 | Q-07, Q-08 and Q-09 are aligned to the outcome table |
| Status separation (C5) | SEP-01 to SEP-04 | — |
| Maker-checker (C6) | MC-01 to MC-07 | Q-10, Q-11 and Q-13 move under MC |
| Collections (C7) | COL-01 to COL-05 | C-01 unchanged |
| Refunds (C8) | REF-01 to REF-10 | A-03 unchanged. A-04 also asserts `status_before_suspension` |
| Gates (C9, C11) | GATE-01, GATE-02 | — |

---

## Change log (v2 → v2.1)

1. **C1:** Defined the ledger sign convention, the independent ledger and invoice balances, coverage, the uninvoiced delta, and the invariants R1–R5, with a worked example. Release A criterion 5 was replaced. Added credit notes, line write-offs, coverage and supplementary lines.
2. **C2:** A reversal is its own allocation row. Fixed ledger and allocation constraints.
3. **C3:** Determination invariants D1–D4 and the `post_determination` locking protocol. Stale handling for admin actions. Appeal guard.
4. **C4:** `quantity_final` now means "a determination exists". Price adjustments and returns are determinations. Outcome table for every quality and quantity case. Completion conditions defined. **New B24.**
5. **C5:** Normative separation of deal status, offline settlement, and commission (three badges in the UI).
6. **C6:** Independent Reviewer and Director roles. Eligibility matrix. `staff_conflicts`. Minimum staffing. Escalation with no bypass. B9 and B17 revised.
7. **C7:** Ordinary corrections vs dispute-resolution corrections. Disputes after confirmation within a claim window, with inventory consequences. **New B25.**
8. **C8:** One refund and chargeback model. New `cancelled` refund state. Restoration through `status_before_suspension`. Policy parameters under B12.
9. **C9:** Decision gates G0–G3. B18, B20, B21, B22 and B23 placed. **New B26** (invoicing entity) and G1-L (privacy notice).
10. **C10:** Targeted inspection of v1. mismatches in 13 retained or referenced sections listed and patched. A consolidated v3 baseline is recommended before coding.
11. **C11:** Estimates revised upward (A about 30, B about 13 developer-days). 15 days restated as a conditional target. Absolute gates.

---

## Decisions still awaiting COSMY approval (all ⏳)

**G0, before coding:**
- B1 COSMY as an aggregator
- B5 accrual on a determination
- B6 provisional accrual
- B7 the tolerance rule
- B9 the Director model
- B10 the appeal rule
- B13 the founding exception
- B16 team size
- B17 staff roles, including the Independent Reviewer
- **B18** direct generator sales
- **B23** hosting region
- **B24** quality claim window
- **B25** collection claim window

**G1, before production data:** **B20** contact reveal, **B22** retention, and a counsel-reviewed privacy notice.

**G2, before Release A go-live:**
- B2, B3 rates and base
- B4 commission on collections
- B7 tolerance value
- B8 credit terms
- B9 threshold amount
- B14, B15 checklists
- B17 names
- B19 cancellation fee
- **B26** invoicing entity
- Agreements, CA sign-off

**G3, before Release B go-live:** B11 price and tax, B12 refund policy and parameters, and **B21** gateway and merchant entity. **Start merchant activation now.**

---

## What is and isn't ready for approval

**Ready for your approval now (in principle):**
- v2's structure and business boundaries
- The v2.1 correction designs C1–C11 as written

These fix every item in your review. I'd like your explicit approval or changes on each one.

**Not ready yet:**
- **Coding.** It needs (1) your approval of v2.1, (2) the G0 decisions, and (3) the consolidated v3 baseline (documentation only), reviewed by you.
- **Release A go-live.** It needs G1 and G2, plus every gate in §C11.
- **Release B go-live.** It needs G3 and gateway activation.

**Not verified by me:**
- Every sentence of the retained v1 sections. I made a targeted check (§C10), not a full re-audit.
- Every legal and tax item marked 🔴 in v2 §10.3. These still need counsel or the CA.

*End of v2.1. Awaiting explicit COSMY approval. No code, migrations or scaffolding have been created.*
