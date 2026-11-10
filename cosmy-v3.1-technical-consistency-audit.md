# COSMY UCO Exchange: v3.1 Technical Consistency Audit

Prepared for: Ikram, COSMY Group · Date: 10 Nov 2026
Audited document: *Consolidated Baseline v3.1, Recommended Decisions Edition* (3,078 lines)
Status: **Audit for review. It approves nothing.** No code, migrations or scaffolding are authorized by this document.

---

## 1. Summary

**v3.1 isn't ready to hand to Claude Code yet.** The recommended decisions are mostly consistent with the v3 design, but 17 places need a change first:
- **2 blockers.** The file holds two different values for several decisions (A-01). The hosting decision B23 also contradicts the whole v3 architecture section (A-02).
- **9 major findings.** These are cases where the overlay asks for behaviour that the schema, API or lifecycles don't support yet, or actively contradict. Examples: P-05 bans automatic rejection but v3 still proposes it; P-10 makes e-way bills alert-only but v3 blocks dispatch; B12 depends on "before access starts", which v3 never records.
- **6 minor findings.** These are small schema or audit additions.

None of the findings changes a confirmed rule (CR1–CR9). Four of them need a decision from you (§6). The rest are mechanical and can go into the merge.

**Recommended next step:** merge the overlay and the fixes below into one canonical body (v3.2), with no "overlay vs body" precedence rule left. Then write the implementation specification from v3.2.

| Severity | Count | Meaning |
|---|---|---|
| Blocker | 2 | Claude Code would build the wrong thing, or would have to guess between two written values |
| Major | 9 | Needs a schema, API, lifecycle or permission change before build |
| Minor | 6 | A field, an audit event or a wording fix |

---

## 2. What was checked, and how

1. **The v3 body.** I compared the "Original v3 baseline" part of v3.1 line by line with the v3 file I delivered on 7 Nov (`cosmy-master-plan-v3.md`). It's identical apart from the new header. So every finding below comes from the overlay (§23–§30) meeting the unchanged v3 body.
2. **Each of the 27 decisions and 17 parameters** in §24–§25, checked against:
   - the decision register (§3)
   - permissions and maker-checker (§5)
   - workflows and determinations (§9, §10)
   - lifecycles (§11)
   - schema (§12)
   - API (§13)
   - threat model (§14)
   - architecture and operations (§16, §21)
   - tests (§20)
3. **The overlay against itself.** Do the blockers in §26 appear in the gate checklists in §27? Do the guardrails in §28 match the body?

As with the v3 consistency report, this is a document audit. It shows where the texts disagree or leave a gap. It doesn't prove that the design is free of loopholes.

---

## 3. Decisions with no conflict

These recommendations match v3 as written, or fill a blank that the schema already supports. They need no body change beyond replacing "⏳ proposed" with the recommended value when you approve them.

