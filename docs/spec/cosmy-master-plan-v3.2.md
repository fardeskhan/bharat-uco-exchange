# COSMY UCO Exchange: Consolidated Baseline v3.2

Prepared for: Ikram, COSMY Group · Date: 10 Nov 2026 · Status: **Recommended by COSMY management — pending formal approval.** This is the single canonical baseline. It authorizes no code, migrations, scaffolding, real participant data or live transactions until the company approvers sign it and the G0 checklist (§3.5) is complete.

## 0. How to read this baseline

**What v3.2 is.** v3.2 is the single source for the implementation specification. It merges:
- the v3 consolidated baseline (7 Nov 2026), which itself merged v1, v2 and the v2.1 corrections C1–C11 and your five clarifications
- the v3.1 recommended-decision overlay (10 Nov 2026): B1–B27, P-01 to P-17, the corporate blockers CORP-01 to CORP-04, the G0–G3 checklists and the implementation guardrails
- the fixes for all 17 findings of the v3.1 technical consistency audit (`cosmy-v3.1-technical-consistency-audit.md`), including the four management decisions of 10 Nov 2026 (hosting, COSMY Aggregation, the Director threshold basis, e-way bill mode)

**There is no overlay and no precedence rule.** Every decision and parameter has exactly one value in this document, in §3. v1, v2, v2.1, v3 and v3.1 are history. Nothing in them applies unless it is repeated here.

**What "recommended" means.** COSMY management has selected each RECOMMENDED value as the working position. None of them is a formal company approval, legal advice or tax advice. A value marked BLOCKED needs evidence from COSMY, counsel or the CA before its gate. No gate is waived.

### 0.1 Labels
- **Confirmed** means COSMY stated it (§2.2).
- **RECOMMENDED** means selected by COSMY management as the working value, pending formal approval at its gate (§3).
- **BLOCKED — COSMY INPUT / COUNSEL / CA** means the value can't be set until that party supplies evidence. The build supports the value as a setting, but the gate can't pass without it.
- **CONFIGURABLE** means the value lives in versioned settings (§12, `system_settings_versions`), never as a hard-coded constant.
- **[v3.2]** marks text added or changed in this merge, so you can review it separately. **[v3]** marks earlier v3 additions.
- **Approved in principle** means C1–C11 as designs (7 Nov 2026). The business values inside them are now the RECOMMENDED values in §3.
- Compliance evidence labels: ✅ official source · 🟡 secondary source · ⚪ unverified assumption · 🔴 requires counsel or CA.
- Priorities: **P0** must exist before live transactions for its release. **P1** within about 4–8 weeks of the pilot. **P2** when scaling.
- Releases: **A** is the Operational Pilot and **B** is the Academy Pilot (§19).

### 0.2 Conventions used everywhere
- **States vs flags.** A *state* is a lifecycle position, stored in a `status` column with a `CHECK` list. A *flag* is a time or hold condition that can apply in several states (for example `dispute_hold`, `overdue`, `confirmation_overdue_at`, `invoice_correction_required`). A flag is never a status value.
- **Money** is integer paise (`BIGINT`), currency INR. **Quantities** are `NUMERIC(14,3)` kg (litres are converted with a recorded density).
- **Commission ledger sign convention.** A positive `amount_paise` or `gst_paise` *increases* what the obligor owes COSMY. A negative value decreases it.
- **Invariant** means a condition the system keeps true after every committed transaction. Each one is enforced by a constraint or the posting function, and checked by the nightly integrity job.
- **Append-only (🔒)** tables have no UPDATE or DELETE grant for the app role, plus a trigger that raises an exception.
- **Every proposal I add in v3** that wasn't in v1, v2 or v2.1 is marked **[v3]**, so you can review new material separately.

### 0.3 Your five clarifications and where they're resolved

| # | Clarification | Resolution in v3 | Where |
|---|---|---|---|
| 1 | Completion must require the quality claim window to have expired, unless all parties explicitly waive it through a recorded, permitted workflow. Appeal windows must be unambiguous when no dispute was raised | Completion condition (c) requires the B24 window to be closed, or a `claim_waiver` confirmation from **both** parties' owners on the current determination. Appeal windows exist **only** on a resolved dispute. With no dispute, only the claim window applies. A table defines which determination methods can be appealed | §9.7, §11.13, §13.8, tests CLM-01 to CLM-12 |
| 2 | Cross-lot collection corrections must keep provenance, record the selected lot and reason, use maker-checker for cross-lot adjustments and collection losses, and define how the aggregator is notified and can contest | The correction movement keeps the original `collection_record_id`, plus the superseding record, the originally receiving lot, the selected lot and a reason code. Every correction is executed only by an approved dispute resolution (maker-checker). A mandatory **aggregator treatment notice** gives a 5-day response window before the proposal, and the B10 appeal applies after it | §10.5, §11.10, §12, §13.6, tests XLOT-01 to XLOT-10 |
| 3 | C1 edge cases: invoice cancellation and voiding, multi-entry covering documents with different GST treatment, credit balance after a refund and a failed refund, and the treatment of write-offs. The CA must validate accounting and GST treatment | Cancellation conditions, coverage release and an `invoice_gst_reversal` entry (R1 counts active issued lines only). One covering document per tax treatment. Credit balances are cleared by reallocation or a recorded credit refund, with a `credit_refund_reversal` if it fails. A write-off reduces the platform receivable only, and the expense and GST treatment are recorded for COSMY's books. Every one of these is flagged 🔴 for the CA | §9.8–9.10, tests FIN-13 to FIN-26 |
| 4 | Requiring `settlement_status = confirmed` for completion means a settlement dispute blocks completion. Confirm the policy or track settlement independently. Keep it as a decision | New decision **B27** with both options specified and tested. The lifecycle reads one setting, so the build supports either. I recommend decoupling, but it's ⏳ | §3, §9.2, §9.7, tests CMP-01 to CMP-04 |
| 5 | Check the consolidated v3 for internal consistency: permissions, APIs, state transitions, inventory flows, threat model and test index | Scripted checks plus a manual review. The results, including the contradictions I found and resolved during the merge, are reported openly | §22.3, §22.4 |


### 0.4 What changed in v3.2

| Change | Where | Audit finding |
|---|---|---|
| The recommended decisions and parameters replace the proposed defaults. One value per item | §3.1, §3.3 | AUD-01 |
| Corporate blockers CORP-01 to CORP-04 added to the readiness items and to every gate they name | §3.2, §3.5, §19.5 | AUD-10 |
| Hosting rewritten for one cloud provider in the Mumbai region. Render, Vercel and Supabase removed from production | §1, §16.1, §16.2, §16.7, §16.11, §16.12, §21 | AUD-02 |
| No automatic dispute rejection for late evidence | §3.3 P-05, §9.5, §11.18, §14 | AUD-03 |
| E-way bill mode setting, default `alert` | §3.3 P-10, §11.13, §13.8 | AUD-04 |
| Versioned settings with effective dates; binding values stamped on the object | §3.3, §12 | AUD-05 |
| Course access start recorded; refund kind means the effect on access; disclosed deductions | §8.4, §8.5, §11.17, §12 | AUD-06 |
| Director threshold compared with the cumulative amount per obligation, atomically | §5.4, §9.5 | AUD-07 |
| System restriction of founding partners without a certificate | §11.3, §12, §16.9 | AUD-08 |
| COSMY Aggregation treated as an internal unit; its obligations marked `internal` | §2.1, §9.10, §12 | AUD-09 |
| GSTIN optional where not applicable; PAN as the identity key | §3.1 B14/B15, §12, §14 | AUD-11 |
| Cancellation reason, density source, contact-view logging, reapply-block clearance | §12, §13 | AUD-12 to AUD-15 |
| Implementation guardrails (with guardrail 11 kept at the stricter v3 rule) | §19.9 | AUD-16 |
| Status wording: recommended by COSMY management | Title, §0, §3 | AUD-17 |
| 20 new tests | §20.10 | all |

### 0.5 Approved amendments after v3.2 publication

Recorded in place, marked with the decision ID. Each was approved by the product owner on behalf of COSMY (SPEC-50/51 on 23 November 2026; SPEC-44 and SVC-08 on 23–28 November 2026) and is listed in `planning/decision-register.md` §5–§6. No other clause changed.

| ID | Change | Where |
|---|---|---|
| SPEC-50 | `GET /me` returns `my_permissions` for each membership (UI visibility only; the API authorizes every request independently). `GET /orgs/{id}` keeps `my_role` and `my_permissions` | §13.2 |
| SPEC-51 | New `GET /orgs/{id}/collection-agents` (`collection:manage`): active collection agents, `user_id` and name only. The active-agent rule also applies to scheduling and reassignment. `/orgs/{id}/members` stays owner-only | §13.3, §13.6 (schedule, reassign) |
| SPEC-44 | A system-opened quantity dispute closes by recorded bilateral agreement once the `mutual_agreement` determination is posted (new dispute outcome `mutual_agreement`) | §11.18 |
| SVC-08 | Escalation notices go to Super Admins and the Independent Reviewers eligible for the action; newly eligible reviewers are notified when eligibility is recorded. Visibility stays as §5.8 | §5.7 step 2 |

---

## 1. Executive summary

COSMY UCO Exchange is a **controlled B2B operating platform** for used cooking oil (UCO) in Maharashtra, starting with Aurangabad (Chhatrapati Sambhajinagar). It isn't an open classifieds marketplace. It has four parts:
1. **Collections** from generators (restaurants, hotels, caterers, food manufacturers) to approved aggregators.
2. **Inventory and lots**: what aggregators hold and where it came from.
3. **DealPass**: versioned, two-party deal records between aggregators and verified buyers, with a Final Quantity Determination as the only basis for commission.
4. **COSMY Aggregator Academy**: paid online training that feeds into, but never replaces, aggregator approval.

**Three money categories that never mix (confirmed).**

| Category | Where the money moves | What the platform does |
|---|---|---|
| **A. Academy course fees** | Online through an Academy-only gateway scope (Razorpay, B21) | Creates orders, verifies payment on the server (signature, API fetch, webhook HMAC), and activates access only after a verified capture |
| **B. Buyer–seller UCO settlement** | Directly between the parties, outside COSMY | **Records** what the parties report and confirm. It never processes, holds or routes these funds |
| **C. COSMY commission (buyer side and seller side)** | Separately to COSMY's bank account, outside the deal settlement | Accrues receivables on a determination, records invoices, verifies receipts, and keeps an append-only ledger reconciled by invariants R1–R5 |

**Architecture (B23, RECOMMENDED).** A modular monolith: Next.js web app and NestJS API in TypeScript, PostgreSQL 16, private object storage and pg-boss jobs, all on **one cloud provider in its Mumbai, India region** (§16.1). Financial, deal, collection and inventory history is append-only at database level. Every authorization check runs on the server, scoped to the caller's organization.

**Honest schedule.** Release A (operations) is about **36 developer-days** (32 in v3, plus about 4 for the v3.1 audit fixes, including the India-only hosting; my estimate). Release B (Academy) is about **13.5**. With 3 developers + QA, Release A is about **16–17 working days, up to about 20** with contingency. **15 days is no longer a realistic target without moving scope to P1**, and no date is a commitment. Gates are absolute: if one fails, the date moves, and no P0 control is cut (§19).

**What has to happen before code.** The company approvers sign this v3.2 baseline and the G0 checklist (§3.5). Then coding can start. G1, G2 and G3 must be met before real data, Release A go-live and Release B go-live respectively.

---

## 2. Business model and confirmed rules

### 2.1 Participants and revenue
- **Generators** produce UCO and request collection. Aggregators may pay them, offline.
- **Aggregators** are approved by COSMY. They collect, consolidate, store and sell lots to buyers.
- **Buyers** are verified, eligible companies, such as biodiesel producers. They negotiate and confirm deals and settle offline with the seller.
- **COSMY Platform Operator** runs governance, verification, the Academy, commission, disputes and compliance.
- **COSMY as an aggregator** (only if B1 is approved) is a **separate organization** ("COSMY Aggregation", type `aggregator`), with its own memberships, inventory, deals and commission obligations. Operator permissions never grant aggregator actions, and the reverse is also true. Staff who hold both are excluded from approving anything that involves it (§5.5). **[v3.2]** Unless CORP-01 shows otherwise, COSMY Aggregation is an internal operating unit of the COSMY legal entity, not a separate legal person. Its commission obligations are therefore `internal` (§9.10): recorded for management reporting, never invoiced or counted as receivables.

**COSMY revenue reporting**
- Academy net revenue: gross minus refunds minus gateway fees.
- Commission collected.
- **UCO deal value is never COSMY revenue.** It's shown only as "Gross deal value facilitated (not COSMY revenue)".

**Working assumptions (not decisions; each is tied to a decision or a parameter)**
1. Commission applies to aggregator-to-buyer DealPasses only (B4).
2. Generator payouts by aggregators are recorded like Category B settlements, and recording them is optional (operating parameter P-15).
3. Commission is paid by bank transfer or UPI to COSMY's account and recorded by Finance. It never uses the Academy gateway.
4. COSMY's accounting system issues commission tax invoices in the pilot. The platform records the number and PDF (B8, B26).
5. English UI first. Marathi and Hindi are P1.
6. Login is email and password with email verification. Mobile OTP needs TRAI DLT sender registration, so it's P1. Starting DLT registration now is recommended.

### 2.2 Confirmed rules (stated by COSMY)

| # | Rule |
|---|---|
| CR1 | The pilot runs in Maharashtra, India, starting with Aurangabad and nearby areas. INR only. |
| CR2 | A mobile-first responsive web app. No native apps. |
| CR3 | Academy fees go through an online gateway, verified on the server, with webhooks verified by signature and processed idempotently. |
| CR4 | Buyer–seller UCO settlement happens offline between the parties. No gateway, wallet, escrow or custody. Label: "Offline settlement — completed directly between buyer and seller. COSMY does not process or hold these funds." |
| CR5 | Commission is charged to **both** buyer and seller independently, recorded as a receivable, and collected separately. |
| CR6 | Course payment and course completion **don't** equal aggregator approval. |
| CR7 | Deal and financial history can't be deleted or silently changed. Corrections are made only through new versions, superseding records or reversing entries. |
| CR8 | COSMY's operator role and aggregator role are separated in data, accounting and permissions. |
| CR9 | The certificate is called "COSMY Aggregator Academy Completion Certificate". It is not a government licence. |

**Naming note [v3].** In v1 these rules were numbered C1–C9, which collided with the v2.1 corrections C1–C11. v3 calls them CR1–CR9. "C1–C11" in v3 always means the v2.1 corrections.

---

## 3. Decision register and gates

Every item has one value. **RECOMMENDED** values are COSMY management's working position, pending formal approval at the gate shown. **BLOCKED** values can't pass their gate without the named evidence. Gates:
- **G0, before coding starts:** it shapes the data model, roles, workflows or infrastructure.
- **G1, before any real participant data is loaded, in any environment**, including staging for UAT.
- **G2, before Release A go-live:** commercial terms, and legal, tax and corporate readiness for live operations.
- **G3, before Release B go-live and before any live payment.**

### 3.1 Business decisions B1–B27 [v3.2]

| ID | Decision | v3.2 position | Gate | Status |
|---|---|---|---|---|
| B1 | COSMY as an aggregator | COSMY participates as an aggregator only through a separate **platform organization** named "COSMY Aggregation", with identities, memberships, permissions, inventory, accounting and reporting kept separate from the operator (§2.1, §5.5). **It is treated as an internal operating unit of the COSMY contracting legal entity unless documentary evidence establishes a separate legal entity (CORP-01).** Obligations arising on its own activity are marked `internal`: they aren't invoiced, aren't commission receivables and aren't subject to overdue restrictions, but stay visible in management reporting (§9.10) | G0 | RECOMMENDED — corporate evidence (CORP-01) and CA confirmation (G2-L2) pending before live operations |
| B2 | Commission rates | Buyer **100 bps (1%)**, seller **100 bps (1%)**. No minimum per side. Reviewed after 90 days of live data (§3.6). Rate changes are new versioned rules, maker-checker approved, disclosed before acceptance and applied prospectively only | G2 | RECOMMENDED — commercial validation |
| B3 | Commission base | Final determined quantity (kg) × the agreed price per kg of the version in force, **excluding GST** | G2 | RECOMMENDED — CA to confirm invoice and tax treatment |
| B4 | Commission on generator-to-aggregator collections | **No** in the pilot | G2 | RECOMMENDED |
| B5 | Accrual event | Only an approved **Final Quantity Determination** (§9.4). Never because a deadline passed | G0 | RECOMMENDED |
| B6 | Provisional accrual during a quantity dispute | **Yes**, on min(dispatched, received), adjusted or reversed by the final determination | G0 | RECOMMENDED |
| B7 | Quantity tolerance | **0.5%** (CONFIGURABLE). Within tolerance the **buyer's received kg** is final. Outside it, a quantity dispute opens automatically | G0 (rule) / G2 (value) | RECOMMENDED — counsel may review the contract wording |
| B8 | Invoicing and credit terms | The COSMY invoicing entity (B26) issues the tax invoice in its accounting system; the platform records the reference and reconciles. **Due 15 calendar days after issue.** New offers and deals restricted at **30 calendar days overdue** | G2 | RECOMMENDED — CA approval required |
| B9 | Waiver and write-off authority | Finance maker plus an independent checker (Super Admin or Independent Reviewer) for every waiver and write-off. **A third, in-app Director approval is required when the cumulative amount of approved waivers and write-offs on the same obligation, including the proposed action, exceeds ₹25,000.** The check is server-side and atomic (§5.4). No offline bypass | G0 (model) / G2 (amount) | RECOMMENDED |
| B10 | Appeals | Only dispute resolutions are appealable (§9.7). One appeal per party, within **10 calendar days** of resolution, decided by a Super Admin or Independent Reviewer who wasn't maker or checker and has no conflict. The appeal window can't be waived in the pilot. Legal remedies are unaffected | G0 | RECOMMENDED |
| B11 | Course price and tax | **₹4,999 per student.** GST treatment, legal supplier and receipt format per the CA. Checkout shows accurately whether the price includes GST once confirmed (`gst_mode`) | G3 | RECOMMENDED price — BLOCKED — CA for tax treatment (G3-L2) |
| B12 | Course refund policy | Before **first course access** (`first_accessed_at`, §8.5): full refund, less only a lawful deduction disclosed before purchase. After first access: no automatic full refund; partial refunds only under the published, counsel-approved policy. **No ordinary refund after completion** (`refund_after_completion_allowed = no`). Re-enrolment after a full refund needs a new paid enrollment (`reenrol_after_full_refund = paid_only`). `partial_refund_access = keep` | G3 | RECOMMENDED architecture — BLOCKED — COUNSEL for the policy text and any deduction (G3-L1) |
| B13 | Founding-aggregator exception | Certificate required for all new aggregators except COSMY Aggregation and at most **two named founding partners**, each approved by maker-checker with recorded reasons. Founding partners must hold a valid certificate within **60 days after Release B go-live** (G3 signature), or the system restricts their capability (§11.3) | G0 | RECOMMENDED — partner names are COSMY INPUT |
| B14 | Aggregator verification checklist | PAN; GSTIN where applicable (otherwise a recorded exemption reason); business registration; FSSAI licence or registration where applicable; relevant local permits; storage address and site evidence; weighing-scale details; verification evidence. No document is universally mandatory where the law doesn't require it | G2 | PROVISIONAL — BLOCKED — COUNSEL |
| B15 | Buyer verification checklist | PAN; GSTIN where applicable; company or business registration; registered address; plant or facility details; applicable pollution-control consent; intended use; applicable product-standard declarations | G2 | PROVISIONAL — BLOCKED — COUNSEL |
| B16 | Team and release plan | Release A planned for **3 developers + 1 QA**. With 2 developers + QA the schedule extends; no P0 control is removed to keep a date (§19.2) | G0 | RECOMMENDED — actual staffing is COSMY INPUT |
| B17 | Governance roles | Compliance, Finance, Super Admin and Independent Reviewer as the minimum, plus a Director for B9 actions. One person can't hold two approval positions on the same action | G0 (roles) / G2 (names) | RECOMMENDED — named staff are COSMY INPUT (CORP-03) |
| B18 | Generators selling directly to buyers | **No** in the pilot | G0 | RECOMMENDED |
| B19 | Late-cancellation fee | **None** in the pilot. Every cancellation records the reason, actor, time and deal stage (§12, `deal_confirmations`). Reviewed after pilot data | G2 | RECOMMENDED |
| B20 | Contact reveal | Only after **both organization owners accept the same current DealPass version and hash**. Each reveal and **each later view** is logged (§6, §13.8) | G1 | RECOMMENDED |
| B21 | Gateway and merchant entity | Razorpay for Academy payments. Prefer a dedicated Academy merchant account; otherwise a dedicated webhook endpoint and secret, purpose tag, idempotency and reconciliation. The merchant account belongs to the legal entity that actually sells the course. Start activation now; no live payments before G3 | G3 | RECOMMENDED — merchant entity and activation are COSMY INPUT |
| B22 | Data retention | Financial and deal records 8 years. KYC for the relationship plus 8 years. Evidence photos 3 years. Session records 90 days. Request logs 180 days. Statutory retention, legal holds, deletion rights and purpose limitation as counsel and the CA advise | G1 | RECOMMENDED — COUNSEL and CA validation |
| B23 | Hosting | **The production web application, API, workers, database, private files, backups and disaster-recovery copies use one cloud provider's Mumbai, India region** (§16.1). Global CDN delivery of static, non-personal assets is permitted only after counsel confirms the arrangement in writing. The provider's data-location, backup, logging, support-access and sub-processor arrangements must be verified before G0 sign-off (CORP-04) | G0 | RECOMMENDED — provider verification and CORP-04 pending |
| B24 | Deal claim window | **7 calendar days from receipt** for quantity, quality and non-delivery disputes. Early waiver only when both party owners record a `claim_waiver` on the current determination (§9.7) | G0 | RECOMMENDED |
| B25 | Collection claim window | **7 calendar days from the generator's confirmation.** No early waiver | G0 | RECOMMENDED |
| B26 | Commission invoicing entity | The COSMY legal entity that is the contracting supplier and is registered to make the supply, with its verified legal name, PAN, GSTIN and bank account | G2 | BLOCKED — COSMY INPUT (CORP-01) and CA validation |
| B27 | Completion vs settlement | **Decouple** (`completion_requires_settlement = false`). `completed` means quantity determined, quality resolved, claim window closed or validly waived, and no open deal-affecting dispute. Settlement stays separately `reported`, `confirmed` or `contested` (§9.2) | G0 | RECOMMENDED |

**Why B27 decouples.** Category B is offline, and COSMY can't verify it (CR4). If completion waited for settlement, a disagreement about money COSMY never sees would hold the deal open indefinitely. The build still supports `require` behind the same setting (tests CMP-01 to CMP-04).

### 3.2 Legal, tax and corporate readiness items (blockers, not business decisions) [v3.2]

These need evidence from COSMY's own advisers and records. No developer or assistant can approve them.

| ID | Required evidence | Owner | Gate |
|---|---|---|---|
| G1-L | Counsel-approved privacy notice, consent text, data-use purposes, retention and deletion wording, grievance route and participant privacy disclosures | Counsel | G1 |
| G2-L1 | Counsel-approved generator, aggregator and buyer agreements, including commission-on-introduction, claim-window, evidence, dispute, liability and contact-reveal terms | Counsel | G2 |
| G2-L2 | CA sign-off on commission invoicing, GST fields, credit notes, invoice cancellation, write-offs, credit-balance refunds (§9.10) and TCS/TDS applicability. **[v3.2]** Also: the treatment of `internal` obligations for COSMY Aggregation (B1), and invoicing commission to an obligor without a GSTIN (B14, B15) | CA | G2 |
| G2-L3 | CA confirmation of e-way bill treatment for relevant Maharashtra movements and any inter-state movements. It sets `eway_bill_mode` and its scope (P-10) | CA | G2 |
| G3-L1 | Counsel-approved Academy course terms, refund policy (including any refund deduction), certificate disclaimer and consumer disclosures | Counsel | G3 |
| G3-L2 | CA confirmation of Academy GST treatment, legal supplier, invoice or receipt format and accounting | CA | G3 |
| CORP-01 | Exact legal name, constitution, PAN, GSTIN and registered address of each COSMY entity acting as platform operator, aggregator or supplier. Confirms whether COSMY Aggregation is a separate legal entity (B1) | COSMY management + CA | G2 (before contracts, invoices or live operations) |
| CORP-02 | Written conflict-of-interest policy for COSMY Aggregation and for staff with financial or family relationships with participants (feeds `staff_conflicts`, §5.5) | COSMY management + counsel | G0 (draft adopted) / G2 (final) |
| CORP-03 | Named decision owner, and named staff for Compliance, Finance, Super Admin, Independent Reviewer and Director | COSMY management | G0 (decision owner and roles) / G2 (named staff) |
| CORP-04 | Confirmed hosting provider, India region, data-processing terms, sub-processors, backup and DR locations, logging and support access, and security responsibilities (B23, §16.1) | Technical owner + counsel | G0 (provider shortlisted and verified) / G1 (contract signed before real data) |

### 3.3 Operating parameters P-01 to P-17 [v3.2]

**[v3.2] How settings work (audit AUD-05).** Every value below is CONFIGURABLE. It's stored in `system_settings_versions` with a version, `effective_from`, reason and `admin_action_id`, and changed only through maker-checker (§5.4). A read uses the version in force at the event's time. **A value that binds a specific object is stamped onto that object when the object is created** (for example `claim_window_ends_at`, `sla_due_at`, `reapply_after`, `certificate_due_by`, the deal version expiry, the e-way bill mode at dispatch and the density on a conversion), so a later change never rewrites history. Commission rates are the one exception: they live in the versioned `commission_rules` table (§12). Course pass mark, attempts and cooldown come from settings as the default and are copied onto the course when it's published.

| ID | Parameter | v3.2 value | Gate | Implementation note | Status |
|---|---|---|---|---|---|
| P-01 | Deal version expiry | 72 hours | G2 | Expiry invalidates that version for acceptance; a new version is needed | RECOMMENDED |
| P-02 | Generator confirmation reminder | 48 hours | G2 | Reminder only. Never auto-confirmed | RECOMMENDED |
| P-03 | Deal non-response | Reminders on days 2 and 5. Case opens day 7. Silent party gets 5 more days | G2 | No automatic finding against a silent party | RECOMMENDED |
| P-04 | Dispute SLA / party response window | 7-day resolution target / 5-day party response | G2 | An SLA breach escalates; it never decides the merits | RECOMMENDED |
| P-05 | Quantity and quality evidence deadline | 5 days | G2 | **[v3.2]** When it passes, the dispute gets the `evidence_overdue_at` flag and the reviewer is notified. **Never automatic rejection for lateness.** A rejection is an ordinary dispute resolution with a recorded reason, maker-checker and appeal (§9.5, §11.18) | RECOMMENDED |
| P-06 | Aggregator treatment notice window | 5 days | G0 | Cross-lot corrections and collection losses (§10.5) | RECOMMENDED |
| P-07 | Admin action escalation / expiry | Escalated after 48 hours. Expired 7 days after escalation. `external_review_required` never expires | G0 | On expiry the maker re-proposes; the record is unchanged (§11.19) | RECOMMENDED |
| P-08 | Inventory adjustment approval threshold | 2% of the lot | G2 | Above it, maker-checker. All adjustments audited | RECOMMENDED |
| P-09 | Reservation not dispatched alert | 14 days | G2 | Alert only. Reservations are never auto-released | RECOMMENDED |
| P-10 | E-way bill handling | **[v3.2]** `eway_bill_mode = alert`, with a provisional `eway_bill_threshold_paise` = ₹50,000 that only triggers the alert | G2 | Modes `off`, `alert`, `require`. In `alert`, dispatch goes ahead, the deal gets `eway_bill_missing_at` and Compliance gets a queue item; the mode in force is stamped on the dispatch. `require` and `422 EWAY_BILL_REQUIRED` apply only after G2-L3 confirms the scope. The platform never represents an alert as a legal determination, and the parties' statutory duty is unaffected by the mode | RECOMMENDED — BLOCKED — CA for `require` |
| P-11 | Collection estimate / anomaly flags | Max 5,000 kg per request. Flag actual vs estimate > 30%, GPS > 300 m from the pin, GPS accuracy worse than 200 m | G2 | Flags need review; they aren't proof of fraud | RECOMMENDED |
| P-12 | Density for litre-to-kg conversion | 0.92 kg/L provisional default | G2 | **[v3.2]** Density and `density_source` (`default_setting` or `measured`, with evidence) recorded on each conversion. Measured density preferred | RECOMMENDED |
| P-13 | Academy pass mark / attempts / cooldown | 70%, 3 attempts, 24 hours | G3 | Server-side. Randomized question selection (§8.1) | RECOMMENDED |
| P-14 | Practical field training | Optional; recorded by an Academy Admin | G3 | Never replaces aggregator approval | RECOMMENDED |
| P-15 | Generator payout recording | Optional, encouraged | G2 | `reported`, `confirmed` and `contested` stay distinct | RECOMMENDED |
| P-16 | Aggregator rejection reapply cooldown | 30 days. A fraud-related rejection blocks reapplication until a maker-checker clearance (§5.4) | G2 | **[v3.2]** `reapply_blocked` plus `aggapp.clear_reapply_block` | RECOMMENDED |
| P-17 | Credit-refund processing alert | Finance alerted if an approved credit refund is unpaid after 7 days | G2 | Alert only; payment still needs authorized processing and evidence | RECOMMENDED |

New settings keys added in v3.2: `eway_bill_mode`, `eway_bill_threshold_paise`, `refund_after_completion_allowed`, `b9_director_threshold_paise` (₹25,000).

### 3.4 Where the v1 decision IDs went

| v1 | v3 | v1 | v3 | v1 | v3 |
|---|---|---|---|---|---|
| D1 | B1 | D7 | B18 | D13 | B13 |
| D2 | B2, B3 | D8 | P-14 | D14 | B17 |
| D3 | B4 | D9 | B15 | D15 | P-15 |
| D4 | B5 (changed: accrual on a determination, not on two confirmations) | D10 | B21 | D16 | B22 |
| D5 | B8 | D11 | B7 | D17 | B23 |
| D6 | B11, B12, P-13 | D12 | B19 | D18 | B20 |


### 3.5 Gate checklists [v3.2]

Each checklist is signed in `release_gate_signoffs` (§12). The go-live flags check the G2 and G3 signatures (tests GATE-01 to GATE-03).

**G0, before coding starts**
- [ ] COSMY formally approves this v3.2 baseline, or records amendments.
- [ ] B1, B5, B6, B7 (rule), B9 (model), B10, B13, B16, B17 (roles), B18, B23, B24, B25 and B27 approved.
- [ ] P-06 and P-07 approved.
- [ ] CORP-02 conflict-of-interest policy adopted in draft. CORP-03 decision owner and role holders named.
- [ ] CORP-04: hosting provider shortlisted and its Mumbai region, backup, logging, support-access and sub-processor terms verified (B23).
- [ ] COSMY Aggregation separation and conflict exclusions designed (§2.1, §5.5).
- [ ] Development team and QA capacity confirmed (B16).
- [ ] No unresolved G0 item silently treated as approved.

**G1, before any real participant data is loaded, including staging**
- [ ] B20 and B22 approved.
- [ ] G1-L privacy and consent documents counsel-approved.
- [ ] CORP-04 hosting contract and data-processing terms signed.
- [ ] Staging has production-grade access controls before real UAT data is loaded; a purge plan (within 7 days of UAT sign-off) is documented.
- [ ] Data access is least-privilege and audited.
- [ ] No real participant data used before this gate is signed.

**G2, before Release A go-live**
- [ ] B2, B3, B4, B7 (value), B8, B9 (amount), B14, B15, B17 (names), B19 and B26 resolved.
- [ ] P-01 to P-05, P-08 to P-12 and P-15 to P-17 approved.
- [ ] G2-L1, G2-L2 and G2-L3 signed by counsel and the CA.
- [ ] CORP-01 entity evidence supplied; the treatment of COSMY Aggregation confirmed. CORP-02 final policy and CORP-03 named staff in place.
- [ ] Staff roles and maker-checker assignments active and tested.
- [ ] Security, cross-tenant and integrity tests green. Backup restore drill passed.
- [ ] Zero open P0 defects.
- [ ] COSMY signs UAT and the production go/no-go.

**G3, before Release B go-live and any live Academy payment**
- [ ] B11, B12 and B21 resolved.
- [ ] P-13 and P-14 approved.
- [ ] G3-L1 and G3-L2 signed.
- [ ] Razorpay merchant activation for the selling entity, and webhook verification, complete.
- [ ] Test-mode payment, refund, replay, duplicate-webhook and reconciliation tests pass.
- [ ] Any live test transaction is authorized, reconciled and refunded as planned.
- [ ] COSMY signs Release B go-live. This signature also sets `certificate_due_by` for founding partners (B13).

### 3.6 Commercial review rule (B2) [v3.2]

1% + 1% is a pilot hypothesis, not a proven market rate. Review it after 90 days of live operations using: onboarding and activation rates; offer-to-DealPass conversion; completed deal value and average size; buyer and seller receivables; collection rate and ageing; churn and refusal reasons; support and dispute cost per transaction; contribution margin after payment, support and operating costs. Any change is a new versioned rule, maker-checker approved, disclosed before acceptance and applied prospectively. Commission terms on an accepted DealPass never change.

---

## 4. Business workflows

These summaries follow the canonical lifecycles in §11. Where a step names a state, it's the exact §11 code.

### 4.1 Generator collection (Release A)
1. The generator registers and verifies their email. They create an org (type `generator`), add sites, upload documents, accept the versioned Generator Agreement, and submit for verification.
2. Compliance verifies against the active, counsel-confirmed checklist (B14/B15 gate in production), recording portal-check evidence. `verification_status` becomes `verified`.
3. The generator raises a request (`requested`). It's routed to the site's assigned aggregator, or to the COSMY dispatch queue. Every routing writes `collection_request_routes`.
4. The aggregator accepts (`accepted`), or declines, which reroutes the request and keeps it `requested`. It schedules a slot and an agent (`scheduled`). A new agent keeps it `scheduled`.
5. The agent starts (`in_progress`) and submits the record (kg, method, quality, GPS, scale photo, idempotency key). The request becomes `collected`.
6. The aggregator reviews the record (aggregator confirmation). The generator then confirms (`confirmed`) or disputes (`disputed`). If the generator is silent, the `confirmation_overdue_at` flag is set and reminders go out. **Nothing is ever auto-confirmed**, and unconfirmed oil can't be received into a lot or sold.
7. **Corrections.** Before any confirmation, the aggregator owner can supersede a record (ordinary correction). After that, a correction happens only through an approved dispute resolution. A **confirmed** record can be disputed within the B25 window (§10.4). If it was already received into a lot, the resolution includes the inventory correction (§10.5).
8. A confirmed record can be received into a lot, once.
9. Generator payout (optional, P-15): either side reports an offline settlement, and the other confirms or contests it.

### 4.2 Inventory (Release A)
- Lots are `active`. A `receipt` movement brings in a confirmed record.
- Reservations, dispatches, returns and adjustments are all movements. Adjustments above P-08 need maker-checker. Collection corrections are only executed by an approved dispute resolution (§10.5).
- Quality problems put a lot into `quarantined`, which blocks new reservations. Returned goods go into a quarantined lot.
- A lot becomes `depleted` automatically when available and reserved are both zero. It's `closed` manually.

### 4.3 DealPass (Release A)
1. The aggregator publishes an offer.
2. The buyer or the seller proposes (version 1). Counters create new versions. Every version expires after P-01.
3. Both owners accept the same version, with a content-hash check. In one transaction: inventory is reserved, both commission obligations are created as `pending`, the deal becomes `accepted`, and contacts are revealed (B20).
4. The seller dispatches (kg, evidence, e-way bill number above P-10). The deal becomes `dispatched`.
5. The buyer records receipt (kg, evidence). The deal becomes `received`, and the **claim window** (B24) starts.
6. **Quantity.** Within tolerance (B7), a `tolerance_rule` determination is posted and the deal becomes `quantity_final`. Outside tolerance, a quantity dispute opens automatically, with a provisional determination on the undisputed minimum if B6 is approved. The parties then agree (`mutual_agreement`), or an admin decides through the dispute (`dispute_resolution`, maker-checker).
7. **Quality.** The buyer accepts quality, or disputes it within the claim window (§9.6).
8. **Settlement.** Reported offline and confirmed by the counterparty (Category B). Independent of commission.
9. **Completion.** The deal becomes `completed` when the §9.7 conditions hold. Whether a confirmed settlement is one of them is decision B27.

### 4.4 Commission (Release A)
- Two obligations per deal (buyer side and seller side) are created at acceptance as `pending`, with an estimate shown on the version.
- A determination posts the accrual on both sides (§9.4). A later determination re-posts: reversal plus new accrual.
- Finance drafts and issues invoices (from COSMY's accounting system), records each receipt, has a different user verify it, and allocates it to invoice lines. Each allocation writes exactly one ledger entry.
- Corrections, waivers, reversals, write-offs, credit refunds and invoice cancellations all go through maker-checker (§5.4).
- **The two sides are independent.** One side can be `paid` while the other is disputed.

### 4.5 Academy to aggregator (Release B)
1. Register, view the course, accept the course terms and refund policy (versions stored).
2. Checkout: the server prices the order and creates the gateway order.
3. Payment is verified on the server (signature plus API fetch, or a verified webhook plus fetch). Only then does the enrollment become `active`.
4. Lessons and quizzes: progress, scoring, attempts and cooldowns are enforced on the server.
5. When the completion rule is met, the certificate is issued as `valid`.
6. The student's org submits an aggregator application.
7. Compliance proposes approval and a checker approves (§5.4). That writes an `org_capability_grant`, and the capability becomes `approved`. **Course payment or completion never grants the capability by itself (CR6).**


---

## 5. Roles, permissions and maker-checker eligibility

### 5.1 How every request is authorized
Permissions are named `resource:action`. **Platform roles** (COSMY staff) and **organization roles** (members of participant orgs) are separate tables, and a user can hold one of each. Every API call checks, in order:
1. The user is authenticated and their account is `active` (§11.1).
2. The permission is granted by their role.
3. The resource belongs to the user's org (verified from `X-Org-Id` against an active membership), or the user holds a platform role with that permission.
4. The resource's current state allows the action (§11), and no hold flag blocks it.

**Account vs organization (from v2 X20).** Two different concepts:
- An **account** is email-unverified or email-verified (`users.status`).
- An **organization** has its own `verification_status` (§11.2), and an aggregator org also has a capability status (§11.3).

### 5.2 Participant permission matrix

Legend: ✓ allowed · own = own org's resources only · — denied · R = read-only

| Capability | Email-unverified account | Email-verified, org not verified | Verified generator (owner) | Academy student | Aggregator applicant (verified org, capability `none`/`applicant`) | Approved aggregator (owner) | Aggregator staff | Collection agent | Verified buyer (owner) | Buyer staff |
|---|---|---|---|---|---|---|---|---|---|---|
| Edit own profile, submit org documents | profile only | ✓ | ✓ | ✓ | ✓ | ✓ | — | — | ✓ | — |
| Browse offers (no counterparty contact details) | — | — | — | — | — | ✓ | ✓ | — | ✓ | ✓ |
| Raise collection request | — | — | ✓ own | — | — | — | — | — | — | — |
| Accept, decline or schedule a collection; assign an agent | — | — | — | — | — | ✓ own | ✓ own | — | — | — |
| Execute a collection (record kg and evidence) | — | — | — | — | — | ✓ own | — | ✓ assigned only | — | — |
| Confirm or dispute a collection record | — | — | ✓ own (generator confirmation) | — | — | ✓ own (aggregator review) | ✓ own (aggregator review) | — | — | — |
| Manage storage and lots, receive inventory | — | — | — | — | — | ✓ own | ✓ own | — | — | — |
| Request an inventory adjustment | — | — | — | — | — | Request | Request | — | — | — |
| Create an offer; propose or counter a DealPass | — | — | — | — | — | ✓ own | ✓ own (if permitted) | — | ✓ own | ✓ own (if permitted) |
| Accept terms, amendments or a claim waiver (binding) | — | — | — | — | — | ✓ own | — | — | ✓ own | — |
| Record dispatch (seller) or receipt (buyer) | — | — | — | — | — | ✓ own | ✓ own (if permitted) | — | ✓ own | ✓ own (if permitted) |
| Report, confirm or contest an offline settlement | — | — | ✓ own (collections) | — | — | ✓ own | ✓ own | — | ✓ own | ✓ own |
| View own commission statements | — | — | — | — | — | ✓ own | — | — | ✓ own | — |
| Raise a dispute (within the claim windows) | — | ✓ (Academy) | ✓ own | ✓ (Academy) | ✓ (Academy) | ✓ own | ✓ own | — | ✓ own | ✓ own |
| Appeal a dispute resolution | — | — | ✓ own | — | — | ✓ own | — | — | ✓ own | — |
| Respond to an aggregator treatment notice | — | — | — | — | — | ✓ own | — | — | — | — |
| Buy a course, learn, take quizzes | — | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — | — |
| Submit an aggregator application | — | — | — | ✓ (as owner of a verified aggregator org) | ✓ (certificate or B13 exception) | — | — | — | — | — |
| Invite members, change org roles | — | — | ✓ own | — | ✓ own | ✓ own | — | — | ✓ own | — |

**Rules behind the matrix**
- **Email-unverified accounts** can only complete their profile.
- **Email-verified accounts without a verified org** can edit their profile, upload documents, and buy and take courses. They can't take any marketplace, collection or application action. **[v3]** That includes the aggregator application: v2 §4.6 allowed it without a verified org, but the v2 application lifecycle required one. v3 follows the lifecycle, so the org must be verified first (§22.4, item K4).
- **Collection agents** see only the jobs assigned to them, plus the minimum address and contact details needed. They can't see other jobs' quantities, prices, deals or commission.
- **Binding acceptance** of DealPass terms, amendments and claim waivers needs `deal:accept`, which only the org owner holds by default.
- Aggregators with capability `restricted` can't create offers or deals. `suspended` blocks everything except viewing and fulfilling deals already `accepted` (§11.3).

### 5.3 Platform staff roles

| Role | Can do (single-step, audited) | Can be a maker for | Can be a checker for | Never |
|---|---|---|---|---|
| **Support** | View basic account data. View documents only through "view with reason" (logged). Request suspensions | — | — | Approve, waive, refund or edit any financial record |
| **Compliance** | Verify orgs, review documents, claim and investigate disputes, issue aggregator treatment notices, restrict an org or capability, dismiss or action fraud flags | Revocations, capability changes, aggregator approval, dispute resolutions, inventory adjustment approvals, checklist versions | A second Compliance user can check a dispute resolution (§5.4) | Approve their own proposals |
| **Finance** | Draft and issue invoice records, record commission receipts, verify receipts recorded by someone else, reconcile Academy payments | Commission rules, corrections, waivers, write-offs, reversals, credit refunds, invoice cancellations, Academy refunds, mismatch resolutions | Academy refunds (second Finance user), course price changes, payment verification | Verify a receipt they recorded |
| **Academy Admin** | Edit courses, lessons and the question bank. Suspend or reinstate an enrollment with a reason | Course price, terms versions, enrollment and certificate revocation | — | Issue a certificate manually (no endpoint in the pilot) |
| **Super Admin** | Settings (non-sensitive), feature flags, emergency suspension | Platform staff role grants | Most maker-checker actions (§5.4) | Approve anything they made, or anything they're conflicted on |
| **Independent Reviewer** (v2.1 C6) | Nothing else | **Never a maker** | Checker and appeal decider of last resort | Any other permission |
| **Director** (v2.1 C6, if B9 is in-app) | Nothing else | — | Additional approval on waivers and write-offs above the B9 threshold | Act as maker or checker on the same action |

All staff accounts need TOTP 2FA. Maker-checker approvals, refunds, waivers and role grants need re-authentication (password plus TOTP).

### 5.4 Maker-checker eligibility matrix

This matrix is the **only** source for who may approve what. It supersedes the approval columns of the v1 matrix. Rows marked **[v3]** were missing in v2.1 and found during the consistency check (§22.4).

| Action | Maker (eligible roles) | Checker / decider (eligible roles) | Additional approver | Exclusions (apply to every approver) |
|---|---|---|---|---|
| Org verification decision | Compliance | — (single step) | — | Membership of the org. A declared conflict |
| Revoke org verification | Compliance | Super Admin, Independent Reviewer | — | As above, plus the maker |
| Aggregator approval / founding exception | Compliance | Super Admin, Independent Reviewer | — | As above. Anyone holding a COSMY Aggregation membership when the applicant is COSMY Aggregation (always excluded) |
| Capability suspend or revoke | Compliance | Super Admin, Independent Reviewer | — | As above |
| **[v3]** Org operating suspension (`organizations.status → suspended`) | Compliance | Super Admin, Independent Reviewer | — | Membership of the org. Declared conflicts. The maker |
| **Dispute resolution, any outcome** (including admin determinations, collection corrections, cross-lot adjustments and collection losses) **[v3: widened]** | Compliance, or Finance for commission disputes | Super Admin, Independent Reviewer, or a second Compliance user | — | Membership of any party. Declared conflicts. The maker |
| **Appeal decision** | (no maker) | Super Admin, Independent Reviewer | — | Membership of any party. Declared conflicts. **The maker or checker of the decision under appeal** |
| **[v3]** Inventory adjustment above P-08 (aggregator request) | Aggregator owner (request) | Compliance, Super Admin | — | Membership of the aggregator org. Declared conflicts |
| Commission rule activation | Finance | Super Admin, Independent Reviewer | — | The maker |
| Commission correction or reversal | Finance | Super Admin, Independent Reviewer | — | Membership of the obligor. The maker |
| Commission waiver or write-off, cumulative on the obligation ≤ ₹25,000 (B9) | Finance | Super Admin, Independent Reviewer | — | As above |
| Commission waiver or write-off, cumulative on the obligation > ₹25,000 (B9) **[v3.2: cumulative basis]** | Finance | Super Admin, Independent Reviewer | **Director** (a third person) | As above |
| **[v3.2]** Clear a fraud-related reapply block (P-16) | Compliance | Super Admin, Independent Reviewer | — | The maker. Membership of the org |
| **[v3]** Write-off reversal | Finance | Super Admin, Independent Reviewer | — | As above |
| **[v3]** Commission credit refund | Finance | Super Admin, Independent Reviewer | — | As above. The payee's bank details must be verified offline and recorded |
| **[v3]** Commission invoice cancellation | Finance | Super Admin, Independent Reviewer | — | The maker. The obligor's members |
| Commission payment verification | Finance (records) | Finance, Super Admin (verifies) | — | The recorder |
| Payment or allocation reversal | Finance | Super Admin, Independent Reviewer | — | The maker |
| Academy refund | Finance | Super Admin, Independent Reviewer, second Finance user | — | The requester. The student (if staff) |
| **[v3]** Academy refund cancellation (`approved` or `failed` → `cancelled`) | Finance | Super Admin, Independent Reviewer, second Finance user | — | As above |
| **[v3]** Academy payment mismatch resolution | Finance | Super Admin, second Finance user | — | The maker |
| Course price change, terms version activation | Academy Admin | Finance, Super Admin | — | The maker |
| **[v3]** Verification checklist version activation | Compliance | Super Admin, Independent Reviewer | — | The maker |
| **[v3]** Sensitive setting change (commission defaults, windows, thresholds, P-parameters) | Super Admin, Finance (financial keys), Compliance (operational keys) | A different Super Admin, Independent Reviewer | — | The maker |
| Certificate or enrollment revoke | Academy Admin or Compliance | Super Admin, Independent Reviewer | — | The maker. The certificate holder |
| Platform staff role grant (including a temporary Independent Reviewer) | Super Admin | **A different** Super Admin, or Independent Reviewer | — | The grantee. The maker |

**[v3.2] How the B9 Director check works (audit AUD-07).** When a waiver or write-off action is approved, the commission service locks the obligation (`SELECT … FOR UPDATE`), sums every **executed** waiver and write-off on that obligation, and adds the amount being approved. If the total exceeds `b9_director_threshold_paise` (₹25,000) and the action has no Director approval yet, it isn't executed: it stays pending for a Director. Because the sum is taken under the lock at execution, two concurrent actions can't both pass on the same earlier total, and splitting one waiver into smaller ones doesn't avoid the Director. The total is **gross**: a write-off reversal doesn't reduce it (my reading of "cumulative approved", marked here so you can change it). There's no per-organization rolling threshold in this release.

**Single-step actions (no checker), always with a reason and audit:** org verification decisions, `info_requested`, capability `restrict` and `reinstate` from `restricted`, user suspension and reinstatement, enrollment suspension and reinstatement, lot quarantine and release, dispute claim and info requests, aggregator treatment notices, fraud-flag handling.

### 5.5 Conflict exclusions
`staff_conflicts` (user_id, org_id, kind: `membership`, `family`, `financial`, `other`, declared_at, ended_at, declared_by). Every approval checks:
- current or past-12-month membership of a party org
- any active `staff_conflicts` row for a party org
- earlier involvement with the same subject (maker or checker of the decision being appealed, or of the determination being superseded)

A failed check returns `403 CONFLICT_OF_INTEREST`, and the action stays pending.

### 5.6 Minimum staffing

| COSMY staff available | What works | What doesn't |
|---|---|---|
| 3 (Compliance, Finance, Super Admin) | All maker-checker pairs, except appeals (the Super Admin was usually the checker), anything where the Super Admin is conflicted, and payment verification while Finance is absent | Needs an Independent Reviewer for appeals and conflicts |
| **3 + Independent Reviewer (recommended minimum for Release A)** | Everything, including appeals. The Reviewer can also act as Director on a large waiver only if they're neither maker nor checker on that action | Throughput depends on the Reviewer's availability |
| 5 or more (2 Compliance or Finance, 2 Super Admin, 1 Reviewer) | Comfortable separation | — |

### 5.7 When nobody eligible is available: escalation, never a bypass
1. The action stays `pending`. **The system never relaxes an eligibility rule.**
2. After 48h (P-07) it becomes `escalated`. The Super Admins and the Independent Reviewer are notified with the list of eligible but unavailable people. **[SVC-08]** "The Independent Reviewer" means the Independent Reviewers eligible for that action: a reviewer who cannot open it (§5.8) is not notified. A reviewer who becomes eligible later (for example a temporary external reviewer appointed under step 4) is notified when the eligibility refresh records it.
3. If *nobody* is eligible (for example, everyone is conflicted), the action becomes `external_review_required`. COSMY appoints an external reviewer, who gets a temporary Independent Reviewer account (time-boxed, 2FA, maker-checker on the grant). There's no offline approval without an in-app action.
4. While an action is pending, the affected record stays in its current state. No accrual happens without an approved determination. Overdue escalation on held obligations stays paused while the delay is on COSMY's side (§11.18).
5. **[v3]** An `escalated` action expires after 7 days (P-07). The maker must re-propose; the record is unchanged. An `external_review_required` action never expires. The lifecycle is §11.19.

### 5.8 Permission catalogue [v3]

v2 used permission strings in the API tables (§13) without a list of who holds them. The consistency check found 30 strings with no definition (§22.3). This table is the catalogue. A permission lets someone **start** an action. Approving a maker-checker action is never a permission: it comes only from the §5.4 matrix, and the conflict checks in §5.5 still apply.

**Platform permissions (COSMY staff)**

| Permission | Held by | Used for (§13) |
|---|---|---|
| `verify:org` | Compliance | Org verification decisions; revocation as maker |
| `org:suspend` | Compliance | Org restrict (single step), suspend (maker), reinstate |
| `user:suspend` | Compliance, Super Admin. Support can only request | User suspend, reinstate, close |
| `aggregator:review` | Compliance | Applications, founding exception, capability changes, clearing a reapply block (as maker) |
| `dispute:resolve` | Compliance; Finance for commission disputes | Claim, request info, aggregator treatment notice, propose a resolution |
| `dispute:resolve:approve` | Super Admin, Independent Reviewer, a second Compliance user | Shorthand in §13.12 for the checker step. Eligibility is still checked against §5.4 |
| `dispute:appeal:decide` | Super Admin, Independent Reviewer | Appeal decisions |
| `compliance:manage` | Compliance | Verification checklist versions (as maker) |
| `compliance:fraud` | Compliance | Fraud flags |
| `collection:route` | Compliance, Super Admin | Collection routing. **[v3]** v2 said "COSMY ops", but there's no Ops role in §5.3. Ops duties sit with Compliance in the pilot |
| `inventory:quarantine` | Compliance | Lot quarantine, release, and closing a quarantined lot |
| `ops:read` | Support, Compliance, Finance, Super Admin | Read-only monitoring |
| `finance:commission` | Finance | Commission rules, invoices, receipts, corrections, waivers, write-offs, reversals, credit refunds (as maker) |
| `finance:payment:verify` | Finance, Super Admin | Verifying a receipt someone else recorded |
| `finance:payments` | Finance | Academy payment reconciliation and mismatch resolution (as maker) |
| `finance:refund` | Finance | Academy refunds, retries, cancellations (as maker) |
| `academy:manage` | Academy Admin | Courses, lessons, question bank, price and terms (as maker) |
| `academy:enrollment` | Academy Admin, Compliance | Enrollment suspend and reinstate; revoke as maker |
| `academy:certificate` | Academy Admin, Compliance | Certificate suspend and reinstate; revoke as maker |
| `settings:manage` | Super Admin (all keys), Finance (financial keys), Compliance (operational keys) | Settings. Sensitive keys create an admin action |
| `staff:manage` | Super Admin | Staff role grants (as maker) |
| `audit:read` | Super Admin, Compliance | Audit log search. Each search is itself logged |
| `reports:read` | Super Admin, Finance, Compliance | Reports. Financial reports also need `finance:*` |

The Independent Reviewer and the Director hold **no** permission strings. They see only the records attached to the actions they're asked to decide.

**Organization permissions (participant members)**

| Permission | Owner | Staff (if the owner grants it) | Collection agent |
|---|---|---|---|
| `org:manage` | ✓ | — | — |
| `collection:request` (generator) | ✓ | ✓ | — |
| `collection:confirm` (generator) | ✓ | — | — |
| `collection:manage` (aggregator) | ✓ | ✓ | — |
| `collection:execute` (aggregator) | ✓ | — | ✓ assigned requests only |
| `inventory:manage` (aggregator) | ✓ | ✓ | — |
| `offer:manage` (aggregator) | ✓ | ✓ | — |
| `deal:propose` | ✓ | ✓ | — |
| `deal:accept` (binding: terms, amendments, claim waivers, mutual quantity) | ✓ | — | — |
| `settlement:report` (report, confirm, contest) | ✓ | ✓ | — |
| `commission:read` | ✓ | ✓ (finance staff) | — |

This follows the §5.2 matrix row by row. `collection:execute`, `settlement:report` and `commission:read` are new names for rights the matrix already gave; v2's API tables described them in words ("Assigned agent", "payer or payee party", "owner / finance staff").


---

## 6. Marketplace

**Objects:** `inventory_lots` (what the aggregator holds), `marketplace_offers` (a lot, or part of one, published for sale), `buyer_requirements` (P1), and `deal_passes` (the negotiated deal).

**Discovery without circumvention**
- Offers show the seller's verified status, city or district, quantity, quality specs, indicative ₹/kg and delivery terms.
- They **don't show** phone numbers, email addresses, the exact address or the GSTIN.
- Counterparty contact details are revealed only after both organization owners accept the same current version and hash (B20). **[v3.2]** They're served only by `GET /deals/{id}/counterparty-contact`, never inside other deal responses, and every reveal and every later view writes an audit event (`deal.contact_revealed`, `deal.contact_viewed`).
- This doesn't stop anyone trading off the platform. It creates an evidence trail of who was introduced to whom, and when.

**Negotiation.** A DealPass *is* the negotiation. The buyer or the seller proposes (version 1). The other side accepts, rejects or counters (a new version). Each version expires after P-01. Only the latest pending version can be accepted, and acceptance of the same version by both owners locks the commercial terms.

**Eligibility gates (all checked on the server)**
- The seller is an aggregator org with capability `approved` (not `restricted`, `suspended` or `revoked`) and `verification_status = verified`.
- The buyer is an org with `verification_status = verified` and unexpired eligibility documents.
- Both orgs have `status = active`, and neither is under the B8 overdue restriction.
- Buyer and seller don't share a member or an owner PAN (related-party block).
- The offer is `published`, and the quantity is available at the moment of reservation.

**Ratings and reviews:** P2.

---

## 7. Payment separation

### 7.1 The three categories

These rules are enforced in **schema, code, UI and reports**.

| | A. Academy fee | B. Deal settlement | C. Commission |
|---|---|---|---|
| Tables | `course_payment_orders`, `course_payment_transactions`, `course_payment_status_events`, `course_payment_refunds`, `gateway_webhook_events` | `offline_settlement_records` | `commission_*` (rules, obligations, ledger, invoices and lines, credit notes, coverage, payments, allocations, write-offs, credit refunds) |
| Money moves through COSMY? | **Yes** (via the gateway, to COSMY's merchant account) | **Never** | Yes, but **directly to COSMY's bank account, outside the platform** (pilot) |
| Who confirms success | Gateway, verified on the server (signature check, webhook, API fetch) | Both parties' declarations, plus optional evidence | COSMY Finance records the receipt against a bank statement |
| Code module | `academy-payments` (the only module allowed to call the gateway SDK) | `settlements` (has no gateway dependency; a lint rule bans the import) | `commission` (has no gateway dependency) |
| UI label | "Paid online via Razorpay" | "**Offline settlement — completed directly between buyer and seller. COSMY does not process or hold these funds.**" | "Commission payable to COSMY. Separate from your deal settlement." |
| Report bucket | Academy gross, refunds, fees, net | "Gross deal value facilitated" (not revenue) | Commission accrued, invoiced, collected, outstanding |

**Hard rules**
- The **only** route to the gateway is `academy-payments`. The gateway keys are only in the API's environment, and the webhook endpoint uses an Academy-only account or secret. Every order carries `notes.purpose = "academy"`, and any event without that purpose, or for an unknown order, is stored as `ignored` and alerted (§8.4).
- No table has a "wallet", "balance held" or "escrow" concept. `offline_settlement_records` has no foreign key to any gateway table.
- The settlement amount is **reported**. Each reported payment is one record (instalments allowed). The counterparty confirms it, or contests it with its own figure (`counter_reported_amount_paise`), which opens a settlement dispute (§11.14). The platform never shows "Verified payment" for Category B.
- **Card numbers, CVV, UPI PIN, net-banking credentials are never collected or stored.** Gateway checkout is hosted by the gateway, and the platform stores only gateway IDs, status and amounts.
- **Bank-account details for commission payment instructions** are COSMY's own account (the entity under B26). Participant bank accounts aren't required in the pilot, except a verified account for a commission credit refund (§9.10).

### 7.2 Razorpay integration flow (gateway per B21; webhook behaviour checked against Razorpay docs, see §15 sources)

```mermaid
sequenceDiagram
  participant U as Student browser
  participant API as COSMY API
  participant DB as Postgres
  participant RP as Razorpay
  U->>API: POST /academy/courses/{id}/checkout (terms_version, Idempotency-Key)
  API->>DB: read price from DB, create course_payment_order(created)
  API->>RP: Create Order(amount, INR, receipt=cpo_id, notes.purpose=academy)
  RP-->>API: order_id
  API->>DB: store gateway_order_id
  API-->>U: {order_id, key_id, amount}
  U->>RP: Checkout (hosted)
  RP-->>U: payment_id, signature
  U->>API: POST /academy/payments/verify {order_id, payment_id, signature}
  API->>API: HMAC-SHA256(order_id|payment_id, key_secret) == signature
  API->>RP: Fetch payment (status, amount, currency, order_id)
  API->>DB: txn: mark captured if amount/currency/order match → activate enrollment
  RP->>API: Webhook payment.captured / order.paid (X-Razorpay-Signature, x-razorpay-event-id)
  API->>API: HMAC-SHA256(raw body, webhook_secret) check
  API->>DB: insert gateway_webhook_events (unique event_id) → enqueue job
  API-->>RP: 200 fast
  Note over API,DB: Job applies event idempotently (no-op if already captured)
```

**Controls**
1. **Price** is taken only from `academy_courses.price_paise` at its `price_version`. The client never sends an amount.
2. **Two independent confirmations:** the checkout signature (checked with the key secret) *and* an API fetch or webhook (checked with the **webhook secret**, over the **raw request body**, which must not be parsed or re-serialized before verification). Per Razorpay docs, the same event can arrive more than once and the order isn't guaranteed.
3. **Idempotency**
   - `gateway_webhook_events.event_id` is unique.
   - `course_payment_transactions.gateway_payment_id` is unique.
   - Activating an enrollment is a conditional update: `WHERE status IN ('pending_payment')`.
   - Client POSTs carry an `Idempotency-Key` header, stored with a 24h window.
4. **Mismatch handling:** if the amount, currency or order doesn't match, the payment goes to `mismatch_review` and is **not** activated. Finance is alerted.
5. **Interrupted checkout:** an order with no capture after 30 minutes is picked up by a **reconciliation job** that fetches the order's payments from Razorpay. A nightly full reconciliation compares captured payments against settlement reports (P1: automate the import of settlement reports).
6. **Refunds** follow the single model in §8.5: maker-checker approval (§5.4), then the gateway refund API with the refund ID as the idempotency key, then the `refund.processed` or `refund.failed` webhook confirmed by a fetch. Order states never hold refund states (§11.4). A full refund suspends access when it's approved. A partial refund suspends access only if `partial_refund_access = suspend`.

7. **Disputes and chargebacks:** dispute webhooks (verify the event names in current Razorpay docs during build) move the transaction to `disputed` and suspend the enrollment and certificate, with the outcomes in §8.5 (rules 5, 6 and 9).
8. **Gateway onboarding needs live website policies** (terms, privacy, refund and cancellation, contact, pricing). **Verify** with Razorpay during merchant activation. Start activation now, because it is a launch dependency.

**Report buckets are always separate**
- Academy gross revenue, refunds, gateway fees and net settlement (Category A, COSMY revenue).
- Gross deal value facilitated, labelled "not COSMY revenue" (Category B).
- Commission accrued, invoiced, collected and outstanding (Category C).

**The Academy gateway is never used for commission** unless a separately approved, legally reviewed model is added later.

---

## 8. Academy (Release B)

### 8.1 Content and learning

**Content model:** course, then modules, then lessons. A lesson is text (sanitized rich text), PDF, or video.
- Quizzes belong to a lesson or module. The final assessment is a quiz with `is_final = true`.
- **Video:** **[v3.2]** served from the in-region private object storage through short-lived signed URLs (B23). An external video host is used only if it passes the CORP-04 checks. Don't use public or unlisted YouTube for paid content. **Pilot minimum:** private files in storage served by signed URLs with a short lifetime, plus a visible watermark with the student's name and email inside PDFs (P1 for video).
- **Course access check:** every lesson fetch checks on the server that the enrollment is `active` or `completed` (§11.6). A suspension, refund or revocation removes access immediately. **[v3.2]** The first successful lesson fetch sets `academy_enrollments.first_accessed_at`, once. B12 uses it to decide whether a refund is "before access".

**Lesson completion**
- **Text and PDF:** completion is recorded on the server when the student requests "mark complete". The server keeps a minimum gap since the lesson was first opened (a configurable minimum read time, default 50% of the estimated time) and records first-opened and completed times.
- **Video:** the client sends heartbeat progress. The server accepts progress only if it is monotonic and consistent with wall-clock time (no 60-minute video "watched" in 10 seconds). This is a deterrent, not proof.

**Quiz engine**
- Questions are drawn from a bank (`academy_questions`). The server picks N per attempt, randomizes the order of questions and options, and stores the **snapshot of questions served** on the attempt.
- **Correct answers never leave the server.** The API returns question text and options only.
- Scoring happens on the server at submit time. The attempt has a server-side deadline, and late submissions are rejected.
- Pass mark, attempt limits and cooldowns (P-13) are enforced with a database count inside a transaction, not by the UI.
- After submission, the student sees their score and which questions were wrong. P1 setting: whether to reveal correct answers.

### 8.2 Certificate
- Issued **only** by the system rule "all required lessons completed + final assessment passed + enrollment active". There's no "issue certificate" button for admins.
- Manual issuance (for example, for practical-training exceptions) is P1 and needs maker-checker approval with a reason.
- The certificate has a random 16-character Crockford-base32 verification code (about 80 bits). Codes are never sequential and are rate-limited on lookup.
- The public verification page shows the holder's name, course title, issue date and status ("Valid", "Suspended – under review", or "Revoked" with the date), and nothing else. It's served by `GET /public/certificates/verify/{code}`.
- The PDF includes a QR code linking to the verification page, and stores a SHA-256 hash of the issued PDF.
- Certificates can be suspended (reversible) or revoked (terminal), per §11.9 and §8.5. Revoked certificates still verify, with the status "Revoked".

**Wording on every certificate and course page:** "COSMY Aggregator Academy Completion Certificate. This certificate confirms completion of a COSMY training programme. It is not a government licence, registration or statutory certification, and it does not by itself authorise anyone to collect, transport, store or trade used cooking oil."

### 8.3 Aggregator application (`aggregator_applications`)
- Prerequisites: the org is verified, and the applicant holds a `valid` certificate, or the org has an approved B13 founding exception. Practical training is optional (P-14).
- Contents: the org's business details and KYC documents (see §15), proposed service pincodes, storage locations, vehicles, and a declaration.
- Statuses are in §11.3: `draft`, `submitted`, `under_review`, `info_requested`, `approval_pending`, `approved`, `rejected`, `withdrawn`.
- **Approval creates an `org_capability_grant` (aggregator).** That grant is a separate, audited write, made by a Compliance maker and a checker per §5.4.
- Rejection carries a reason code and note. Reapplication is allowed after the P-16 cooldown, and is blocked if the reason was fraud.
- **Duplicate-identity checks** on submission: the same PAN, GSTIN, mobile, email or bank account (P1) as a rejected or suspended org raises a flag for the reviewer.

**Academy analytics:** P0 counts (enrolments, paid, completed, pass rate, refunds). P1 funnels.

### 8.4 Academy controls

| Control | Design | Priority |
|---|---|---|
| Enrollment only after server-side verification | The order is priced by the server (`academy_courses.price_paise` at `price_version`). Activation needs (a) a valid checkout signature (HMAC of `order_id|payment_id` with the key secret) **and** (b) a server fetch of the payment showing `captured` with an exact match on amount, currency and order, **or** a verified webhook (HMAC over the raw body with the webhook secret) followed by the same fetch. Redirects, client callbacks and screenshots are ignored | P0 |
| Dedicated gateway scope | A separate Razorpay account, or at least a dedicated webhook endpoint and secret, used **only** for the Academy. Every order carries `notes.purpose = "academy"` and `notes.cpo_id`. An event without that purpose, or with an unknown order, is stored as `ignored` and alerted. Only `academy-payments` can import the SDK (lint rule) | P0 |
| Duplicate and idempotent processing | Unique `gateway_webhook_events(gateway, event_id)`. Unique `gateway_payment_id`. Conditional activation `WHERE status = 'pending_payment'`. `Idempotency-Key` on checkout and verify. A second capture for the same enrollment is flagged `is_duplicate` and an auto refund request goes to Finance | P0 |
| Reconciliation | A job every 15 minutes picks up orders over 30 minutes old that aren't paid, fetches them from the gateway and applies the result. A nightly comparison runs between captured payments and active enrollments, and between enrollments and payments; any difference raises an alert. Settlement-report import is Later | P0 / Later |
| Course completion ≠ approval | The certificate is a prerequisite input to an application. Approval is a separate maker-checker `org_capability_grant`. The capability is never changed by the Academy module | P0 |
| Suspension and revocation policy | **Enrollment:** suspended on a payment dispute, on refund approval, or by an admin with a reason. Revoked (terminal) for fraud or breach, with maker-checker. **Certificate:** suspended alongside the enrollment. Revoked on a processed full refund (linked to the refund), on a lost chargeback (linked to `payment_dispute_ref`), or by maker-checker. **Aggregator capability is unaffected automatically**; Compliance gets a task to review it | P0 |
| Content protection | Lessons are served only to `active` or `completed` enrollments. Signed URLs last 5 minutes. PDFs are watermarked with the student's name and email on download. Video uses a provider with signed playback (Later; the pilot uses private signed files). Content can still be screen-recorded (a stated residual risk) | P0 (signed and watermarked) / Later (DRM-lite video) |
| Quiz answer protection | Correct answers are stored in `academy_questions.correct_option_ids` and are **never** serialized; a response-schema test asserts this. Each attempt stores the snapshot of questions and option order it was served. The server scores it | P0 |
| Progress, pass mark, attempts, cooldown | All enforced on the server in transactions. Attempts are counted with `SELECT … FOR UPDATE` on the enrollment row. Pass mark, max attempts and cooldown come from `academy_courses` (P-13) | P0 |
| Lesson completion spoofing | A minimum read time per text or PDF lesson. Video heartbeats must be monotonic and fit wall-clock time. These deter, but don't prove, that the student studied | P0 (basic) |
| Account sharing | One active session family per user for Academy content (Later), concurrent-session alerts (Later), and the watermark (P0) | P0 / Later |
| Certificate verification exposes minimum data | `/public/certificates/verify/{code}` returns only the holder's name, course title, issue date and status. Codes are random 16-character Crockford base32. Rate limit 30/min/IP. No search by name | P0 |
| Certificate forgery | The QR code links to the live verification page. A SHA-256 hash of the issued PDF is stored. The verification page is the authority, not the PDF | P0 |
| Versioned, legally reviewed terms | `academy_terms_versions` (course terms, refund policy) with `counsel_approved_at`. **Checkout is blocked in production unless the current versions are counsel-approved** (launch gate). The enrollment stores the accepted versions and the time | P0 |
| Admin can't issue certificates arbitrarily | No manual-issue endpoint in the pilot. A manual issue (Later) would need maker-checker plus a reason | P0 |
| Course fee changes | Price change needs Academy Admin maker plus Finance or Super Admin checker. It's versioned, and existing orders keep their snapshot | P0 |
| Refunds | Maker-checker (§5.4). Partial refunds allowed up to the remaining amount (locked check). Access and certificate consequences follow §8.5. Parameters come from B12 | P0 |
| Analytics | Counts (enrolments, paid, completed, pass rate, refunds, net revenue) in P0. Funnels Later | P0 / Later |

### 8.5 Refunds, chargebacks and access (one model, from v2.1 C8)

**Policy parameters** (B12, RECOMMENDED; the policy text is BLOCKED on counsel, G3-L1):
- `partial_refund_access`: `keep` or `suspend`. B12: `keep`. A partial refund is a goodwill or discount gesture, and access and the certificate are unchanged.
- `refund_after_completion_allowed`: **`no`** (B12). Counsel can change it through the settings maker-checker.
- **[v3.2] Refund kind means the effect on access, not the amount.** `full` ends the enrollment (and revokes the certificate when processed); `partial` keeps access under `partial_refund_access`. A `full` refund may be less than the remaining captured amount only by a `deduction_paise` that was disclosed before purchase, is allowed by the counsel-approved policy (G3-L1) and is recorded with `deduction_reason`. Before `first_accessed_at`, a full refund is available on request; after it, only refunds the published policy allows.
- `reenrol_after_full_refund`: `paid_only` (B12) or `admin_free_reenrol` (maker-checker, ₹0 order).

**Refund states** (§11.17): `requested`, `approved`, `rejected`, `processing`, `processed`, `failed`, **`cancelled`**.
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
9. **[v3] Chargeback on a partially refunded transaction.** v2.1 didn't cover this case. The transaction moves from `partially_refunded` to `disputed` and stores `status_before_dispute`. While it's `disputed`, new refund requests are rejected (`422 PAYMENT_DISPUTED`). If COSMY wins, the transaction returns to `partially_refunded`. If COSMY loses, it becomes `refunded`, and rule 5's "lost" outcome applies.


---

## 9. DealPass, determinations and commission

### 9.1 DealPass structure and confirmation rules

**Structure** (full columns in §12)
- `deal_passes`: identity, the two parties, current and accepted version pointers, `status`, `quality_status`, flags, the cached `settlement_status`, `current_determination_id`, cached `final_qty_kg`, and `claim_window_ends_at`.
- `deal_versions` 🔒: one row per proposal, counter, amendment or admin price adjustment. It holds terms, quantity, tolerance, price, GST fields (fields only, values per the CA), both commission rule snapshots and estimates, `expires_at` and `content_hash` (SHA-256 of canonical JSON).
- `deal_items`: which lots, and how much from each, are allocated. This is the traceability link.
- `deal_confirmations` 🔒: every party action, with user, org, time, IP, UA hash, terms version, the content hash the user saw, and the confirmed values.
- `deal_quantity_determinations` 🔒: the only basis for commission (§9.4).

**Confirmation rules**
1. Only an org owner, or staff with `deal:propose`, can propose for their own org. Binding acceptance needs `deal:accept` (owner-only by default).
2. **Acceptance checks the hash.** The client sends the `content_hash` of the version it displayed. The server rejects it if the version isn't the latest, has expired, or the hash differs.
3. Terms lock when **both** parties have a `terms_accept` on the same version. In one transaction, inventory is reserved, obligations are created as `pending`, the status becomes `accepted`, and contacts are revealed (B20).
4. **Material fields** (quantity, price, quality specs, commission terms, delivery terms and dates) change after acceptance only through an **amendment**: a new version accepted by both parties. Until both accept, the previous accepted version stays in force. Nothing is overwritten. **[v3]** Amendments are allowed in `accepted`, `dispatched`, `received` and `quantity_final`. In `quantity_final`, only price and quality terms can be amended (the v2 lifecycle didn't allow `quantity_final`, but the v2.1 outcome table requires it; see §22.4, item K1).
5. **Quantity.** The seller records the dispatched kg and the buyer records the received kg, each with evidence. Commission depends only on the resulting determination (§9.4), never on a confirmation or a deadline.
6. **Cancellation**
   - Before acceptance, either side can withdraw (the proposer) or reject (the counterparty).
   - After acceptance and before dispatch, it needs a mutual `cancel_request` and `cancel_agree`. The reservation is released and obligations become `reversed` with no ledger entries. A one-sided request goes to admin review. Late-cancellation fee: B19.
   - **After dispatch, there's no cancellation.** Only a dispute (which can end in `voided`) or an amendment.
7. **Disputes** set `dispute_hold`, which blocks every deal transition except evidence, party responses and the approved resolution. They never delete or change history.
8. Determinations, ledger entries, invoices and payments are separate tables, linked by IDs and never merged.

### 9.2 Three separate status concepts (from v2.1 C5, with B27)

| Concept | Field | Controlled by | Depends on | Never depends on |
|---|---|---|---|---|
| **Deal operational status** | `deal_passes.status` | The DealPass lifecycle (§11.13) | Determinations, quality outcome, claim window, dispute state, and **only if B27 = require**, settlement confirmation | Commission status or payment |
| **Buyer–seller offline settlement (Category B)** | `deal_passes.settlement_status`, derived from `offline_settlement_records` | The parties' reports and confirmations (§11.14) | Nothing else | Commission. COSMY never treats settlement as proof of anything financial for COSMY |
| **COSMY commission (Category C), buyer side and seller side** | `commission_obligations.status` ×2 | Determinations (accrual), invoices, verified payments, maker-checker corrections | Determinations only, for the amount | Settlement status. Deal completion |

**Rules**
1. Commission accrues on a determination, even if no settlement has been reported.
2. Settlement confirmation **never** marks commission as paid, and commission payment **never** implies settlement.
3. A deal can be `completed` while commission is unpaid or overdue. Commission can be `paid` while the deal is still `quantity_final`.
4. **Overdue commission affects only the obligor org's *future* activity** (the B8 restriction on new offers and deals). It never changes an existing deal's status.
5. A settlement dispute never touches commission. A commission dispute never touches the deal or the settlement. **Under B27 = require**, a settlement dispute blocks completion (and only completion). **Under B27 = decouple** (RECOMMENDED), it doesn't affect the deal at all.
6. **UI:** the deal detail page shows three separate badges with fixed labels: "Deal: …", "Settlement (offline, between parties): …", "COSMY commission, your side: …". No combined "fully paid" indicator is allowed.

### 9.3 Commission calculation (pending B2, B3)

- `base_paise = round_half_up(final_qty_kg × price_paise_per_kg)`, using the price from the version in force, **excluding GST** (B3).
- `commission_paise(side) = clamp(round_half_up(base_paise × rate_bps(side) / 10000), min(side), max(side))`
- GST on commission is computed on the invoice, using the rate and SAC that the CA confirms. It's stored separately from the commission amount.
- The rule is snapshotted onto each deal version. Later rule changes never alter existing deals.
- All arithmetic uses integer paise and NUMERIC quantities. One function does it (`calcCommission`), covered by golden tests.

### 9.4 Final Quantity Determination

**The record.** `deal_quantity_determinations` 🔒 is the **only** basis for accrual. Each row records the **full commission basis**:
- `method`: `tolerance_rule`, `mutual_agreement`, `undisputed_minimum` (provisional), `dispute_resolution`, `appeal_outcome`, `price_adjustment` or `return`
- `final_qty_kg`, `kept_qty_kg`, `returned_qty_kg`, `dispatched_qty_kg`, `received_qty_kg`
- `basis_version_id` (the deal version whose price applies) and `price_paise_per_kg`
- `quality_outcome`, `is_provisional`, `evidence_refs[]`, `dispute_id`, `admin_action_id`, `supersedes_id`

**[v3] Method list cleanup.** v2 listed both `admin_determination` and `dispute_resolution`. Every admin determination is made through a dispute (including the S1 `non_response` case), so v3 keeps **one** method, `dispute_resolution`, and drops `admin_determination`. An admin price adjustment is a `price_adjustment` determination created by a dispute resolution (§22.4, item K2).

**What `quantity_final` means.** "A current determination exists for this deal." It doesn't mean the figures can never change. Any later change is a *superseding* determination, never an edit.

**Price adjustments are determinations too.** A price change agreed by amendment (both parties accept) posts a `price_adjustment` determination whose `basis_version_id` is the amendment version. An admin-decided price change (through a dispute resolution, maker-checker) creates a version of kind `admin_adjustment` and a `price_adjustment` determination in one transaction. Commission is then re-posted by the protocol below.

**Invariants (from v2.1 C3)**
- **D1, linear chain:** for each deal, the determinations form one chain. `UNIQUE(deal_id) WHERE supersedes_id IS NULL` (one root) and `UNIQUE(supersedes_id)` (no fork).
- **D2, pointer = tip:** `deal_passes.current_determination_id` always points to the determination nobody supersedes. Maintained by the protocol and checked nightly.
- **D3, one accrual basis:** for each obligation, Σ(accrual + reversal + determination-caused adjustment entries) = target(current determination).
- **D4, idempotent execution:** `UNIQUE(admin_action_id)` on determinations, and `admin_actions.executed_at` is set once. Replaying an approval can't create a second determination.

**Posting protocol.** One function, `post_determination(deal_id, expected_current_id, payload, source)`, run in one transaction:
1. `SELECT … FROM deal_passes WHERE id = $deal FOR UPDATE`. This serialises every determination writer for the deal.
2. If `current_determination_id IS DISTINCT FROM expected_current_id`, raise `STALE_DETERMINATION`. The API returns 409, and an admin action fails and is marked `stale`.
3. **Appeal guard:** if a deal dispute is `appealed`, reject any source other than `appeal_outcome` or `mutual_agreement` (`APPEAL_PENDING`). A `mutual_agreement` closes the appeal as withdrawn in the same transaction (§11.18).
4. Insert the determination with `supersedes_id = expected_current_id`.
5. Lock both commission obligations (`FOR UPDATE`, buyer side first, then seller side). For each, post `reversal` entries for the accruals tied to the previous determination, then a new `accrual` for the new target, applying the §9.8 coverage rule.
6. Update `current_determination_id`, `final_qty_kg` and status (§9.6). **[v3]** Earlier `claim_waiver` confirmations stop counting, because they reference the superseded determination (§9.7). Write the audit log and outbox notifications. Commit.

**Where `expected_current_id` comes from**
- **Admin actions:** captured when the maker proposes and stored in the payload. If something else lands before the checker approves, the approval fails as stale, and the maker re-proposes. The checker can't "approve anyway".
- **Party actions** (receipt that triggers the tolerance rule, a mutual `quantity/confirm`, an amendment acceptance): read under the same lock in step 1.

**No accrual ever happens because a deadline passed.** Deadlines only open cases and send reminders.

### 9.5 The eight scenarios

| # | Scenario | Exact handling | Ledger entries | Final status |
|---|---|---|---|---|
| **S1** | One party confirms delivery (or records receipt). The other stays silent | Day 0: the action is recorded. Reminders go out on days 2 and 5. Day 7: the `confirmation_overdue_at` flag is set and a dispute of category `non_response` opens automatically, assigned to Compliance. The silent party gets 5 more days to respond with evidence. Compliance (maker) reviews the dispatch evidence, receipt evidence, weighbridge slip, e-way bill and any messages, then proposes either a determination (`dispute_resolution`, with evidence refs) or `insufficient_evidence`. An eligible checker approves (§5.4). The B10 appeal window is 10 days | On an approved determination, one `accrual` per side. On `insufficient_evidence`, nothing | With a determination: deal `quantity_final`, obligations `accrued`, and the silent party's obligation marked "determined" in the UI. With insufficient evidence: the deal stays `received` (or `dispatched`), the obligation stays `pending`, the dispute escalates to the Super Admin and counsel, and Compliance may restrict the silent org |
| **S2** | Buyer and seller report different quantities | **Within tolerance (B7):** a `tolerance_rule` determination is created right away, using the B7 figure. **Outside tolerance:** a `quantity` dispute opens automatically. If B6 is approved, a **provisional** `undisputed_minimum` determination is created at min(dispatched, received). The parties can then agree a figure (both confirm, giving `mutual_agreement`), or Compliance decides (`dispute_resolution`, maker-checker) | Within tolerance: `accrual`. Outside with B6: provisional `accrual` on the minimum, then at resolution `reversal` plus a new `accrual` on the final figure. Outside without B6: nothing until resolution | `quantity_final` after resolution. The obligation is `accrued` (`provisional` flag until resolved), and the hold is set on both sides while the dispute is open |
| **S3** | Quantity accepted, quality disputed | The quantity is final (determination as S2). `quality_status = disputed` and a dispute of category `quality` opens, with `affects_commission = true`. Possible outcomes: **(a) quality accepted:** `quality_status = accepted`, hold cleared. **(b) price adjusted:** the parties agree an **amendment** version with the new price (both accept), or an admin decides an adjusted price through the dispute (maker-checker). Either way a `price_adjustment` determination is posted (§9.4), and `quality_status = adjusted`. **(c) goods rejected and returned:** an `inventory_movements(return_in)` brings the oil back to the seller's lot, a `return` determination sets final qty to 0 (or the kept quantity), and `quality_status = rejected` | (a) none. (b) re-post on both sides: `reversal` of the previous accrual plus a new `accrual` on the new base (§9.4), covered per §9.8. (c) re-post to the new target (0 for a full return) | (a) and (b): moves toward `completed` when the §9.7 conditions hold. (c): deal `voided` if everything is returned, or `quantity_final` with the reduced quantity |
| **S3′** | Quality accepted, quantity disputed | Handled as S2 | As S2 | As S2 |
| **S4** | Deal disputed after dispatch (non-delivery, wrong goods, short delivery) | `dispute_hold` is set on the deal and the commission is held. The possible outcomes are: **delivered as recorded** (a determination is created); **partially delivered** (a determination at the delivered kg, and the undelivered reserved or dispatched quantity is returned with `return_in` or `release` movements); **not delivered** (deal `voided`, dispatch reversed by a `return_in` to the seller's lot, or a recorded loss on the seller's side if the goods are lost) | Delivered or partial: `accrual` (or a re-post if one was provisional). Not delivered: if an accrual existed, a `reversal`; otherwise the obligations become `reversed` with no entries | `quantity_final` / `voided` |
| **S5** | Admin determines the final quantity | **Process:** (1) the reviewer collects evidence and attaches references. (2) The maker proposes `final_qty_kg` with a written rationale. (3) An eligible checker (§5.4: not the maker, no conflict, 2FA re-authentication) approves. (4) In one transaction, through `post_determination` (§9.4): insert the determination, write the ledger entries, update the deal status, write the audit log, and notify both parties with the determination letter (PDF statement). (5) The B10 appeal window is 10 days. An appeal is decided by a Super Admin or Independent Reviewer who wasn't involved (§5.4), and that decision is final on the platform; legal remedies remain | As S1 and S2 | `quantity_final`. The dispute is `resolved`, then `closed` after the window or the appeal |
| **S6** | Commission accrued incorrectly (wrong rule, rate, base or arithmetic) | Finance (maker) raises a `commission.correct` action with the cause and the recalculation. The checker approves. **Not yet invoiced:** reversal plus a correct accrual. **Invoiced but not paid:** reversal plus accrual, covered in the same transaction by a credit note (or a supplementary line for an increase, §9.8). Cancel-and-reissue is possible only under the §9.10 conditions (per the CA). **Already paid:** reversal plus accrual. If the result is over-payment, the obligation shows a **credit balance**, which is cleared by reallocation (§9.9) or a recorded credit refund (§9.10) | `reversal` (−), `accrual` (+), and optionally `credit_refund` | The correct status for the new amount. The history shows the error and its correction |
| **S7** | Commission waived or reversed | **Waiver:** the obligation was valid but COSMY forgives all or part of it. Reason codes: goodwill, pilot promotion, dispute settlement, other with a note. Finance maker plus an eligible checker, and a Director when the cumulative waivers and write-offs on the obligation exceed ₹25,000 (B9, §5.4). **Reversal:** the obligation shouldn't exist (deal voided, duplicate, wrong party). Maker-checker, or the system when it follows from an approved dispute outcome. **If invoiced:** a credit note is required before a discretionary waiver or reversal executes (`422 CREDIT_NOTE_REQUIRED`). Only system-driven re-posts from determinations may use the uncovered path with `invoice_correction_required` (§9.8). They're reported separately: waivers count as a revenue concession, reversals as a correction | `waiver` (−) / `reversal` (−) | `waived` (full) / `reversed`. A partial waiver keeps the status, with a lower balance |
| **S8** | One party pays its commission while the other disputes theirs | The **sides are independent obligations.** The paying side's payment is allocated and verified, and its obligation becomes `paid`. The disputing side has `dispute_hold` set and is excluded from overdue escalation while COSMY's review is within the SLA. If the dispute concerns the **deal quantity**, which affects both sides, and the outcome lowers the quantity, the paying side's re-post (reversal plus a smaller accrual, covered by a credit note) creates a **credit balance**, handled as in S6. If the outcome raises the quantity, the increase is covered by a supplementary line (§9.8) | Paying side: `payment` (−) per allocation, and possibly a re-post later. Disputing side: no change until resolution | Paying side `paid` (or `partially_paid` after an upward adjustment). Disputing side keeps its status and has the hold flag set |

**Further rules**
- **Disputes used to avoid commission:** a dispute needs a category, a description and, for quantity or quality disputes, evidence within 5 days, **[v3.2]** or the dispute gets the `evidence_overdue_at` flag and the reviewer is notified (P-05). It's never rejected automatically: a rejection is an ordinary resolution with a recorded reason, maker-checker and the right of appeal. The count of disputes rejected per org feeds a risk flag. Overdue handling resumes once a party's response window lapses.
- **Cancelled after acceptance, before dispatch:** obligations become `reversed` with no ledger entries, because nothing was accrued.
- **Quantity, quality and non-delivery disputes must be raised within the claim window** (§9.7).
- **A determination can never be edited.** Changing one means writing a new determination that supersedes it.

### 9.6 Outcomes after `quantity_final` (from v2.1 C4)

| Outcome | Deal status | quality_status | Determination | Inventory | Offline settlement (B) | Commission (C) |
|---|---|---|---|---|---|---|
| Quality accepted | stays `quantity_final`, then `completed` when §9.7 holds | `accepted` | none new | none | unchanged | unchanged |
| Price reduced by amendment (both accept) | `quantity_final` | `adjusted` | `price_adjustment` (same qty, new price, basis = amendment version) | none | The parties settle the new value. If the buyer already paid more, the seller's refund is reported as a settlement with `payer = seller` | §9.4 re-post: reversal plus new accrual on both sides. §9.8 coverage rule applies |
| Price reduced by admin decision | `quantity_final` | `adjusted` | `price_adjustment` (admin_adjustment version, maker-checker) | none | as above | as above |
| **Partial return** (part rejected, the rest kept) | `quantity_final` | `adjusted` (the kept portion is accepted, possibly at an adjusted price) | `return` (kept_qty = final qty, returned_qty recorded) | `return_in` movement of returned_qty into a **quarantined** lot of the seller (new lot or an existing quarantine lot) | Settlement for the kept value. Refund of any excess is reported seller → buyer | Re-post on kept_qty × price |
| **Full return** | `voided` (terminal) | `rejected` | `return` (final qty 0) | `return_in` of the full quantity into a quarantined lot | Any amount the buyer already paid is refunded seller → buyer, reported and confirmed as a settlement. The voided deal's settlement view shows the net | Re-post to target 0 (reversal). Obligations → `reversed`. Credit note if invoiced |
| Later quantity change (dispute resolution or appeal) before completion | `quantity_final` | unchanged | superseding `dispute_resolution` / `appeal_outcome` | Movements only if goods physically moved (return_in / adjust with an admin action) | Parties adjust offline | Re-post per §9.4 |
| Non-delivery after dispatch (S4) | `voided` | `rejected` (or unchanged if quality was never assessed) | `return` with qty 0, or none if no determination existed | `return_in` of the dispatched quantity to the seller's lot, or `adjust_loss` on the seller's lot if the goods were lost (admin action) | Refund, if any, reported seller → buyer | Reversal to 0, or obligations `reversed` with no entries |

**Reading the table.** "Re-post" means the §9.4 protocol: reversal of the previous accrual and a new accrual on the new target, on both sides. Any inventory action in a row is executed by the same approved dispute resolution, in the same transaction.

### 9.7 Completion, claim windows and appeal windows [v3, clarifications 1 and 4]

**Completion conditions.** The system moves a deal from `quantity_final` to `completed` only when **all** of these hold:
- **(a)** a current determination exists, and it **isn't provisional**. **[v3]** v2.1 didn't say this explicitly; a provisional determination always comes with an open quantity dispute, so (d) would block anyway, but the rule is now stated.
- **(b)** `quality_status ∈ {accepted, adjusted}`.
- **(c) The claim window is closed.** Either `now() ≥ claim_window_ends_at` (B24: 7 calendar days from `received`), **or** a valid early waiver exists (below).
- **(d)** No deal dispute of a deal-affecting category (`quantity`, `quality`, `non_delivery`, `non_response`, `other`, plus `settlement` only if B27 = require) is in `open`, `under_review`, `awaiting_party`, `determination_pending` or `appealed`.
- **(e)** No deal dispute of those categories is in `resolved`. A resolved dispute becomes `closed` when its appeal window ends or its appeal is decided (§11.18). **If no dispute was ever raised, (d) and (e) are true, and only the claim window in (c) applies.**
- **(f)** Only if **B27 = require**: `settlement_status = confirmed`.

The check runs on every relevant event (determination posted, quality accepted, dispute closed, waiver recorded, settlement confirmed) and in the hourly `claim-window-close` job. **Once `completed`, a deal is never reopened.** After completion, only `commission_calculation` and `commission_rate` disputes are accepted. Settlement reports and disputes after completion are still allowed under B27 = decouple, because they don't affect the deal.

**The claim window**
- `claim_window_ends_at = received_at + B24`. It's set once at `received` and never moved.
- A party can open a `quantity`, `quality` or `non_delivery` dispute on the deal only before it closes (`422 CLAIM_WINDOW_CLOSED` afterwards). Automatic disputes (tolerance breach, `non_response`) are exempt, because the system opens them.
- A dispute opened inside the window stays fully active after the window closes. The window bounds *raising* a claim, not resolving one.
- A dispute already resolved after the window can still be appealed under B10. That's the remedy when a determination arrives late.

**Early waiver of the claim window (permitted workflow, only if B24 allows it)**

| Element | Rule |
|---|---|
| Who | The **owner** of each party org (`deal:accept`). Each party waives for itself. Both are required |
| When | Deal in `quantity_final`. `quality_status ∈ {accepted, adjusted}`. The current determination isn't provisional. No deal dispute in an active or `resolved` state. Claim window still open |
| How | `POST /deals/{id}/claim-waiver {determination_id, content_hash}`, with the confirmation dialog in §18. It writes a `deal_confirmations` row of type `claim_waiver` referencing `determination_id` |
| Valid when | Both parties have a `claim_waiver` for the **current** determination. A new determination makes earlier waivers stale; they stay in history but stop counting |
| Effect | Condition (c) is met. Further `quantity`, `quality` and `non_delivery` disputes get `422 CLAIM_WINDOW_CLOSED` |
| Not waivable | Appeal windows (B10, pilot). Commission disputes. Settlement reporting |
| Disabled | If B24 says no early waiver, the endpoint returns `422 CLAIM_WAIVER_DISABLED` (setting `claim_waiver_enabled = false`) |
| Audit | `deal.claim_waived` per party, and `deal.claim_window_closed` when both have waived |

**Which determinations can be appealed (B10)**

| Determination method | Appealable? | The remedy if a party disagrees |
|---|---|---|
| `tolerance_rule` | No. There's no dispute resolution to appeal | Open a `quantity` dispute within the claim window |
| `mutual_agreement` | No. Both parties agreed the figure | None on quantity. A `quality` dispute is still possible within the window |
| `undisputed_minimum` (provisional) | No. It's superseded by the final outcome | The open quantity dispute decides it |
| `price_adjustment` by amendment | No. Both parties accepted the amendment | None on price |
| `dispute_resolution`, `price_adjustment` or `return` posted by a dispute resolution | **Yes**, through that dispute: once per party, within 10 days of `resolved` | Appeal (§11.18) |
| `appeal_outcome` | No. Final on the platform | Legal remedies only |

**An appeal window exists only on a resolved dispute.** It starts at the dispute's `resolved_at` and is stored as `disputes.appeal_deadline`. A deal with no dispute has no appeal window at all. Several resolved disputes on one deal each have their own window, and condition (e) waits for all of them.

### 9.8 Commission ledger and reconciliation (from v2.1 C1, with the v3 edge cases)

**(a) Entry types and signs**

| entry_type | amount_paise | gst_paise | Posted when | Covered by |
|---|---|---|---|---|
| `accrual` | + | 0 | determination posted | invoice line or supplementary line |
| `adjustment` | ± | 0 | correction (maker-checker) | line, supplementary line or credit note |
| `reversal` | − (exact negation of the reversed entry) | − (negation) | re-determination, voided deal, correction | credit note if the reversed entry was covered, otherwise uncovered (it nets against an uncovered accrual) |
| `waiver` | − | 0 | maker-checker waiver | credit note (required if the obligation has an issued line) |
| `write_off` | − (commission share) | − (GST share) | maker-checker write-off | write-off record against the line |
| **[v3]** `write_off_reversal` | + | + | maker-checker reversal of a write-off (for example a late recovery) | the reversing write-off record |
| `invoice_gst` | 0 | + | invoice line issued | the line itself |
| **[v3]** `invoice_gst_reversal` | 0 | − (exact negation of the line's `invoice_gst`) | invoice cancelled | the cancellation |
| `credit_note_gst` | 0 | − | credit note issued | the credit note itself |
| `payment` | − (commission share) | − (GST share) | allocation of kind `apply` | the allocation |
| `payment_reversal` | + | + | allocation of kind `reverse` | the allocation |
| `credit_refund` | + | 0 | **[v3]** a credit refund is recorded as **paid** by Finance | the credit refund record |
| **[v3]** `credit_refund_reversal` | − | 0 | a paid credit refund failed or bounced | the same credit refund record |

**GST split rule for payments.** An allocation to a line is split between commission and GST in proportion to the line's *outstanding* commission and GST. Any rounding remainder goes to commission.

**(b) Ledger balance** (the source of truth for what is owed)
> **LB(o) = Σ over all entries e of obligation o of (e.amount_paise + e.gst_paise)**
>
> **LB_net(o) = Σ e.amount_paise** (commission excluding GST, for revenue reporting)

**(c) Invoice-side balance** (computed **only** from invoice tables, never from the ledger)
> **IB(line) = line.amount_paise + line.gst_paise**
> **− Σ active allocations to the line** (kind `apply` minus kind `reverse`)
> **− Σ credit notes against the line** (amount + GST)
> **− Σ write-off records against the line** (kind `apply` minus kind `reverse`, amount + GST)
> **+ Σ credit refunds against the line with status `paid`**

**Active lines [v3].** A line counts in R1 and R4 only if `line.status = 'active'` **and** its invoice is `issued`, `partially_paid` or `paid`. Lines on a `draft` invoice and `released` lines (removed from a draft, or on a cancelled invoice) are excluded. Coverage is written when an invoice is **issued**, not when a line is drafted.

**Coverage and the uninvoiced delta.** `commission_entry_coverage` 🔒 links an entry to exactly one covering document (a line, supplementary line, credit note, write-off record, credit refund or cancellation). **[v3]** Because the table is append-only, coverage is released by a row in `commission_coverage_releases` 🔒, never by deleting. *Active coverage* = coverage rows without a release.
> **Δ(o) = Σ e.amount_paise for entries of types {accrual, adjustment, reversal, waiver} with no active coverage**

**(d) Reconciliation invariants** (nightly; any non-zero difference raises an alert)

| ID | Invariant | Meaning |
|---|---|---|
| R1 | **LB(o) = Σ IB(active lines of o) + Δ(o)** | The ledger agrees with the invoices, plus whatever isn't invoiced |
| R2 | For each verified payment p: **p.amount = Σ active allocations(p) + p.unallocated_paise** | Every rupee received is allocated or visibly unallocated |
| R3 | For each allocation a: **exactly one ledger entry** (`payment` for `apply`, `payment_reversal` for `reverse`), with **amount + GST = −a.amount** for apply and **+a.amount** for reverse | Allocations and payment entries correspond one to one |
| R4 | **Σ_o LB(o) = Σ IB(all active lines) + Σ_o Δ(o)** | Month-end control total |
| R5 | **LB_net(o) = target accrual(current determination) − Σ waivers − Σ write-offs + Σ write-off reversals + Σ non-determination adjustments − Σ payments + Σ payment reversals + Σ credit refunds − Σ credit refund reversals** (commission shares only) | Recomputes the ledger from first principles, to catch posting-function bugs |

**Worked example (GST shown at an *illustrative* 10%; the real rate awaits the CA)**

| Step | Ledger entries for obligation o | LB(o) | Line gross | IB(line) | Δ(o) | R1 |
|---|---|---|---|---|---|---|
| 1. Accrual ₹1,000 | accrual +100000 | 100000 | — | — | 100000 | ✓ 0+100000 |
| 2. Invoice issued | invoice_gst +10000. Coverage(accrual → line) | 110000 | 110000 | 110000 | 0 | ✓ |
| 3. Payment ₹500 allocated | payment −45455 / −4545 | 60000 | | 60000 | 0 | ✓ |
| 4. Cheque bounces (allocation reversed) | payment_reversal +45455 / +4545 | 110000 | | 110000 | 0 | ✓ |
| 5. Re-determination lowers commission to ₹900 | reversal −100000, accrual +90000, credit_note_gst −1000. **One credit note (₹100 + ₹10 GST) covers both commission entries** (net −10000) | 99000 | | 110000 − 11000 = 99000 | 0 | ✓ |
| 6. Full payment ₹990 | payment −90000 / −9000 | 0 | | 0 | 0 | ✓ |

Step 5 assumes both commission entries share one tax treatment. If they don't, see the coverage rule below.

**Coverage rule.** A covering document can cover several entries. The sum of the covered entries must equal the document: −(credit note amount) for a credit note, +(line amount) for a primary or supplementary line. **[v3]** A covering document has exactly **one tax treatment** (GST rate, SAC, and intra-state or inter-state supply). Every entry it covers must carry the same treatment snapshot, or the posting function rejects it (`422 MIXED_TAX_TREATMENT`). Finance then issues one document per treatment.

**Where an entry's tax treatment comes from [v3].** Each commission entry stores `tax_treatment` (rate, SAC, supply type) from the obligation's rule snapshot and the obligor's place of supply at posting time.
- A **reversal** or **credit note** uses the treatment of the entry or line it reverses.
- A **new accrual** uses the treatment in force when it's posted.

If the GST rate or place of supply changed between the original accrual and a re-determination, step 5 of the worked example splits into two documents: a credit note for the full reversal at the old treatment, and a supplementary line for the new accrual at the new treatment. **🔴 The CA must confirm which rate applies to credit notes and supplementary invoices.**

**Posting rule that keeps R1 true.** An entry that changes the commission of an obligation **with an active issued line** commits **in the same transaction** as its covering document: a credit note for decreases, a supplementary line for increases. If the document can't be created yet (for example it needs the external accounting reference), the entry stays **uncovered** in Δ(o), and the obligation gets the `invoice_correction_required` flag. R1 still holds. Finance's "Invoice corrections pending" queue lists those obligations. **[v3]** The uncovered path is only for entries the system posts on its own (a re-determination or a voided deal). A waiver or a correction is a Finance action, so its approval executes only together with its credit note or supplementary line; if the document can't be created, the approval fails and the action stays pending (§22.4, item K6). A write-off always carries its own write-off record.

### 9.9 Allocations and payment reversals (from v2.1 C2)

**A reversal is its own allocation row.**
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

**Applying a credit balance to another invoice [v3].** A credit balance is a negative IB on a line, after a downward correction on a paid line. It's cleared in one of two ways, both maker-checker:
1. **Reallocation**, when the payer has another open line: reverse the original allocation in full, re-apply the smaller correct amount to the same line, and apply the freed amount to the other line. These are three allocation rows, each with its own ledger entry, so R2 and R3 hold. Partial reversal still isn't allowed.
2. **Credit refund** (§9.10), when nothing is open or the payer asks for the money back.

### 9.10 Invoicing, credit notes, cancellation, write-offs and credit refunds

**[v3.2] Internal obligations (B1, audit AUD-09).** An obligation whose obligor is an org with `is_cosmy_internal_unit = true` (COSMY Aggregation, unless CORP-01 shows it's a separate legal entity) is created with `treatment = internal`. Its accrual, adjustment and reversal entries are posted as usual, so the deal's economics stay visible, but:
- it can't be added to an invoice line, credit note, payment allocation, write-off or credit refund (the services reject it, and a CHECK on `commission_invoice_lines` refers to external obligations only);
- it isn't a commission receivable, isn't in revenue totals, and is excluded from overdue status and org restrictions;
- it's shown in a separate management report, "Internal commission (COSMY Aggregation)".
The counterparty's obligation on the same deal is a normal external obligation. Changing an org's internal flag is a maker-checker action backed by CORP-01 evidence and the CA's confirmation (G2-L2), and it applies only to obligations created afterwards.


1. **Invoice drafting:** Finance selects `accrued` obligations for one org. Lines are per obligation. A unique index means an obligation can be on only **one active primary line** (`UNIQUE(obligation_id) WHERE status = 'active' AND kind = 'primary'`), which prevents duplicate invoices. Increases after issue use supplementary lines (§9.8).
2. **Issue:** invoice numbers are a gapless sequence per financial year (`fy` + `invoice_no`), created inside the transaction. In the pilot, COSMY's accounting system issues the tax invoice (entity per B26), and its reference and PDF are recorded (`external_ref`). P1 is generating it on the platform. GST lines use the CA-confirmed rate, SAC and place of supply (CGST and SGST for Maharashtra participants, IGST for out-of-state participants, **subject to the CA's confirmation**).
3. **Receipts:** Finance records a `commission_payment` (bank reference, date, amount, method). A **different user verifies it against the bank statement**. Allocations to invoices create the ledger `payment` entries (1:1). A receipt acknowledgement PDF is available to the payer.
4. **Corrections after issue:** a credit note or a supplementary line (§9.8), or cancel and reissue under the conditions below, per the CA. The platform never edits an issued invoice.
5. **Tax mistakes:** the CA signs off sample invoices before launch (launch gate). Rates live in settings with effective dates, and a rate change never touches issued invoices.
6. **Month-end:** the reconciliation report shows R1–R5 per obligation, the R4 control total, unallocated receipts and pending invoice corrections. Differences must be zero.

**Invoice cancellation [v3, clarification 3]**
- **Only `issued` invoices can be cancelled.** There's no separate "void" state; "voiding" an invoice means cancelling it. A `draft` invoice is simply discarded (its lines are released, and nothing was ever covered).
- **Conditions:** the invoice has no active allocations (net of reversals), no credit notes, no write-off records and no credit refunds. Otherwise, Finance must first reverse or reallocate the allocations (§9.9), or use a credit note for the remaining value instead of cancelling (`409 INVOICE_HAS_ACTIVITY`).
- **Effect, in one transaction after maker-checker approval:** every line becomes `released`; every coverage row pointing at those lines gets a release row; an `invoice_gst_reversal` entry (−line GST) is posted per line; the obligations return to `accrued` with their entries uncovered again in Δ; the invoice becomes `cancelled`, recording the accounting system's cancellation or credit-note reference.
- **R1 after cancellation:** the line leaves Σ IB, its GST leaves LB through the reversal entry, and the commission entries reappear in Δ. Both sides fall by the same amount (proof in test FIN-13).
- **Reissue:** a new invoice with `replaces_invoice_id` covers the entries again, with a new `invoice_gst` entry.
- **🔴 The CA must confirm** when a GST invoice may be cancelled rather than credited (for example, after it's been reported in a return), and which reference to record.

**Credit notes [v3 detail]**
- A credit note is issued against one line, with one tax treatment, and it can cover several entries.
- It reduces IB by its amount plus GST and posts one `credit_note_gst` entry.
- A credit note can take a line's IB below zero, if the line was already paid. That's a credit balance (§9.9).

**Write-offs [v3, clarification 3]**
- **On the platform, a write-off is a reduction of the receivable only.** The `write_off` entry clears the commission share and the GST share still outstanding on the line, and a `commission_line_writeoffs` record (kind `apply`) reduces IB by the same amount. After it, LB and IB for that line are both 0, and the obligation is `written_off`.
- **The accounting expense isn't recorded on the platform.** Each write-off stores `accounting_treatment` (values `bad_debt_expense`, `provision_utilised`, `other`, pending the CA under G2-L2) and `gst_treatment` (values `output_gst_retained`, `credit_note_issued`, `per_ca_note`), chosen from the CA-approved policy. The month-end export gives COSMY's books what they need to post the expense and any GST adjustment. **Whether output GST already paid can be recovered on a bad debt is a CA question 🔴.** The platform doesn't assume it can.
- **Write-off vs waiver.** A waiver is a revenue concession on a valid obligation, and a credit note is required if it's invoiced. A write-off is an uncollectable receivable, with no credit note to the customer unless the CA requires one.
- **Late recovery.** If the obligor pays after a write-off, Finance first reverses the write-off (maker-checker): a `write_off_reversal` entry, and a writeoff record of kind `reverse`. The obligation goes back to `due`, and the payment is then allocated normally. An allocation can never exceed a line's IB, so there's no route around this.

**Credit refunds [v3, clarification 3]**
- **Record:** `commission_credit_refunds` (obligation_id, line_id, amount_paise, payee bank details reference, status, admin_action_id, bank_reference, paid_at, failed_at, failure_reason). Statuses: `requested`, `approved`, `rejected`, `paid`, `failed`, `cancelled` (§11.20).
- **Requested** by Finance for at most the credit balance, and **approved** by a checker (§5.4). The payee's bank details must be verified offline first, and the verification evidence recorded.
- COSMY's bank makes the transfer offline. **Only when Finance records it as `paid`** (with the bank reference) is the `credit_refund` (+) entry posted and IB increased. So an approved but unpaid refund never moves either balance. After P-17 days unpaid, Finance is alerted.
- **If the refund fails** (rejected by the bank, or returned later): the record becomes `failed`, a `credit_refund_reversal` (−) entry restores the credit balance in LB, and IB drops back. Both happen in one transaction, so R1 holds. A retry is a **new** refund record, which needs a new approval.
- A refund that's `approved` but not yet `paid` can be `cancelled` (maker-checker). A `paid` refund can only become `failed`, never `cancelled`.
- **🔴 The CA must confirm** how a refunded credit balance is documented (for example, whether a refund voucher is needed).

### 9.11 Payment and status discrepancies

| Case | Handling |
|---|---|
| Duplicate course payment | Flagged `is_duplicate`, with an automatic refund request (maker-checker). The enrollment isn't affected |
| Partial refunds | Cumulative refunds can't exceed the captured amount (locked check plus CHECK). Each refund has its own lifecycle. Access follows `partial_refund_access` (B12, §8.5) |
| Gateway status vs our status disagree | The reconciliation job treats the gateway API as the source of truth for Category A. It applies the transition through the lifecycle, or flags `mismatch_review` when it can't (for example, captured with the wrong amount) |
| Commission payment received without an invoice reference | Recorded as an *unallocated* payment (`commission_payments.status = verified`, allocation pending). Finance allocates it manually. Unallocated payments are shown in an "Unapplied receipts" report |
| Commission payment that doesn't match the invoice amount | Allocated partially, so the invoice becomes `partially_paid`. Any excess stays unallocated, shown as a credit for that org |
| Commission payment later bounces or is reversed (for example a cheque) | A `reverse` allocation and a `payment_reversal` (+) entry per active allocation, in one transaction (§9.9). The invoice goes back to `issued` or `partially_paid` |
| Settlement reported amounts differ (buyer vs seller) | The record becomes `contested` and a settlement dispute opens. **This has no effect on commission**, which is based on quantity and price, not on the reported settlement |

### 9.12 Ledger integrity controls (all P0)

- `commission_ledger`, `deal_quantity_determinations`, `commission_payment_allocations`, `commission_entry_coverage`, `commission_coverage_releases`, `commission_credit_notes`, `commission_line_writeoffs`, `collection_losses`, `deal_versions`, `deal_confirmations`, `inventory_movements`, `collection_records`, `audit_logs` and the status-event tables are INSERT-only. The app DB role has no UPDATE or DELETE grant, and a trigger raises an exception if one is attempted.
- **Cached balances** (`commission_obligations.balance_paise`, lot quantities) are updated only inside the same transaction as the ledger or movement insert, by a stored function.
- A nightly integrity job recalculates every cache from the ledger and movements, checks R1–R5 (§9.8), D1–D3 (§9.4) and lot mass balance, and alerts on any difference.
- Every manual financial change goes through `admin_actions` (maker-checker, reason, 2FA re-authentication). **There's no endpoint that edits an amount directly.**

### 9.13 Circumvention controls
These are realistic. They **reduce and evidence** bypass, but they can't prevent it.

| Control | Purpose | Pilot |
|---|---|---|
| Participant agreements with commission obligation and a non-circumvention clause (for example a 12–24 month tail on introduced counterparties) | Legal basis for recovery. **Counsel must draft; enforceability in India needs review** (restraint-of-trade concerns). | P0 (signed or click-accepted, with the version stored) |
| Contact details hidden until DealPass acceptance; reveals logged | Evidence of introduction | P0 |
| Repeat-pair tracking: buyer and seller with a first deal and then no further deals, while both remain active | Detects likely off-platform continuation | P1 report |
| Volume anomaly: an aggregator's collections in kg far exceed the kg sold on the platform over 60 days | Detects selling outside the platform | P1 |
| Overdue commission ladder: reminder at D+0, D+7, D+15, then **restrict new offers and deals** at the B8 day, then suspend after review | Risk-based restriction | P0 (manual restriction by admin), P1 (automatic) |
| Commission statements per org, monthly | Clear obligations | P0 (on demand), P1 (scheduled) |
| Pricing incentive: published platform benefits (verification badge, Academy access, traceability documents buyers need) | Makes staying on the platform worth it | Business decision |


---

## 10. Collections and inventory

### 10.1 Collection records and evidence
- Request states are in §11.10. The states `assigned` and `discrepancy` from v1 are gone (merged into `scheduled` and `disputed`).
- `collection_assignments` holds the agent, vehicle, time window and reassignments. Each reassignment is a new row.
- `collection_records` 🔒 is immutable once submitted. Its status is **derived** from confirmations, superseding records and voids (§11.10).
  - Columns: `qty_kg` (and `qty_l` with the density, P-12), `measurement_method` (platform scale, hanging scale, weighbridge), scale and stamping references, quality observations (colour, water, debris, smell, TPC if tested), contamination flag, agent GPS (lat, lng, accuracy) and server time.
- `collection_evidence`: a scale-display photo (required), a container photo (optional), a weighbridge slip. Each file stores its SHA-256, server receipt time and EXIF capture time if present. **A duplicate hash anywhere on the platform raises a fraud flag.**

### 10.2 Anomaly flags (information for reviewers, never automatic decisions)
- Actual kg more than 30% from the estimate (P-11): flagged to the aggregator.
- GPS more than 300 m from the site pin, or accuracy worse than 200 m: flagged, not blocked (indoor GPS is unreliable).
- An agent completing collections in an impossible time or distance: agent flagged.
- A generator silent after P-02: the `confirmation_overdue_at` flag and reminders. Nothing is auto-confirmed.

### 10.3 Inventory model and concurrency
- `storage_locations` belong to the aggregator org (address, capacity in kg, own or third-party).
- `inventory_lots`: `lot_code`, org, storage location, grade, quality, `status`, `source` (`collection`, `return`, `split`, `merge`, `transfer`), and the quantities `qty_received`, `qty_returned_in`, `qty_reserved`, `qty_sold`, `qty_adjusted` (net losses minus gains) and `qty_available`. All are NUMERIC(14,3) kg, with `CHECK(qty_available >= 0 AND qty_reserved >= 0)` and `CHECK(qty_available = qty_received + qty_returned_in − qty_reserved − qty_sold − qty_adjusted)`. Only the stored function `inv_apply_movement()` changes them.
- `inventory_movements` 🔒 is the inventory ledger. Types: `receipt`, `reserve`, `release`, `dispatch`, `return_in`, `adjust_loss`, `adjust_gain`, `transfer_out`, `transfer_in`, `split`, `merge`.

**No double-selling.** A reservation runs inside one transaction:
1. `SELECT … FROM inventory_lots WHERE id = ANY($lots) FOR UPDATE`, locking the lots in a consistent ID order to avoid deadlocks.
2. Check `qty_available >= requested` for each lot, and `status = active`.
3. Insert the `reserve` movements and update the quantities. The CHECK constraint is the last line of defence.
4. Set the DealPass to `accepted`, and commit.

If two buyers accept at the same moment, one transaction waits and then fails the availability check with `409 INSUFFICIENT_QUANTITY`.

**Other rules**
- **Reservation not dispatched** within P-09 raises an alert. It's never auto-released, because the deal is legally accepted.
- **Adjustments** (losses, leakage, stock-count corrections) are *requested* by the aggregator with a reason and evidence. Up to P-08 they apply and are flagged. Above it, a checker must approve (§5.4). Every adjustment is a movement.
- **Returns** of rejected goods (§9.6) go into a lot of the seller with `status = quarantined` (a new lot with `source = return`, or an existing quarantined lot).
- **Traceability.** Each deal item links to a lot. A lot's `receipt` movements link to collection records, and each record links to a generator site. **Mass balance per lot:** received + returned in = sold + reserved + adjusted + available, enforced by the database. Merged lots keep parent links (proportional traceability, P1).

### 10.4 Collection record corrections (from v2.1 C7)

| | Ordinary correction | Dispute-resolution correction |
|---|---|---|
| When | Derived record status is `pending_confirmation` (not yet confirmed or disputed) | Request status is `disputed` (raised before confirmation, or after confirmation within the claim window, see below) |
| Who | Aggregator owner | The system, as part of an **approved** dispute resolution (maker-checker per §5.4) |
| Endpoint | `POST /collections/{id}/records/{rid}/supersede` | Executed by `POST /admin/actions/{id}/approve` for a dispute proposal containing `corrected_record` |
| Record fields | `supersedes_id`, `supersede_reason`, `correction_kind = 'ordinary'` | `supersedes_id`, `correction_kind = 'dispute_resolution'`, `created_by_dispute_id`, `admin_action_id`, `evidence_refs` |
| Constraints | `CHECK(correction_kind <> 'ordinary' OR (created_by_dispute_id IS NULL AND admin_action_id IS NULL))` | `CHECK(correction_kind <> 'dispute_resolution' OR (created_by_dispute_id IS NOT NULL AND admin_action_id IS NOT NULL))`. `UNIQUE(supersedes_id)` applies to both |
| Generator confirmation | Needed again for the new record | Not needed. The approved resolution is the decision, and it can be appealed (§11.18) |

**Disputes after confirmation.** A generator or aggregator can dispute a **confirmed** record within the B25 window (7 calendar days from the generator's confirmation; `422 CLAIM_WINDOW_CLOSED` afterwards). If the record was already received into a lot, the resolution must include the inventory correction in §10.5. Any change to a generator payout is recorded as a new settlement report between the parties, because Category B stays offline.

### 10.5 Inventory corrections from a collection dispute [v3, clarification 2]

**The problem.** A confirmed record R was received into lot L1. A dispute later shows the real quantity was different by Δ kg. L1 may already have sold or reserved the oil.

**Every correction is executed only by an approved dispute resolution** (maker Compliance, checker per §5.4). The resolution creates the superseding record R′ (`correction_kind = dispute_resolution`) and the inventory action in **one transaction**. Each movement it writes carries:

| Field | Value | Why |
|---|---|---|
| `collection_record_id` | **R**, the original record that was received | Keeps the original provenance. Receipt uniqueness stays on R |
| `correction_record_id` | **R′**, the superseding record | Links the correction to the corrected figure |
| `correction_origin_lot_id` | **L1**, the lot that received R | Shows where the original oil went |
| `lot_id` | The lot actually adjusted (L1, or the selected lot L2) | The selected lot |
| `correction_kind` | `same_lot` or `cross_lot` | Separates the two cases in reports |
| `reason_code`, `reason` | For example `collection_overstated`, `collection_understated`, with free text | Required |
| `dispute_id`, `admin_action_id`, `evidence_refs` | Required on every correction movement | Ties it to the approved decision |

R′ is never received into a lot. Receipt uniqueness is checked across the supersede chain, so the corrected record can't add stock twice.

**Which path applies**

| Case | Action | Constraint |
|---|---|---|
| **Upward correction** (more oil than recorded) | `adjust_gain` of Δ on **L1** only | Cross-lot gains aren't allowed: the extra oil went into L1 |
| **Downward correction, L1 has enough available** | `adjust_loss` of Δ on L1 (`same_lot`) | — |
| **Downward correction, L1 short** | `adjust_loss` of L1's available quantity, plus the remainder by one of the next two rows | The proposal states the split |
| **Cross-lot adjustment** | `adjust_loss` on a lot L2 chosen by Compliance (`cross_lot`) | L2 belongs to the **same aggregator org**, is `active` or `quarantined`, and has enough available. If L2 is at a **different storage location** from L1, a stock-count or inspection evidence reference is required. The proposal records why L2 was chosen |
| **Collection loss** | No stock movement. A `collection_losses` 🔒 row against the aggregator (R, R′, L1, Δ, dispute, admin action, reason) and an integrity fraud flag `collection_overstatement` | Used when no lot has enough available. **Inventory never goes negative** |

**What the correction never does**
- It never changes an existing deal's determination or commission. If a buyer's delivery was affected, that's a separate deal dispute.
- It never moves stock between orgs.
- It never reduces another generator's provenance. A cross-lot loss on L2 is reported as "correction for record R (received in L1)", and the receipt-based attribution of L2's own source records is unchanged. The traceability export shows the correction next to both lots.

**How the aggregator is notified and can contest**
1. **Before any proposal** that includes a `cross_lot` adjustment or a collection loss, Compliance must issue an **aggregator treatment notice** (`POST /admin/disputes/{id}/aggregator-notice`). It names Δ, the lot or lots proposed, the reason and the evidence. The dispute moves to `awaiting_party` for the aggregator.
2. The aggregator owner has **5 days (P-06)** to respond through `POST /disputes/{id}/evidence`: accept, propose a different lot (with its own evidence, for example a stock count), or contest the quantity.
3. A proposal with a cross-lot or loss action is rejected with `422 AGGREGATOR_NOTICE_REQUIRED` unless a notice was issued and either the aggregator responded or the window passed.
4. After the checker approves, both parties get the resolution letter. The aggregator (and the generator) can **appeal under B10**, within 10 days.
5. Same-lot corrections don't need the notice, because they only touch the lot that received the record. The aggregator is still a party to the dispute and can appeal.

**Reports.** Collection losses and cross-lot corrections each appear in the "Collection corrections" report (by aggregator, record, lot and reason), and in the mass-balance report as a separate line, never netted silently.


---

## 11. Canonical lifecycles (single source of truth)

**Implementation rule:** each lifecycle below is defined once in `packages/shared/lifecycles/*.ts` as data: states, transitions, required permission, guard and audit event.
- The API applies transitions only through `lifecycle.transition(entity, event, actor, payload)`.
- Every status column has a DB `CHECK (status IN (...))` with exactly these names.
- P1 adds a DB trigger that rejects any transition not in a `allowed_transitions` table, as defence in depth.
- The UI labels and test IDs use the same codes.
- An invalid transition returns `409 INVALID_STATE_TRANSITION` and writes an audit event `*.transition_rejected`.

**How to read the tables:** "Rev." means reversible (Y/N). "Sys" is the system (a job or event handler). The audit event name is `<entity>.<event>`.

### 11.1 User (`users.status`)
States: `pending_verification`, `active`, `locked`, `suspended`, `closed`

| From → To | Actor | Endpoint | Guard / evidence | Rev. | Audit |
|---|---|---|---|---|---|
| pending_verification → active | User | POST /auth/verify-email | Valid single-use token | N | user.email_verified |
| active → locked | Sys | (login) | 5 failed attempts | Y | user.locked |
| locked → active | Sys / user | timer / POST /auth/password/reset | Backoff expired, or reset completed | — | user.unlocked |
| active, locked → suspended | Compliance | POST /admin/users/{id}/suspend | Reason required | Y | user.suspended |
| suspended → active | Compliance | POST /admin/users/{id}/reinstate | Reason required | — | user.reinstated |
| any → closed | User or Super Admin | POST /me/close, POST /admin/users/{id}/close | No open obligations as owner. PII is anonymised where the law allows | N | user.closed |

### 11.2 Organization verification (`organizations.verification_status`)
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
| verified → revoked | Compliance maker + checker (§5.4) | POST /admin/orgs/{id}/revoke-verification (→ admin_action) | Reason, evidence | N | org.verification_revoked |

DB: `CHECK(verification_status IN (...))`. A new `organization_verifications` row is written for each decision.

### 11.3 Aggregator application (`aggregator_applications.status`)
States: `draft`, `submitted`, `under_review`, `info_requested`, `approval_pending`, `approved`, `rejected`, `withdrawn`

| From → To | Actor | Endpoint | Guard / evidence | Rev. | Audit |
|---|---|---|---|---|---|
| draft → submitted | Org owner | POST /aggregator-applications/{id}/submit | Org verified. A `valid` certificate **or** an approved B13 exception. Required docs. Cooldown passed | — | aggapp.submitted |
| submitted → under_review | Compliance | POST /admin/aggregator-applications/{id}/claim | — | — | aggapp.claimed |
| under_review → info_requested | Compliance | …/request-info | Note | Y | aggapp.info_requested |
| info_requested → under_review | Owner | POST /aggregator-applications/{id}/respond | — | — | aggapp.responded |
| under_review → approval_pending | Compliance (maker) | …/recommend-approve | Checklist complete. Creates an `admin_actions` row | Y (checker returns it) | aggapp.approval_recommended |
| approval_pending → approved | Checker per §5.4 | POST /admin/actions/{id}/approve | Re-authentication with 2FA. **Writes `org_capability_grants(action=approve)`** | via capability revoke | aggapp.approved, capability.granted |
| approval_pending → under_review | Checker | POST /admin/actions/{id}/reject | Reason | — | aggapp.returned |
| under_review → rejected | Compliance | …/reject | Reason code. Sets `reapply_after` (P-16, 30 days). **[v3.2]** A fraud reason sets `reapply_blocked = true`; only an approved `aggapp.clear_reapply_block` action clears it | N | aggapp.rejected |
| draft, submitted, info_requested → withdrawn | Owner | POST /aggregator-applications/{id}/withdraw | — | N | aggapp.withdrawn |

**Aggregator capability** (`aggregators.capability_status`) is derived from the latest grant. Its states are `none`, `applicant`, `approved`, `restricted`, `suspended`, `revoked`.
- `none → applicant` happens on application submit.
- `applicant → approved` needs a grant.
- `approved ↔ restricted` and `approved ↔ suspended` are admin actions with a reason (suspend uses maker-checker).
- **[v3.2] `approved → restricted` by the system (B13).** When G3 is signed, every founding exception gets `certificate_due_by = G3 signed_at + 60 days`. The daily job `founding-certificate-due` restricts any founding partner without a `valid` certificate by that date, writing an `org_capability_grants` row (actor `system`, reason `founding_certificate_missing`). Accepted deals continue. `restricted → approved` needs Compliance and a valid certificate.
- `* → revoked` uses maker-checker and is terminal.
- `restricted` blocks new offers and deals. `suspended` blocks everything except viewing and fulfilling deals that are already accepted.

### 11.4 Academy payment order (`course_payment_orders.status`)
States: `created`, `attempted`, `paid`, `failed`, `expired`, `mismatch_review`

| From → To | Actor | Trigger | Guard | Rev. | Audit |
|---|---|---|---|---|---|
| created → attempted | Sys | checkout opened (client ping) or the first gateway event | — | — | payorder.attempted |
| created, attempted → paid | Sys | verified capture, through POST /academy/payments/verify (signature check plus API fetch) or the webhook job (signature check plus API fetch) | `amount_paise`, currency and `gateway_order_id` all match, and `notes.purpose = 'academy'` | N | payorder.paid |
| attempted → failed | Sys | payment.failed event, confirmed by fetch | — | Y (a retry creates a new attempt, which can go back to attempted) | payorder.failed |
| created, attempted, failed → expired | Sys | job after 24h | No captured payment | N | payorder.expired |
| any → mismatch_review | Sys | captured, but the amount, currency, order or purpose doesn't match | — | Y | payorder.mismatch |
| mismatch_review → paid | Finance maker + checker | POST /admin/academy/payments/{id}/resolve-mismatch (→ admin_action) | Evidence that the amount was correct (for example a rounding issue at the gateway) | N | payorder.mismatch_resolved |
| mismatch_review → (refund flow) | Finance | refund request | — | — | refund.requested |

### 11.5 Academy payment transaction (`course_payment_transactions.status`)
States: `authorized`, `captured`, `failed`, `partially_refunded`, `refunded`, `disputed`

Every change is written to `course_payment_status_events` 🔒.

| From → To | Trigger | Guard | Audit |
|---|---|---|---|
| authorized → captured | webhook or fetch | — | paytxn.captured |
| authorized → failed | webhook or fetch | — | paytxn.failed |
| captured → partially_refunded | refund.processed event | `refunded_amount_paise < amount_paise` | paytxn.partially_refunded |
| captured, partially_refunded → refunded | refund.processed | `refunded_amount_paise = amount_paise` | paytxn.refunded |
| captured, partially_refunded → disputed | gateway dispute event (verify current event names during build) | Stores `status_before_dispute`. Enrollment and certificate suspended. New refund requests rejected (`422 PAYMENT_DISPUTED`) | paytxn.disputed |
| disputed → captured or partially_refunded (`status_before_dispute`) | dispute won | Enrollment and certificate restored to their prior states | paytxn.dispute_won |
| disputed → refunded | dispute lost | Treated as a full refund: enrollment `refunded`, certificate `revoked` with `payment_dispute_ref` | paytxn.dispute_lost |
| refunded → refunded (flag `dispute_after_refund`) | dispute opened after a processed refund | No access change. Finance contests it with the refund evidence | paytxn.dispute_after_refund |

**Duplicate capture:** a second captured payment for the same enrollment is stored with `is_duplicate = true`. It doesn't activate anything, and a refund request is created automatically for Finance approval.

### 11.6 Academy enrollment (`academy_enrollments.status`)
States: `pending_payment`, `active`, `completed`, `suspended`, `revoked`, `refunded`, `cancelled`

| From → To | Actor | Trigger / endpoint | Guard | Rev. | Audit |
|---|---|---|---|---|---|
| pending_payment → active | Sys | order → paid (or price = 0) | — | — | enrollment.activated |
| active → completed | Sys | completion rule met | All required lessons completed, final assessment passed | N | enrollment.completed |
| active, completed → suspended | Sys (payment dispute; full-refund approval; partial-refund approval only if `partial_refund_access = suspend`) / Academy Admin (reason) | POST /admin/academy/enrollments/{id}/suspend | Reason. Stores `status_before_suspension` | Y | enrollment.suspended |
| suspended → `status_before_suspension` | Academy Admin (reason) / Sys (dispute won, refund rejected or cancelled) | …/reinstate | Not refunded | — | enrollment.reinstated |
| active, completed, suspended → refunded | Sys | full refund processed | — | N | enrollment.refunded |
| active, completed, suspended → revoked | Maker + checker (§5.4) | admin action | Fraud or policy breach. Reason | N | enrollment.revoked |
| pending_payment → cancelled | User / Sys | user cancels, or order expired | — | N | enrollment.cancelled |

Access rule: lessons and quizzes are served only when the status is `active` or `completed`. A suspended enrollment shows the reason, but no content.

### 11.7 Lesson progress
States: `not_started`, `in_progress`, `completed`

- Completion is set **only by the server** when the rule passes (minimum time, or video coverage).
- An admin reset requires a reason and is audited (`progress.reset`).

### 11.8 Quiz attempt
States: `in_progress`, `submitted`, `expired`, plus a score result of `passed` or `failed`.

- `in_progress → submitted` happens when the user submits before `deadline_at`.
- `in_progress → expired` happens by job at the deadline; the answers given so far are scored.
- An attempt is immutable once it's scored.
- An admin can grant an extra attempt (reason, audited `attempt.extra_granted`).

### 11.9 Certificate (`academy_certificates.status`)
States: `valid`, `suspended`, `revoked`

| From → To | Actor | Trigger | Rev. | Audit |
|---|---|---|---|---|
| (issue) → valid | Sys only | enrollment → completed | — | certificate.issued |
| valid → suspended | Sys (with the enrollment: payment dispute, refund approval per §8.5) / Academy Admin (reason). Stores `status_before_suspension` | | Y | certificate.suspended |
| suspended → valid | Sys / Academy Admin (reason) | dispute won, refund rejected or cancelled, or review cleared | — | certificate.reinstated |
| valid, suspended → revoked | Sys (a **processed** full refund, with `refund_id`; or a lost chargeback, with `payment_dispute_ref`) / maker-checker (any other reason) | | N | certificate.revoked |

What the public page shows for each status:
- **Valid:** "Valid".
- **Suspended:** "Suspended – under review".
- **Revoked:** "Revoked" plus the date.

### 11.10 Collection request (`collection_requests.status`)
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
| confirmed → disputed | Generator or aggregator | …/dispute | Within B25 (`422 CLAIM_WINDOW_CLOSED` after). Opens a dispute. If the record was received into a lot, the resolution must include the §10.5 inventory correction | — | collection.disputed_after_confirmation |
| disputed → confirmed | Dispute resolution (maker-checker, §5.4) | via the dispute | Any superseding record (`dispute_resolution` correction) and any §10.5 inventory action are written in the same transaction | N | collection.dispute_resolved |
| disputed → voided | Dispute resolution (maker-checker) | via the dispute | `collection_record_voids` row. If the record was received, the full quantity is corrected per §10.5 | N | collection.voided |
| requested, accepted, scheduled → cancelled | Generator or aggregator | POST /collections/{id}/cancel | Reason | N | collection.cancelled |
| scheduled, in_progress → no_show | Agent | POST /collections/{id}/no-show | Note or photo | Y (→ scheduled via /schedule) | collection.no_show |

**Record status** (derived, not stored) is one of `pending_confirmation`, `confirmed`, `disputed`, `superseded` or `voided`. Corrections follow §10.4: an *ordinary* correction (aggregator owner, only while `pending_confirmation`, audit `collection.record_superseded`), or a *dispute-resolution* correction (only through an approved resolution, audit `collection.record_corrected`).

### 11.11 Inventory lot (`inventory_lots.status`)
States: `active`, `quarantined`, `depleted`, `closed`

| From → To | Actor | Trigger | Rev. | Audit |
|---|---|---|---|---|
| (create) → active | Aggregator | POST /lots | — | lot.created |
| (create from a return) → quarantined | Sys | a `return` determination (§9.6) creates a seller lot with `source = return` | Y | lot.created_quarantined |
| active → quarantined | Aggregator / Compliance | POST /lots/{id}/quarantine (reason) | Y | lot.quarantined |
| quarantined → active | Compliance (or the aggregator, if they quarantined it) | …/release (reason) | — | lot.released |
| active → depleted | Sys | available = 0 and reserved = 0 | Y (a receipt brings it back to active) | lot.depleted |
| active, depleted, quarantined → closed | Aggregator (Compliance for a quarantined lot) | POST /lots/{id}/close (requires available = 0 and reserved = 0; **[v3]** `quarantined` added, so a written-off quarantined lot can be closed) | N | lot.closed |

Quantities change only through `inventory_movements` (§12). A new reservation needs `status = active` and enough available quantity.

### 11.12 Marketplace offer (`marketplace_offers.status`)
States: `draft`, `published`, `paused`, `expired`, `closed`

- `draft → published`: the aggregator publishes. Guard: capability approved and not restricted, lot `active`, `qty_offered ≤ qty_available`.
- `published ↔ paused`: the aggregator.
- `published → expired`: the system, at `valid_until`.
- `* → closed`: the aggregator, or the system when the lot becomes depleted.
- Audit events: `offer.*`.

### 11.13 DealPass (`deal_passes.status`)
States: `negotiating`, `accepted`, `dispatched`, `received`, `quantity_final`, `completed`. Terminal states: `rejected`, `expired`, `withdrawn`, `cancelled`, `voided`.

Separate fields:
- `quality_status`: `pending`, `accepted`, `disputed`, `adjusted`, `rejected`
- Flags: `dispute_hold`, `confirmation_overdue_at`
- Derived: `settlement_status` (`not_reported`, `reported`, `partially_confirmed`, `confirmed`, `contested`)
- Derived: `amendment_pending`
- Set once at `received`: `claim_window_ends_at` (B24, §9.7)

| From → To | Actor | Endpoint | Guard / evidence | Rev. | Audit |
|---|---|---|---|---|---|
| (create) → negotiating | Verified buyer / approved aggregator (`deal:propose`) | POST /deals | Related-party block. Neither org restricted. Offer published | — | deal.proposed |
| negotiating → negotiating | Counterparty | POST /deals/{id}/counter | Only on the latest pending version. A new version is created | — | deal.countered |
| negotiating → accepted | Both owners (`deal:accept`) | POST /deals/{id}/accept {version_id, content_hash} | Latest version, not expired, hash matches. **Atomic**: lot locks, availability check, reserve movements, obligations created as `pending`, contacts revealed | via cancel | deal.terms_accepted (×2), deal.accepted |
| negotiating → rejected | Counterparty | POST /deals/{id}/reject | — | N | deal.rejected |
| negotiating → expired | Sys | version `expires_at` passed | — | N | deal.expired |
| negotiating → withdrawn | Proposer | POST /deals/{id}/withdraw | Before the counterparty accepts | N | deal.withdrawn |
| accepted → cancelled | Both (request plus agree) | POST /deals/{id}/cancel-request, /cancel-agree | Before dispatch. Reservation released. Obligations `reversed` (they were never accrued) | N | deal.cancelled |
| accepted → dispatched | Seller | POST /deals/{id}/dispatch {qty_kg, evidence, eway_bill_no?} | Evidence required. **[v3.2]** E-way bill per P-10: in `alert` mode, a missing number above the threshold sets `eway_bill_missing_at` and queues it for Compliance; only `require` mode rejects. The mode in force is stamped on the dispatch | N | deal.dispatched |
| dispatched → received | Buyer | POST /deals/{id}/receive {qty_kg, evidence} | — | N | deal.received |
| received → quantity_final | Sys | a determination is posted (§9.4) | Through `post_determination` | Only by a superseding determination | deal.quantity_final |
| quantity_final → quantity_final | Sys | a superseding determination | Through `post_determination` | By a further determination | deal.determination_superseded |
| quantity_final → voided | Sys | an approved dispute resolution posts a `return` determination with qty 0 (§9.6) | — | N | deal.voided |
| quantity_final → completed | Sys | event-driven check, plus the hourly `claim-window-close` job | **All §9.7 conditions (a)–(f).** Condition (f), settlement confirmed, applies only if B27 = require | N | deal.completed |
| dispatched, received → voided | Dispute resolution (maker-checker) | via the dispute | Outcome "not delivered" or "rejected goods returned" (§9.6) | N | deal.voided |
| (flag) dispute_hold = true | Sys | a dispute is opened on the deal | Blocks all transitions except evidence and the resolution | — | deal.hold_set |
| (flag) confirmation_overdue_at set | Sys | P-03 days after one party's action with no counterpart action | **Opens a `non_response` dispute only. No status change, no accrual.** | — | deal.confirmation_overdue |
| (confirmation) claim_waiver | Each party's owner | POST /deals/{id}/claim-waiver | §9.7 waiver conditions | — | deal.claim_waived |
| (flag) claim window closed | Sys | `claim_window_ends_at` passed, or both waivers recorded on the current determination | Party disputes of categories `quantity`, `quality`, `non_delivery` rejected afterwards | — | deal.claim_window_closed |

**Amendments:**
- `POST /deals/{id}/amendments` creates a version of kind `amendment`, which makes `amendment_pending` true.
- Both parties then accept it (`/amendments/{vid}/accept`), or either declines it.
- **The previous accepted version stays in force until both have accepted the amendment.**
- Allowed in `accepted`, `dispatched`, `received` and **`quantity_final`**. In `quantity_final`, only price and quality terms can change, and acceptance posts a `price_adjustment` determination (§9.4). Not allowed after `completed`.
- Audit events: `deal.amendment_proposed`, `deal.amendment_accepted`, `deal.amendment_declined`.

### 11.14 Offline settlement record (`offline_settlement_records.status`)
States: `reported`, `confirmed`, `contested`, `voided`. Flag: `unconfirmed_overdue` (derived, 7 days).

| From → To | Actor | Endpoint | Guard | Rev. | Audit |
|---|---|---|---|---|---|
| (create) → reported | Payer or payee party | POST /deals/{id}/settlements, POST /collections/{id}/records/{rid}/settlements | Amount > 0, method, date. Optional evidence and reference | — | settlement.reported |
| reported → confirmed | Counterparty | POST /settlements/{id}/confirm | — | N | settlement.confirmed |
| reported → contested | Counterparty | POST /settlements/{id}/contest {counter_reported_amount_paise?, note} | Opens a dispute (category settlement) | — | settlement.contested |
| contested → confirmed / voided | Dispute resolution | via the dispute | — | N | settlement.resolved |
| reported → voided | Reporter | POST /settlements/{id}/withdraw | Before the counterparty acts | N | settlement.withdrawn |

The UI label stays the same in every state: "Offline settlement, reported by {org}. COSMY does not process or hold these funds."

**B27.** Under B27 = require, `settlement_status = confirmed` is a deal completion condition. Under B27 = decouple (RECOMMENDED), settlement never affects the deal status, and settlement records can still be reported and contested after completion.

### 11.15 Commission obligation (`commission_obligations.status`, one per deal and side)
States: `pending`, `accrued`, `invoiced`, `due`, `partially_paid`, `paid`, `waived`, `reversed`, `written_off`

**[v3.2] Internal obligations** (`treatment = internal`, §9.10) move only between `pending`, `accrued`, `waived` and `reversed`. They're never invoiced, never `due` and never `overdue`.

Flags: `dispute_hold`, `invoice_correction_required`, plus derived `overdue` (due and past the invoice due date with a balance above 0), `provisional` (accrued on the undisputed minimum) and `credit_balance` (balance below 0).

| From → To | Actor | Trigger | Ledger effect | Rev. | Audit |
|---|---|---|---|---|---|
| (create) → pending | Sys | deal accepted | none (estimate only) | — | commission.obligation_created |
| pending → reversed | Sys | deal cancelled, rejected or voided before accrual | none | N | commission.reversed |
| pending → accrued | Sys | determination posted (flag `provisional` if it's provisional) | `accrual` (+) | — | commission.accrued |
| accrued → accrued | Sys / Finance maker-checker | re-determination, or correction | `reversal` (−) plus a new `accrual` (+), or an `adjustment` (±) | — | commission.adjusted |
| accrued → invoiced | Finance | line added to a draft invoice | none | Y (removed from the draft) | commission.invoiced |
| invoiced → due | Finance | invoice issued | none | — | commission.due |
| due → partially_paid → paid | Finance (record) + second user (verify) | payment allocation verified | `payment` (−) per allocation | via payment_reversal | commission.payment_applied |
| any open state → waived | Finance maker + checker (+ Director above B9, §5.4) | admin action | `waiver` (−) for the full or partial amount (if partial, the status stays put). Credit note required if an active line exists | N | commission.waived |
| accrued, invoiced, due, partially_paid → reversed | maker-checker / Sys (deal voided) | admin action / dispute outcome | `reversal` (−) of the net accrual. A credit note if invoiced | N | commission.reversed |
| due, partially_paid → written_off | Finance maker + checker (+ Director above B9) | admin action (uncollectable) | `write_off` (−) plus a write-off record (§9.10) | Y (write-off reversal) | commission.written_off |
| written_off → due, partially_paid | Finance maker + checker | write-off reversed (§9.10) | `write_off_reversal` (+) | — | commission.write_off_reversed |
| invoiced, due → accrued | Sys | invoice cancelled (§9.10) | `invoice_gst_reversal`; coverage released | — | commission.invoice_released |
| paid → due, partially_paid | Sys | payment reversal, or an increase covered by a supplementary line | `payment_reversal` (+) / `accrual` (+) | — | commission.reopened |
| due, partially_paid → paid | Sys | a decrease (credit note) brings the balance to 0 or below | re-post entries plus `credit_note_gst` | — | commission.settled_by_credit |
| (flag) dispute_hold | Sys | dispute with `affects_commission = true` on this side or deal | none. Excluded from overdue escalation until the SLA is breached | — | commission.hold_set / cleared |

### 11.16 Commission invoice (`commission_invoices.status`)
States: `draft`, `issued`, `partially_paid`, `paid`, `cancelled`. Flag: derived `overdue`.

- `draft → issued`: Finance. It gets a unique invoice number per financial year, and the external accounting reference is recorded.
- `issued → partially_paid → paid`: payment allocations, or when every active line's IB is 0 or below (payments, credit notes or write-offs).
- `partially_paid, paid → issued, partially_paid`: payment or allocation reversal.
- `issued → cancelled`: maker-checker, only under the §9.10 conditions (no active allocations, credit notes, write-offs or credit refunds). Lines and coverage are released, `invoice_gst_reversal` entries are posted, and obligations return to `accrued`. The accounting system's cancellation or credit-note reference is recorded (🔴 CA).
- `draft → (discarded)`: Finance. Lines are released; nothing was covered.
- **There's no editing after issue.** A correction means a credit note, a supplementary line, or a cancellation plus a reissue (`replaces_invoice_id`).
- Audit events: `invoice.*`.

### 11.17 Academy refund (`course_payment_refunds.status`)
States: `requested`, `approved`, `rejected`, `processing`, `processed`, `failed`, `cancelled`. Kind: `full` or `partial`.

- `requested → approved | rejected`: a checker per §5.4 (≠ the requester). Rejected with `422 PAYMENT_DISPUTED` if the transaction is `disputed`.
- On `approved`: a **full** refund suspends the enrollment and certificate, storing `status_before_suspension`. A **partial** refund suspends them only if `partial_refund_access = suspend` (§8.5).
- `approved → processing`: the system calls the gateway refund API with the refund ID as the idempotency key.
- `processing → processed | failed`: the `refund.processed` or `refund.failed` webhook, confirmed by a fetch. After 7 days in `processing`, Finance is alerted.
- `failed → processing`: Finance retries.
- `approved | failed → cancelled`: maker-checker. Enrollment and certificate are restored to `status_before_suspension`. **A refund in `processing` or `processed` can't be cancelled** (`409`).
- `rejected` also restores the prior states if anything was suspended.
- A processed full refund moves the enrollment to `refunded` and the certificate to `revoked` (with `refund_id`). Both are terminal.

### 11.18 Dispute (`disputes.status`)
States: `open`, `under_review`, `awaiting_party`, `determination_pending`, `resolved`, `appealed`, `closed`, `withdrawn`

Outcome codes (`disputes.outcome`): `upheld`, `rejected`, `adjusted`, `voided`, `insufficient_evidence`

| From → To | Actor | Endpoint | Guard | Rev. | Audit |
|---|---|---|---|---|---|
| (create) → open | Party / Sys (auto: tolerance breach, settlement contest, confirmation overdue) | POST /disputes | Category, subject, description. Sets `sla_due_at` (P-04). Party-raised `quantity`, `quality` and `non_delivery` deal disputes only within the B24 claim window, and disputes on confirmed collection records only within B25 (`422 CLAIM_WINDOW_CLOSED`). On a `completed` deal, only `commission_calculation` and `commission_rate` | — | dispute.opened |
| open → under_review | Compliance / Finance | POST /admin/disputes/{id}/claim | — | — | dispute.claimed |
| under_review ↔ awaiting_party | Reviewer / party | …/request-info, …/aggregator-notice, POST /disputes/{id}/evidence | Party response window (P-04), or the aggregator treatment notice window (P-06, §10.5) | — | dispute.info_requested / responded |
| under_review → determination_pending | Reviewer (maker) | POST /admin/disputes/{id}/propose {outcome, determination?, evidence_refs[], rationale} | **At least one evidence reference** is required for an outcome other than `insufficient_evidence`. A proposal with a cross-lot adjustment or collection loss needs a prior aggregator treatment notice (`422 AGGREGATOR_NOTICE_REQUIRED`) | Y (checker returns it) | dispute.determination_proposed |
| determination_pending → resolved | Checker per §5.4 | POST /admin/actions/{id}/approve | Re-authentication with 2FA. Executes the effects (through `post_determination` and `inv_apply_movement`: determination, ledger entries, inventory movements, corrected records) **in one transaction**. Sets `resolved_at` and `appeal_deadline` (B10) | via appeal | dispute.resolved |
| resolved → appealed | A party | POST /disputes/{id}/appeal {grounds, evidence} | Before `appeal_deadline` (B10). Once per party. Only for outcomes that can be appealed (§9.7) | — | dispute.appealed |
| appealed → closed (appeal withdrawn) | Sys | a `mutual_agreement` determination is posted during the appeal (§9.4 step 3) | Appeal decision recorded as `withdrawn` | N | dispute.appeal_withdrawn |
| open, under_review, awaiting_party → closed (bilateral agreement) **[SPEC-44]** | Sys | a **system-opened** `quantity` dispute (no raising party) on a deal, after both parties confirmed the same quantity and the `mutual_agreement` determination is posted, in the same transaction | outcome `mutual_agreement` (not a merits decision); rationale names the determination; deal and obligation holds released only when no other deal-affecting dispute is open, resolved-in-appeal-window or appealed. Party-raised disputes and disputes in `determination_pending` or later are not touched | N | dispute.closed_by_agreement (+ deal.hold_released) |
| appealed → closed | Appeal decider per §5.4 (not involved before) | POST /admin/disputes/{id}/appeal-decision | Outcome confirmed or changed. A change executes new effects (reversal plus new entries) | N | dispute.appeal_decided |
| resolved → closed | Sys | `appeal_deadline` passed with no appeal, or every party has appealed and been decided | — | N | dispute.closed |
| open, under_review, awaiting_party → withdrawn | Raiser | POST /disputes/{id}/withdraw | — | N | dispute.withdrawn |
| (flag) evidence_overdue_at **[v3.2]** | Sys | P-05 evidence deadline passed without the required evidence | Notify the reviewer. **Status unchanged; nothing is decided automatically** | — | dispute.evidence_overdue |
| (SLA breach) | Sys | `sla_due_at` passed | Escalate to the Super Admin. Commission `dispute_hold` **stays on** while the delay is on COSMY's side. If the *party* misses its response window in `awaiting_party`, the hold on *that party's* obligation is lifted (overdue handling resumes) | — | dispute.sla_breached |

### 11.19 Admin action (`admin_actions.status`) [v3]
States: `pending`, `escalated`, `external_review_required`, `approved`, `rejected`, `expired`, `stale`

v2 had a `decision` column with `pending/approved/rejected/expired` and a 72h expiry. v2.1 C6 added escalation at 48h. Both can't apply as written (an action would expire a day after escalating), so v3 defines one lifecycle (§22.4, item K7).

| From → To | Actor | Trigger / endpoint | Guard | Rev. | Audit |
|---|---|---|---|---|---|
| (create) → pending | Maker | Any endpoint that returns `202 {admin_action_id}` | Maker eligible (§5.4). `eligible_approver_ids` snapshot stored | — | admin_action.created |
| pending, escalated, external_review_required → approved | Checker (and Director where required) | POST /admin/actions/{id}/approve | Eligible, not conflicted, ≠ maker, 2FA re-authentication. **Executes the effect in the same transaction**, sets `executed_at` once | N | admin_action.approved, admin_action.executed |
| pending, escalated, external_review_required → rejected | Eligible checker | POST /admin/actions/{id}/reject | Reason | N | admin_action.rejected |
| pending → escalated | Sys | `admin-action-escalation` job (hourly) | 48h without a decision (P-07) | — | admin_action.escalated |
| pending, escalated → external_review_required | Sys | eligibility check (on create and hourly) | Nobody eligible | — | admin_action.external_review_required |
| escalated → expired | Sys | job | 7 days in `escalated` (P-07). The record is unchanged; the maker re-proposes | N | admin_action.expired |
| pending, escalated → stale | Sys | at approval | `STALE_DETERMINATION` or another optimistic-lock failure on the target | N | admin_action.stale |

DB: `CHECK(status IN (...))`. `CHECK(maker_id <> checker_id)`, and maker, checker and director pairwise distinct when set. `executed_at` is set at most once (D4).

### 11.20 Commission credit refund (`commission_credit_refunds.status`) [v3]
States: `requested`, `approved`, `rejected`, `paid`, `failed`, `cancelled`

| From → To | Actor | Endpoint | Guard | Ledger | Audit |
|---|---|---|---|---|---|
| (create) → requested | Finance (maker) | POST /admin/commission/obligations/{id}/credit-refund | Amount ≤ current credit balance. Payee bank verification evidence attached | none | credit_refund.requested |
| requested → approved / rejected | Checker (§5.4) | POST /admin/actions/{id}/approve · /reject | — | none | credit_refund.approved / rejected |
| approved → paid | Finance | POST /admin/commission/credit-refunds/{id}/mark-paid {bank_reference, paid_on} | Amount still ≤ credit balance (locked check) | `credit_refund` (+), IB + amount | credit_refund.paid |
| paid → failed | Finance | POST /admin/commission/credit-refunds/{id}/mark-failed {reason} | — | `credit_refund_reversal` (−), IB − amount | credit_refund.failed |
| approved → cancelled | Finance maker + checker | admin action | Not yet paid | none | credit_refund.cancelled |

---

## 12. Database schema

This is the complete schema. Status values match §11 exactly, and a scripted check confirms it (§22.3). Rows marked **[v2.1]** carry a v2.1 correction, and rows marked **[v3]** carry a v3 change.

**Conventions (they apply to every table unless stated otherwise)**
- **Primary keys:** `id UUID` (UUIDv7, sortable), plus `created_at timestamptz NOT NULL DEFAULT now()` and `updated_at timestamptz`. Everything is stored in **UTC** and displayed in **Asia/Kolkata**.
- **Money:** `*_paise BIGINT` with `currency CHAR(3) NOT NULL DEFAULT 'INR'`. No floats anywhere.
- **Quantities:** `NUMERIC(14,3)` with `unit` in (`kg`, `l`). **kg is canonical.** If litres are entered, store `qty_l`, the conversion `density_kg_per_l` (setting, recorded on the row), and the resulting `qty_kg`.
- **Rates:** basis points `INTEGER`, or `NUMERIC(7,4)` for quality percentages.
- **Immutable (INSERT-only)** tables are marked 🔒. The app DB role has no UPDATE or DELETE on them, and a trigger raises an exception on UPDATE or DELETE as defence in depth.
- **Soft delete** is only used on `sites`, `storage_locations` and academy content (`archived_at`). It's never used on financial, deal, collection, audit or verification records.
- **Tenant scope** is shown as **org** (owned by `org_id`), **user**, **platform** (COSMY only) or **public**.
- **Sensitivity:** **S3** is high (KYC, PII, financial), **S2** is confidential business data, **S1** is internal, **S0** is public.
- **Status columns:** every `status` column has `CHECK (status IN (…))` using the §11 names. Only lifecycle functions in the API write status (P1: an `allowed_transitions` trigger). **Flags** (`dispute_hold`, `confirmation_overdue_at`, `invoice_correction_required`, `dispute_after_refund`, `is_duplicate`, `is_provisional`) are separate columns, never status values.
- **Cached values:** cached balances and quantities are written only inside the same transaction as their ledger or movement row, by a stored function, and checked every night.
- **Idempotency:** the `idempotency_keys` table (key, user_id, endpoint, request_hash, response, expires_at) is unique on (user_id, key).

### Identity and access
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States / validation |
|---|---|---|---|---|---|
| users | Login identities | email (citext), email_verified_at, mobile_e164, mobile_verified_at, password_hash, totp_secret_enc, status, failed_login_count, locked_until, last_login_at | UNIQUE(email). UNIQUE(mobile_e164) where not null. idx(status) | user / S3 | §11.1: `pending_verification, active, locked, suspended, closed` |
| user_sessions | Refresh-token sessions | user_id FK, family_id, refresh_hash, ip, ua_hash, created_at, last_used_at, expires_at, revoked_at, revoke_reason | UNIQUE(refresh_hash). idx(user_id, revoked_at) | user / S3 | rotated on use; reuse revokes the family |
| consents | DPDP consent records | user_id, purpose, notice_version, granted_at, withdrawn_at | idx(user_id, purpose) | user / S2 | append, withdraw |
| roles | Role catalogue | code, scope (`platform`/`org`), org_type (nullable), description | UNIQUE(code) | platform / S1 | seeded |
| permissions | Permission catalogue | code (`deal:accept`) | UNIQUE(code) | platform / S1 | seeded |
| role_permissions | Mapping | role_id, permission_id | PK(role_id, permission_id) | platform / S1 | changed only through migration or maker-checker |
| platform_staff_roles **[v2.1]** | COSMY staff role grants | user_id, role_id (`support`, `compliance`, `finance`, `academy_admin`, `super_admin`, `independent_reviewer`, `director`), granted_by, approved_by, granted_at, **expires_at** (temporary reviewers), revoked_at, admin_action_id | UNIQUE(user_id, role_id) where revoked_at null. `CHECK(granted_by <> approved_by)` | platform / S2 | grant through maker-checker (§5.4); an expired grant can't approve |
| staff_conflicts **[v2.1]** | Declared staff conflicts | user_id, org_id, kind (`membership/family/financial/other`), declared_at, ended_at, declared_by, note | idx(user_id, org_id) where ended_at null | platform / S2 | checked on every approval (§5.5) |

### Organizations and verification
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States / validation |
|---|---|---|---|---|---|
| organizations | Participant businesses (including COSMY Aggregation as its own row, and COSMY operator as `operator`) | org_type (`generator`/`aggregator`/`buyer`/`operator`), subtype, legal_name, trade_name, gstin (nullable **[v3.2]**), gstin_exemption_reason, pan_enc, pan_hash, **is_cosmy_internal_unit** bool (set only by maker-checker on CORP-01 evidence) **[v3.2]**, udyam_no, fssai_no, address fields, pincode, district, state, lat/lng, status, verification_status, verification_checklist_version, reapply_after, risk_level, coi_flag, beneficial_owner_name, beneficial_owner_pan_hash | **UNIQUE(gstin) WHERE verification_status <> 'rejected' AND status <> 'closed'**. **[v3.2] UNIQUE(pan_hash) WHERE verification_status <> 'rejected' AND status <> 'closed' AND org_type <> 'operator' AND NOT is_cosmy_internal_unit** (a business needing two orgs under one PAN uses one org with several sites in the pilot). `CHECK(gstin IS NOT NULL OR gstin_exemption_reason IS NOT NULL)` before verification. idx(org_type, verification_status), idx(pincode) | org / S3 | status §11.2 (`active, restricted, suspended, closed`). verification_status §11.2 (`draft, pending_review, info_requested, verified, rejected, expired, revoked`) |
| organization_members | Membership and org role | org_id, user_id, role_id, status, invited_by, invited_email, invite_token_hash, invite_expires_at, joined_at, removed_at | UNIQUE(org_id, user_id) where removed_at null. **Partial unique index: one `owner` per org** | org / S2 | `invited → active → removed` |
| sites | Generator pickup sites | org_id, name, address, pincode, lat/lng, contact_name, contact_mobile, est_kg_per_week, frying_oil_per_day_band (`<=50`/`>50`), collection_frequency, assigned_aggregator_org_id | idx(org_id), idx(pincode), idx(assigned_aggregator_org_id) | org / S2 | archived, not deleted |
| generators | Generator profile | org_id PK/FK, agreement_version, agreement_accepted_at | | org / S2 | |
| aggregators | Aggregator profile and capability | org_id PK/FK, capability_status (`none/applicant/approved/restricted/suspended/revoked`), approved_at, approved_application_id, exception_type (`founding`, nullable), certificate_due_by (for founding exceptions; **[v3.2]** set when G3 is signed, read by the `founding-certificate-due` job), service_pincodes text[], fssai_recognition_ref | GIN(service_pincodes) | org / S2 | derived from the latest `org_capability_grants` row; written only by the capability service |
| buyers | Buyer profile | org_id PK/FK, eligibility_status, requirements_note | | org / S2 | |
| organization_verifications 🔒 | Verification decisions | org_id, decision (`verified/rejected/info_requested/revoked/expired`), checklist_version, checklist jsonb (item, result, evidence_file_id), reason_code, note, reviewer_id, admin_action_id (for revoke), decided_at | idx(org_id, decided_at) | platform / S2 | append-only |
| verification_checklists | Configurable checklists per org type and subtype | org_type, version, items jsonb (doc types, portal checks), counsel_confirmed_at, counsel_ref, status (`draft/active/retired`) | UNIQUE(org_type, version) | platform / S1 | **production verification requires `counsel_confirmed_at` (B14/B15 gate)** |
| documents | KYC and compliance documents | org_id, doc_type, file_id FK files, doc_number, issued_on, expires_on, status (`uploaded/accepted/rejected/expired/superseded`), reviewed_by, reviewed_at, review_note, supersedes_id | idx(org_id, doc_type, status), idx(expires_on) | org / S3 | new upload supersedes; never overwritten |
| files | Stored objects | bucket, object_key, sha256, mime, size_bytes, uploaded_by, purpose, exif_taken_at, scan_status | UNIQUE(object_key). idx(sha256) | per owner / S2–S3 | `pending_scan → clean/quarantined` (scan in P1) |
| document_access_log 🔒 | Who viewed which document and why | file_id, viewer_id, reason_code, viewed_at | idx(file_id) | platform / S2 | (can be merged into audit_logs in the pilot) |
| fraud_flags | Detected anomalies | rule_code, severity, resource_type, resource_id, org_id, details jsonb, status (`open/dismissed/actioned`), handled_by, note | idx(status, severity) | platform / S2 | |

### Aggregator onboarding
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States |
|---|---|---|---|---|---|
| aggregator_applications | Application for aggregator capability | org_id, applicant_user_id, certificate_id FK (nullable only if exception), exception_type (`founding`), exception_admin_action_id, practical_training_status, service_pincodes, storage_summary, vehicles jsonb, declaration_version, status (`draft/submitted/under_review/info_requested/approval_pending/approved/rejected/withdrawn`, §11.3), reason_code, review_note, reviewer_id, admin_action_id, submitted_at, decided_at, reapply_after, **reapply_blocked** bool, reapply_cleared_admin_action_id **[v3.2]** | Partial UNIQUE(org_id) where status in (`submitted`,`under_review`,`info_requested`,`approval_pending`). `CHECK(certificate_id IS NOT NULL OR exception_admin_action_id IS NOT NULL)` on submit | org / S2 | §11.3 |
| org_capability_grants 🔒 | Capability history | org_id, capability (`aggregator`), action (`approve/restrict/suspend/reinstate/revoke`), resulting_status, application_id, admin_action_id, maker_id, checker_id, reason, at | idx(org_id, at) | platform / S2 | append-only; drives `aggregators.capability_status` |

### Academy
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States / validation |
|---|---|---|---|---|---|
| academy_courses | Course catalogue | slug, title, summary, syllabus, duration_hours, price_paise, gst_mode, price_version, status (`draft/published/archived`), terms_version, refund_policy_version, pass_mark_pct, max_attempts, cooldown_hours | UNIQUE(slug) | public (published) / S0 | price changed by maker-checker; changes bump `price_version` |
| academy_terms_versions | Course terms and refund policy versions | course_id (nullable = global), kind (`course_terms/refund_policy`), version, body, counsel_approved_at, counsel_ref, effective_from | UNIQUE(kind, course_id, version) | public / S0 | **checkout is blocked in production unless the current version has `counsel_approved_at`** |
| academy_course_price_history 🔒 | Price audit | course_id, price_paise, price_version, maker_id, checker_id, effective_at | | platform / S1 | |
| academy_modules | Modules | course_id, position, title | UNIQUE(course_id, position) | public / S0 | |
| academy_lessons | Lessons | module_id, position, type (`text/pdf/video`), body_sanitized, file_id, video_ref, est_minutes, required bool | UNIQUE(module_id, position) | enrolled / S1 | |
| academy_quizzes | Quizzes and assessments | lesson_id or module_id or course_id, is_final, questions_per_attempt, time_limit_min | | enrolled / S1 | |
| academy_questions | Question bank | quiz_id, stem, options jsonb, correct_option_ids (**never serialized to clients**), active | idx(quiz_id, active) | platform / S2 | |
| academy_enrollments | User enrolled in a course | user_id, course_id, status, status_before_suspension, price_paise_snapshot, price_version, course_terms_version_id, refund_policy_version_id, terms_accepted_at, activated_at, **first_accessed_at** **[v3.2]** (set once, on the first lesson fetch), completed_at, suspended_at, suspension_reason, revoked_at, revocation_admin_action_id, refunded_at | Partial UNIQUE(user_id, course_id) where status not in (`cancelled`,`refunded`,`revoked`) | user / S2 | §11.6: `pending_payment, active, completed, suspended, revoked, refunded, cancelled` |
| academy_lesson_progress | Lesson progress | enrollment_id, lesson_id, first_opened_at, last_heartbeat_at, video_seconds, completed_at | UNIQUE(enrollment_id, lesson_id) | user / S1 | completion only when the server-side rules pass |
| academy_quiz_attempts | Quiz attempts | enrollment_id, quiz_id, attempt_no, questions_snapshot jsonb, answers jsonb, started_at, deadline_at, submitted_at, score_pct, passed | UNIQUE(enrollment_id, quiz_id, attempt_no) | user / S1 | `in_progress → submitted/expired`; immutable after submit |
| academy_certificates **[v2.1]** | Issued certificates | enrollment_id UNIQUE, user_id, verification_code UNIQUE, holder_name_snapshot, course_title_snapshot, issued_at, pdf_file_id, pdf_sha256, status, status_before_suspension, suspended_at, revoked_at, revoke_reason, refund_id FK (nullable), payment_dispute_ref (nullable), revocation_admin_action_id (nullable) | UNIQUE(verification_code). `CHECK(status <> 'revoked' OR refund_id IS NOT NULL OR payment_dispute_ref IS NOT NULL OR revocation_admin_action_id IS NOT NULL)` | public (verify page) / S1 | §11.9: `valid, suspended, revoked` |
| academy_certificate_verifications | Lookup log (abuse detection) | code_tried, found bool, ip_hash, at | idx(at) | platform / S1 | P1 (rate-limit only in the pilot) |
| academy_practical_trainings | Optional field training | enrollment_id, trainer_id, date, result, evidence_file_id | | user / S1 | P1 |

### Course payments (Category A only)
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States |
|---|---|---|---|---|---|
| course_payment_orders | Our order and the gateway order | enrollment_id, amount_paise, currency, price_version, gateway (`razorpay`), gateway_account (`academy`), gateway_order_id, receipt, purpose (`academy`, CHECK), status, idempotency_key, created_by, expires_at | UNIQUE(gateway_order_id). Partial UNIQUE(enrollment_id) WHERE status in (`created`,`attempted`) | user / S2 | §11.4: `created, attempted, paid, failed, expired, mismatch_review` |
| course_payment_transactions **[v2.1, v3]** (mutable through the payment service; history in events) | Gateway payment facts | order_id, enrollment_id, gateway_payment_id, amount_paise, currency, method (informational), status, **status_before_dispute** [v3], refunded_amount_paise, is_duplicate, **dispute_after_refund** (flag), gateway_fee_paise, gateway_tax_paise, captured_at | UNIQUE(gateway_payment_id). `CHECK(refunded_amount_paise BETWEEN 0 AND amount_paise)` | user / S2 | §11.5: `authorized, captured, failed, partially_refunded, refunded, disputed` |
| course_payment_status_events 🔒 | Status history for orders and transactions | subject (`order`/`transaction`), subject_id, from_status, to_status, source (`verify_endpoint/webhook/reconcile/admin`), gateway_event_id, admin_action_id, at | idx(subject, subject_id, at) | platform / S2 | append-only |
| course_payment_refunds **[v2.1]** | Refunds | transaction_id, kind (`full/partial`: the effect on access, §8.5), amount_paise, **deduction_paise** (default 0), **deduction_reason** **[v3.2]**, reason_code, note, requested_by, admin_action_id, approved_by, gateway_refund_id, status, processed_at, failure_reason, cancel_admin_action_id | UNIQUE(gateway_refund_id). `CHECK(approved_by <> requested_by)`. Cumulative limit enforced with a `FOR UPDATE` lock on the transaction. **[v3.2]** For `full`, amount + deduction = the remaining captured amount (checked under the same lock); `deduction_reason` required when `deduction_paise > 0` | platform / S2 | §11.17: `requested, approved, rejected, processing, processed, failed, cancelled` |
| gateway_webhook_events 🔒 (processing columns updatable) | Raw received events | gateway, gateway_account, event_id, event_type, signature_valid, purpose_tag, payload jsonb, received_at, processed_at, process_status (`received/processed/ignored/failed`), error | UNIQUE(gateway, event_id) | platform / S2 | events without `purpose_tag = academy` are stored as `ignored` and alerted |

### Collections and inventory
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States / validation |
|---|---|---|---|---|---|
| collection_requests | Generator asks for a pickup | generator_org_id, site_id, est_qty, unit, uco_type, preferred_date, window, instructions, aggregator_org_id (current route), status, status_before_dispute, confirmation_overdue_at, cancelled_reason | idx(aggregator_org_id, status), idx(generator_org_id, status), idx(preferred_date) | org (generator and routed aggregator) / S2 | §11.10: `requested, accepted, scheduled, in_progress, collected, confirmed, disputed, voided, cancelled, no_show`. `est_qty > 0` and ≤ 5000 kg (setting) |
| collection_request_routes 🔒 | Routing and decline history | request_id, aggregator_org_id, action (`routed/declined/rerouted`), actor_id, reason, at | idx(request_id) | org / S2 | append-only |
| collection_assignments | Agent and time slot | request_id, agent_user_id, vehicle_no, scheduled_start, scheduled_end, status, assigned_by, replaced_by_id | Partial UNIQUE(request_id) where status = `active` | org / S2 | `active → completed / reassigned / cancelled / no_show` |
| collection_records 🔒 **[v2.1]** | What was actually collected | assignment_id, request_id, qty_kg, qty_l, density, **density_source** (`default_setting/measured`), density_ref **[v3.2]**, measurement_method, scale_ref, scale_stamping_ref, quality jsonb (colour, water, debris, smell, tpc_pct), contamination bool, lat, lng, gps_accuracy_m, client_submitted_at, server_received_at, agent_user_id, supersedes_id, supersede_reason, **correction_kind** (`ordinary/dispute_resolution`, nullable for originals), created_by_dispute_id, admin_action_id, evidence_refs uuid[], idempotency_key | UNIQUE(idempotency_key). UNIQUE(supersedes_id). `CHECK(correction_kind <> 'ordinary' OR (created_by_dispute_id IS NULL AND admin_action_id IS NULL))`. `CHECK(correction_kind <> 'dispute_resolution' OR (created_by_dispute_id IS NOT NULL AND admin_action_id IS NOT NULL))` | org / S2 | no status column; record status is **derived** (§11.10). `qty_kg > 0` |
| collection_confirmations 🔒 | Generator and aggregator confirmations | record_id, party (`generator/aggregator`), decision (`confirm/dispute`), user_id, at, note | UNIQUE(record_id, party, decision) | org / S2 | `confirmed_at` of the generator confirmation starts the B25 window |
| collection_record_voids 🔒 | Voided records | record_id UNIQUE, dispute_id, admin_action_id, reason, at | | org / S2 | |
| collection_evidence | Evidence files | record_id, file_id, kind (`scale_photo/container/weighbridge/signature`) | idx(file_id). Duplicate-hash flag through `files.sha256` | org / S2 | at least one `scale_photo` required |
| storage_locations | Aggregator storage | org_id, name, address, pincode, capacity_kg, ownership | idx(org_id) | org / S2 | archive only |
| inventory_lots **[v3]** | Stock unit | org_id, lot_code, storage_location_id, **source** (`collection/return/split/merge/transfer`), uco_grade, quality jsonb, qty_received, qty_returned_in, qty_reserved, qty_sold, qty_adjusted, qty_available, status, parent_lot_ids uuid[] | UNIQUE(org_id, lot_code). `CHECK(qty_available >= 0 AND qty_reserved >= 0)`. `CHECK(qty_available = qty_received + qty_returned_in - qty_reserved - qty_sold - qty_adjusted)` | org / S2 | §11.11: `active, quarantined, depleted, closed`. A lot with `source = return` is created as `quarantined` (enforced in the lot service). Quantities changed only by `inv_apply_movement()` |
| inventory_movements 🔒 **[v3]** | Inventory ledger | lot_id, type (`receipt/reserve/release/dispatch/return_in/adjust_loss/adjust_gain/transfer_out/transfer_in/split/merge`), qty_kg, collection_record_id, **correction_record_id**, **correction_origin_lot_id**, **correction_kind** (`same_lot/cross_lot`, nullable), reason_code, reason, deal_item_id, dispute_id, evidence_refs uuid[], admin_action_id, actor_id, at | idx(lot_id, at). UNIQUE(collection_record_id) WHERE type = 'receipt'. Receipt allowed only if the record's derived status is `confirmed` and **no record in its supersede chain was received**. `CHECK(correction_kind IS NULL OR (dispute_id IS NOT NULL AND admin_action_id IS NOT NULL AND correction_record_id IS NOT NULL AND correction_origin_lot_id IS NOT NULL))`. `CHECK(correction_kind <> 'cross_lot' OR (lot_id <> correction_origin_lot_id AND type = 'adjust_loss'))`. Same-org check for cross-lot in `inv_apply_movement()` | org / S2 | adjustments above P-08 need `admin_action_id` |
| collection_losses 🔒 **[v3]** | Collection quantity that couldn't be corrected against any lot | aggregator_org_id, collection_record_id (R), correction_record_id (R′), origin_lot_id (L1), qty_kg, reason_code, reason, dispute_id, admin_action_id, fraud_flag_id, at | `CHECK(qty_kg > 0)`. dispute_id and admin_action_id NOT NULL | org / S2 | append-only; reported separately in mass balance (§10.5) |
| dispute_notices 🔒 **[v3]** | Aggregator treatment notices | dispute_id, org_id, proposed_actions jsonb (lots, qty, kind), reason, evidence_refs, issued_by, issued_at, response_due_at, responded_at | idx(dispute_id) | org / S2 | a proposal with `cross_lot` or a collection loss requires one (§10.5) |

### Marketplace and DealPass
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States / validation |
|---|---|---|---|---|---|
| marketplace_offers | Published availability | seller_org_id, lot_id, qty_offered, min_order_kg, indicative_price_paise_per_kg, quality jsonb, delivery_terms, district, valid_until, status | idx(status, district) | public to verified buyers (masked) / S2 | `draft → published → paused/expired/closed`; `qty_offered ≤ lot.qty_available` checked at publish |
| buyer_requirements | Buyer demand (P1) | buyer_org_id, qty_kg, quality_min jsonb, price_max, districts, valid_until, status | | public to approved aggregators / S2 | P1 |
| deal_passes **[v3]** | Deal identity and status | deal_code, buyer_org_id, seller_org_id, aggregator_org_id, offer_id, current_version_id, accepted_version_id, status, quality_status, dispute_hold bool, confirmation_overdue_at, **eway_bill_missing_at**, eway_bill_mode_at_dispatch **[v3.2]**, settlement_status (cached, derived), current_determination_id, final_qty_kg (cached), accepted_at, dispatched_at, received_at, **claim_window_ends_at**, quantity_final_at, completed_at | UNIQUE(deal_code). idx(buyer_org_id, status), idx(seller_org_id, status), idx(status, claim_window_ends_at). `CHECK(buyer_org_id <> seller_org_id)` | org (both parties) / S2 | §11.13: status `negotiating, accepted, dispatched, received, quantity_final, completed, rejected, expired, withdrawn, cancelled, voided`; quality_status `pending, accepted, disputed, adjusted, rejected` |
| deal_versions 🔒 **[v2.1]** | Immutable terms | deal_id, version_no, proposed_by_org_id, proposed_by_user_id, terms jsonb (specs, delivery, dates), qty_kg, tolerance_bps, price_paise_per_kg, taxable_value_paise, gst_fields jsonb, buyer_commission_rule_snapshot jsonb, seller_commission_rule_snapshot jsonb, est_buyer_commission_paise, est_seller_commission_paise, expires_at, content_hash, kind (`proposal/counter/amendment/admin_adjustment`), admin_action_id | UNIQUE(deal_id, version_no). `CHECK(kind <> 'admin_adjustment' OR admin_action_id IS NOT NULL)` | org / S2 | `qty_kg > 0`; price within the configured sanity band. Version state (pending/accepted/superseded/expired/rejected) is **derived** from confirmations |
| deal_confirmations 🔒 **[v3]** | Each party action | deal_id, deal_version_id, org_id, user_id, type (`terms_accept/terms_reject/withdraw/dispatch/receipt/quantity_confirm/quality_accept/quality_dispute/cancel_request/cancel_agree/amendment_accept/amendment_decline/claim_waiver`), determination_id (required for `claim_waiver`), confirmed_values jsonb, **reason_code, reason, deal_status_at_action** **[v3.2]** (reason required for `cancel_request`, B19), content_hash_seen, terms_version, ip, ua_hash, at | idx(deal_id, type). UNIQUE(deal_version_id, org_id, type) WHERE type <> 'claim_waiver'. **UNIQUE(determination_id, org_id) WHERE type = 'claim_waiver'** | org / S2 | a waiver counts only while its determination is current (§9.7) |
| deal_items | Lot allocations | deal_id, deal_version_id, lot_id, qty_kg, reserve_movement_id, dispatch_movement_id | idx(lot_id) | org / S2 | sum = version qty_kg |
| deal_quantity_determinations 🔒 **[v2.1, v3]** | The only basis for commission accrual | deal_id, method (`tolerance_rule/mutual_agreement/undisputed_minimum/dispute_resolution/appeal_outcome/price_adjustment/return`), final_qty_kg, kept_qty_kg, returned_qty_kg, dispatched_qty_kg, received_qty_kg, basis_version_id, price_paise_per_kg, quality_outcome, is_provisional, evidence_refs uuid[], rationale, dispute_id, admin_action_id, supersedes_id, at | **UNIQUE(deal_id) WHERE supersedes_id IS NULL** (D1). UNIQUE(supersedes_id) (D1). **UNIQUE(admin_action_id)** (D4). idx(deal_id, at). `CHECK(method NOT IN ('dispute_resolution','appeal_outcome') OR admin_action_id IS NOT NULL)`. `CHECK(method <> 'price_adjustment' OR basis_version_id IS NOT NULL)` | org / S2 | written only by `post_determination` (§9.4); `admin_determination` removed [v3] |
| offline_settlement_records | Category B (and generator payouts) | context (`deal`/`collection`), deal_id or collection_record_id, payer_org_id, payee_org_id, reported_amount_paise, currency, method (informational: UPI/NEFT/RTGS/IMPS/cheque/cash/other), reference_no, settled_on, reported_by_org_id, reported_by_user_id, evidence_file_id, status, counter_reported_amount_paise, counterparty_user_id, counterparty_acted_at, dispute_id | idx(deal_id), idx(collection_record_id), **idx(payer_org_id, reference_no)**, non-unique. A duplicate reference raises a fraud flag rather than blocking | org / S2 | §11.14: `reported, confirmed, contested, voided`; **no FK or code path to any gateway table** |

### Commission (Category C)
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States / validation |
|---|---|---|---|---|---|
| commission_rules | Versioned rules | side (`buyer/seller`), scope (`default/org/deal`), org_id, basis (`taxable_value_excl_gst`), rate_bps, min_paise, max_paise, gst_rate_bps, sac_code, effective_from, effective_to, status (`draft/pending_approval/active/retired`), admin_action_id | Exclusion constraint: no overlapping active rules for the same (side, scope, org) | platform / S2 | maker-checker to activate |
| commission_obligations **[v2.1]** | One per deal × side | deal_id, side, obligor_org_id, **treatment** (`external/internal`, set at creation from `organizations.is_cosmy_internal_unit`) **[v3.2]**, rule_snapshot jsonb, status, dispute_hold bool, invoice_correction_required bool, accrued_paise (cache), balance_paise (cache), active_invoice_line_id | **UNIQUE(deal_id, side)**. idx(obligor_org_id, status) | org (obligor) / S2 | §11.15: `pending, accrued, invoiced, due, partially_paid, paid, waived, reversed, written_off`; caches written only by `commission_post_entry()` |
| commission_ledger 🔒 **[v2.1, v3]** | Receivable ledger (source of truth) | obligation_id, deal_id, side, obligor_org_id, entry_type (`accrual/adjustment/reversal/waiver/write_off/write_off_reversal/invoice_gst/invoice_gst_reversal/credit_note_gst/payment/payment_reversal/credit_refund/credit_refund_reversal`), amount_paise (signed, §0.2), gst_paise (signed), currency, basis_paise, **tax_treatment jsonb** (rate_bps, sac, supply_type) [v3], determination_id, reverses_entry_id, allocation_id, document_ref (line, credit note, write-off, refund or cancellation), admin_action_id, reason_code, note, at | **UNIQUE(obligation_id, determination_id) WHERE entry_type = 'accrual'**. **UNIQUE(allocation_id) WHERE allocation_id IS NOT NULL**. UNIQUE(reverses_entry_id). `CHECK(entry_type NOT IN ('payment','payment_reversal') OR allocation_id IS NOT NULL)`. `CHECK(entry_type NOT IN ('adjustment','waiver','write_off','write_off_reversal','credit_refund','credit_refund_reversal') OR admin_action_id IS NOT NULL OR document_ref IS NOT NULL)` | org (obligor read) / S2 | LB = Σ(amount + gst); checked by R1–R5 |
| commission_invoices | COSMY invoices | issuing_entity (B26), org_id, fy, invoice_no, invoice_date, due_date, subtotal_paise, gst_paise, total_paise, currency, status, external_ref, pdf_file_id, replaces_invoice_id, cancellation_ref, cancel_admin_action_id, issued_by | UNIQUE(fy, invoice_no) (gapless sequence per fy) | org / S2 | §11.16: `draft, issued, partially_paid, paid, cancelled`; overdue is derived |
| commission_invoice_lines **[v2.1]** | Lines per obligation | invoice_id, obligation_id, kind (`primary/supplementary`), amount_paise, gst_paise, tax_treatment jsonb, status (`active/released`) | **Partial UNIQUE(obligation_id) WHERE status = 'active' AND kind = 'primary'** | org / S2 | released when removed from a draft or when the invoice is cancelled; counts in R1 only on an issued invoice |
| commission_payments | Money received by COSMY | payer_org_id, amount_paise, currency, received_on, method, bank_reference, evidence_file_id, recorded_by, verified_by, status (`recorded/verified/rejected/reversed`), unallocated_paise (cache) | UNIQUE(payer_org_id, bank_reference, received_on). **`CHECK(verified_by IS NULL OR verified_by <> recorded_by)`** | org / S2 | only `verified` payments can be allocated |
| commission_payment_allocations 🔒 **[v2.1]** | Payment to invoice line | payment_id, invoice_id, line_id, kind (`apply/reverse`), amount_paise (always > 0), reverses_allocation_id, admin_action_id, at | `CHECK((kind = 'apply' AND reverses_allocation_id IS NULL) OR (kind = 'reverse' AND reverses_allocation_id IS NOT NULL AND admin_action_id IS NOT NULL))`. **UNIQUE(reverses_allocation_id)**. Apply sums ≤ payment and ≤ line IB (locked check) | org / S2 | each allocation produces exactly one ledger entry (R3) |
| commission_credit_notes 🔒 **[v2.1]** | Credit notes | invoice_id, line_id, amount_paise, gst_paise, tax_treatment jsonb, external_ref, admin_action_id (nullable for system re-posts), issued_at | idx(line_id) | org / S2 | one tax treatment per note (§9.8) |
| commission_line_writeoffs 🔒 **[v2.1, v3]** | Write-offs and their reversals | line_id, kind (`apply/reverse`), reverses_writeoff_id, amount_paise, gst_paise, accounting_treatment, gst_treatment, admin_action_id, director_id, at | UNIQUE(reverses_writeoff_id). admin_action_id NOT NULL | org / S2 | §9.10 |
| commission_entry_coverage 🔒 **[v2.1]** | Which document covers which entry | entry_id, line_id \| credit_note_id \| writeoff_id \| credit_refund_id \| invoice_cancellation_id (exactly one), at | **UNIQUE(entry_id) WHERE no release exists** (enforced by the posting function; a coverage row can be released once) | org / S2 | §9.8 |
| commission_coverage_releases 🔒 **[v3]** | Releases coverage when an invoice is cancelled | coverage_id UNIQUE, reason (`invoice_cancelled/draft_line_removed`), invoice_id, admin_action_id, at | UNIQUE(coverage_id) | org / S2 | append-only; active coverage = coverage without a release |
| commission_credit_refunds **[v3]** | Refunds of credit balances | obligation_id, line_id, payer_org_id, amount_paise, payee_bank_verification_ref, status, admin_action_id, bank_reference, paid_on, failed_at, failure_reason | `CHECK(amount_paise > 0)`. Amount ≤ credit balance (locked check at approval and at `paid`) | org / S2 | §11.20: `requested, approved, rejected, paid, failed, cancelled`; changes written to audit_logs |

### Disputes, notifications, audit, admin, settings
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States |
|---|---|---|---|---|---|
| disputes **[v3]** | Disputes on any object | subject_type (`deal/collection/settlement/commission/course_payment`), subject_id, category (`quantity/quality/non_delivery/non_response/settlement/commission_calculation/commission_rate/collection_quantity/course_payment/other`), affects_commission bool, affected_sides text[], raised_by_org_id, raised_by_user_id, description, status, outcome (`upheld/rejected/adjusted/voided/insufficient_evidence`), outcome_rationale, evidence_refs uuid[], sla_due_at, party_response_due_at, **evidence_due_at, evidence_overdue_at** **[v3.2]**, assigned_to, admin_action_id, resolved_at, appeal_deadline | idx(status, sla_due_at), idx(subject_type, subject_id) | org (parties) / S2 | §11.18: `open, under_review, awaiting_party, determination_pending, resolved, appealed, closed, withdrawn` |
| dispute_evidence 🔒 | Evidence and comments | dispute_id, org_id, user_id, file_id, comment, at | idx(dispute_id) | org / S2 | |
| dispute_appeals 🔒 **[v3]** | Appeals | dispute_id, appellant_org_id, grounds, evidence_refs, decided_by, decision (`upheld_original/changed/withdrawn`), new_admin_action_id, decided_at | UNIQUE(dispute_id, appellant_org_id) (one per party) | org / S2 | decider ≠ the original maker or checker (§5.4); `withdrawn` when a mutual agreement ends the appeal |
| notifications | In-app and email | user_id, type, payload jsonb, channel, sent_at, read_at, status, attempts | idx(user_id, read_at) | user / S1 | |
| audit_logs 🔒 | See §16.7 (fields unchanged) | | idx(resource_type, resource_id), idx(actor_user_id, occurred_at), idx(occurred_at) | platform / S2 | INSERT only |
| admin_actions **[v3]** | Maker-checker requests | action_type, target_type, target_id, payload jsonb (including `expected_current_id` for determinations), reason, maker_id, maker_at, checker_id, checker_at, director_id, director_at, eligible_approver_ids uuid[] (snapshot), status, escalated_at, executed_at | `CHECK(maker_id <> checker_id)`, maker / checker / director pairwise distinct when set. `executed_at` set once. idx(status) | platform / S2 | §11.19: `pending, escalated, external_review_required, approved, rejected, expired, stale` (replaces the v2 `decision` column) |
| system_settings **[v3.2]** | Current value of each setting and feature flag (a cache of the version in force) | key, value jsonb, current_version, updated_at | UNIQUE(key) | platform / S1 | written only by the settings service from `system_settings_versions` |
| system_settings_versions 🔒 **[v3.2]** | Every version of every setting (audit AUD-05) | key, version, value jsonb, effective_from, reason, maker_id, checker_id, admin_action_id, created_at | UNIQUE(key, version). idx(key, effective_from) | platform / S1 | sensitive keys (B and P values, `completion_requires_settlement`, `claim_waiver_enabled`, `eway_bill_mode`, windows and thresholds) only through admin_actions. A read takes the latest version with `effective_from <= ` the event time. Values that bind an object are stamped on it (§3.3) |
| idempotency_keys | API idempotency | user_id, key, endpoint, request_hash, response_status, response_body, expires_at | UNIQUE(user_id, key) | user / S1 | 24h TTL |
| release_gate_signoffs 🔒 **[v2.1]** | Gate checklists signed by COSMY | gate (`G0/G1/G2/G3`), checklist jsonb, signed_by, signed_at, evidence_refs | UNIQUE(gate, signed_at) | platform / S1 | the go-live flags check these (GATE-01 to GATE-03). **[v3.2]** Signing G3 sets `certificate_due_by` on founding exceptions (B13) |

**Can be deferred:** `buyer_requirements`, `academy_certificate_verifications`, `academy_practical_trainings`, `document_access_log` (use audit_logs), separate `generators`/`buyers` profile tables (columns can live on `organizations`), field-level encryption beyond PAN, and the `allowed_transitions` trigger. **Not deferrable:** `commission_payment_allocations`, coverage, credit notes, `staff_conflicts`, `collection_losses` and `dispute_notices` are P0 for Release A. Write-offs are needed before the first write-off, so they can follow go-live by days, not weeks (P1 in §19.1).

**Release mapping:** Release A needs every table except the Academy and course-payment groups, `academy_terms_versions` and `aggregator_applications.certificate_id` enforcement (founding exceptions only). Release B adds those.

**Entity relationships for the determination, commission and correction model** (the core diagram is §16.13)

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
  commission_ledger ||--o| commission_entry_coverage : "covered by"
  commission_entry_coverage ||--o| commission_coverage_releases : "released by"
  commission_invoice_lines ||--o{ commission_credit_notes : "credited by"
  commission_invoice_lines ||--o{ commission_line_writeoffs : "written off by"
  commission_obligations ||--o{ commission_credit_refunds : "refunds"
  collection_records ||--o{ inventory_movements : "receipt and corrections"
  collection_records ||--o| collection_losses : "loss"
  disputes ||--o{ dispute_notices : "aggregator notice"
  users ||--o{ staff_conflicts : declares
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

## 13. API specification

### 13.1 Global rules
- **Base path and docs:** base path `/api/v1`. OpenAPI is generated for the public, participant API only. Admin routes live at `/api/v1/admin/*`, are excluded from public docs, and need a platform role plus a session verified with 2FA.
- **Auth and org context:** "Auth" means a valid access token *and* an `active` user. "Org" means the `X-Org-Id` header must match an active membership with the listed permission. **The server ignores any `org_id`, price, amount, commission, availability or status field in a request body that the server owns.** DTOs are whitelisted, and unknown fields return `400 UNKNOWN_FIELD`.
- **Idempotency:** **Idem** means an `Idempotency-Key` header is required. A repeat request with the same key and body returns the stored response. The same key with a different body returns `409 IDEMPOTENCY_CONFLICT`.
- **Audit:** **Aud** means an audit row is written. **R** marks actions that need a reason.
- **Common errors:**
  - 400 `VALIDATION_ERROR`
  - 401 `UNAUTHENTICATED`
  - 403 `FORBIDDEN` (also returned for resources in another org; no existence leak, so it's the same as 404)
  - 404 `NOT_FOUND`
  - 409 `INVALID_STATE_TRANSITION` / `VERSION_CONFLICT` / `INSUFFICIENT_QUANTITY`
  - 422 `BUSINESS_RULE` (for example `ORG_NOT_VERIFIED`, `COMMISSION_OVERDUE_RESTRICTION`)
  - 429 `RATE_LIMITED`

**Rules added in v2 and v3**
- Every state-changing endpoint maps to exactly one §5 transition. It returns `409 INVALID_STATE_TRANSITION` if the current state doesn't allow it, and `423 ON_HOLD` if `dispute_hold` blocks it.
- Every admin endpoint with a financial, capability or inventory effect **creates an `admin_actions` request** (maker) and returns `202 {admin_action_id}`. The effect runs only on `POST /admin/actions/{id}/approve` by a checker. The checker must be eligible under §5.4 (not the maker, no conflict), and must re-authenticate with 2FA.
- Bodies **never** include amounts the server computes: commission, base, price on accept, or refund maximum. A refund amount is requested, then validated on the server against the refundable remainder.
- **[v3] Error codes added by v2.1 and v3:** `409 STALE_DETERMINATION`, `409 APPEAL_PENDING`, `409 INVOICE_HAS_ACTIVITY`, `403 CONFLICT_OF_INTEREST`, `422 CLAIM_WINDOW_CLOSED`, `422 CLAIM_WAIVER_DISABLED`, `422 DEAL_COMPLETED`, `422 AGGREGATOR_NOTICE_REQUIRED`, `422 MIXED_TAX_TREATMENT`, `422 CREDIT_NOTE_REQUIRED`, `422 PAYMENT_DISPUTED`, `422 RECORD_NOT_CONFIRMED`, `422 CHECKLIST_NOT_CONFIRMED`, `422 TERMS_NOT_APPROVED`, `423 ON_HOLD`.

### 13.2 Authentication
| Method | Endpoint | Purpose | Auth / permission | Idem | Aud | Notes |
|---|---|---|---|---|---|---|
| POST | /auth/register | Create user | Public, rate-limited | — | ✓ | email, password, name, mobile, consent[] → 201 `{user_id}`. Generic response if the email already exists |
| POST | /auth/verify-email | Confirm the email token | Public | — | ✓ | single-use token |
| POST | /auth/login | Log in | Public, rate-limited | — | ✓ | → access token plus refresh cookie. Staff: `{mfa_required:true, challenge_id}` |
| POST | /auth/mfa/verify | TOTP step | Challenge | — | ✓ | |
| POST | /auth/refresh | Rotate the refresh token | Refresh cookie plus CSRF token | — | — | reuse revokes the family |
| POST | /auth/logout | Revoke the session | Auth | — | ✓ | |
| POST | /auth/password/forgot, /auth/password/reset | Reset | Public, rate-limited | — | ✓ | generic responses; reset revokes all sessions |
| GET | /me, /me/sessions; DELETE /me/sessions/{id} | Profile, sessions | Auth | — | ✓ (revoke) | **[SPEC-50]** `GET /me` lists each active membership as `{org_id, org_type, legal_name, role, my_permissions[], verification_status, status}`. `my_permissions` are the membership role's current grants, read from the same role–permission data the API authorizes with (never a cached or hard-coded mapping). They guide what the UI shows; they grant nothing, and every endpoint still checks the caller's permission itself. `GET /orgs/{id}` keeps `my_role` and `my_permissions` |
| POST | /me/close | Close own account (§11.1) | Auth, re-authentication | — | ✓ | 409 while the user owns an org with open obligations |

### 13.3 Organizations and verification
| Method | Endpoint | Purpose | Auth / permission | Idem | Aud |
|---|---|---|---|---|---|
| POST | /orgs | Create org (type, subtype, legal details) | Auth (email verified) | Idem | ✓ |
| GET/PATCH | /orgs/{id} | View and edit profile (not allowed after verification for legal fields; those need re-verification) | Org `org:manage` | — | ✓ |
| POST | /orgs/{id}/sites; PATCH/DELETE (archive) /orgs/{id}/sites/{sid} | Pickup sites | Org `org:manage` | — | ✓ |
| POST | /files/upload-url | Presigned PUT (purpose, mime, size) | Auth | — | — |
| POST | /orgs/{id}/documents | Register an uploaded document (file_id, doc_type, number, expiry) | Org `org:manage` | Idem | ✓ |
| POST | /orgs/{id}/submit-verification | Move to pending review | Org owner | — | ✓ |
| POST/GET | /orgs/{id}/members; DELETE /orgs/{id}/members/{mid} | Invite, list, remove | Org owner | — | ✓ |
| GET | /orgs/{id}/collection-agents | **[SPEC-51]** Agent picker for scheduling: `[{user_id, name}]` only (no email, no other members or membership details). Active agent = membership of this org with role `collection_agent`, status `active`, not removed, linked to a user (not an unaccepted invitation) whose account status is `active` (locked, suspended, closed and unverified accounts are excluded). `POST /collections/{id}/schedule` and `/reassign` apply the same rule (`422 AGENT_NOT_ELIGIBLE`) | Org `collection:manage` | — | — |
| GET | /files/{id}/download-url | Signed GET | Owner org or authorized platform role (+ reason for staff) | — | ✓ (staff) |

### 13.4 Academy and certificates (Release B)
| Method | Endpoint | Purpose | Auth / permission | Idem | Aud |
|---|---|---|---|---|---|
| GET | /academy/courses, /academy/courses/{slug} | Catalogue and details | Public | — | — |
| POST | /academy/courses/{id}/checkout | Create an enrollment (`pending_payment`) and a gateway order | Auth (email verified) | **Idem** | ✓ |
| POST | /academy/payments/verify | Client-side verification step (order_id, payment_id, signature) | Auth (owner of the order) | Idem | ✓ |
| GET | /academy/enrollments, /academy/enrollments/{id} | My enrollments, progress | Auth (own) | — | — |
| GET | /academy/lessons/{id} | Lesson content plus signed media URL | Auth with an active enrollment | — | — |
| POST | /academy/lessons/{id}/progress | Heartbeat / mark complete | Active enrollment | — | — |
| POST | /academy/quizzes/{id}/attempts | Start an attempt (server picks the questions; no answers sent) | Active enrollment, attempts and cooldown not exceeded | Idem | ✓ |
| POST | /academy/attempts/{id}/submit | Submit answers. Scored on the server | Owner, before the deadline | Idem | ✓ |
| GET | /academy/certificates/{id}/pdf | Download my certificate | Owner | — | — |
| GET | /public/certificates/verify/{code} | Public verification (name, course, date, status) | Public, 30/min/IP | — | — |
| POST | /webhooks/razorpay | Gateway events | HMAC signature only | (event_id) | ✓ |

**`POST /academy/courses/{id}/checkout`**
- Request: `{ terms_version: string, refund_policy_version: string }`. Price is **never** sent.
- Validation:
  - The course is published.
  - The terms versions match the current ones.
  - The user has no active or pending enrollment for this course. If a pending order exists, it's reused and returned.
- Response: `201 { enrollment_id, payment_order_id, gateway: "razorpay", gateway_order_id, key_id, amount_paise, currency }`
- Errors: `409 ALREADY_ENROLLED`, `422 TERMS_OUTDATED`, and in production `422 TERMS_NOT_APPROVED` if the current terms or refund version isn't counsel-approved.

**`POST /webhooks/razorpay`**
- Raw body. Headers: `X-Razorpay-Signature`, `x-razorpay-event-id`.
- Returns 200 once the event is stored, or for a duplicate. Returns 400 for a bad signature.
- Events without `notes.purpose = "academy"`, or for an unknown order, are stored as `ignored` and alerted.

### 13.5 Aggregator onboarding
| Method | Endpoint | Purpose | Auth / permission | Idem | Aud |
|---|---|---|---|---|---|
| POST/PATCH | /aggregator-applications, /aggregator-applications/{id} | Create or edit a draft | Org owner (org type `aggregator`) | Idem | ✓ |
| POST | /aggregator-applications/{id}/submit | Submit | Owner. Requires a verified org, a `valid` certificate or an approved B13 exception, the required documents, and the P-16 cooldown passed (`422 CERTIFICATE_REQUIRED`, `422 ORG_NOT_VERIFIED`) | — | ✓ |
| POST | /aggregator-applications/{id}/respond | Answer an info request | Owner | — | ✓ |
| POST | /aggregator-applications/{id}/withdraw | Withdraw | Owner | — | ✓ |

### 13.6 Collections
| Method | Endpoint | Transition / purpose | Permission | Idem | Key validation / errors |
|---|---|---|---|---|---|
| POST | /collections | → requested | Verified generator `collection:request` | ✓ | 422 ORG_NOT_VERIFIED. Site must belong to the org |
| POST | /collections/{id}/accept | requested → accepted | Routed aggregator `collection:manage` | — | 403 if not routed to this org |
| POST | /collections/{id}/decline | reroute (stays requested) | Routed aggregator | — | Reason required |
| POST | /collections/{id}/schedule | accepted / no_show → scheduled | Aggregator | ✓ | Body `{slot_start, slot_end, agent_user_id, vehicle_no}`. Agent must be an active `collection_agent` member (**[SPEC-51]** active-agent rule in §13.3, including an active user account; agents to pick from: `GET /orgs/{id}/collection-agents`) |
| POST | /collections/{id}/reassign | scheduled → scheduled | Aggregator | ✓ | New agent (same **[SPEC-51]** active-agent rule) |
| POST | /collections/{id}/start | scheduled → in_progress | Assigned agent | — | |
| POST | /collections/{id}/no-show | scheduled / in_progress → no_show | Assigned agent | ✓ | Note or photo |
| POST | /collections/{id}/records | in_progress → collected | Assigned agent / aggregator owner | ✓ (required) | kg > 0. At least one scale_photo file_id. A duplicate photo hash raises a flag but isn't blocked |
| POST | /collections/{id}/records/{rid}/aggregator-confirm | review step (precondition for the generator's confirm) | Aggregator owner or staff | ✓ | |
| POST | /collections/{id}/records/{rid}/supersede | ordinary correction (§10.4) | Aggregator owner | ✓ | Reason. 409 unless the record is `pending_confirmation` |
| POST | /collections/{id}/records/{rid}/confirm | collected → confirmed | Generator `collection:confirm` | ✓ | Requires the aggregator-confirm |
| POST | /collections/{id}/records/{rid}/dispute | collected → disputed, or confirmed → disputed within B25 | Generator; aggregator owner for a confirmed record | ✓ | Reason. 422 CLAIM_WINDOW_CLOSED |
| POST | /collections/{id}/cancel | requested / accepted / scheduled → cancelled | Generator or aggregator | — | Reason |
| POST | /admin/collections/{id}/route | dispatch routing | COSMY ops `collection:route` | — | Writes a route row |
| GET | /orgs/{id}/exports/uco-disposal.csv | FSSAI-format disposal register | Generator owner | — | Columns per §15 |

### 13.7 Inventory and offers
| Method | Endpoint | Purpose | Auth / permission | Idem | Aud |
|---|---|---|---|---|---|
| POST/GET | /storage-locations | Storage | Aggregator `inventory:manage` | — | ✓ |
| POST | /lots; GET /lots, /lots/{id}, /lots/{id}/movements | Lots and history | Aggregator | Idem | ✓ |
| POST | /lots/{id}/receive | Receive confirmed collection record(s) into a lot | Aggregator `inventory:manage`. Each record can only be received once | Idem | ✓ |
| POST | /lots/{id}/adjustments | Request a loss or gain adjustment (qty, reason, evidence) | Aggregator. Applies if ≤ P-08 (flagged), otherwise it returns `202 {admin_action_id}` | Idem | ✓ R |
| POST | /lots/merge, /lots/{id}/split | Merge or split (P1) | Aggregator | Idem | ✓ |
| POST/PATCH | /offers; POST /offers/{id}/publish · /pause · /close | Offers | Aggregator `offer:manage`, org not restricted | — | ✓ |
| GET | /marketplace/offers | Browse (masked seller contact) | Verified buyer or approved aggregator | — | — |

Additional rules:
- `POST /lots/{id}/receive` rejects records whose derived status isn't `confirmed` (`422 RECORD_NOT_CONFIRMED`).
- `POST /lots/{id}/quarantine`, `/release` and `/close` follow §11.11.
- **Collection correction movements (§10.5) have no participant endpoint.** They're executed only by an approved dispute resolution.

### 13.8 DealPass
| Method | Endpoint | Transition | Permission | Idem | Request → response / errors |
|---|---|---|---|---|---|
| POST | /deals | → negotiating | `deal:propose` | ✓ | `{offer_id, qty_kg, price_paise_per_kg, terms}` → `201 {deal_id, version_id, content_hash, est_commission:{buyer, seller}}`. 422 RELATED_PARTY / ORG_RESTRICTED |
| POST | /deals/{id}/counter | negotiating → negotiating | `deal:propose` (counterparty) | ✓ | 409 VERSION_CONFLICT if not on the latest version |
| POST | /deals/{id}/accept | negotiating → accepted (when both have accepted) | `deal:accept` | ✓ | `{version_id, content_hash}`. 409 VERSION_CONFLICT / INSUFFICIENT_QUANTITY. 410 VERSION_EXPIRED |
| POST | /deals/{id}/reject · /withdraw | → rejected / withdrawn | party / proposer | — | |
| POST | /deals/{id}/cancel-request · /cancel-agree | accepted → cancelled | parties | ✓ | 409 after dispatch |
| POST | /deals/{id}/dispatch | accepted → dispatched | seller | ✓ | `{qty_kg, evidence_file_ids[], eway_bill_no?}`. 422 EWAY_BILL_REQUIRED **only when `eway_bill_mode = require`** (P-10) |
| POST | /deals/{id}/receive | dispatched → received | buyer | ✓ | `{qty_kg, evidence_file_ids[]}`. The server then evaluates tolerance and creates a `tolerance_rule` determination, or opens a quantity dispute (plus a provisional determination if B6 is approved). Sets `claim_window_ends_at` |
| POST | /deals/{id}/quantity/confirm | creates a `mutual_agreement` determination when both confirm the same figure | parties | ✓ | `{qty_kg}`. Settles a quantity dispute by agreement. 409 STALE_DETERMINATION |
| POST | /deals/{id}/quality/accept | quality_status → accepted | buyer | ✓ | |
| POST | /deals/{id}/quality/dispute | quality_status → disputed (opens a dispute) | buyer | ✓ | Reason, evidence. 422 CLAIM_WINDOW_CLOSED |
| POST | /deals/{id}/amendments | proposes an amendment version | party | ✓ | Allowed in accepted / dispatched / received / quantity_final (price and quality terms only in quantity_final) |
| POST | /deals/{id}/amendments/{vid}/accept · /decline | amendment in force / declined | counterparty (`deal:accept`) | ✓ | Hash check. In quantity_final, acceptance posts a `price_adjustment` determination (409 STALE_DETERMINATION) |
| POST | /deals/{id}/claim-waiver | records one party's `claim_waiver` (§9.7) | owner (`deal:accept`) | ✓ | `{determination_id, content_hash}`. 422 CLAIM_WAIVER_DISABLED / CLAIM_WINDOW_CLOSED / ON_HOLD. 409 STALE_DETERMINATION |
| GET | /deals/{id}, /deals/{id}/versions, /deals/{id}/determinations, /deals/{id}/statement.pdf | read | parties | — | The statement includes determinations and the offline-settlement label. **[v3.2]** No counterparty contact details in these responses |
| GET | /deals/{id}/counterparty-contact **[v3.2]** | read (B20) | members of either party with `deal:propose` or `deal:accept` | — | 403 before acceptance. Each call writes `deal.contact_viewed` |
| POST | /deals/{id}/cancel-request (body) **[v3.2]** | — | — | — | `{reason_code, reason}` required (B19). 422 without them |

### 13.9 Offline settlement
| Method | Endpoint | Transition | Permission | Idem |
|---|---|---|---|---|
| POST | /deals/{id}/settlements · /collections/{id}/records/{rid}/settlements | → reported | payer or payee party | ✓ |
| POST | /settlements/{id}/confirm | reported → confirmed | counterparty | ✓ |
| POST | /settlements/{id}/contest | reported → contested (opens a dispute) | counterparty, `{counter_reported_amount_paise?, note}` | ✓ |
| POST | /settlements/{id}/withdraw | reported → voided | reporter (before the counterparty acts) | — |

### 13.10 Disputes (participant)
| Method | Endpoint | Transition | Permission | Idem |
|---|---|---|---|---|
| POST | /disputes | → open | party to the subject | ✓ |
| POST | /disputes/{id}/evidence | awaiting_party → under_review (if it's a response, including to an aggregator treatment notice) | party | ✓ |
| POST | /disputes/{id}/withdraw | → withdrawn | raiser | — |
| POST | /disputes/{id}/appeal | resolved → appealed | party (once, before `appeal_deadline`, appealable outcomes only) | ✓ |

`POST /disputes` returns `422 CLAIM_WINDOW_CLOSED` outside B24 or B25 for party-raised categories, and `422 DEAL_COMPLETED` for non-commission categories on a completed deal.

### 13.11 Commission (participant)
| Method | Endpoint | Purpose | Permission |
|---|---|---|---|
| GET | /commission/obligations?status | My org's obligations, per deal and side, with status, balance and hold flag | owner / finance staff |
| GET | /commission/statement?from&to | Ledger entries, invoices, payments, credit balance | owner / finance staff |
| GET | /commission/invoices/{id}/pdf, /commission/payments/{id}/receipt.pdf | Documents | obligor org |

### 13.12 Admin (platform roles; financial and capability effects go through `admin_actions`)
| Method | Endpoint | Purpose | Maker permission → checker |
|---|---|---|---|
| GET | /admin/actions?mine_to_approve | Maker-checker inbox | any staff |
| GET | /admin/actions?status=escalated,external_review_required | Escalated and external-review queue | Super Admin, Independent Reviewer |
| POST | /admin/actions/{id}/approve · /reject | Checker decision (2FA re-authentication) | eligibility per §5.4 |
| POST | /admin/orgs/{id}/verification | verified / rejected / info_requested | `verify:org` (no checker; revoke needs one) |
| POST | /admin/orgs/{id}/revoke-verification | → admin_action | `verify:org` → checker (§5.4) |
| POST | /admin/aggregator-applications/{id}/claim · /request-info · /recommend-approve · /reject | §11.3 | `aggregator:review` → checker (§5.4) (approve) |
| POST | /admin/aggregator-applications/{id}/clear-reapply-block **[v3.2]** | P-16 → admin_action | `aggregator:review` → checker (§5.4) |
| POST | /admin/aggregators/{org}/exception | Founding exception (B13) | `aggregator:review` → checker (§5.4) |
| POST | /admin/aggregators/{org}/restrict · /suspend · /reinstate · /revoke | Capability | `aggregator:review` (restrict: no checker; others → checker (§5.4)) |
| POST | /admin/disputes/{id}/claim · /request-info · /aggregator-notice · /propose | §11.18 | `dispute:resolve` → `dispute:resolve:approve` |
| POST | /admin/disputes/{id}/appeal-decision | appealed → closed | `dispute:appeal:decide` (Super Admin or Independent Reviewer, not involved before) |
| POST | /admin/commission/rules | Create a rule → admin_action | `finance:commission` → checker (§5.4) |
| POST | /admin/commission/obligations/{id}/correct · /waive · /reverse · /write-off · /credit-refund | S6, S7, §9.10 | `finance:commission` → checker (§5.4) |
| POST | /admin/commission/invoices (draft) · /{id}/add-lines · /{id}/remove-line (draft only) · /{id}/issue · /{id}/supplementary-lines · /{id}/credit-notes · /{id}/cancel | §11.16 (cancel → admin_action) | `finance:commission` |
| POST | /admin/commission/payments · /{id}/verify · /{id}/reject · /{id}/allocate · /{id}/reverse | Receipts | record `finance:commission`. Verify needs `finance:payment:verify` and verifier ≠ recorder. Reverse → admin_action |
| POST | /admin/academy/refunds `{transaction_id, kind, amount_paise, reason_code, note}` | Refund request → admin_action | `finance:refund` → checker (§5.4) |
| POST | /admin/academy/refunds/{id}/retry · /cancel | failed → processing / approved or failed → cancelled (→ admin_action) | `finance:refund` → checker (§5.4) |
| POST | /admin/academy/payments/{id}/reconcile | Re-fetch from the gateway | `finance:payments` |
| POST | /admin/academy/payments/{id}/resolve-mismatch | mismatch_review → paid / refund | `finance:payments` → checker |
| POST | /admin/academy/enrollments/{id}/suspend · /reinstate · /revoke | §11.6 (revoke → admin_action) | `academy:enrollment` → checker (§5.4) |
| POST | /admin/academy/certificates/{id}/suspend · /reinstate · /revoke | §11.9 (revoke → admin_action) | `academy:certificate` → checker (§5.4) |
| POST | /admin/academy/courses/{id}/price | Price change → admin_action | `academy:manage` → Finance / Super Admin |
| POST | /admin/academy/terms-versions | New terms or refund version (`counsel_ref` required to activate) | `academy:manage` → checker (§5.4) |
| POST | /admin/settings/verification-checklists | New checklist version (`counsel_ref` required to activate) | `compliance:manage` → checker (§5.4) |
| POST | /admin/commission/write-offs/{id}/reverse | Write-off reversal → admin_action | `finance:commission` → checker (§5.4) |
| POST | /admin/commission/credit-refunds/{id}/mark-paid · /mark-failed · /cancel | §11.20 (cancel → admin_action) | `finance:commission` |
| POST | /admin/commission/allocations/{id}/reverse | Reverse one misallocation → admin_action | `finance:commission` → checker (§5.4) |
| GET | /admin/commission/invoice-corrections, /admin/commission/reconciliation | Invoice corrections pending; R1–R5 per obligation | `finance:*` |
| POST | /admin/users/{id}/suspend · /reinstate · /close | §11.1 | `user:suspend` (single step, reason) |
| POST | /admin/orgs/{id}/restrict · /suspend · /reinstate | Org operating status | `org:suspend` (suspend → checker, §5.4) |
| POST | /admin/lots/{id}/quarantine · /release | §11.11 | `inventory:quarantine` |
| CRUD | /admin/academy/courses, modules, lessons, quizzes, questions | Content (price changes → admin_action) | `academy:manage` |
| GET | /admin/collections, /admin/lots, /admin/deals | Monitoring (read-only, filterable) | `ops:read` |
| GET/POST | /admin/fraud-flags, /admin/fraud-flags/{id}/action | Fraud flags | `compliance:fraud` |
| GET | /admin/audit-logs | Audit search (access is itself logged) | `audit:read` |
| GET/POST | /admin/settings | Settings (sensitive keys → admin_action) | `settings:manage` |
| POST | /admin/staff/{user}/roles | Role grant, including a time-boxed Independent Reviewer (`expires_at`) → admin_action | `staff:manage` → a different Super Admin or Independent Reviewer |
| POST | /admin/staff/conflicts · /admin/staff/conflicts/{id}/end | Declare or end a conflict | any staff (own), Super Admin (others) |
| POST | /admin/release-gates/{gate}/signoff | Record COSMY's gate sign-off (G0–G3) | Super Admin |
| GET | /admin/reports/{name}.csv | Reports (financial buckets kept separate) | `reports:read` / `finance:*` |

**Removed endpoints (from v1):** `/collections/{id}/assign` (use `/schedule` and `/reassign`), `/deals/{id}/confirm-delivery` (use `/receive`), `/deals/{id}/amend` (use `/amendments`), `/admin/lots/{id}/adjustments/{aid}/approve` and `/admin/commission/ledger/adjust` (use `/admin/actions/{id}/approve` and the obligation endpoints).

---

## 14. Threat model and risk register

**Method:** for each workflow, assume either a dishonest participant, a compromised account, or a dishonest insider, and ask four questions. What can they fake? What can they change after the fact? What can they avoid paying? What can they see that they shouldn't?

**Key to the table columns**
- **ID** is a threat ID with the prefix `TM-` **[v3]**. v1 used bare IDs (C1, D1, T1), which collided with the v2.1 corrections C1–C11, the determination invariants D1–D4 and the v1 decision IDs D1–D18 (§3.4).
- **L/S** is likelihood and severity, each rated H (high), M (medium) or L (low).
- **Audit** is what gets recorded in `audit_logs` (or a domain event) in addition to normal logging.
- **Pri** is the priority. Everything marked P0 is **mandatory before launch**.

### 14.1 Identity and organization

| ID | Threat scenario | Business impact | L/S | Preventive control | Detective control | Response | Audit | Pri |
|---|---|---|---|---|---|---|---|---|
| TM-I1 | Fake business registers with invented details | Fake deals, reputational harm | M/H | Org can't transact until Compliance verifies documents. GSTIN and PAN format validation. Manual check of GSTIN on the government GST portal, with a screenshot attached | Reviewer checklist. Flag if the GST legal name differs from the entered name | Reject or suspend. Block the identifiers | verification decision, checklist, reviewer, reason | P0 |
| TM-I2 | Duplicate org (same business twice) to dodge overdue commission or a rejection | Commission evasion | M/H | Unique GSTIN among active orgs, and **[v3.2]** unique PAN among active orgs (GSTIN is optional where not applicable). PAN, mobile and email duplicate check against all orgs, including rejected and suspended ones | Duplicate-identity flag on review | Link the records, then merge or reject | flag raised, decision | P0 |
| TM-I3 | Stolen identity or documents used | Legal liability | L/H | Business documents must match the GSTIN legal name. Contact phone call by Compliance before approving aggregators (pilot) | Mismatch flags | Suspend. Report if required (counsel) | call note, decision | P0 (aggregators, buyers) / P1 (generators) |
| TM-I4 | Fake email or phone verification | Unreachable or fake accounts | M/M | Email verification by a single-use, hashed, 30-minute token. Mobile OTP in P1 (DLT). Pilot: Compliance confirms the mobile by phone for high-risk orgs | Bounce tracking | Lock the account | verification events | P0 email / P1 OTP |
| TM-I5 | Unauthorized staff access (an ex-employee keeps access) | Data leak, fake actions | M/H | Owner removes members, which revokes all their sessions immediately. Invitations expire in 7 days and are tied to one email | Member list with last-active time. Alert when someone logs in from a new device (P1) | Remove the member, revoke sessions | membership change, session revoke | P0 |
| TM-I6 | One person controls several orgs (for example as both buyer and seller) to fake deals | Fake volume, wash trades, commission games | M/H | Every org declares its beneficial owner. The same PAN, mobile, email or device across orgs is flagged. **A DealPass is blocked if the buyer and seller share a member or owner PAN** | Related-party report | Block the deal, review | flag, block reason | P0 (blocking same member or PAN) / P1 (device fingerprint) |
| TM-I7 | Organization ownership dispute (two people claim ownership) | Lock-out, fraud | L/M | Exactly one owner per org. Transferring ownership needs the current owner plus Compliance approval with documents | Owner-change alerts to all owners and admins | Freeze the org pending review | ownership transfer request and approval | P1 (process). P0: only admins can change the owner |
| TM-I8 | Someone impersonates a known buyer or seller (lookalike name) | Deals with impostors | M/H | Verified badge, and display name = GST legal name (or the PAN or registration legal name when there's no GSTIN). Contacts are revealed only after the DealPass is accepted and both orgs are verified | Lookalike name check on registration (P1) | Suspend | | P0 (verified-only deals) |
| TM-I9 | Fraudulent documents (edited PDFs) | Unlicensed operators | M/H | Reviewer checks the FSSAI number on the FSSAI FoSCoS portal and the GSTIN on the GST portal, with evidence attached. Documents are kept with a hash and expiry date | Document expiry job. Re-verify every year | Revoke verification | doc review record | P0 (manual portal check) |
| TM-I10 | Rejected applicant re-registers | Bypass of rejection | M/M | Duplicate-identity checks (TM-I2). Reason-coded rejection with a cooldown, and a blocklist for fraud rejections | Flag | Reject | | P0 |

### 14.2 Deals

| ID | Threat | Impact | L/S | Preventive | Detective | Response | Audit | Pri |
|---|---|---|---|---|---|---|---|---|
| TM-D1 | Fake deal between colluding parties (to inflate volume, or to hurt a competitor) | Misleading metrics | M/M | Verified orgs only. The related-party block (TM-I6). Accrual requires delivery evidence | Deals with no linked collection lots, and unusual counterparties | Freeze, investigate | | P0 (evidence) / P1 (analytics) |
| TM-D2 | Terms changed after acceptance | Disputes, commission loss | H/H | Versions are immutable (the database blocks UPDATE). Amendments require a new version and reconfirmation by both sides. Hash-check on accept | Version diff view | n/a | version create, accept | **P0** |
| TM-D3 | Quantity manipulation (under-reporting delivered kg to cut commission) | Commission loss | H/H | The seller's dispatch figure and the buyer's receipt figure, each with weighbridge or scale-photo evidence. The tolerance rule (B7). A breach auto-opens a dispute. Accrual only on a determination (§9.4) | Final kg compared with lot movements and reserved kg | Dispute, then admin determination | confirmations, evidence hashes | **P0** |
| TM-D4 | Price manipulation (low price on the platform, a side payment off it) | Commission loss | M/H | Minimum commission per side (optional). Price-band alert against the regional reference ₹/kg | Outlier price report | Review, invoke the agreement | | P1 |
| TM-D5 | Commission avoidance by cancelling after delivery | Commission loss | M/H | No cancellation after dispatch. Only a dispute or an amendment is possible | Cancellation-rate report | | | **P0** |
| TM-D6 | Off-platform circumvention after introduction | Revenue loss | H/H | See the circumvention controls in §9. Agreements | Repeat-pair and volume-gap analytics | Contractual recovery | contact reveal log | P0 (agreements, reveal log) / P1 (analytics) |
| TM-D7 | False settlement confirmation ("paid" claimed, but not paid) | Disputes between parties | M/M | Settlement is shown as *reported by each party*, never "verified". The counterparty must confirm before it shows as `confirmed` (§11.14) | One-sided claims older than 7 days are flagged | Dispute | | **P0** |
| TM-D8 | False collection confirmation | Inventory fraud | M/H | Generator confirms on their own account, plus geolocation and photo evidence | GPS and hash flags | Dispute | | **P0** |
| TM-D9 | Buyer or seller denies agreeing to a deal | Legal exposure | M/H | The confirmation records user, org, time, IP, UA hash, T&C version and content hash. Click-accept under the agreement's e-acceptance clause (counsel reviews Information Technology Act 2000 e-contract validity) | | Produce the evidence pack | | **P0** |
| TM-D10 | Fake payment evidence (an edited UTR screenshot) | Disputes | H/M | Evidence is labelled "uploaded by party, not verified by COSMY". The counterparty's confirmation is required | Duplicate hash or reused UTR number flagged | Dispute | | P0 (hash check; a reused reference raises a flag but doesn't block) |
| TM-D11 | Duplicate deal records for the same physical delivery | Double counting | M/M | `deal_items` must draw from reserved lot quantity. The same lot quantity can't be sold twice (the inventory CHECK constraint) | | | | **P0** |
| TM-D12 | Collusion: aggregator and buyer agree to under-declare quantity | Commission loss | M/H | Evidence requirements, and lot mass balance (collected kg must go *somewhere*) | Volume gap between collected and sold kg | Audit the aggregator's storage (field visit) | | P1 |
| TM-D13 | Backdated deals | Hides history | L/M | All timestamps come from the server only. Client dates are just "agreed dates" | | | | **P0** |
| TM-D14 | A dispute used to delay commission indefinitely | Revenue loss | M/M | SLA on disputes. Commission accrued on the current determination (including any provisional amount under B6) stays a receivable while disputed; unaccrued amounts await determination. Claims only within the B24 window. A pattern of disputes counts toward the risk score | Ageing report | Admin determination | | P0 (SLA, receivable kept) |

### 14.3 Collection and inventory

| ID | Threat | Impact | L/S | Preventive | Detective | Response | Audit | Pri |
|---|---|---|---|---|---|---|---|---|
| TM-C1 | Fake collection (it never happened) | Phantom inventory | M/H | Generator confirmation on their own account, a required scale photo, geolocation and server time | GPS distance and duplicate-hash flags | Dispute, then void (`collection_record_voids`) or a dispute-resolution correction (§10.4), investigate | | **P0** |
| TM-C2 | Reused weighing photo | Inflated weight | H/M | SHA-256 hash uniqueness across the platform | Perceptual-hash similarity (P1) | Flag | | P0 (exact hash) / P1 (perceptual) |
| TM-C3 | Inflated weight | Inventory and finance error | M/M | Generator confirmation. Weight compared against the generator's declared rate | Outlier detection versus the site's history | Dispute | | P0 / P1 |
| TM-C4 | Duplicate collection submissions (double tap, offline retry) | Double inventory | H/M | Idempotency key on submit. Unique (assignment_id) for the active record | | | | **P0** |
| TM-C5 | Contaminated UCO (water, food debris) | Buyer rejection | M/M | Quality fields required, plus lot quality specs. Buyer quality acceptance step | Rejection rate per source | Quality dispute | | P0 (fields) |
| TM-C6 | Lot substitution (selling a worse lot as a better one) | Buyer harm | L/H | Specs locked on the accepted version. Buyer quality check before confirming quantity | | Dispute | | P0 |
| TM-C7 | Inventory theft or loss, unreported | Mass-balance gap | M/M | Adjustment approval above a threshold. Periodic stock count (P1) | Lots whose `available` hasn't moved in N days | Count, adjust with approval | | P1 |
| TM-C8 | Negative inventory or double-selling | Defaults on contracts | M/H | CHECK constraints, row locks, and quantities changed only by a function | | | | **P0** |
| TM-C9 | Unauthorized inventory adjustment | Concealed theft | M/H | Permission plus approval above the threshold. Append-only movements | Adjustment report | | movement with approver | **P0** |
| TM-C10 | False dispatch or receipt figure | Commission trigger abuse | M/M | Evidence on both figures, the tolerance rule, and a dispute outside tolerance (§9.5) | | | | **P0** |
| TM-C11 | Storage loss or leakage | Shortfall | M/L | Loss adjustment workflow | Loss % per location | | | P1 |
| TM-C12 | Fraudulent collection agent | Theft from generators | M/M | Agent account linked to the aggregator with a photo ID collected by the aggregator. The agent sees only assigned jobs | Generator rating of the pickup (P2) | Deactivate | | P0 (scoping) |
| TM-C13 | Untracked manual changes (someone edits the DB directly) | Fraud hidden | L/H | The app database role can't UPDATE or DELETE immutable tables. Production DB access is limited to 2 people with MFA. A break-glass procedure | DB audit (pgaudit, P1). The audit log hash chain (P1) | | | P0 (role grants) |

### 14.4 Financial

| ID | Threat | Impact | L/S | Preventive | Detective | Response | Audit | Pri |
|---|---|---|---|---|---|---|---|---|
| TM-F1 | Course payment spoofing (a forged success redirect or a fake JS callback) | Free access | H/H | Activate only after the server checks the signature **and** fetches the payment from the API or receives a verified webhook. The client "success" flag is ignored | Activations with no captured transaction (should be zero) | Revoke | | **P0** |
| TM-F2 | Duplicate payment (paid twice) | Refund workload | M/L | Reuse the open order for the same enrollment. Second captures are auto-flagged for refund | Reconciliation | Refund | | P0 |
| TM-F3 | Webhook replay or spoof | False activation | M/H | HMAC check with the webhook secret over the raw body. Unique event ID. Check the gateway order ID matches our order. Amount and currency match | Signature-failure alerts | Rotate the secret | rejected webhook log | **P0** |
| TM-F4 | Refund abuse (consume the content, then refund) | Revenue loss | M/M | Refund policy (counsel). Access suspended when a full refund is approved (§8.5). Certificate revoked when it's processed. **[v3.2]** A full refund on request only before `first_accessed_at`; afterwards only what the counsel-approved policy allows; none after completion (B12) | Refund-rate report | | | P0 (policy and controls) |
| TM-F5 | Commission evasion | Revenue loss | H/H | §9 | §9 | §9 | | P0 / P1 |
| TM-F6 | Wrong commission base | Over- or under-charging | M/H | Single calculation function, unit tests with golden values, the rule snapshot | Recalculation check job | Reversal plus re-accrual | | **P0** |
| TM-F7 | Unauthorized commission waiver | Revenue loss, insider fraud | M/H | Maker-checker. Reason required. **[v3.2]** Director when the cumulative waivers and write-offs on the obligation exceed ₹25,000, checked under a lock (B9) | Waiver report to the Super Admin | | | **P0** |
| TM-F8 | Manual ledger manipulation | Hidden fraud | L/H | Append-only ledger enforced by a DB trigger and role grants. Corrections only by reversing entries | Nightly R1–R5 (§9.8) | | | **P0** |
| TM-F9 | Duplicate commission invoices | Double billing | M/M | One active primary line per obligation (partial unique). Unique invoice number sequence per financial year | | | | P0 |
| TM-F10 | Unreconciled course payments | Revenue leakage | M/M | Reconciliation job, plus daily Finance review of pending and mismatched payments | Dashboard | | | P0 (job) / P1 (settlement import) |
| TM-F11 | Tax calculation mistakes | Penalties | M/H | Rates and SAC/HSN codes are settings confirmed by the CA. Integer paise arithmetic. The CA signs off sample invoices | Monthly CA review | Credit notes | | P0 (CA sign-off) |
| TM-F12 | Misleading reports (deal value shown as revenue) | Bad decisions | M/M | Separate report buckets with explicit labels (§17) | | | | P0 |
| TM-F13 | Unauthorized financial data access | Confidentiality | M/H | Finance permissions, org scoping. Exports logged | Export log | | | **P0** |
| TM-F14 | Course fee changed without authorization | Revenue or legal issue | L/M | Price change by maker-checker. Price versioned, and orders snapshot the price | | | | P0 |

### 14.5 Platform and technical

| ID | Threat | Control (prevent / detect) | Pri |
|---|---|---|---|
| TM-T1 | Broken access control, IDOR/BOLA (changing `/deals/123` to `/deals/124`) | **Prevent:** UUIDv7 IDs (not guessable, but **never** relied on alone). A central `authorize(user, action, resource)` policy layer. Every repository query filters by `org_id` from the session, never from the request. **Detect:** automated tests that run every endpoint as a user from another org | **P0** |
| TM-T2 | Cross-tenant leakage in lists or search | Repository base class adds the tenant filter. Integration tests per list endpoint. P1: Postgres row-level security as defence in depth | **P0** |
| TM-T3 | Privilege escalation (a user sets `role=admin` in the body) | DTO whitelisting (unknown fields rejected). Roles changed only through dedicated admin endpoints. Platform roles live in a separate table | **P0** |
| TM-T4 | SQL injection | Prisma parameterized queries. Raw SQL only through tagged templates, and reviewed | **P0** |
| TM-T5 | XSS (lesson content, names, notes) | React escaping. Lesson rich text sanitized on the server (DOMPurify/sanitize-html allowlist). Strict CSP. No `dangerouslySetInnerHTML` except sanitized lessons | **P0** |
| TM-T6 | CSRF | Access token in memory, refresh in an httpOnly SameSite=Strict cookie on the API domain. State-changing requests need a bearer token. CSRF token on the refresh endpoint | **P0** |
| TM-T7 | SSRF | The server never fetches user-supplied URLs. Lesson video URLs come only from an allowlisted provider | P0 |
| TM-T8 | File upload abuse | Direct-to-storage presigned PUT with content-type and size limits (10 MB docs, 8 MB images). The server checks magic bytes after upload. Only PDF, JPEG, PNG and WebP are allowed. Images are re-encoded for display, and the original is kept private. Files are served only through short-lived signed URLs with `Content-Disposition: attachment` for PDFs | **P0** |
| TM-T9 | Malware in documents | P0: the compensating controls in TM-T8, and admins open documents in the browser's sandboxed viewer, not by download-and-run. P1: a ClamAV scan worker. Files are quarantined until clean | P1 (scan) |
| TM-T10 | Weak password reset | Single-use hashed token, 30-minute expiry. The reset revokes all sessions and notifies by email. Responses are generic so they don't reveal which emails exist. Rate-limited | **P0** |
| TM-T11 | OTP abuse (SMS pumping) | When OTP arrives (P1): per-number and per-IP limits, a CAPTCHA after 2 attempts, and India-only numbers | P1 |
| TM-T12 | Session theft | Access JWT lasts 10 minutes. Refresh token rotation with reuse detection (reuse revokes the token family). Sessions are listed in `user_sessions` and can be revoked. Admins re-authenticate for sensitive actions | **P0** |
| TM-T13 | Rate-limit bypass and API abuse | Per-IP and per-user limits, kept in a Postgres-backed store for the pilot. Stricter limits on login, verify and certificate lookup. **[v3.2]** The provider's in-region load balancer and WAF for bot and DDoS basics (B23) | **P0** |
| TM-T14 | Secrets exposed in the frontend | Only `NEXT_PUBLIC_` values that are safe, such as the Razorpay *key_id*. CI secret scanning (gitleaks). Secrets kept in the host's secret store | **P0** |
| TM-T15 | Webhook endpoint abuse (floods) | Signature checked first, before any database work. A body size limit. Rate limit. Return 200 fast and process asynchronously | **P0** |
| TM-T16 | Audit log deletion | Append-only table. The app role has INSERT only. A trigger blocks UPDATE and DELETE. P1: a hash chain plus a daily export to write-once storage | P0 / P1 |
| TM-T17 | Backup failure | Managed daily backups, plus point-in-time recovery if the plan allows. **Restore is tested before launch** and monthly | **P0** |
| TM-T18 | Database compromise | DB credentials known only to the API. Private network only (the database has no public endpoint; security groups or equivalent). TLS. Encryption at rest is provided by the host. Rotation procedure | P0 |
| TM-T19 | Dependency vulnerabilities | Lockfile, Dependabot or Renovate, `npm audit` in CI with a high-severity gate | P0 |
| TM-T20 | Insecure admin dashboard | The same app, but behind `/admin` with platform-role guards on the server. TOTP 2FA required for every COSMY staff account. IP allowlist optional (P1) | **P0** |
| TM-T21 | Excessive data retention | Retention schedule (§16.7). Purge jobs in P1 | P1 |

### 14.6 Admin and insider

| ID | Threat | Control | Pri |
|---|---|---|---|
| TM-A1 | Admin impersonation (phishing an admin's login) | TOTP 2FA, short admin sessions (8h max), re-authentication for sensitive actions, login alerts | **P0** |
| TM-A2 | Unauthorized approval (verification or aggregator) | Aggregator approval by maker-checker. Verification needs a completed checklist and evidence | **P0** |
| TM-A3 | Certificates issued without meeting the criteria | No manual issue in the pilot. Issuance is rule-based only | **P0** |
| TM-A4 | Unauthorized commission rule changes | Maker-checker. Rules are versioned and effective-dated, and they don't change existing deals | **P0** |
| TM-A5 | Waiver without approval | Maker-checker plus a reason, and a Director above B9 (§5.4) | **P0** |
| TM-A6 | Deleting records to hide fraud | No delete endpoints for business records. Status changes only. The DB role has no DELETE on core tables | **P0** |
| TM-A7 | Modifying historical deal details | Deal versions immutable at DB level | **P0** |
| TM-A8 | Viewing documents without justification | "View document" requires a reason code and is logged with who, what and when. Weekly report of document access | P0 (log) / P1 (report) |
| TM-A9 | Support staff abusing privileges | Support is read-only, with masked PII (phone shows as 98•••••210) unless they reveal it with a reason | P0 |
| TM-A10 | Collusion between an admin and a participant | Maker-checker on everything with financial effect. The conflict exclusions (CR8, §5.5). The Independent Reviewer for conflicted cases. An audit review by a Super Admin every month | P0 (maker-checker) / P1 (reviews) |

### 14.7 Risks added by v2, v2.1 and v3

| ID | Threat scenario | Impact | L/S | Preventive | Detective | Response | Audit | Pri / Release |
|---|---|---|---|---|---|---|---|---|
| TM-N1 | A party stays silent to stall commission | Revenue delay | H/H | A `non_response` dispute at P-03. Evidence-based admin determination with maker-checker. **No accrual by deadline alone** | Overdue-confirmation report | Determination, possible restriction | determination, admin_action | P0 / A |
| TM-N2 | A party abuses quantity disputes to cut or delay commission | Revenue loss | M/H | Provisional accrual on the undisputed minimum (if B6). Evidence required within 5 days; otherwise flagged for the reviewer, never auto-rejected (P-05). SLA | Disputes per org, rejected-dispute ratio | Risk flag, restriction | dispute lifecycle | P0 / A |
| TM-N3 | A quality dispute is used to renegotiate the price after delivery | Revenue and fairness | M/M | A price change needs an amendment accepted by both parties, or an admin determination with evidence (lab report, photos) | Quality-dispute rate per buyer | | amendment versions | P0 / A |
| TM-N4 | An admin colludes with a party on a determination | Revenue loss, insider fraud | L/H | Maker-checker, COI check (shared org membership or COI flag blocks the checker), evidence refs mandatory, appeal to an uninvolved Super Admin or Independent Reviewer; an Independent Reviewer for conflicted cases (§5.6) | Monthly review of determinations | Reverse through an appeal, disciplinary action | admin_actions | P0 / A |
| TM-N5 | A fake `return_in` is recorded to reverse commission | Revenue loss | L/M | `return_in` only through a dispute resolution (maker-checker) with evidence, into a quarantined lot | Return rate per deal pair | | movement plus admin_action | P0 / A |
| TM-N6 | The founding-aggregator exception becomes a back door | Weak onboarding gate | M/M | Max 2 named orgs plus COSMY. Maker-checker. Certificate due within 60 days of Release B, otherwise automatically `restricted` | Exception report | Restrict | capability grant | P0 / A |
| TM-N7 | Participants are approved against an unconfirmed eligibility checklist | Regulatory exposure | M/H | Production verification needs an active checklist with `counsel_confirmed_at` | | | checklist version on each decision | P0 / A (launch gate) |
| TM-N8 | A credit balance is used for fraud (refund to the wrong account) | Financial loss | L/M | `credit_refund` needs maker-checker and the payee bank details verified offline | | | ledger plus admin_action | P0 / A |
| TM-N9 | Unallocated or misallocated commission receipts | Wrong balances | M/M | Verify by a second user, allocations locked against balances | Unapplied-receipts report, month-end reconciliation | Reallocate (reverse plus allocate) | allocation rows | P0 / A |
| TM-N10 | The Academy gateway is used for marketplace payments | Regulatory risk (payment aggregation), breach of CR4 | L/H | Dedicated Academy account or webhook, purpose tag check, SDK import restricted by lint, no gateway FK from settlements | Ignored-event alerts | Investigate | webhook event | P0 / B |
| TM-N11 | Approval and checkout happen against outdated or unreviewed terms | Consumer-law exposure | M/M | `counsel_approved_at` gate on terms and refund versions | | | enrollment stores versions | P0 / B |
| TM-N12 | A payment dispute or chargeback after the certificate is issued | Unearned certificate | M/M | Enrollment and certificate suspended automatically on the dispute event | | Revoke if the dispute is lost | status events | P0 / B |
| TM-N13 | Inconsistent status logic between modules (the v1 contradictions) | Data integrity | H/H | Single lifecycle definitions, CHECK constraints, transition tests generated from §11 | Nightly integrity job | Fix forward | `*.transition_rejected` | P0 / A |
| TM-N14 [v3] | A stronger party pressures the other to waive the claim window | Weaker party loses its claim | M/M | Owner-only waiver, explicit dialog, only after quality accepted and with no dispute open, and each party waives for itself. Waivers can be disabled under B24 | Waiver rate per org pair | Review the relationship, restrict | `deal.claim_waived` | P0 / A |
| TM-N15 [v3] | A cross-lot correction is used to hide stock or shift a loss onto a lot sold to a favoured buyer | Traceability and inventory integrity | L/M | Only through a dispute resolution (maker-checker), same org only, lot choice and reason recorded, stock-count evidence for another location, aggregator notice before the proposal, appeal after it | Collection corrections report, losses per aggregator | Reverse through the appeal | movement provenance fields, admin_action | P0 / A |
| TM-N16 [v3] | An invoice is cancelled to hide a receivable or avoid GST | Revenue and tax exposure | L/H | Maker-checker. Only with no payments, credit notes, write-offs or refunds. External cancellation reference. Entries go back into Δ, so R1 still shows them | Cancelled invoices report | CA review | invoice.cancelled | P0 / A |
| TM-N17 [v3] | A credit refund is paid twice, to the wrong account, or not reversed after it fails | Financial loss | L/M | Maker-checker, verified payee account, `credit_refund` posted only when paid, `credit_refund_reversal` on failure, retry needs a new approval | Credit refunds report and ageing (P-17) | Recover | credit_refund.* | P0 / A |
| TM-N18 [v3] | A write-off followed by an off-book collection by staff | Insider fraud | L/H | Maker-checker, Director above B9, late payments must go through a write-off reversal, monthly review of write-offs | Write-off report | Disciplinary action | write-off records | P1 / A (ships with write-offs) |
| TM-N19 [v3] | Settlement disputes used as leverage to hold a deal open (only if B27 = require) | Deals never complete | M/L | B27 = decouple (RECOMMENDED) removes the lever. Otherwise the settlement dispute SLA applies | Deals waiting only on settlement | — | — | Depends on B27 |
| TM-N20 [v3] | Nobody eligible to approve, so pressure builds to approve "outside the system" | Control bypass | M/H | No bypass, escalation, external reviewer with a temporary in-app grant (§5.7) | Escalated actions queue | — | admin_action.escalated | P0 / A |

### 14.8 Residual risks (stated plainly)
- No platform can stop parties trading off-platform once introduced, or force them to report quantities honestly. Controls reduce the risk, create evidence and support contractual recovery.
- COSMY can't verify offline settlement evidence.
- Photos and GPS from a web browser can be spoofed by a determined user.
- Document authenticity relies on manual portal checks in the pilot.
- A small COSMY team weakens separation of duties. The Independent Reviewer and the no-bypass rule limit the damage, but they also slow decisions.
- An evidence-based determination can still be wrong. Appeals and legal routes are the only remedy.
- A claim waiver given under commercial pressure is still a valid waiver on the platform.
- Video content can be screen-recorded.
- **This design isn't loophole-proof.** It makes the known loopholes visible, evidenced and costly.

### 14.9 P0 / P1 / P2 by release

- **P0, Release A** (must exist before live operational transactions):
  - Tenant isolation and server-side authorization with a cross-tenant test sweep
  - Staff 2FA, session security and rate limits
  - Upload controls
  - Append-only financial, deal, collection and inventory records (role grants plus triggers)
  - Inventory concurrency (row locks plus CHECK constraints)
  - Determinations with invariants D1–D4 and the `post_determination` protocol
  - The commission obligation and ledger, including allocations, coverage, credit notes, supplementary lines, invoice cancellation, credit refunds, and the R1–R5 integrity job
  - Claim windows (B24, B25), claim waivers and completion conditions
  - Collection corrections with provenance, aggregator notices and collection losses
  - Maker-checker framework with the eligibility matrix, conflict checks, escalation and the Independent Reviewer role (and the Director role if B9 is in-app)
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
- **P1 (within about 4–8 weeks of the pilot):** lot merge, split and transfer; write-offs and write-off reversals (until then nothing can be written off, and dues stay `due`); the `allowed_transitions` DB trigger; and:
- Mobile OTP (DLT) and OTP abuse controls
- ClamAV scanning
- Perceptual-hash image checks
- Row-level security, pgaudit, and the audit hash chain with write-once export
- Circumvention analytics (repeat pairs, volume gap)
- Automatic overdue restriction
- Price outlier alerts
- Stock counts
- Settlement-report import
- Document access reports
- Device and new-login alerts
- Owner transfer workflow
- Platform-generated GST commission invoices
- Buyer requirements
- Marathi and Hindi interface

- **P2 (when scaling):**
- Ratings
- Risk scoring model
- Weighbridge or IoT integration
- Bank-statement auto-matching for commission
- A gateway-based commission collection model, **only after legal review**
- Data warehouse
- Multi-state compliance packs
- SOC 2 or ISO 27001-style controls
- Native apps
- An ISCC certification module

---

## 15. India compliance and regulatory review

### 15.1 Applicability by participant and activity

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
| Commission | [v3] Invoice cancellation vs credit note, the GST rate on credit notes and supplementary invoices, GST on bad-debt write-offs, documenting credit-balance refunds | 🔴 | Not verified | §9.10 implements the mechanics and records `accounting_treatment` and `gst_treatment`, but assumes no tax outcome | CA (G2-L2) |
| Commission | Enforceability of commission-on-introduction and non-circumvention | 🔴 | Indian Contract Act s.27 restricts restraint of trade | Rely on introduction-based commission clauses plus evidence trails | Counsel (high priority) |
| **Platform operations** | DPDP Act 2023 and DPDP Rules 2025 | 🟡 | Rules notified 13 Nov 2025 with phased commencement. The core obligations (notice, consent, security, breach notification, retention and erasure, rights) apply from about May 2027 (AZB & Partners summary) | Built now: privacy notice, `consents`, retention schedule, breach runbook, manual rights handling | Counsel (check against the Gazette) |
| Platform | Payment aggregation (holding or routing third-party funds) | 🔴 | Holding or routing others' funds may require RBI authorisation | The Category B design never touches deal funds. Academy fees are COSMY's own revenue | Counsel |
| Platform | IT Act 2000: e-contracts, click-acceptance evidence | 🔴 | e-contracts generally recognised (s.10A). Click-accept isn't an "electronic signature" (s.3A) | Acceptance evidence pack (user, time, IP, hash, terms version) | Counsel |
| Platform | CERT-In Directions (28 Apr 2022): incident reporting, log retention | 🔴 | 6-hour reporting and 180-day log retention for covered entities. Applicability to be confirmed | Runbook step, log retention of at least 180 days | Counsel |
| Platform | Intermediary obligations (IT Rules 2021) | 🔴 | Applicability unknown | Grievance officer published | Counsel |
| Platform | Record retention | ⚪ | Assumed 8 years for financial records | B22 | CA |

### 15.2 Sources consulted (7 Nov 2026)
- FSSAI Guidance Note 06/2018 on handling and disposal of UCO: https://eastregion.fssai.gov.in/pdf/Guidance-note-%20RUCO.pdf
- FSSAI press coverage of the UCO guidance (Nov 2018): https://fssai.gov.in/upload/media/FSSAI_News_Cookingoil_FNB_19_11_2018.pdf
- Lexplosion, "FSSAI revises format for maintaining record of disposal and collection of used cooking oil" (7 Mar 2022): https://lexplosion.in/fssai-revises-format-for-maintaining-record-of-disposal-and-collection-of-used-cooking-oil-applicable-to-food-business-operators-consuming-more-than-50-litres-of-edible-oil-per-day-effective-immedia/
- Karnataka AAR KAR ADRG 11/2019 (25 Jun 2019); checked, and it does **not** cover UCO: https://gstcouncil.gov.in/sites/default/files/AAR/krntk_aar-11-2019-kanyaparmeswari.pdf
- Razorpay, "Validate and Test Webhooks": https://razorpay.com/docs/webhooks/validate-test/
- AZB & Partners, "India's DPDP Act: phased rollout" (14 Nov 2025): https://www.azbpartners.com/bank/indias-digital-personal-data-protection-act-phased-rollout-and-key-compliance-milestones/
- Consumer Protection (E-Commerce) Rules 2020 (text): https://taxguru.in/wp-content/uploads/2020/07/Consumer-Protection-E-Commerce-Rules-2020.pdf

### 15.3 Compliance actions before launch (P0)
1. Counsel reviews the participant agreements, course terms and refund policy, the privacy notice, the non-circumvention and commission clauses, and the payment-aggregator analysis.
2. The CA confirms the GST treatment of course fees, commission, and UCO trade fields, plus TCS/TDS applicability, the e-way bill rule, and the §9.10 items (invoice cancellation, credit notes, write-offs, credit refunds).
3. A regulatory consultant confirms the documents required from aggregators and buyers in Maharashtra.
4. Counsel confirms the DPDP dates against the Gazette, and reviews the claim-window and waiver clauses in the participant agreements (B24, G2-L1).

**A platform feature is never regulatory approval.** COSMY verification shows that COSMY checked documents. It is not a licence.

---

## 16. System architecture

### 16.1 Stack review and recommendation
**Recommendation: keep Next.js + NestJS + PostgreSQL**, as a **modular monolith in a single repo**. The expanded scope makes NestJS *more* justified than before. Guards, interceptors, DTO validation and module boundaries map directly onto permissions, idempotency, audit and payment separation.

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| Next.js (web) + NestJS (API) + Postgres | Clear server-side authorization layer. Webhooks and jobs live in a real server process. Mobile-ready API later. Large hiring pool in India | Two deployables. CORS and cookie setup | **Recommended** |
| Next.js only (server actions and route handlers) | One deployable. Fastest for one developer | Authorization logic tends to spread across many files. Long-running jobs and webhooks are awkward on serverless | Fallback for one developer only |
| Supabase as the backend (RLS + Edge Functions) | Very fast CRUD | Complex money and state logic in RLS and SQL is hard to test and review. Webhook and job handling is fragmented | Not recommended for this risk profile |
| Laravel or Django monolith | Mature, batteries included | Separate language from the frontend, so types aren't shared | Fine if the team already knows it |

**Concrete choices**
- **Monorepo:** pnpm workspaces with `apps/web` (Next.js App Router, TypeScript, Tailwind, shadcn/ui, TanStack Query, React Hook Form + Zod), `apps/api` (NestJS, Prisma, Zod-validated DTOs), and `packages/shared` (Zod schemas, enums, state-machine definitions, money and quantity utilities).
- **[v3.2] Hosting (B23, RECOMMENDED): one cloud provider, its Mumbai, India region, for everything in production.** That covers the web app, API, workers, database, private files, backups and disaster-recovery copies. The provider isn't chosen yet: it must pass the CORP-04 checks (region availability for each service below, backup and snapshot location, logging, support access, sub-processors, contract terms). AWS Mumbai (ap-south-1) is the worked example in v3.1, not a selection.
- **Compute:** the web app (Next.js, server-rendered), the API (NestJS) and the worker (pg-boss, same codebase, separate start command) run as containers on the provider's managed container service in Mumbai, in private subnets behind the provider's load balancer.
- **Database:** managed PostgreSQL 16 in Mumbai, no public endpoint, TLS, encryption at rest, point-in-time recovery on from go-live. **Auth is our own**, to avoid lock-in and keep authorization in one place.
- **Jobs:** **pg-boss**, a queue stored in Postgres.
- **Files:** the provider's object storage in Mumbai (S3-compatible API, the same API as MinIO locally), private buckets `kyc`, `evidence`, `academy`, `certificates`, accessed only through short-lived presigned URLs. Certificate PDFs are write-once.
- **Edge:** the provider's load balancer and WAF in the region terminate TLS. DNS only (no proxying of application traffic) may be anywhere. **A global CDN for static, non-personal assets is used only after counsel confirms it in writing** (B23); until then static assets are served from the region too. No personal data or application record ever passes through an unapproved global service.
- **Secrets and keys:** the provider's secret manager and key service in the region.
- **Logs and monitoring:** the provider's in-region logging, metrics and alarms. An external error tracker or log service only if it passes CORP-04, with PII scrubbing.
- **Email:** a transactional email service, preferably the same provider's in its Mumbai region; any other email provider is a sub-processor to check under CORP-04.
- **Video:** the same private object storage with signed URLs (§8.1).
- **Razorpay** stays the Academy gateway (B21). It's a separate processor for Category A only.
- **Selecting a Mumbai region doesn't by itself prove that every backup, log, support copy or sub-processor stays in India.** Each is verified before CORP-04 is signed.

### 16.2 System architecture diagram

```mermaid
flowchart LR
  subgraph Clients
    W[Mobile/desktop browser]
  end
  subgraph Provider_Mumbai["One cloud provider, Mumbai region (B23)"]
    LB[Load balancer + WAF<br/>TLS termination]
    WEB[Next.js web app<br/>container]
    API[NestJS API<br/>container, modular monolith]
    WK[Worker<br/>pg-boss jobs]
    PG[(Managed PostgreSQL 16<br/>app data, audit, ledger, queue, PITR)]
    ST[(Private object storage<br/>KYC, evidence, academy, certificates)]
    SM[Secret manager / keys]
    LOG[Logs, metrics, alarms]
    BK[(Backups and DR copies<br/>India only)]
  end
  RP[Razorpay<br/>Academy fees only]
  EM[Email service<br/>CORP-04 checked]

  W --> LB --> WEB
  WEB -- HTTPS JSON /api/v1 --> API
  W -- presigned PUT/GET --> ST
  API --> PG
  API --> ST
  WK --> PG
  WK --> EM
  API --> SM
  API --> LOG
  WK --> LOG
  PG --> BK
  API -- create order / fetch / refund --> RP
  RP -- signed webhooks --> LB
```


### 16.3 Module boundaries (inside the API)

| Module | Owns tables | May call | Must not |
|---|---|---|---|
| identity | users, user_sessions, consents, roles, permissions | audit | |
| organizations | organizations, organization_members, sites, generators, aggregators, buyers, organization_verifications, documents | identity, audit, notifications | |
| aggregator-onboarding | aggregator_applications, org_capability_grants | academy (read certificate), organizations, audit | |
| academy | courses, modules, lessons, quizzes, questions, enrollments, progress, attempts, certificates | academy-payments (read status), audit | call the gateway |
| academy-payments | course_payment_orders, transactions, refunds, gateway_webhook_events | gateway SDK, academy (activate or suspend enrollment through an interface) | touch deals, settlements or commission |
| collections | collection_requests, collection_request_routes, assignments, records, confirmations, record voids, evidence, collection_losses | organizations, inventory (receipt and correction movements through its interface), audit | write lot quantities |
| inventory | storage_locations, inventory_lots, inventory_movements | audit | change quantities outside its own functions |
| marketplace | marketplace_offers, buyer_requirements | inventory (read), organizations | |
| dealpass | deal_passes, deal_versions, deal_confirmations, deal_items, deal_quantity_determinations | inventory (reserve, dispatch, return), commission (re-post through `commission_post_entry()` inside `post_determination`), audit | write the ledger directly |
| settlements | offline_settlement_records | dealpass, collections | import the gateway SDK |
| commission | commission_rules, obligations, ledger, invoices, invoice lines, credit notes, entry coverage and releases, payments, allocations, line write-offs, credit refunds | audit | import the gateway SDK; post an entry outside `commission_post_entry()` |
| disputes | disputes, dispute_evidence, dispute_appeals, dispute_notices | dealpass (`post_determination`), collections (corrections), inventory (correction movements), commission (hold flags), audit | change deal or obligation status directly |
| compliance | fraud_flags, document reviews | all modules (read) | |
| notifications | notifications | email provider | |
| admin | admin_actions, staff_conflicts, release_gate_signoffs | the other modules' service interfaces; eligibility checks (§5.4) | bypass the services to write tables, or relax an eligibility rule |
| audit | audit_logs | | allow update or delete |
| reporting | read-only views | all modules (read) | write anything |

Module boundaries are enforced with ESLint import rules (`eslint-plugin-boundaries`). That's how "settlements and commission can't import the gateway SDK" is enforced.

### 16.4 Data flows (key)
1. **Collection to inventory:** `collection_record` confirmed, then an `inventory_movement(receipt)`, then the lot quantity increases.
2. **Deal acceptance:** an atomic transaction that adds the `deal_confirmation`, adds `inventory_movements(reserve)`, updates the deal status, writes the audit log, and enqueues notifications.
3. **Dispatch, receipt and determination:** dispatch writes the `dispatch` movement. Receipt evaluates the tolerance rule. A determination (§9.4) posts the accruals on both sides inside `post_determination`.
4. **Course payment:** webhook, then `gateway_webhook_events` (deduplicated), then a job, then `course_payment_transactions`, then the enrollment is activated.
5. **Commission collection:** Finance records a `commission_payment` against the bank reference, a different user verifies it, and each allocation writes exactly one ledger entry (R3).
6. **Collection correction:** an approved dispute resolution writes the superseding record, the correction movements (with provenance) or a collection loss, and the audit log, in one transaction (§10.5).

### 16.5 Authentication strategy
- Email and password with **argon2id** hashing. Minimum 10 characters, and passwords are checked against a breached-password list (k-anonymity HIBP API, optional).
- Email verification is required before any write action except profile completion.
- **Tokens**
  - Access JWT lasts 10 minutes. It's signed with a key from an asymmetric pair (EdDSA) and carries `sub`, `sid` and a role version. The org is **not** trusted from the token alone; it's checked against membership.
  - The refresh token is opaque and random. Only its hash is stored in `user_sessions`. It lives in a `Secure; HttpOnly; SameSite=Strict` cookie scoped to the API. It's rotated on every use, and **reuse detection revokes the whole session family**.
- **Lockout:** 5 failed logins trigger exponential backoff, plus an email alert.
- **COSMY staff:** mandatory TOTP 2FA, with recovery codes stored hashed. Admin sessions last at most 8 hours, and staff must re-authenticate (password plus TOTP) for maker-checker approvals, refunds, waivers and role changes.
- **Password reset:** single-use hashed token, 30 minutes. It revokes all sessions.
- **Org context:** the client sends `X-Org-Id`. The server verifies an active membership with the required permission on **every** request.

### 16.6 Authorization strategy
- **RBAC plus ownership plus state.** A NestJS guard checks `permission` (from role mappings that are seeded and versioned). A policy service checks `resource.org_id ∈ user's active memberships`, or a platform role, **and** that the requested state transition is allowed by the shared state-machine definition.
- **Repositories** require an `OrgScope` parameter. You can't fetch an org-owned row without it, which is enforced by the API design and lint.
- **Admin endpoints** live under `/api/v1/admin/*` with a separate guard that requires a platform role and 2FA-verified session. They aren't exposed in public OpenAPI docs.
- **Postgres RLS** as defence in depth: P1.

### 16.7 Security and privacy architecture (detail)

| Control | Design |
|---|---|
| Encryption in transit | TLS everywhere (HSTS on the web app and the API). DB connections over TLS |
| Encryption at rest | Provided by the managed DB and storage. **Field-level encryption** (AES-256-GCM, key kept in the env secret store) for PAN, Aadhaar (avoid collecting it; if it's needed, store only the last 4 digits) and bank details (P1) |
| Secrets | **[v3.2]** The provider's in-region secret manager and key service. No secrets in the repo. Gitleaks in CI. Rotate the gateway and DB keys every quarter, and immediately on staff exit |
| File uploads | §14 TM-T8 and TM-T9 |
| Rate limiting | Global 300 requests/min per user. Auth endpoints 10/min per IP. Certificate verification 30/min per IP |
| Audit logging | Fields: `id, occurred_at, actor_user_id, actor_platform_role, actor_org_id, action, resource_type, resource_id, before jsonb, after jsonb, reason, request_id, ip (truncated /24 for participants, full for admins), user_agent_hash, maker_checker_id`. The table is INSERT-only. Sensitive fields are redacted from before/after |
| Correcting records without erasing history | Business tables: a new version or superseding record with a reason. Ledger: reversing entries. Profiles: normal update, with before/after in the audit log |
| Error handling | Uniform `{error:{code, message, request_id, details}}`. No stack traces sent to clients. All 5xx logged in-region with PII scrubbing |
| Monitoring | **[v3.2]** In-region provider logging, metrics and alarms. An external error tracker (for example Sentry) only if it passes CORP-04, with PII scrubbing. Uptime checks on web, API `/health` and the webhook path. Alerts on webhook signature failures, payment mismatches, job failures, and 5xx rate |
| Backup and DR | **[v3.2]** The managed database's automated backups with point-in-time recovery on from go-live, kept in the Mumbai region. Weekly encrypted `pg_dump` to a separate backup account or vault **in India**. A disaster-recovery copy in India only: a second Indian region if the provider offers one, otherwise a separate account in Mumbai (verify under CORP-04). **Targets: RPO ≤ 24h (pilot), ≤ 5 min with PITR. RTO ≤ 4h.** Restore drill before launch and every month |
| Incident response | A runbook covering detection, triage (who is on call), containment (revoke sessions, rotate keys, disable a module with a feature flag), notification (counsel decides CERT-In, DPDP Board and affected users within the required time), and a post-mortem |
| Data retention | B22 (RECOMMENDED, G1; counsel and CA to validate). Financial and deal records: 8 years. KYC documents: life of the relationship plus 8 years. Collection evidence photos: 3 years. Session records: 90 days. Request logs: 180 days. Marketing consent: until withdrawn |
| Deletion | An erasure request anonymises personal fields (name, phone, email) where there's no legal duty to retain. Business and financial records are kept with a pseudonymised actor |
| Privacy notice and consent | Versioned notice. A `consents` table (user, purpose, notice_version, granted_at, withdrawn_at). Separate optional consent for marketing |

### 16.8 Payment gateway and webhook architecture
- Covered in §7.
- **Webhook endpoint** `POST /api/v1/webhooks/razorpay`:
  1. Read the raw body (body parser disabled for this route).
  2. Check the HMAC against the webhook secret. If it fails, return 400 and log a security event.
  3. Insert into `gateway_webhook_events` with ON CONFLICT (event_id) DO NOTHING.
  4. Enqueue the job and return 200 within about 100 ms.
  5. **Processing job:** re-fetch the payment or refund from the Razorpay API (so we never trust the payload alone), apply the state transition conditionally, and mark the event processed.
- Failures retry with backoff. After 5 failures, the job goes to the dead-letter queue and Finance is alerted.
- **Test mode and live mode keys are separate**, per environment.

### 16.9 Background jobs (pg-boss)

| Job | Schedule or trigger |
|---|---|
| process-webhook-event | on insert |
| reconcile-pending-course-payments | every 15 min (orders over 30 min old without capture) |
| nightly-payment-reconciliation | 02:00 IST |
| send-notification-email | on event, with retries |
| deal-version-expiry | every 15 min |
| confirmation-overdue (sets the flag and opens a `non_response` dispute; never changes deal status or accrues) | hourly |
| claim-window-close (closes windows, then runs the §9.7 completion check) | hourly |
| admin-action-escalation (escalation, expiry, external review, §11.19) | hourly |
| aggregator-notice-expiry (returns a dispute to `under_review` when P-06 passes) | hourly |
| integrity-R1-R5-D1-D3-mass-balance | nightly 03:00 IST |
| refund-and-credit-refund-ageing (P-17, 7 days in `processing`) | daily |
| founding-exception-deadline (B13: restrict after 60 days) | daily |
| commission-overdue-marking | daily 06:00 IST |
| document-expiry-check | daily |
| fraud-rule-checks (duplicate hash, GPS distance, related party) | on event |
| backup-export-verify | weekly |
| founding-certificate-due **[v3.2]** | daily (B13, §11.3) |
| dispute-evidence-overdue **[v3.2]** | hourly (P-05) |
| eway-bill-missing-queue **[v3.2]** | on dispatch (P-10) |
| certificate-pdf-render | on issue |

### 16.10 Storage strategy
- Every bucket is private.
- Object keys are `/{bucket}/{org_id}/{yyyy}/{uuid}.{ext}`. No user-supplied filenames go into keys.
- File metadata (hash, mime, size, uploader, purpose) is in a `files` table referenced by documents and evidence.
- Signed GET URLs last 5 minutes. Presigned PUT URLs last 10 minutes with fixed content-type and size.
- Certificates are rendered as PDFs and stored immutably (with a hash).

### 16.11 Environments, deployment and dev setup
- **Local:** Docker Compose (Postgres 16, MinIO, MailHog), seed script with **synthetic data only**, and Razorpay **test mode**.
- **Staging:** **[v3.2]** a separate account or project with the same provider, in the Mumbai region, using Razorpay test keys. **Production data is never copied into staging.** If UAT with real participants runs on staging (§19.3), G1 must be met first, staging gets production-grade access controls for the UAT window, and the real data is purged within 7 days of UAT sign-off.
- **Production:** separate account, keys and network. Only 2 named people have database access, with MFA.
- **Infrastructure as code** **[v3.2]**: the region, network, database, buckets, secrets and alarms are defined in code and reviewed, so the "India only" property is checkable.
- **CI (GitHub Actions):** typecheck, lint (including boundary rules), unit tests, integration tests (Postgres service container), `npm audit`, gitleaks, build. CI never holds production data.
- **CD:** merging to `main` deploys to staging and runs migrations (Prisma migrate deploy) before the API starts. Production deploys on a manual approval from a release tag.
- **Migrations:** forward-only, with backward-compatible changes (expand/contract).
- **Rollback:** redeploy the previous container image. Migrations are always backward-compatible, so code can roll back without a database rollback. Feature flags (versioned settings) let us switch off Academy checkout or deal creation instantly.

### 16.12 Pilot-scale cost assumptions **[v3.2]**

The v3 figures were for Vercel, Render and Supabase and no longer apply. **The cost table must be re-priced once the provider is chosen under CORP-04.** I haven't priced any provider for v3.2. Items to price: two or three small containers (web, API, worker) for production and one set for staging; a small managed PostgreSQL instance with PITR and backup retention; object storage and request costs; load balancer and WAF; secret manager; logs and metrics; transactional email; the in-India backup copy; Razorpay fees on Academy payments (verify the current rate and GST on fees). Expect the total to be higher than the v3 estimate, mainly because of the load balancer, WAF and PITR.


### 16.13 Entity relationships (core)

```mermaid
erDiagram
  users ||--o{ user_sessions : has
  users ||--o{ organization_members : "member of"
  organizations ||--o{ organization_members : has
  organizations ||--o{ sites : has
  organizations ||--o{ documents : uploads
  organizations ||--o{ organization_verifications : "reviewed in"
  organizations ||--o| generators : "profile"
  organizations ||--o| aggregators : "profile"
  organizations ||--o| buyers : "profile"
  users ||--o{ aggregator_applications : submits
  organizations ||--o{ aggregator_applications : "for"
  academy_courses ||--o{ academy_modules : has
  academy_modules ||--o{ academy_lessons : has
  academy_lessons ||--o{ academy_quizzes : has
  academy_quizzes ||--o{ academy_questions : bank
  users ||--o{ academy_enrollments : enrolls
  academy_courses ||--o{ academy_enrollments : "for"
  academy_enrollments ||--o{ academy_lesson_progress : tracks
  academy_enrollments ||--o{ academy_quiz_attempts : has
  academy_enrollments ||--o| academy_certificates : earns
  academy_enrollments ||--o{ course_payment_orders : "paid by"
  course_payment_orders ||--o{ course_payment_transactions : has
  course_payment_transactions ||--o{ course_payment_refunds : has
  organizations ||--o{ collection_requests : "generator raises"
  sites ||--o{ collection_requests : at
  collection_requests ||--o{ collection_assignments : has
  collection_assignments ||--o{ collection_records : produces
  collection_records ||--o{ collection_evidence : has
  organizations ||--o{ storage_locations : owns
  storage_locations ||--o{ inventory_lots : holds
  inventory_lots ||--o{ inventory_movements : ledger
  collection_records ||--o{ inventory_movements : "receipt source"
  inventory_lots ||--o{ marketplace_offers : "offered as"
  deal_passes ||--o{ deal_versions : versions
  deal_versions ||--o{ deal_confirmations : confirmations
  deal_passes ||--o{ deal_items : allocations
  inventory_lots ||--o{ deal_items : "allocated from"
  deal_passes ||--o{ offline_settlement_records : settlement
  collection_records ||--o{ offline_settlement_records : "generator payout"
  commission_rules ||--o{ deal_versions : "snapshotted on"
  deal_passes ||--o{ deal_quantity_determinations : "determined by"
  deal_passes ||--|{ commission_obligations : "buyer side, seller side"
  commission_obligations ||--o{ commission_ledger : entries
  commission_invoices ||--o{ commission_invoice_lines : has
  commission_invoice_lines ||--o{ commission_payment_allocations : receives
  commission_payments ||--o{ commission_payment_allocations : allocated
  deal_passes ||--o{ disputes : "may have"
  disputes ||--o{ dispute_evidence : has
  users ||--o{ audit_logs : actor
  users ||--o{ admin_actions : "maker/checker"
```

---

## 17. Admin dashboard, reports and analytics

**Layout:** `/admin` is in the same web app, with a left navigation that shows only the sections the staff role allows. A role badge and a 2FA session indicator sit at the top. A **maker-checker inbox** sits at the top of the navigation, with a count of items awaiting *my* approval. I can't approve items I raised myself or am conflicted on (§5.4, §5.5).

| Section | What's in it | Sensitive actions (permission + reason + confirmation + audit, and a checker where marked ✔✔) |
|---|---|---|
| Overview | Queues (verification, applications, disputes, fraud flags, payment mismatches, overdue commission, escalated actions, invoice corrections pending, claim windows closing), plus today's collections and deals | — |
| Users | Search, view (PII masked), sessions, lock and unlock | Suspend or reinstate. Reveal PII (reason) |
| Organizations and verification | Queue with documents side by side, a checklist (GSTIN portal check, FSSAI FoSCoS check, name match, phone call), duplicate-identity flags | Verify, reject, request info, restrict, suspend. Change owner ✔✔ |
| Aggregator applications | Application, certificate, documents, flags, history | Approve ✔✔. Reject (reason code). Restrict, suspend, reinstate capability ✔✔ |
| Academy: courses | Course, module and lesson editor, question bank, preview | Publish course. Price change ✔✔ |
| Academy: enrollments | Search, progress, attempts | Suspend or reactivate (reason). Reset an attempt (reason) |
| Payment reconciliation | Orders by status, mismatches, pending > 30 min, gateway IDs, a "Re-fetch from gateway" button | Resolve mismatch ✔✔ |
| Refunds | Requests, approvals, processing ageing | Approve refund ✔✔. Cancel refund ✔✔ |
| Certificates | Search by code or name, status | Revoke ✔✔ |
| Collections monitor | Map or list by status, GPS and hash flags, disputed collections, collection corrections and losses | — (read-only, except dispute handling) |
| Inventory monitor | Lots, mass balance (with correction and loss lines shown separately), adjustment requests | Approve adjustment above P-08 ✔✔ |
| Deals monitor | DealPasses by status, overdue confirmations, claim windows and waivers, version and determination history, contact-reveal log | — (determinations only through disputes) |
| Commission configuration | Rules by side and scope with effective dates | Create or change rule ✔✔ |
| Commission ledger | Ledger per org or deal, LB and IB side by side, R1–R5 status, ageing | Correct, waive, reverse, write off ✔✔ (Director above B9) |
| Commission invoices and payments | Invoice records, credit notes, supplementary lines, payments, allocations, credit refunds | Cancel invoice ✔✔. Verify payment (verifier ≠ recorder). Reverse allocation ✔✔. Credit refund ✔✔ |
| Invoice corrections pending | Obligations flagged `invoice_correction_required` | Issue the credit note or supplementary line |
| Escalated actions | `escalated` and `external_review_required` actions, with the eligible but unavailable approvers | Appoint a temporary reviewer ✔✔ |
| Overdue commission | Ageing buckets, reminder log | Restrict org (reason) |
| Disputes | Queue, SLA timer, evidence thread, aggregator treatment notices, appeal deadlines | Propose and resolve ✔✔ (every outcome). Appeal decisions (uninvolved decider) |
| Fraud alerts | Flags by rule and severity | Dismiss (reason), action |
| Compliance documents | Expiring and expired, document access log | View document (reason) |
| Audit logs | Search by actor, resource, time; export | Read-only. Exports are logged |
| Reports | See below | Export (logged) |
| System settings | Thresholds, document types, tolerance, cooldowns, feature flags | Sensitive keys ✔✔ |
| Staff and roles | COSMY staff, roles, 2FA status, conflicts register, temporary reviewers | Grant role ✔✔ (a different Super Admin or Independent Reviewer) |
| Release gates | G0–G3 checklists and sign-offs | Record sign-off |

**Reports (P0 = simple tables plus CSV; charts are P1).** Each report shows its **financial category label** in the header.

| Report | Category | Pri |
|---|---|---|
| Generators registered vs verified (by district) | Operations | P0 |
| Active aggregators, applications by status | Operations | P0 |
| Academy enrolments, completions, pass rate | Academy | P0 |
| **Academy gross revenue / refunds / gateway fees / net settlement** | **A: COSMY revenue** | P0 |
| Payment gateway reconciliation (our records vs gateway) | A | P0 |
| Collections: kg by period, district and aggregator. Dispute rate | Operations | P0 |
| Collection corrections and losses (by aggregator, record, lot, reason) | Operations | P0 |
| UCO quality distribution (FFA, moisture, TPC) | Operations | P1 |
| Inventory by lot (mass balance) | Operations | P0 |
| Buyer demand (requirements) | Marketplace | P1 |
| **Gross deal value facilitated** (*not COSMY revenue*), completed deals (completion as defined by B27) | **B: facilitated value** | P0 |
| Disputes by type, status and ageing | Risk | P0 |
| **Buyer commission receivables / seller commission receivables** | **C** | P0 |
| **Commission collected / outstanding / collection rate / overdue ageing** | **C: COSMY revenue (on collection)** | P0 |
| Commission reconciliation (R1–R5), unapplied receipts, credit balances and credit refunds, cancelled invoices, write-offs | C | P0 (write-offs when shipped) |
| Revenue by region (Academy net + commission collected) | A + C | P1 |
| Fraud flags by rule | Risk | P0 |
| Platform activity (logins, active orgs) | Operations | P1 |

---

## 18. UI/UX page plan

**Principles**
- Mobile-first, large tap targets, plain English (Marathi and Hindi in P1).
- One primary action per screen.
- Status chips with consistent colours and words.
- Money is always shown as "₹1,23,456.00" (Indian grouping), and quantities as "kg".
- The financial category label is always visible near any amount.
- No decorative clutter.

**Global states**
- **Loading:** skeleton rows. A collection record submits with a progress bar, and the form stays filled if the network drops (a draft is saved locally and the idempotency key is reused on retry).
- **Empty:** explains the next step, for example "No collection requests yet. Request your first pickup."
- **Error:** plain message, a retry button, and the request ID for support.
- **Offline:** a banner saying "You're offline. Your entry is saved on this device and will submit when you reconnect" (collection record only).

**Status labels (examples):** Pending review · Verified · Action needed · Scheduled · Collected · Confirmed · Disputed · Accepted · Dispatched · Received · Quantity final · Completed · Settlement reported · Settlement confirmed · Settlement contested · Commission due · Overdue · Paid.

**Three badges (§9.2).** Every deal page shows "Deal: …", "Settlement (offline, between parties): …" and "COSMY commission, your side: …" as separate badges with fixed labels. There's no combined "fully paid" indicator anywhere.

| Area | Pages | Notes |
|---|---|---|
| **Public website** | Home · How it works · For generators · For aggregators · For buyers · Aggregator Academy (catalogue) · Course details · About COSMY · Contact (with grievance officer) · Terms · Privacy · Refund & cancellation · Academy terms · Certificate verification | Course details show the total price including taxes, syllabus, duration, requirements, the refund policy link, and the "not a government licence" statement. These pages are required for gateway activation |
| **Auth** | Register · Login · Verify email · (OTP, P1) · Forgot / reset password · 2FA (staff) · Organization setup wizard (type, then details, then sites, then documents, then agreement) | Show the wizard's progress |
| **Generator** | Overview (next pickup, last 5 collections, action-needed items) · Collection requests (new, list) · Schedule · Collection history (confirm or dispute) · Deal records (only if B18 is approved) · Offline settlement records (payouts from the aggregator) · Documents · Profile and sites · Disposal register export | "Confirm 36.8 kg collected?" with the photo shown, and two big buttons: Confirm / Report a problem |
| **Aggregator** | Overview · Academy status · Application status · Generators (linked sites) · Collection requests (accept, decline, schedule) · Assignments (agent view: today's jobs, record collection) · Inventory (lots, movements) · Lots · Offers · Deals (DealPass list and detail with version history) · Commission ledger · Documents · Team · Reports | The agent sees a **very small UI**: today's jobs, navigate, record collection, done |
| **Buyer** | Overview · UCO requirements (P1) · Available offers · Deals and DealPass · Offline settlement records · Commission ledger · Documents · Reports | Offer cards are masked until acceptance |
| **Academy** | Catalogue · Course learning interface (module list, lesson, progress bar) · Quizzes and assessment (timer, one question per screen on mobile) · Certificates · Payment history and receipts · Aggregator application | Lesson pages keep the position. Attempts remaining are shown |
| **Admin** | §17 | Desktop-first, but usable on a tablet |

**Critical confirmation dialogs** (each shows a summary and needs an explicit tick or button text that names the action):
1. **Accept DealPass terms:** shows the version number, quantity, price, value, both commission lines ("estimated"), the offline settlement notice and the agreement link. Button: "I accept these terms on behalf of {Org}".
2. **Record received quantity:** "Record received quantity. If it's within the agreed tolerance of the dispatched quantity, it sets the final quantity used for COSMY commission. Otherwise a quantity review opens."
3. **Report settlement:** "You're declaring that ₹X was paid outside COSMY. COSMY doesn't verify or hold these funds."
4. **Submit collection record:** shows kg (and litres) and the photo.
5. **Admin actions:** approve aggregator, refund, waive, reverse, change a rule. Each needs a reason field, a 2FA re-prompt, and a note that a checker is required.
6. **Cancel deal**, and **request an inventory adjustment**.
7. **[v3] Waive the claim window:** "You're confirming, for {Org}, that you won't raise any further quantity, quality or non-delivery claim on this deal. This can't be undone. The deal completes when both parties have waived." It shows the determination (kg, price) and the remaining days of the window. Button: "Waive the claim window for {Org}".
8. **[v3] Respond to an aggregator treatment notice:** shows the proposed lot or loss, the quantity, the reason and the evidence, with three choices: accept, propose another lot (with evidence), or contest.

---

## 19. Release plan

### 19.1 Scope

**Release A: Operational Pilot (invite-only)**
- Foundation: auth with staff 2FA, the policy layer, audit, idempotency, files, maker-checker framework, lifecycle engine
- Organizations, verification (configurable checklists), and founding-aggregator exceptions (B13)
- Collections with evidence, confirmations, disputes, routing and the disposal export
- Inventory: lots, movements, receive, reserve, dispatch, return, adjustments with approval, quarantine
- Offers, DealPass (versions, accept, dispatch, receive, determinations, quality, amendments), offline settlement records
- Commission: rules, obligations, ledger, invoices (recorded) with credit notes, supplementary lines and cancellation, payments with verification, allocations and reversals, corrections, waivers, reversals, credit refunds, the R1–R5 integrity job
- Determinations with D1–D4, claim windows and waivers, the completion check (B27 setting)
- Collection corrections with provenance, aggregator notices, collection losses
- Maker-checker with the eligibility matrix, conflicts, escalation, Independent Reviewer and Director roles
- Disputes with appeal
- Essential admin queues, plus 6 essential reports (verification, collections, inventory mass balance, gross deal value facilitated, commission receivables and collection, disputes)

**Deferred within Release A** (P1, to protect the schedule without weakening controls): lot merge, split and transfer; write-offs and write-off reversals (until they ship, nothing can be written off); charts; most fraud analytics except the hash, related-party and duplicate-identity flags; extra exports. **[v3]** v2 also deferred "partial waivers above the threshold (manual director sign-off instead)". That conflicts with v2.1 C6 (the Director approval is part of the in-app workflow, with no offline bypass), so it's no longer deferred (§22.4, item K5).

**Release B: Academy Pilot**
- Course catalogue, terms versions with counsel gating, Razorpay checkout and verification, webhooks, reconciliation, duplicates, refunds
- Learning progress, quizzes and assessment, certificates and the verification page
- Aggregator application, document review, approval through a capability grant
- Academy admin, plus the public policy pages that the gateway needs

### 19.2 Effort and feasibility (honest)

Revised in v2.1 C11: the corrections add coverage and credit notes, supplementary lines, eligibility and escalation, return outcomes, claim windows and the refund model. v3 adds claim waivers, collection-correction provenance and notices, invoice cancellation and credit refunds. I've estimated the v3 additions at about **2 developer-days** (an estimate, not measured).

| | Release A | Release B | Total |
|---|---|---|---|
| Estimated developer-days (including tests) | about 30 (v2.1) + about 2 (v3) + about 4 (v3.2 audit fixes, including India-only hosting) = **about 36** | about 13.5 | about 49.5 |

| Team | Release A (target → with 20% contingency) | Release B (after A) | Within 15 working days? |
|---|---|---|---|
| 1 developer | 42–45 → up to about 54 days | +15–18 | No |
| 2 developers | 22–23 → up to about 28 | +8–9 | No |
| **2 developers + QA** | **19–20 → up to about 24** | +7–8 | **No** |
| **3 developers + QA** | **16–17 → up to about 20** | about days 18–22, partly in parallel | **[v3.2] No, not without moving scope to P1.** 16–17 days is the target |
| Any team, 10 days | No | No | 10 days isn't realistic at the required control level |

**15 days is a conditional target for a tightly controlled, invite-only pilot. It isn't a committed date.** The estimates assume developers who already know the stack, decisions made on time, and no major scope changes.

### 19.3 Release A sequence (target plan for 3 developers + QA)

v2's table had two developers and QA. v3 adds a third developer (Dev C), who takes the v2.1 and v3 control work. Days are targets, not commitments. **[v3.2]** The v3.2 additions add about 1–2 days to this sequence: in-region infrastructure as code on days 1–2 (Dev C), and the settings history, founding-certificate job, e-way bill mode and internal obligations alongside the related modules. Treat every day number below as about 1–2 days later.

| Day | Dev A (backend) | Dev B (frontend) | Dev C (controls) | QA | Exit criterion |
|---|---|---|---|---|---|
| 1 | Repo, CI, environments, lifecycle engine skeleton generated from §11, Prisma schema | App shell, auth pages | admin_actions lifecycle (§11.19), eligibility service, staff_conflicts | Test harness. Transition test generator from §19 | CI green, staging live |
| 2 | Auth, sessions, staff TOTP, policy guard, audit, idempotency | Auth and 2FA UI, org wizard | Escalation job, Independent Reviewer and Director roles, gate sign-offs | Auth and lockout tests, MC tests | Cross-tenant sweep scaffold |
| 3 | Orgs, checklists, documents, files, verification | Wizard (documents, agreement), verification queue | Commission schema: ledger, coverage, releases, credit notes, lines | Upload abuse tests | Org verified end to end. **G0 decisions and v3 approval received** |
| 4 | Collections: request, route, accept, schedule, reassign, start, no-show | Generator and aggregator collection UI | `commission_post_entry()`, R1–R5 integrity job skeleton | Collection permission tests | |
| 5 | Records (idempotent), evidence, aggregator-confirm, confirm or dispute, voids, collection settlements | Agent mobile UI (camera, offline draft), confirm UI, disposal CSV | Collection corrections (ordinary and dispute), B25 window | Low-end Android tests | **A-M1: collection end to end** |
| 6 | Inventory: lots, movements, receive (confirmed only), adjustments, quarantine, concurrency | Inventory UI | Correction movements with provenance, collection losses, aggregator notices | Parallel-reservation test, XLOT tests | No negative stock (proven by test) |
| 7 | Offers, deals: propose, counter, accept (atomic reserve), obligations `pending`, related-party block | Marketplace, DealPass detail, accept dialog | `post_determination` with D1–D4, stale handling | Version-conflict tests, CON tests | |
| 8 | Dispatch, receive, tolerance, quantity dispute and provisional determination, quantity confirm, quality, amendments, cancel | Dispatch, receive, quality and amendment UI | Outcome table (returns, price adjustments), claim window, waivers, completion check (B27 setting) | Determination tests S1–S3, OUT, CLM | |
| 9 | Accrual on determination, corrections, waivers, reversals | Participant commission pages, three badges | Invoice draft, issue, supplementary lines, credit notes, cancellation | Golden calculation tests, FIN-01 to FIN-08 | **A-M2: deal end to end** to `quantity_final` with accrual |
| 10 | Payments (record, verify, allocate, reverse), credit balance, overdue job | Finance admin UI | Credit refunds, reallocation, invoice-correction queue | FIN-09 to FIN-26 | |
| 11 | Disputes with appeal, resolution execution in one transaction, SLA jobs | Disputes UI (party and admin), notice response | Appeal guard, appeal windows, mutual-agreement withdrawal | Scenario tests S4–S8 | **A-M3: dispute → determination → ledger** |
| 12 | Reports, settings, feature flags | Admin overview, reports, public basics | Integrity job complete (R1–R5, D1–D3, mass balance) | Full regression | **Feature freeze** |
| 13 | Security pass, production environment, **backup restore drill** | Fixes, empty, loading and error states | Fixes | Security suite (cross-tenant on every endpoint) | Zero open P0 bugs. R1–R5 and D2 green |
| 14 | UAT support | UAT fixes | UAT fixes | UAT with invited participants (after G1) | COSMY UAT sign-off |
| 15 | Production deploy, go/no-go | Onboarding | Monitoring | Production smoke tests | **Release A live (invite-only)** if G2 is signed |

### 19.4 Release B sequence

With 3 developers + QA, Dev C can start step B1 after the Release A feature freeze, so Release B ends about days 16–20. With 2 developers + QA, it runs about days 21–28. The "Day" column below is the v2 sequence for a team that starts after Release A.

| Day | Work | Exit criterion |
|---|---|---|
| 16 | Courses, modules, lessons, terms versions (counsel gate), progress rules | Course playable on staging |
| 17 | Quiz engine (server scoring, snapshots, attempts, cooldown), certificate issue and PDF, verification page | Certificate verifies publicly |
| 18 | Checkout, verify endpoint, webhook (raw-body HMAC, deduplication, purpose tag), reconciliation job, duplicate capture | Webhook spoof, replay and mismatch tests pass in Razorpay test mode |
| 19 | Refunds (the §8.5 model: full and partial, cancellation, restoration), payment disputes and chargebacks, Academy admin | REF-01 to REF-10 and TXN-01 pass in test mode |
| 20 | Aggregator application (certificate prerequisite), review, capability grant | **B-M1: pay → learn → pass → certificate → apply → approve** |
| 21 | Security and regression, public policy pages, live keys (if activated), ₹1 live test then refund | Live webhook received and verified |
| 22 | UAT with 3–5 students, production deploy | **Release B live** |

### 19.5 External dependencies and gates

**Absolute gates (from v2.1 C11).** None can be waived. If a gate fails, **the date moves**. No P0 control is removed or deferred to meet a date.

| Gate | When (3 developers + QA plan) | Pass condition | If it fails |
|---|---|---|---|
| G0 checklist | Day 3 | Every G0 item in §3.5 signed, including CORP-02, CORP-03 and the CORP-04 provider verification | Start slips day for day |
| v3.2 baseline approved | Day 3 | This document approved by the company approvers | Coding of affected modules waits |
| Feature freeze | Day 12 | Every Release A P0 feature complete, with tests | Launch moves. No P0 scope cut |
| G1 | Before UAT with real participants (day 13) | B20, B22, G1-L | UAT uses synthetic data only. Launch moves |
| Quality and security gate | Day 13 | Zero open P0 bugs. Cross-tenant and security suites green. **Restore drill passed.** R1–R5 and D2 green | Launch moves |
| UAT sign-off | Day 14 | COSMY sign-off on the UAT script | Launch moves |
| G2 | Before go-live | Every G2 item in §3 met, recorded in `release_gate_signoffs` | Launch moves |
| G3 (Release B) | Before live payments | Every G3 item met, live webhook verified | Release B moves. Release A is unaffected |

**External dependencies (owned by COSMY; start now)**

| Dependency | Needed for | By |
|---|---|---|
| G0 decisions (B1, B5, B6, B7 rule, B9 model, B10, B13, B16, B17 roles, B18, B23, B24, B25, B27, P-06, P-07), CORP-02 draft, CORP-03 roles, CORP-04 provider verification | Release A build | Day 3 |
| **[v3.2]** CORP-04 hosting contract and data-processing terms | Any real data (G1) | Day 12 |
| **[v3.2]** CORP-01 entity evidence (including whether COSMY Aggregation is a separate entity) | Contracts, invoices, go-live (G2) | Day 8 |
| Commission rates and terms (B2, B3, B4, B8, B9 amount), B26 entity | A configuration and agreements | Day 8 |
| Counsel-confirmed checklists (B14, B15) and participant agreements (G2-L1) | A production approvals and go-live | Day 12 |
| CA sign-off on invoices, GST fields and the §9.10 treatments (G2-L2, G2-L3) | A go-live | Day 12 |
| Named staff including an Independent Reviewer (B17) and founding aggregator names (B13) | A UAT | Day 10 |
| Privacy notice (G1-L), B20, B22 | Any real data | Day 12 |
| Razorpay merchant activation, dedicated Academy scope, entity (B21) | B go-live | Start **now** |
| Course content and a question bank of at least 40 questions | B build | Before step B1 |
| Counsel-approved course terms and refund policy (B12, G3-L1), price and tax (B11, G3-L2) | B go-live | Before step B4 |

### 19.6 Acceptance criteria

**Release A go-live requires all of the following:**
1. A user from another org can't read or change any org-owned resource (automated sweep across every endpoint is green).
2. UPDATE and DELETE on every append-only table fail under the app role.
3. A parallel test of two buyers reserving the last stock shows exactly one success and no negative inventory.
4. No accrual exists without a determination. Every admin determination has evidence refs and a checker who isn't the maker.
5. R1–R5 hold for every obligation and payment in the nightly integrity job and in the financial test suite, with zero differences. D1–D3 hold for every deal.
6. The offline-settlement label is present on every settlement view and statement. There's no gateway code path from settlements or commission (lint rule passes).
7. Restore drill completed within the RTO. Staff 2FA is enforced. An Independent Reviewer is named and active.
8. Counsel-confirmed checklists and agreements are active. The CA has signed off sample invoices.
9. UAT sign-off by COSMY.
10. G1 was met before any real participant data was loaded, and G2 is signed in `release_gate_signoffs`.
11. The completion guard matches the B27 decision (CMP tests), and claim-window, correction and eligibility suites (CLM, XLOT, MC) are green.

**Release B go-live requires:**
1. Webhook spoof, replay and mismatch tests pass, and no enrollment is `active` without a captured, matched payment (integrity job).
2. Quiz responses contain no answers (schema test).
3. The §8.5 refund, chargeback, suspension, restoration and revocation model works end to end (REF-01 to REF-10, TXN-01).
4. Terms and refund versions are counsel-approved.
5. The live webhook has been verified.
6. Aggregator approval happens only through a capability grant (test).
7. G3 is signed in `release_gate_signoffs`.

### 19.7 Pilot success metrics
(First 6 weeks; targets for COSMY to confirm.)

| Area | Metric | Target |
|---|---|---|
| Adoption | Verified generators / approved aggregators / verified buyers | ≥ 20 / ≥ 2 / ≥ 2 |
| Operations | Confirmed collections. Median request-to-collection time | ≥ 60. ≤ 48h |
| Deals | DealPasses reaching `quantity_final` | ≥ 5 |
| Integrity | Inventory, R1–R5 or D1–D3 integrity failures. Enrollments active without a captured payment | **0**. **0** |
| Finance | Commission accrued correctly (spot check) / commission collection rate within 30 days | 100% / tracked (baseline) |
| Academy | Paid enrollments / completion rate | ≥ 10 / ≥ 60% |
| Risk | Dispute rate. Unresolved disputes over SLA | ≤ 5%. 0 |
| Security | P0 security incidents | 0 |
| Usability | Generator confirmation on time (within 48h) | ≥ 80% |

Release B adds: payment-verification failures = 0, reconciliation differences = 0, refund turnaround ≤ 5 working days.

### 19.8 Demo and seed data
- A **staging-only** seed with 10 generators (Aurangabad pincodes), 2 aggregators (including "COSMY Aggregation"), 2 buyers, 1 course with 3 modules and a 20-question bank, sample lots, deals in every state, and disputes.
- Production starts empty except for roles, settings, and COSMY staff accounts.


### 19.9 Implementation guardrails [v3.2]

These bind the implementation specification and every developer, human or AI.
1. Keep the v3 architecture (modular monolith, Next.js + NestJS + PostgreSQL) unless a formal architecture change is approved. Production hosting is India-only, Mumbai region (B23).
2. Build the three money categories separately: Academy gateway receipts; buyer–seller offline settlement reports; COSMY commission receivables and payments (§7).
3. Never route, hold, escrow or wallet buyer–seller settlement funds through COSMY (CR4).
4. Money is integer paise; quantities are `NUMERIC(14,3)` kg (§0.2).
5. Financial and deal ledgers are append-only. Corrections use reversals, superseding records and linked evidence (CR7).
6. Organization-level authorization is enforced on the server for every endpoint. Hiding something in the client isn't authorization (§5.1).
7. COSMY Aggregation stays isolated from operator permissions and conflict-sensitive approvals (§5.5); its own obligations are `internal` (§9.10).
8. Counterparty contact details are never revealed before both owners accept the current DealPass (B20).
9. Never auto-confirm collection records, auto-release reservations, auto-reject disputes for late evidence, or auto-decide a case because a response deadline passed.
10. Every threshold, rate, window, density and course parameter is a versioned setting with an effective date and maker-checker approval (§3.3).
11. **Real participant data (PAN, GSTIN, bank or identity records) never enters a development or CI environment, before or after G1.** Development uses synthetic data only. After G1, real data may exist only in production, and in staging only for a UAT window under production-grade controls, purged within 7 days of sign-off (§16.11). (v3.1 guardrail 11 said "before G1", which implied the opposite afterwards; audit AUD-16.)
12. No code, migrations or scaffolding until the v3.2 baseline approval and the G0 checklist are recorded (§3.5).

---

## 20. Testing and acceptance

### 20.1 Test layers and gates
- **Unit:** state machines, commission, money and quantity utilities, quiz scoring.
- **Integration:** API plus a real Postgres in CI.
- **E2E:** Playwright on the 3 core journeys, at mobile viewport.
- **Security suite:** automated cross-tenant and permission sweep.
- **Manual:** exploratory and device testing.
- **Lifecycle tests** are generated from §11, so every allowed transition succeeds with the right actor, and every disallowed transition or wrong actor is rejected with 409 or 403.
- **Gate:** every P0 test must pass before go-live.

### 20.2 Functional
| ID | Case | Expected result |
|---|---|---|
| F-01 | Register with an existing email | Generic success message. No second account. Email to the existing owner |
| F-02 | Unverified org tries to create a collection request | 422 `ORG_NOT_VERIFIED` |
| F-03 | Owner invites staff. Invite used after 7 days | Rejected as expired |
| F-04 | Checkout on a published course | Order created with the **DB price**. Enrollment `pending_payment` |
| F-05 | Verified capture via webhook | Enrollment `active` exactly once. Receipt available |
| F-06 | Lesson "mark complete" before the minimum time | Rejected. Not completed |
| F-07 | Quiz: 4th attempt when max = 3 | 422 `ATTEMPTS_EXCEEDED` |
| F-08 | Pass the final assessment with all required lessons complete | Certificate issued. Code verifies publicly as "Valid" |
| F-09 | Certificate holder submits an aggregator application | `submitted`. Aggregator capability still `applicant` |
| F-10 | Maker approves the application, and the same user tries to check it | Blocked (maker = checker) |
| F-11 | Checker approves | Capability `approved`. Aggregator dashboard accessible |
| F-12 | Agent submits a collection record twice (same idempotency key) | One record. Second call returns the same response |
| F-13 | Generator confirms the collection | Request `confirmed`. Lot can receive it |
| F-14 | Receive the same collection record into two lots | Second attempt fails (unique receipt) |
| F-15 | DealPass counter, then accept the older version | 409 `VERSION_CONFLICT` |
| F-16 | Both accept | Stock reserved. Contacts revealed. Status `accepted` |
| F-17 | `POST /deals/{id}/receive`: 1000 kg dispatched, 998 kg received (tolerance 0.5%) | `tolerance_rule` determination at 998. Commission accrues on 998 |
| F-18 | `POST /deals/{id}/receive`: 1000 dispatched, 900 received, B6 = no | Auto-dispute. No accrual |
| F-19 | Settlement reported by the buyer only | Status "Reported by buyer". Not "confirmed" |
| F-20 | Dispute raised on a deal | History preserved. `dispute_hold` set on the deal (and on obligations if it affects commission). Obligation status and balance unchanged |

### 20.3 Security
| ID | Case | Expected result |
|---|---|---|
| S-01 | User from org A requests org B's deal, lot, document or collection by ID (every endpoint) | 403/404. Nothing leaked. Logged |
| S-02 | List endpoints with `?org_id=B` | The param is ignored. Only own-org data |
| S-03 | Body includes `role`, `status`, `price`, `commission`, `amount` on participant endpoints | 400 `UNKNOWN_FIELD`, or ignored where the field is server-owned |
| S-04 | Call `/admin/*` as a participant, or as staff without 2FA | 403 |
| S-05 | Webhook with an invalid signature | 400. No DB change. Security event logged |
| S-06 | Replay a valid webhook (same event ID) | 200. No second activation |
| S-07 | Webhook amount ≠ order amount | `mismatch_review`. Enrollment not activated. Finance alerted |
| S-08 | Client calls `/academy/payments/verify` with a forged signature | 400. Not activated |
| S-09 | Upload a .exe renamed .pdf, or an oversized file | Rejected by the magic-byte or size check |
| S-10 | SVG or HTML upload | Rejected (not on the allowlist) |
| S-11 | Refresh token reuse | Whole session family revoked. User must log in again |
| S-12 | 20 login attempts in one minute | 429, then lockout. Email alert |
| S-13 | Quiz API response inspection | No correct answers present |
| S-14 | Certificate code brute force (100 requests/min) | 429 after the limit |
| S-15 | XSS payload in a lesson body, org name, or dispute comment | Rendered inert (sanitized and escaped) |
| S-16 | Staff support user tries to waive commission | 403 |
| S-17 | Direct SQL UPDATE or DELETE on `commission_ledger`, `deal_versions` or `audit_logs` with the app role | Permission denied, or the trigger raises an exception |

### 20.4 Financial (base set)
| ID | Case | Expected result |
|---|---|---|
| M-01 | Commission: base ₹1,23,456.78, buyer 150 bps, seller 200 bps | Buyer ₹1,851.85, seller ₹2,469.14 (round half-up to paise). Golden test |
| M-02 | Base in paise with no floating point anywhere (property test over random inputs) | Exact integer results |
| M-03 | Partial refund ₹500 of ₹2,000, then a second refund ₹1,600 | Second refund rejected (exceeds the remainder of ₹1,500) |
| M-04 | Accrual triggered twice (retry) | One accrual (unique constraint) |
| M-05 | Re-determination after accrual | A reversal plus a new accrual (§9.4). The net equals the new value |
| M-06 | Waiver by maker without checker | Not applied. Pending admin_action |
| M-07 | Settlement reported ₹X by the buyer, contested by the seller with ₹Y | Record `contested`, a settlement dispute opens. Commission unaffected |
| M-08 | Commission payment allocated to two invoices beyond its amount | Rejected |
| M-09 | Nightly reconciliation finds a captured gateway payment with no enrollment activation | Alert, and the enrollment is auto-activated through the normal path. Logged |
| M-10 | Reports: gross deal value is not included in any revenue total | Verified by test |

### 20.5 Operational
| ID | Case | Expected result |
|---|---|---|
| O-01 | Network drops during collection submit, then retry | Exactly one record (idempotency) |
| O-02 | Two buyers accept deals on the last 500 kg at the same moment | One succeeds. The other gets 409 `INSUFFICIENT_QUANTITY`. Stock never goes negative |
| O-03 | Email provider down | Notification job retries with backoff. Dead-letter after 5 attempts. Admin alert. The business action has still succeeded |
| O-04 | Worker crash during webhook processing | Event reprocessed on restart. Idempotent outcome |
| O-05 | Restore last night's backup into a fresh project | App boots and integrity checks pass. Time recorded (within RTO) |
| O-06 | Deal confirmation overdue for P-03 days | `confirmation_overdue_at` flag set and a `non_response` dispute opened. No status change. Compliance notified |
| O-07 | Dispute SLA breached | Escalation notification to the Super Admin |
| O-08 | Nightly integrity check (ledger sums, mass balance, enrollment vs payment) | Report shows 0 violations, otherwise an alert |

### 20.6 Lifecycle, collection, determination, payment and Academy tests (from v2)

| ID | Case | Expected result |
|---|---|---|
| L-01 | For each lifecycle, try every (state, event) pair not in §11 | 409 INVALID_STATE_TRANSITION. Audit `*.transition_rejected` |
| L-02 | Write a status value not in the CHECK list directly in the DB | Constraint violation |
| C-01 | Generator silent after P-02 | `confirmation_overdue_at` set. Request stays `collected`. The lot can't receive it |
| C-02 | Receive an unconfirmed record into a lot | 422 RECORD_NOT_CONFIRMED |
| C-03 | Aggregator declines, then reroute | Request stays `requested`, with a new route row |
| Q-01 (S1) | Buyer records receipt, seller silent 7 days | Flag set, `non_response` dispute opened, **no ledger entries**. After an approved admin determination: one accrual per side |
| Q-02 (S1) | Determination proposed without evidence refs | 422. Can't be submitted |
| Q-03 (S1) | Outcome `insufficient_evidence` | No accrual. Obligation `pending`. Escalation to the Super Admin |
| Q-04 (S2) | 1000 kg dispatched, 998 received, tolerance 0.5% | `tolerance_rule` determination at 998. Accrual on 998 |
| Q-05 (S2) | 1000 dispatched, 900 received, B6 = yes | Provisional determination at 900 and a provisional accrual. Resolution at 950: reversal of 900, accrual of 950. Net accrual = 950 basis |
| Q-06 (S2) | Same, B6 = no | No accrual until resolution |
| Q-07 (S3) | Quantity final, quality disputed, then price reduced by an amendment | `price_adjustment` determination; reversal plus new accrual on both sides (net = the difference in base). `quality_status = adjusted` (aligned to OUT-02) |
| Q-08 (S3) | Goods rejected and fully returned | `return_in` into a quarantined lot, deal `voided`, re-post to 0 (aligned to OUT-05) |
| Q-09 (S4) | Dispute after dispatch, outcome not delivered | Deal `voided`, stock returned, obligations reversed (or never accrued) |
| Q-10 (S5) | Checker = maker | 403. Action stays `pending` (also MC-01) |
| Q-11 (S5) | Checker shares an org membership with a party | 403 CONFLICT_OF_INTEREST (also MC-02) |
| Q-12 (S5) | Appeal by the same party twice | Second appeal rejected (unique) |
| Q-13 (S5) | Appeal decided by the original checker | 403 (also MC-03) |
| Q-14 (S6) | Wrong rate corrected after the invoice was paid | Reversal plus correct accrual with a credit note. Credit balance shown. Cleared by reallocation (§9.9) or credit refund. R1–R5 hold |
| Q-15 (S7) | Full waiver on an issued invoice without a credit-note reference | 422 CREDIT_NOTE_REQUIRED |
| Q-16 (S8) | Seller pays, buyer disputes their own commission | Seller obligation `paid`. Buyer obligation has the hold and isn't marked overdue during the SLA |
| Q-17 (S8) | Later quantity reduction | Seller side re-posted (reversal plus smaller accrual, with a credit note) and shows a credit balance. R1–R5 hold |
| PAY-01 | Same obligation added to two invoices | Second add fails (partial unique) |
| PAY-02 | Allocation larger than the invoice line balance | Rejected |
| PAY-03 | Payment verified by the person who recorded it | CHECK violation / 403 |
| PAY-04 | Cheque reversal after allocation | One `reverse` allocation and one `payment_reversal` entry per allocation. Invoice reopens |
| A-01 | Webhook without `purpose_tag = academy` | Stored as `ignored`, alert raised, no state change |
| A-02 | Second capture for the same enrollment | `is_duplicate`, automatic refund request, enrollment unchanged |
| A-03 | Partial refunds totalling more than captured | Second refund rejected |
| A-04 | Gateway dispute event | Enrollment and certificate `suspended`, `status_before_suspension` stored. Public page shows "Suspended – under review" |
| A-05 | Checkout with unapproved terms (production configuration) | 422 TERMS_NOT_APPROVED |
| A-06 | Aggregator application without a certificate or exception | 422 |
| G-01 | Verify an org against a checklist with no counsel confirmation (production configuration) | 422 CHECKLIST_NOT_CONFIRMED |

### 20.7 Tests from the v2.1 corrections

| ID | Case | Expected result |
|---|---|---|
| FIN-01 | Replay the §9.8 worked example (accrual, invoice, payment, bounce, re-determination with one credit note, full payment) | Every step matches the table. R1–R5 hold after each step |
| FIN-02 | Partial payment on a line | IB and LB fall by the same amount. GST split per the proportional rule. R1–R5 hold |
| FIN-03 | Write-off of the remaining balance | `write_off` entry and write-off record. LB and IB both 0. Obligation `written_off` |
| FIN-04 | Waiver on an invoiced obligation, with a credit note | `waiver` covered by the credit note. R1 holds |
| FIN-05 | Upward re-determination on an invoiced obligation | Supplementary line covers the increase in the same transaction. R1 holds |
| FIN-06 | Credit balance refunded | `credit_refund` posted when marked paid. LB and IB back to 0 |
| FIN-07 | Unallocated receipt | R2 holds with `unallocated_paise`. Shown in "Unapplied receipts" |
| FIN-08 | Re-determination while a line is active and the credit note can't be issued yet | Entries uncovered, `invoice_correction_required` set. R1 holds |
| FIN-09 | Apply, then reverse an allocation | Both rows exist. R3 holds |
| FIN-10 | Reverse the same allocation twice | Second fails on UNIQUE(reverses_allocation_id) |
| FIN-11 | Reverse a reverse | Rejected |
| FIN-12 | Payment reversal with three allocations | Three reverse rows and three ledger entries, atomically |
| CON-01 | Two approved admin determinations for one deal at the same moment | Exactly one succeeds. The other is `stale`. One new accrual pair |
| CON-02 | Appeal decision and mutual agreement in parallel | One succeeds. The other gets 409 `STALE_DETERMINATION` or `APPEAL_PENDING` |
| CON-03 | Same admin action approved twice (double click, retry) | One determination (D4) |
| CON-04 | Nightly check finds a pointer that isn't the tip | Alert raised (never expected in tests) |
| CON-05 | New determination while an invoice line is active | Entries uncovered, flag set, R1 holds |
| OUT-01 to OUT-07 | One test per row of the §9.6 outcome table | Deal status, quality_status, determination chain, movements, settlement view and commission net all match the row |
| OUT-08 | Any transition out of `completed` | Rejected, except commission-only disputes |
| SEP-01 | Settlement confirmed, commission unpaid (B27 either way) | Deal can complete. Obligation `due` |
| SEP-02 | Commission paid, settlement contested | Obligation `paid`. Deal status unaffected under B27 = decouple; stays `quantity_final` under B27 = require |
| SEP-03 | Overdue commission | Existing deal transitions allowed. New `POST /deals` rejected `ORG_RESTRICTED` |
| SEP-04 | UI snapshot | Three separate badges. No combined status |
| MC-01 | Checker = maker | 403 |
| MC-02 | Checker is a member of a party | 403 CONFLICT_OF_INTEREST |
| MC-03 | Appeal decided by the original checker | 403 |
| MC-04 | Waiver above B9 without a Director | Not executed |
| MC-05 | Nobody eligible | `external_review_required`. Record unchanged |
| MC-06 | 48h with no decision | `escalated`, notifications sent, record unchanged |
| MC-07 | Temporary reviewer grant expires | Can no longer approve |
| COL-01 | Ordinary supersede after confirmation | 409 |
| COL-02 | Dispute-resolution correction without an approved action | Rejected by the CHECK |
| COL-03 | Dispute a confirmed record within / after B25 | Allowed / 422 CLAIM_WINDOW_CLOSED |
| COL-04 | Correction on a received record | Adjustment movement posted. Mass balance holds |
| COL-05 | Downward correction larger than available | No negative stock. Loss path with a flag |
| REF-01 to REF-10 | The ten refund and chargeback cases in §8.5 (partial keep / suspend, full approved then processed, failed then cancelled, cancel while processing, chargeback then refund request, chargeback won / lost, chargeback after refund, refund after completion) | As specified in §8.5 and §11.17 |
| GATE-01 | Production configuration without G2 sign-off, active checklists or named staff | Release A go-live flag refuses to turn on |
| GATE-02 | Production configuration without G3 sign-off, approved terms or live keys | Release B go-live flag refuses to turn on |

### 20.8 Tests added in v3

**Claim windows, waivers and appeal windows (clarification 1)**

| ID | Case | Expected result |
|---|---|---|
| CLM-01 | Quality accepted, no dispute, claim window still open | Deal stays `quantity_final` |
| CLM-02 | Same, after `claim_window_ends_at` | Deal `completed` (B27 = decouple). Under B27 = require, only if settlement is confirmed |
| CLM-03 | Both owners record `claim_waiver` on the current determination | Window treated as closed. Deal completes on the same event |
| CLM-04 | Only one party waives | Deal stays `quantity_final` until the window ends |
| CLM-05 | Waiver by a staff member without `deal:accept` | 403 |
| CLM-06 | Waiver attempt while a dispute is open, or before quality is accepted | 422 / 423 ON_HOLD |
| CLM-07 | A new determination is posted after one party waived | Old waiver ignored. Both must waive again |
| CLM-08 | Quality dispute after the window closed (or after both waivers) | 422 CLAIM_WINDOW_CLOSED |
| CLM-09 | Deal with no dispute ever raised | No appeal window exists. Completion depends only on (a)–(c) and (f) |
| CLM-10 | Dispute resolved 2 days before the window ends | Deal waits for `appeal_deadline` (10 days after resolution), then completes |
| CLM-11 | Appeal against a `tolerance_rule` or `mutual_agreement` determination | Rejected: no appealable dispute exists |
| CLM-12 | `claim_waiver_enabled = false` | 422 CLAIM_WAIVER_DISABLED |

**Cross-lot collection corrections (clarification 2)**

| ID | Case | Expected result |
|---|---|---|
| XLOT-01 | Downward correction, L1 has enough available | `adjust_loss` on L1, `correction_kind = same_lot`, provenance fields set |
| XLOT-02 | Downward correction, L1 short, L2 (same org) has stock, notice issued and window passed | Split: L1 to zero available, remainder on L2 with `cross_lot`, `correction_origin_lot_id = L1`, `collection_record_id = R` |
| XLOT-03 | Cross-lot proposal without an aggregator notice | 422 AGGREGATOR_NOTICE_REQUIRED |
| XLOT-04 | Cross-lot adjustment on another org's lot | Rejected by `inv_apply_movement()` |
| XLOT-05 | L2 at a different storage location without stock-count evidence | 422 |
| XLOT-06 | No lot has enough | `collection_losses` row, fraud flag, no movement, no negative stock |
| XLOT-07 | Upward correction proposed on L2 | Rejected: gains only on L1 |
| XLOT-08 | Traceability export after a cross-lot loss | L2's own source attribution unchanged; the correction is shown against R and both lots |
| XLOT-09 | Aggregator appeals the resolution | Appeal accepted within B10; decided by an uninvolved decider |
| XLOT-10 | Receipt of the superseding record R′ | Rejected: a record in the chain was already received |

**Commission reconciliation edge cases (clarification 3)**

| ID | Case | Expected result |
|---|---|---|
| FIN-13 | Cancel an issued invoice with no activity | Lines `released`, coverage released, `invoice_gst_reversal` posted, obligations `accrued`. R1 before and after holds |
| FIN-14 | Cancel an invoice with an active allocation, a credit note, a write-off or a credit refund | 409 INVOICE_HAS_ACTIVITY |
| FIN-15 | Reissue after cancellation | New line and `invoice_gst` cover the same entries. R1 holds |
| FIN-16 | Draft line removed | Line `released`. No coverage existed. R1 unaffected (drafts aren't active lines) |
| FIN-17 | One credit note covering a reversal and an accrual with the same tax treatment | Accepted |
| FIN-18 | Same, with different GST rates or supply types | 422 MIXED_TAX_TREATMENT. Separate credit note and supplementary line pass, and R1 holds |
| FIN-19 | Credit balance reallocated to another open line | Reverse, re-apply smaller, apply the rest elsewhere. R2, R3 and R1 hold for both obligations |
| FIN-20 | Credit refund approved but not paid | No ledger entry. IB unchanged |
| FIN-21 | Credit refund marked paid, then failed | `credit_refund` then `credit_refund_reversal`. Credit balance restored. R1 and R5 hold |
| FIN-22 | Retry a failed credit refund | Needs a new record and a new approval |
| FIN-23 | Cancel a paid credit refund | Rejected (only `failed` is possible) |
| FIN-24 | Write-off stores `accounting_treatment` and `gst_treatment` | Values present. Month-end export includes them |
| FIN-25 | Payment received after a write-off | Allocation rejected until the write-off is reversed (maker-checker). Then allocation succeeds and R1–R5 hold |
| FIN-26 | R5 recomputation including write-off reversals and credit-refund reversals | Matches LB_net |

**Completion policy (clarification 4, B27)**

| ID | Case | Expected result |
|---|---|---|
| CMP-01 | B27 = decouple: all conditions met, settlement `contested` | Deal `completed`. Settlement badge "Contested" |
| CMP-02 | B27 = require: same | Deal stays `quantity_final` until the settlement dispute is resolved and settlement is `confirmed` |
| CMP-03 | B27 = decouple: settlement reported after completion | Accepted. Deal stays `completed` |
| CMP-04 | Changing `completion_requires_settlement` | Only through maker-checker. Already-completed deals don't change |

**Other v3 additions**

| ID | Case | Expected result |
|---|---|---|
| ADM-01 | Escalated action for 7 days | `expired`. Record unchanged. Maker can re-propose |
| ADM-02 | `external_review_required` for 30 days | Still open (never expires) |
| ADM-03 | Approval after the target changed | `stale`. No effect executed |
| TXN-01 | Chargeback on a partially refunded transaction, won and lost | Won: back to `partially_refunded`. Lost: `refunded`, enrollment `refunded`, certificate `revoked` |
| TXN-02 | Refund request while the transaction is `disputed` | 422 PAYMENT_DISPUTED |
| AMD-01 | Price amendment in `quantity_final` accepted by both | `price_adjustment` determination, re-post, `quality_status = adjusted` |
| AMD-02 | Quantity amendment in `quantity_final` | Rejected (only price and quality terms) |
| LOT-01 | Close a quarantined lot with zero quantities | Allowed |
| APP-01 | Aggregator application from an unverified org | 422 ORG_NOT_VERIFIED |

### 20.10 Tests added in v3.2 (from the v3.1 audit)

| ID | Case | Expected result |
|---|---|---|
| DSP-01 | Evidence deadline (P-05) passes | `evidence_overdue_at` set, reviewer notified, dispute status unchanged, nothing rejected |
| DSP-02 | Reviewer rejects a dispute for missing evidence | Needs a reason and a checker. Appealable under B10 |
| EWB-01 | `eway_bill_mode = alert`, value above the threshold, no number | Dispatch accepted. `eway_bill_missing_at` set, mode stamped, Compliance queue item |
| EWB-02 | `eway_bill_mode = require`, same | 422 EWAY_BILL_REQUIRED |
| SET-01 | Setting version with a future `effective_from` | The previous value applies until that time |
| SET-02 | Claim window setting changed | Existing deals keep their `claim_window_ends_at` |
| ACR-01 | Full refund before `first_accessed_at`, with a disclosed deduction | Kind `full`, amount + deduction = remaining captured amount, enrollment ends |
| ACR-02 | Refund request after course completion | Rejected (`refund_after_completion_allowed = no`) |
| MC-08 | Waiver of ₹15,000 executed, then a second waiver of ₹12,000 on the same obligation | Second needs the Director (cumulative ₹27,000). Two concurrent requests can't both execute without one |
| FND-01 | G3 signed | `certificate_due_by` = G3 + 60 days on every founding exception |
| FND-02 | Due date passes without a valid certificate | Capability `restricted` by the system. Accepted deals continue. New offers rejected |
| FND-03 | Certificate earned before the due date | No change |
| INT-01 | Deal where COSMY Aggregation is the seller | Seller obligation `internal`: entries posted, never invoiced, not in receivables or revenue, no overdue restriction. Buyer obligation normal |
| ORG-01 | Org without GSTIN whose PAN matches an active org | Rejected as a duplicate (except COSMY's own orgs) |
| ORG-02 | Verified org without GSTIN | Exemption reason stored. Display name from the PAN or registration legal name |
| CTC-01 | Counterparty contact read twice after acceptance | Two `deal.contact_viewed` events. Before acceptance: 403 |
| CAN-01 | Cancel request without a reason | 422 |
| RAP-01 | Reapplication after a fraud rejection | Blocked until an approved `aggapp.clear_reapply_block` |
| M-11 | Commission at 100 bps per side (B2) | Golden test, round half-up to paise |
| GATE-03 | G2 go-live flag without CORP-01 evidence in the G2 checklist | Refuses to turn on |

### 20.9 Test index

| Area | Tests | Sections |
|---|---|---|
| Lifecycles (generated) | L-01, L-02, plus generated transition tests | §11 |
| Identity, orgs, access | F-01 to F-03, S-01 to S-04, S-11, S-12, S-16, G-01, APP-01, ORG-01, ORG-02, RAP-01 | §5, §11.1–11.3, §13.2–13.3 |
| Academy and payments (Release B) | F-04 to F-11, S-05 to S-08, S-13 to S-15, A-01 to A-06, M-03, M-09, REF-01 to REF-10, TXN-01, TXN-02, ACR-01, ACR-02 | §7, §8, §11.4–11.9, §11.17 |
| Collections and inventory | F-12 to F-14, C-01 to C-03, COL-01 to COL-05, XLOT-01 to XLOT-10, LOT-01, O-01, O-02 | §10, §11.10–11.11 |
| DealPass and determinations | F-15 to F-20, Q-01 to Q-17, CON-01 to CON-05, OUT-01 to OUT-08, CLM-01 to CLM-12, AMD-01, AMD-02, O-06, DSP-01, DSP-02, EWB-01, EWB-02, CTC-01, CAN-01 | §9.1–9.7, §11.13 |
| Settlement and completion | F-19, M-07, SEP-01 to SEP-04, CMP-01 to CMP-04 | §9.2, §11.14 |
| Commission ledger | M-01, M-02, M-04 to M-06, M-08, M-10, PAY-01 to PAY-04, FIN-01 to FIN-26, M-11, INT-01 | §9.8–9.12, §11.15–11.16, §11.20 |
| Maker-checker | F-10, MC-01 to MC-07, Q-10, Q-11, Q-13, ADM-01 to ADM-03, MC-08, FND-01 to FND-03 | §5.4–5.7, §11.19 |
| Platform and operations | S-09, S-10, S-17, O-03 to O-08, SET-01, SET-02 | §16, §21 |
| Gates | GATE-01 to GATE-03 | §3, §19.5 |

---

## 21. Deployment and operations

- **Pipeline and environments:** see §16.11. **Release process:**
  1. Tag a release and confirm staging smoke tests are green.
  2. Get manual approval.
  3. Run migrations (expand-only).
  4. Deploy the API and worker, then deploy the web app.
  5. Run automated smoke tests (login, health, webhook ping from Razorpay test mode in staging, read-only checks in production).
- **Go-live checklist:**
  - P0 tests are green and the security suite is green.
  - Restore drill passed.
  - 2FA is enabled on all staff accounts.
  - Live Razorpay keys and webhook secret are set, and a test webhook has been received.
  - Legal pages are published.
  - Commission rules are approved through maker-checker.
  - Error and uptime alerts (in-region, B23) are routed to the on-call person.
  - Feature flags are set.
  - An incident contact list exists, with counsel's contact for breach reporting.
  - R1–R5, D1–D3 and mass-balance integrity green on staging.
  - An Independent Reviewer is named, with 2FA. The Director role exists if B9 is in-app.
  - G1 was met before UAT with real participants; any real UAT data on staging has been purged.
  - G2 (Release A) or G3 (Release B) is signed in `release_gate_signoffs`.
  - `completion_requires_settlement` and `claim_waiver_enabled` are set to the approved B27 and B24 values.
  - **[v3.2]** `eway_bill_mode` is set per G2-L3 (otherwise `alert`), and `b9_director_threshold_paise` is ₹25,000 as approved.
  - **[v3.2]** CORP-01 evidence is recorded, and COSMY Aggregation is marked internal or external accordingly.
- **Rollback:**
  - Redeploy the previous build, which is safe because migrations are backward-compatible.
  - Turn off feature flags for Academy checkout, deal creation and new registrations.
  - If data is corrupted: freeze writes (maintenance flag), restore to a new database instance in the Mumbai region (PITR), and reconcile.
- **Daily operations during the pilot**
  - **Finance (09:30):** payment reconciliation queue, mismatches, refunds, overdue commission, invoice corrections pending, credit refunds, R1–R5 report.
  - **Compliance:** verification and application queues, fraud flags, disputes against SLA, aggregator notices, claim windows closing.
  - **Ops:** today's collections, no-shows, disputed collections and corrections.
  - **Tech:** error-log review, job failures, integrity report, and a weekly dependency update.
- **Weekly:** a pilot review with participants and the success metrics, plus an audit-log review of admin actions, escalated actions and the conflicts register.
- **Monthly:** restore drill, access review (remove unused staff roles and expired temporary reviewers), secrets rotation check, and a review of determinations, waivers, write-offs and cancelled invoices.

---

## 22. Readiness, open decisions and consolidation report

### 22.1 Readiness [v3.2]

**v3.2 is ready for formal approval and for writing the implementation specification. It isn't ready for code.** Code starts only after the company approvers sign v3.2 and the G0 checklist (§3.5).

| Area | State |
|---|---|
| Decisions B1–B27 | All have a RECOMMENDED value. B11 (tax), B12, B14, B15 and B26 are also BLOCKED on counsel, the CA or COSMY input |
| Parameters P-01 to P-17 | All RECOMMENDED. P-10 `require` mode is BLOCKED on the CA |
| v3.1 audit | All 17 findings resolved in the text (§22.6) |
| Legal, tax and corporate | 6 legal and tax items and 4 corporate items open (§3.2) |
| Hosting | Architecture decided (one provider, Mumbai). Provider not selected or verified (CORP-04) |
| Estimate | Release A about 36 developer-days, Release B about 13.5 (my estimate) |

### 22.2 Decisions by gate [v3.2]

| Gate | Decisions | Readiness items | Parameters |
|---|---|---|---|
| **G0** | B1, B5, B6, B7 (rule), B9 (model), B10, B13, B16, B17 (roles), B18, B23, B24, B25, B27 | CORP-02 (draft), CORP-03 (owner and roles), CORP-04 (provider verified) | P-06, P-07 |
| **G1** | B20, B22 | G1-L, CORP-04 (contract) | — |
| **G2** | B2, B3, B4, B7 (value), B8, B9 (amount), B14, B15, B17 (names), B19, B26 | G2-L1, G2-L2, G2-L3, CORP-01, CORP-02 (final), CORP-03 (names) | P-01 to P-05, P-08 to P-12, P-15 to P-17 |
| **G3** | B11, B12, B21 | G3-L1, G3-L2 | P-13, P-14 |


### 22.3 Consistency check results (v3, 7 Nov 2026)

I assembled the document from its parts with a script, then ran scripted checks on the assembled text. After each fix I re-ran them. The table shows the results on the final text. These checks are **syntactic**: they prove names, states, endpoints and IDs line up, not that the design is right. The design itself needs your review.

| # | Check | What was compared | Result before fixes | Result now |
|---|---|---|---|---|
| 1 | Merge completeness | 35 merge placeholders filled from v1, v2 and v2.1 | — | 0 unfilled. Every patch applied to its source text matched exactly once |
| 2 | Section references | Every `§n.n` reference against the 144 headings | All resolved except the new §22.3 and §22.4 | All resolve |
| 3 | Deprecated terms | `delivery_confirmed`, `confirm-delivery`, `assigned`, `discrepancy`, `reserved_partial`, `fulfilment_status`, `dispute_status`, `admin_determination`, "Unverified account", and others | Hits only in history notes ("removed in v3") and the table name `commission_payment_allocations` | Same. No live rule uses a removed term |
| 4 | State transitions vs schema | The states of all 20 lifecycles in §11 against the `CHECK` lists in §12, and every transition row against its own state list | `aggregator_applications.status` had no state list in the schema | Fixed. All 20 match |
| 5 | Endpoints | Every endpoint named in §4–§11 and §14–§22 against the §13 API tables (340 method and path pairs) | 4 missing: `POST /me/close`, a generic `POST /admin/actions` used in two lifecycle rows, and `POST /lots/{id}/close` (covered only in prose) | Fixed the first three (K13). The fourth stays in the §13.7 rules text, which is enough |
| 6 | Permissions | Every permission string in §13 against §5 | **30 strings used in the API with no definition of who holds them.** No Ops role for `collection:route`. Org suspension needed a checker in §13 but had no row in the §5.4 matrix | Fixed by the §5.8 catalogue and a new §5.4 row (K8, K9) |
| 7 | Commission ledger | Entry types in §9.8 against the `commission_ledger` CHECK | — | 13 = 13. Signs, coverage and R1–R5 use the same names |
| 8 | Inventory flows | Movement types in the schema against §10, and the provenance CHECKs for corrections | — | 11 types, all described in §10. Same-lot and cross-lot rules match §10.5, XLOT-01 to XLOT-10 and the §14 risk TM-N15 |
| 9 | Threat model | Threat IDs in §14 against every other ID scheme | **Collisions:** threat C1–C13 vs corrections C1–C11, threat D1–D14 vs invariants D1–D4 and the v1 decision IDs. One threat row said "breach of C4", meaning the confirmed rule now called CR4 | Threat IDs prefixed `TM-` (102 rows). CR4 fixed (K10) |
| 10 | Test IDs | Every referenced test ID against its definition, and the §20.9 index against both | Test IDs P-01 to P-04 collided with the operating parameters P-01 to P-17. §0.3 listed CLM-01 to CLM-10 and XLOT-01 to XLOT-09, but 12 and 10 are defined | Tests renamed PAY-01 to PAY-04. §0.3 corrected. 190 test IDs defined, all indexed, none referenced without a definition |
| 11 | Estimates | Effort figures across §1, §3 and §19 | B16 said "2 developers + QA: about 16–20 days", but §19.2 says 17–21 | Fixed (K11) |

**Manual review, beyond the scripts.** I also read these areas side by side, because a script can't judge them:
- the completion conditions in §9.7 against §11.13, OUT-01 to OUT-08 and CLM-01 to CLM-12
- the appeal rules in §9.7 against B10, §11.18 and the §5.4 appeal row
- the waiver and correction coverage rule against R1 (this found K6)
- the B27 option against the settlement badge, the reports and SEP-01 to SEP-04

### 22.4 Contradictions found and how v3 resolved them (v3, 7 Nov 2026)

None of these changes a confirmed rule or decides a pending decision. Where I chose between two earlier texts, the choice is marked **[v3]** at the point of use, so you can reverse it.

| Item | Contradiction | v3 resolution | Where |
|---|---|---|---|
| K1 | The v2 deal lifecycle didn't allow amendments in `quantity_final`, but the v2.1 outcome table needs a price amendment there | Amendments allowed in `quantity_final`, for price and quality terms only. Quantity amendments rejected (AMD-02) | §9.1, §11.13 |
| K2 | v2 listed both `admin_determination` and `dispute_resolution` as determination methods, though every admin determination comes from a dispute | One method, `dispute_resolution` | §9.4, §12 |
| K3 | Three v1 decisions (pass mark, practical training, generator payouts) were missing from the v2 register | Restored as P-13, P-14, P-15 | §3.3 |
| K4 | v2 §4.6 let an email-verified user without a verified org apply to be an aggregator; the v2 application lifecycle required a verified org | Verified org required. `422 ORG_NOT_VERIFIED` (APP-01) | §5.2, §11.3 |
| K5 | v2 deferred "partial waivers above the threshold" to a manual Director sign-off; v2.1 C6 put the Director approval in the app with no offline bypass | Not deferred. In-app Director approval applies from Release A, if B9 chooses it | §19.1 |
| K6 | The waiver row said a credit note is required; the general posting rule let any entry stay uncovered | Uncovered entries only for system postings (re-determination, voided deal). A waiver or correction executes only with its covering document | §9.8 |
| K7 | v2 admin actions expired after 72h; v2.1 escalated them at 48h, so an action would expire a day after escalating. v2 also called the column `decision` | One lifecycle in `admin_actions.status`: escalated at 48h, expired 7 days after escalation, `external_review_required` never expires | §5.7, §11.19, P-07 |
| K8 | 30 permission strings used in §13 with no holder defined, and `collection:route` assigned to a "COSMY ops" role that doesn't exist | §5.8 permission catalogue. Routing sits with Compliance and Super Admin in the pilot | §5.8 |
| K9 | §13 required a checker for org suspension; §5.4 had no row for it | New §5.4 row: Compliance maker, Super Admin or Independent Reviewer checker | §5.4 |
| K10 | ID collisions: threat IDs vs corrections and invariants; test IDs P-01 to P-04 vs parameters P-01 to P-17; v1's confirmed rules C1–C9 vs corrections C1–C11 | Threat IDs `TM-…`, tests `PAY-…`, confirmed rules `CR1–CR9` | §2.2, §14, §20 |
| K11 | B16's 2-developer estimate didn't match §19.2 after the v3 additions | B16 now quotes §19.2 | §3.1 |
| K12 | The v2 chargeback rules didn't cover a chargeback on a partially refunded transaction | It moves to `disputed` and stores the prior status. Won: back to `partially_refunded`. Lost: `refunded` (TXN-01) | §8.5, §11.5 |
| K13 | Lifecycle rows named endpoints that §13 didn't define (`/me/close`, a generic `/admin/actions`) | `/me/close` added. Lifecycle rows now name the specific endpoints that create the admin action | §11.2, §11.4, §13.2 |
| K14 | v2 couldn't close a quarantined lot, so a written-off quarantined lot stayed open forever | `quarantined → closed` allowed by Compliance at zero quantities (LOT-01) | §11.11 |
| K15 | The no-production-data-in-staging rule blocked UAT with real pilot participants | UAT on staging with real participants is allowed only after G1. Staging then gets production-grade access controls, and the real data is purged within 7 days of UAT sign-off | §16.11 |

### 22.5 What isn't verified

- **Law and tax.** Nothing in §15 is legal or tax advice. Every 🔴 item needs counsel or the CA before its gate. In particular, the CA must confirm the accounting and GST treatment of invoice cancellation, credit notes, write-offs and credit-balance refunds (clarification 3, G2-L2). I haven't invented rates or thresholds; blanks such as B2 and B9 stay blank.
- **External services.** Razorpay webhook event names, refund behaviour and dispute handling must be checked against Razorpay's current documentation during the build (§8.5). **[v3.2]** No hosting provider's regions, backup locations, sub-processors or prices have been verified; that's CORP-04.
- **Estimates.** The 36 developer-days and the team table are my estimates, not measured figures.
- **Controls.** The checks in §22.3 show the document is internally consistent. They don't show that it can't be abused. This design isn't loophole-proof: §14.8 lists the residual risks that stay after every control.

### 22.6 How v3.2 resolves the v3.1 audit

| Finding | Resolution | Where |
|---|---|---|
| AUD-01 Two values per decision | One register, one value each; no overlay | §3 |
| AUD-02 Hosting contradicted the architecture | Rewritten for one provider in Mumbai; Render, Vercel, Supabase and the Cloudflare proxy removed from production | §1, §8.1, §14, §16, §21 |
| AUD-03 Automatic rejection | `evidence_overdue_at` flag; rejection only by a reviewed resolution | §3.3, §9.5, §11.18, §12, §14 |
| AUD-04 E-way bill blocked dispatch | `eway_bill_mode`, default `alert` | §3.3, §11.13, §12, §13.8 |
| AUD-05 Settings without history | `system_settings_versions` with effective dates; stamping rule | §3.3, §12 |
| AUD-06 Refund before access | `first_accessed_at`; kind means the effect; disclosed deductions | §8.4, §8.5, §12 |
| AUD-07 Director threshold basis | Cumulative per obligation, under a lock at execution | §5.4, §9.5 |
| AUD-08 Founding partner deadline | Due date at G3; daily job restricts | §11.3, §12, §16.9 |
| AUD-09 COSMY invoicing itself | `internal` obligations | §2.1, §9.10, §11.15, §12 |
| AUD-10 Gate checklists missing CORP items | Added to §3.5 and §19.5; GATE-03 | §3.2, §3.5, §19.5 |
| AUD-11 GSTIN optional | Nullable with a reason; PAN unique | §3.1, §12, §14 |
| AUD-12 Cancellation reason | Fields on `deal_confirmations`; 422 without a reason | §12, §13.8 |
| AUD-13 Density source | `density_source`, `density_ref` | §3.3, §12 |
| AUD-14 Contact-view logging | Dedicated endpoint; event on every view | §6, §13.8 |
| AUD-15 Reapply block clearance | `reapply_blocked`; maker-checker clearance | §5.4, §11.3, §12, §13.12 |
| AUD-16 Guardrail 11 | Kept at the stricter v3 rule | §19.9 |
| AUD-17 Status wording | "Recommended by COSMY management — pending formal approval" | Title, §0, §3 |

**Interpretations I made in the merge** (each marked in the text, for you to confirm or change):
- The B9 cumulative total is **gross**: a write-off reversal doesn't lower it (§5.4).
- PAN uniqueness exempts COSMY's own orgs, and a business wanting two orgs under one PAN uses one org with several sites in the pilot (§12).
- Internal obligations still get ledger entries, so management reporting shows the economics, but they never reach invoices or receivables (§9.10).
- With about 36 developer-days, 15 working days is no longer a realistic Release A target for 3 developers + QA; 16–17 is (§19.2).

### 22.7 v3.2 consistency checks

I re-ran the v3 scripted checks on the merged v3.2 text. Like the v3 checks, they're syntactic: they show names, states, endpoints and IDs line up, not that the design is right.

| Check | Result |
|---|---|
| Section references | All resolve (156 headings) |
| Leftover values | No "proposed default", no blank rate or threshold, no ⏳ status, and no Render, Vercel, Supabase or Cloudflare in the production design. The remaining mentions are history notes (§0.4, §16.1 option table, §16.12, §22.6) |
| State transitions vs schema | All 20 lifecycles match their `CHECK` lists. New flags (`evidence_overdue_at`, `eway_bill_missing_at`) are flags, not states |
| Endpoints | 342 method and path pairs in §13. Every endpoint named in a lifecycle exists, including the new `/deals/{id}/counterparty-contact` and `/clear-reapply-block`. (`POST /lots/{id}/close` stays covered by the §13.7 rules text, as in v3) |
| Permissions | Every permission string in §13 is in the §5.8 catalogue |
| Settings | The four new keys (`eway_bill_mode`, `eway_bill_threshold_paise`, `refund_after_completion_allowed`, `b9_director_threshold_paise`) are defined in §3.3 and used where they apply |
| Test IDs | 214 IDs defined, none referenced without a definition, every test in the §20.9 index. The audit findings are labelled AUD-01 to AUD-17 here, because "A-01" to "A-06" are Academy test IDs |