| Item | Why it's consistent |
|---|---|
| B1, B4, B5, B6, B10, B18, B24, B25, B27 | Same as the v3 proposed default |
| B2 (1% + 1%, no minimum) | `commission_rules.rate_bps` and `min_paise` hold it. Rate changes are versioned rules with `effective_from`, and obligations snapshot the rule (§9.8), so "never alter an accepted DealPass" already holds. Golden test M-01 stays valid. Add one golden test at 100 bps |
| B3, B8, B16, B17, B21, B22 | Same as v3. The values that were blank are business values, not structure |
| B7 (0.5%, buyer-received wins) | Same as v3. A breach already opens a dispute automatically (§11.18) |
| B11 (₹4,999) | `academy_courses.price_paise` plus `gst_mode` hold it. The tax display stays CA-blocked (G3-L2) |
| P-01 to P-04, P-06 to P-09, P-11, P-13 to P-15, P-17 | Same values as v3. The implementation notes match v3 behaviour (no auto-confirm, no auto-release, SLA breach escalates but doesn't decide) |

---

## 4. Findings

### Blockers

**A-01. Two values for the same decision in one file.**
- **Where:** v3.1 keeps the v3 body unchanged and puts the recommendations in a separate overlay, with a precedence rule: "the overlay wins". The body still says:
  - B2 "Buyer __ bps, seller __ bps"
  - B9 "Above ₹__"
  - B23 "API on Render (Singapore)"
  - P-05 "proposed for auto-rejection"
  - P-10 "E-way bill required above ₹50,000"
  - "27 open, none decided" in §22.1
- **Impact:** a developer or Claude Code reading §9, §11 or §16 builds the body version. The precedence rule sits 2,900 lines away. The tests in §20 also follow the body.
- **Fix:** merge into one body (v3.2). Each decision row then shows one value, its status (RECOMMENDED, BLOCKED or APPROVED) and its gate. Remove the precedence rule.

**A-02. B23 (India-only hosting) contradicts the v3 architecture.**
- **Where:** B23 now says production app, API, database, files, backups and DR copies all stay in India, and "avoid a Singapore API". The body still builds on Render (Singapore) and Vercel:
  - §1 architecture paragraph
  - §16.1 hosting
  - the §16.2 diagram (Vercel and Render subgraphs)
  - §16.7 secrets ("Render and Vercel")
  - §16.11 staging and rollback
  - §16.12 cost table
  - §21 operations
  - §22.5
  - B23 itself in §3.1
- **What else B23 touches:**
  - **Backups.** §16.7 adds a weekly encrypted `pg_dump` "to a separate storage account". That account must also be in India. The location of Supabase's own managed backups isn't stated in v3 and must be confirmed under CORP-04.
  - **Web front end.** Static files served from a global CDN are outside India by design. If "application in India" covers only server-side rendering, the API and personal data, a CDN for static, non-personal assets can stay. Otherwise the web app needs India-only hosting too. This is a question for counsel under CORP-04 (§6, Q1).
- **Fix:** rewrite §16.1, §16.2, §16.7, §16.11, §16.12 and §21 for the hosting option you choose (§6, Q1). Then re-price the cost table. Every provider and region must be checked against the provider's current documentation before selection. I haven't verified any provider's India region offering for this audit.

### Major

**A-03. P-05 forbids automatic rejection; v3 still proposes it.**
- **Where:**
  - §3.3 P-05: "otherwise proposed for auto-rejection"
  - §9.5, "Disputes used to avoid commission": "proposed for closure with outcome `rejected`"
  - §14, TM-N2: "Evidence required within 5 days or auto-reject"
- **Fix:**
  - When the deadline passes, set a flag `evidence_overdue_at` on the dispute and notify the reviewer.
  - A rejection is then an ordinary dispute resolution: the reviewer proposes it with a recorded reason, a checker approves it (§5.4), and it can be appealed (B10).
  - Reword TM-N2's control accordingly.
- **Tests:** new DSP-01 (deadline passes, so the flag is set, the status is unchanged and nothing is rejected) and DSP-02 (a reviewer rejects with a reason, the checker approves, and the decision is appealable).

**A-04. P-10 makes the e-way bill alert-only; v3 blocks dispatch.**
- **Where:** §11.13 `accepted → dispatched` guard ("required if value ≥ threshold"), and §13.8 `422 EWAY_BILL_REQUIRED`.
- **Fix:**
  - Replace the fixed threshold with two settings: `eway_bill_mode` (`off`, `alert` or `require`) and `eway_bill_threshold_paise`.
  - Until G2-L3, the mode is `alert`. Dispatch goes ahead, the deal gets an `eway_bill_missing` flag, and Compliance sees it in a queue.
  - The CA's answer under G2-L3 sets the mode and the scope (intra-state or inter-state).
  - `422 EWAY_BILL_REQUIRED` applies only in `require` mode.
  - The legal duty sits with the transporting parties; the platform only records and reminds.
- **Tests:** EWB-01 (alert mode: dispatch accepted and flagged) and EWB-02 (require mode: 422).

**A-05. §25 requires versioned settings with effective dates; the schema can't hold them.**
- **Where:** §25 and guardrail 10 say every rate, window, threshold, density and course parameter is a versioned setting with effective dates, maker-checker, a reason and audit. The §12 `system_settings` table has only key, value, version and `admin_action_id`: no history rows and no effective dates.
- **Duplicates:** two values are also stored outside `system_settings`:
  - Commission rates live in `commission_rules`. That's fine, because that table is already versioned, maker-checked and has effective dates.
  - Pass mark, attempts and cooldown live on `academy_courses`.
- **Fix:**
  - **History table.** Add `system_settings_versions` 🔒 (key, value, version, effective_from, reason, admin_action_id, created_at). `system_settings` becomes the "current value" view.
  - **Which version applies.** Every read uses the value in force at the event's time.
  - **Binding values are stamped.** A value that binds a specific object is written onto that object when it's created, so a later change never rewrites history. v3 already does this for `claim_window_ends_at`, `sla_due_at`, `reapply_after` and the deal version expiry. Extend it to `certificate_due_by` (A-08), the e-way mode on dispatch (A-04) and the density on each conversion (A-13).
  - **Course parameters.** State that the settings hold the platform default. A course copies the default when it's published, and changing it later goes through the course terms maker-checker. That way there's one source per value.
- **Tests:** SET-01 (a change with a future `effective_from` doesn't apply early) and SET-02 (changing the claim window doesn't move `claim_window_ends_at` on existing deals).

**A-06. B12's refund rule depends on "before course access starts", which v3 doesn't record. The gateway deduction also breaks the full/partial model.**
- **Where:**
  - §8.4 and §11.6 activate access as soon as a verified capture arrives. There's no field for when the student first used the course.
  - `course_payment_refunds.kind` (`full` or `partial`) decides what happens to access (§8.5). A "full refund minus a lawful gateway deduction" has an amount below the captured amount. Under the current wording it would be treated as partial, and with `partial_refund_access = keep` the student would **keep access** after being refunded.
- **Fix:**
  - Add `academy_enrollments.first_accessed_at`, set on the first lesson fetch.
  - State that `kind` describes the **effect on access** (full ends the enrollment), not the amount.
  - Add `deduction_paise` and `deduction_reason` to refunds. A `full` refund may deduct only a disclosed amount that counsel approves (G3-L1).
  - Set `refund_after_completion_allowed = no`, per B12.
- **Tests:** ACR-01 (refund before first access: kind full with a deduction, so access ends) and ACR-02 (refund after completion: rejected).

**A-07. B9's ₹25,000 Director threshold doesn't say what is compared.**
- **Where:** §5.4 has rows "≤ B9 threshold" and "> B9 threshold". If the threshold is compared with one action's amount, a ₹40,000 waiver can be split into two ₹20,000 waivers with no Director.
- **Arithmetic context:** at the recommended 1% (B2), a single side's commission passes ₹25,000 only when the deal's taxable value is above ₹25 lakh. On ordinary pilot deals, a per-action threshold would almost never reach the Director.
- **Fix:** compare the threshold with the **cumulative** waived and written-off amount, including the proposed one, on the same obligation. Optionally, also compare per obligor org over a rolling 30 days. That's your choice (§6, Q3).
- **Test:** MC-08 (two waivers below the threshold that together exceed it: the second needs the Director).

**A-08. B13's automatic restriction of founding partners has no mechanism.**
- **Where:** §12 has `aggregators.certificate_due_by`, but nothing sets it and nothing acts on it. The §11.3 capability rules have only admin-driven changes. The B13 due date is "60 days after Release B goes live", which isn't known when the exception is approved (in Release A).
- **Fix:**
  - When G3 is signed in `release_gate_signoffs`, set `certificate_due_by = G3 signed_at + 60 days` on every founding exception.
  - A daily job `founding-certificate-due` moves `approved → restricted` for any founding partner without a `valid` certificate. It writes an `org_capability_grants` row with actor `system` and a reason code.
  - Restriction blocks new offers and deals only. Accepted deals continue.
  - Reinstatement needs Compliance and an issued certificate.
  - Add the system transition to §11.3.
- **Tests:** FND-01 (due date set at G3), FND-02 (expired without a certificate: restricted and existing deals unaffected), FND-03 (certificate earned in time: no change).

**A-09. COSMY Aggregation as a commission payer may mean COSMY invoices itself.**
- **Where:** §2.1 and B1 give COSMY Aggregation its own commission obligations. B26 and CORP-01 say commission invoices come from "the COSMY legal entity that is actually the contracting supplier".
- **The problem:** if COSMY Aggregation isn't a separate legal entity (a division or brand of the same company), its seller-side obligations would be invoices from COSMY to itself. A company can't make a taxable supply to itself, so those invoices can't be issued as tax invoices.
- **Fix:** depends on CORP-01 (§6, Q2).
  - If it's a separate entity, nothing changes.
  - If it's the same entity, mark those obligations `internal`. They are recorded for reporting and pricing fairness, but never invoiced, never counted as receivables in revenue reports, and excluded from overdue restrictions.
  - The CA must confirm the treatment either way (add this to G2-L2).

**A-10. The gate checklists in §27 don't include all the blockers in §26.**
- CORP-01 is needed "before contracts, invoices or live operations", but isn't in the G2 checklist.
- CORP-02 (conflict policy) and CORP-03 (named owner and staff) are marked G0/G2, but the G0 checklist has neither.
- CORP-04 is marked G0/G1, and the G1 checklist doesn't include it.
- The body's §3.2, the §22.2 gate table and the `release_gate_signoffs` checklist content behind tests GATE-01 and GATE-02 also don't know about CORP-01 to CORP-04.
- **Fix:** add each CORP item to the checklist of every gate it names, and to §3.2. Extend GATE-01 and GATE-02 so the go-live flags check CORP-01 (G2) and the merchant entity (G3).

**A-11. B14 and B15 make GSTIN "where applicable"; v3 relies on GSTIN everywhere.**
- **Where:**
  - B14 and B15 in the body require GSTIN.
  - TM-I2 uses "unique GSTIN among active orgs" as the duplicate-org control.
  - TM-I3 and TM-I8 use the GST legal name as the verified display name.
  - Commission invoices (§9.10) assume a GST-registered obligor.
- **Fix:**
  - Make `organizations.gstin` nullable with a recorded `gstin_exemption_reason`.
  - Make PAN the mandatory identity key: `pan_hash` UNIQUE among active orgs, which the schema already holds.
  - Use the PAN or registration legal name as the display name when there's no GSTIN.
  - Ask the CA how commission is invoiced to an unregistered obligor (add to G2-L2).
- **Tests:** ORG-01 (org without GSTIN, but with a duplicate PAN, is blocked) and ORG-02 (display name without GSTIN).

### Minor

**A-12. B19 asks for the cancellation reason and the deal stage to be recorded.** `deal_confirmations` has neither. Add `reason_code`, `reason` and `deal_status_at_action`. Make them required for `cancel_request`.

**A-13. P-12 asks for the density source.** `collection_records` stores `density`, but not where it came from. Add `density_source` (`default_setting` or `measured`) and `density_ref` (the measurement evidence).

**A-14. B20 asks to log every access to contact details, not only the reveal.**
- v3 logs the reveal (§6, §9.13).
- Serve the counterparty's contacts only through `GET /deals/{id}/counterparty-contact`, never inside the general `GET /deals/{id}`.
- Write a `deal.contact_viewed` audit event on each read, and add the endpoint to §13.8.

**A-15. P-16 says a fraud-related rejection blocks reapplication "until formally cleared", but nothing can clear it.**
- Add `reapply_blocked` to `aggregator_applications`.
- Add a maker-checker action `aggapp.clear_reapply_block`, with Compliance as maker and Super Admin or Independent Reviewer as checker.
- Add a row to §5.4 and an endpoint to §13.12.

**A-16. Guardrail 11 is weaker than the body.** "Never use real participant data in development environments *before* G1" implies it's allowed after G1. v3 §16.11 says production data is never copied to development, and staging only for a UAT window after G1, purged within 7 days. Keep the v3 rule and reword guardrail 11.

**A-17. The status wording in v3.1 §23 needs care in the merge.** It says the decisions were "selected for COSMY by the assistant at the user's request". In v3.2, record them as **recommended by COSMY management, pending formal approval**, so that nobody later reads them as decided.

---

## 5. Body changes needed for the merge (v3.2)

| v3 section | Change | Findings |
|---|---|---|
| §0, §1 | Status, hosting paragraph, estimate | A-01, A-02, §7 |
| §3.1 | Replace each proposed default with the recommended value and status. B9 basis. B14 and B15 checklists. B23 | A-01, A-02, A-07, A-11 |
| §3.2 | Add CORP-01 to CORP-04. Extend G2-L2 (internal obligations, unregistered obligors) | A-09, A-10, A-11 |
| §3.3 | P-05 and P-10 wording. P-12 source | A-03, A-04, A-13 |
| §5.4 | B9 cumulative basis. Row for clearing a reapply block | A-07, A-15 |
| §8.4, §8.5, §11.6, §11.17 | `first_accessed_at`, refund kind means the effect, deductions, no refund after completion | A-06 |
| §9.5, §11.18, §14 TM-N2 | No auto-rejection; `evidence_overdue_at` flag | A-03 |
| §11.3 | System transition `approved → restricted` for founding partners | A-08 |
| §11.13, §13.8 | E-way mode. Contact endpoint | A-04, A-14 |
| §12 | `system_settings_versions`, `first_accessed_at`, refund deduction fields, `gstin_exemption_reason`, `deal_confirmations` reason fields, `density_source`, `reapply_blocked`, the `internal` obligation marker (if Q2 needs it) | A-05 to A-15 |
| §16, §21 | Hosting rewrite and cost table | A-02 |
| §19.5, §27 | Gate checklists with the CORP items | A-10 |
| §20 | New tests (§8 below) and index rows | all |
| §28 guardrail 11 | Reword | A-16 |

---

## 6. Questions only you can answer

**Q1. Hosting under B23 (G0).**
- Which India-only setup should v3.2 describe?
  - **Option A:** everything on one cloud provider's Mumbai region (web, API, worker, database, files, backups). This is my recommendation: one provider, one region and one contract, which makes CORP-04 simplest.
  - **Option B:** keep Supabase (Mumbai) for the database and files, and move only the API and worker into India. This applies only if Supabase confirms in writing that backups and sub-processing stay in India.
- **Also:** may static web assets be served from a global CDN? Counsel should confirm under CORP-04.

**Q2. Is COSMY Aggregation a separate legal entity (CORP-01)?** This decides whether its commission is invoiced or recorded as `internal` (A-09).

**Q3. What does the ₹25,000 Director threshold compare against?**
- **Recommended:** cumulative per obligation.
- **Optional addition:** also cumulative per obligor org over 30 days.

**Q4. What should the e-way bill mode be before the CA answers?** I recommend `alert`, as the overlay says (A-04). Confirm that you accept dispatches without an e-way bill number being recorded until G2-L3.

---

## 7. Effort impact (my estimate, not measured)

| Change | Release | Estimate |
|---|---|---|
| Hosting rewrite (infrastructure as code, environments, backups in India) | A | about 1.5–2 developer-days, depending on Q1 |
| Settings versioning and stamping (A-05) | A | about 1 |
| A-03, A-04, A-07, A-08, A-09, A-11 to A-15 | A | about 1.5 together |
| A-06 (refund and access changes) | B | about 0.5 |

That takes Release A from about 32 to about **36 developer-days** and Release B from about 13 to about 13.5. With 3 developers + QA, 15 working days stays a target, not a commitment. It's tighter than before, and the §19.3 sequence will need its buffer.

---

## 8. Tests to add

| ID | Case | Expected |
|---|---|---|
| DSP-01 | Evidence deadline (P-05) passes | `evidence_overdue_at` set, reviewer notified, dispute status unchanged, nothing rejected |
| DSP-02 | Reviewer rejects a dispute for missing evidence | Needs a reason and a checker. Appealable under B10 |
| EWB-01 | `eway_bill_mode = alert`, value above threshold, no number | Dispatch accepted. `eway_bill_missing` flag. Compliance queue |
| EWB-02 | `eway_bill_mode = require`, same | 422 EWAY_BILL_REQUIRED |
| SET-01 | Setting change with a future `effective_from` | Old value applies until that time |
| SET-02 | Claim window setting changed | Existing deals keep their `claim_window_ends_at` |
| ACR-01 | Refund before first lesson access, with a disclosed deduction | Kind `full`, amount = captured − deduction, enrollment ends |
| ACR-02 | Refund request after course completion | Rejected (`refund_after_completion_allowed = no`) |
| MC-08 | Two waivers on one obligation, each below ₹25,000, together above | Second needs the Director |
| FND-01 | G3 signed | `certificate_due_by` set to G3 + 60 days on every founding exception |
| FND-02 | Due date passes without a valid certificate | Capability `restricted` by the system. Accepted deals continue. New offers rejected |
| FND-03 | Certificate earned before the due date | No change |
| INT-01 | Deal where COSMY Aggregation is the seller (if Q2 = same entity) | Seller obligation `internal`. Not invoiced, not in receivables, no overdue restriction |
| ORG-01 | Org without GSTIN whose PAN matches an active org | Blocked as a duplicate |
| ORG-02 | Verified org without GSTIN | Display name from PAN or registration legal name. Exemption reason stored |
| CTC-01 | Counterparty contact read twice after acceptance | Two `deal.contact_viewed` audit events. Before acceptance: 403 |
| CAN-01 | Cancel request without a reason | 422 |
| RAP-01 | Reapplication after a fraud rejection | Blocked until a maker-checker clearance is approved |
| M-11 | Commission at 100 bps per side | Golden test, round half-up to paise |
| GATE-03 | G2 go-live flag without CORP-01 evidence | Refuses to turn on |

---

## 9. What this audit doesn't verify

- **Legal and tax.** The legal and tax treatment of anything here (CA and counsel items stay blocked as in §26), including e-way bill rules, GST for unregistered obligors, internal obligations and refund deductions.
- **Hosting.** Provider region availability, backup locations, sub-processors and prices for the hosting options in Q1. They must be checked with the providers.
- **Commercial fit.** Whether 1% + 1% or ₹4,999 are commercially right. That's the 90-day review in §24.1.
