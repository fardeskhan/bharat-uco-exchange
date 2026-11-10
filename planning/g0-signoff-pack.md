# COSMY UCO Exchange: G0 Sign-off Pack

**For:** COSMY Group authorised representatives · **Prepared:** 10 Nov 2026 · **Baseline:** `cosmy-master-plan-v3.2.md` (v3.2, unmodified)
**Status: PREFILLED DRAFT, NOT SIGNED.** Every decision below is prefilled with its recommended working position and marked **Recommended — pending formal COSMY approval**. A prefilled selection is not an approval. Nothing here counts toward G0 until an authorised COSMY representative marks and signs it.

This pack collects everything COSMY must decide or supply before software development may start (gate **G0**, v3.2 §3.5). Signing it authorises the repository, code and database migrations. It does **not** authorise real participant data (G1), Release A go-live (G2), or Release B and live payments (G3).

---

## How to use this pack

1. **Part A:** approve the v3.2 baseline as a whole.
2. **Part B:** the 16 G0 decisions are prefilled. For each, tick **Approve as recommended**, or **Amend** (write the change), or **Reject**.
3. **Part C:** attach the corporate evidence (CORP-02, CORP-03, CORP-04, team capacity). These are **not prefilled** and can't be: they need real documents and real people.
4. **Part D:** the technical clarifications are prefilled with recommended resolutions. Tick to approve, or amend.
5. **Part E:** the G0 signature. It stays **unsigned** until Parts A–D are complete.

An Amend or Reject in Part B or D doesn't block G0 if the replacement is written down. The affected design, estimate and tests are then updated before that module is built.

Signed pages are filed as evidence in `planning/gate-register.md` and, once the system exists, in `release_gate_signoffs`.

**Reference documents:** `planning/decision-register.md` (all B and P items), `planning/spec-issues-and-implementation-requirements.md` (SPEC-01–SPEC-11, IMPL-01).

---

## Part A. Baseline approval

| | |
|---|---|
| Document | COSMY UCO Exchange: Consolidated Baseline v3.2 (`cosmy-master-plan-v3.2.md`, 10 Nov 2026) |
| What approval means | v3.2 becomes the single canonical specification. The Part B selections that are approved become approved G0 values. Values gated at G1, G2 or G3 stay Recommended or BLOCKED until their own gate |
| What approval does not mean | Legal or tax advice. Approval of any 🔴 item in v3.2 §15. Approval of a hosting provider before CORP-04 evidence is attached |
| Proposed wording fixes | SPEC-01, 02, 07 and 08 note stale wording in v3.2. The canonical file isn't edited now; the fixes go into the next baseline revision if approved |

☐ Approved as written ☐ Approved with the amendments recorded in Parts B and D ☐ Not approved

Recorded amendments (if any): ______________________________________________

---

## Part B. G0 business decisions (prefilled)

**Every "Selected position" below: Recommended — pending formal COSMY approval.**

| # | ID | Decision | Selected position (= v3.2 §3.1) | If amended or rejected | Approve as recommended / Amend / Reject | Amendment |
|---|---|---|---|---|---|---|
| 1 | **B1** | COSMY as an aggregator | **Separate operating unit, "COSMY Aggregation", with strict internal controls:** own memberships, inventory, accounting and reporting; operator permissions never grant aggregator actions and vice versa; staff with a COSMY Aggregation membership are excluded from approvals involving it. Treated as an internal unit of the COSMY contracting entity; its own commission obligations are `internal` (reported, never invoiced or receivable). **Legal-entity status subject to documentary verification (CORP-01, G2) and CA confirmation** | "No": remove it from seed data and internal-obligation logic. "Separate legal entity": its obligations become normal external ones | ☐ Approve ☐ Amend ☐ Reject | |
| 2 | **B5** | Accrual event | **Accrue only on an approved Final Quantity Determination.** Never because a deadline passed | Any other trigger changes the ledger design and many tests | ☐ Approve ☐ Amend ☐ Reject | |
| 3 | **B6** | Provisional accrual | **Yes, on the documented minimum undisputed quantity**, min(dispatched, received); replaced by the final determination | "No": nothing accrues until the dispute ends | ☐ Approve ☐ Amend ☐ Reject | |
| 4 | **B7 (rule)** | Quantity discrepancy rule | **Within tolerance, the buyer's received kg is final; outside it, a quantity dispute opens automatically and follows the documented dispute process.** The tolerance **value** (recommended 0.5%) is approved at G2, not here | A different "within tolerance" figure changes the receive flow only | ☐ Approve ☐ Amend ☐ Reject | |
| 5 | **B9 (model)** | Financial approvals | **Maker-checker for every waiver and write-off, plus an in-app Director approval when the cumulative gross amount on the same obligation, including the proposed action, exceeds the threshold.** Gross means no reversal reduces it (SPEC-09, explicit review). Checked atomically on the server; no offline bypass. Each execution stores the gross total tested and threshold applied (IMPL-01). The **amount** (recommended ₹25,000) is approved at G2 | An external Director sign-off or a per-action threshold is weaker and not recommended | ☐ Approve ☐ Amend ☐ Reject | |
| 6 | **B10** | Appeals | **One appeal per party within 10 calendar days**, only against dispute resolutions, decided by an uninvolved and unconflicted Super Admin or Independent Reviewer; not waivable in the pilot | Window length is a setting; a different decider changes the eligibility matrix | ☐ Approve ☐ Amend ☐ Reject | |
| 7 | **B13** | Founding aggregators | **At most two named founding partners** (plus COSMY Aggregation), each approved by maker-checker with recorded reasons; **valid certificate within 60 days after Release B go-live**, otherwise the system restricts their capability. Partner names supplied separately by COSMY | "No exception": aggregators can't onboard in Release A | ☐ Approve ☐ Amend ☐ Reject | |
| 8 | **B16** | Team | **Three developers plus one QA** for Release A; a smaller team extends the schedule; no P0 control removed. Actual staffing is evidence in Part C4 | Re-plan per v3.2 §19.2 | ☐ Approve ☐ Amend ☐ Reject | |
| 9 | **B17 (roles)** | Governance | **Compliance, Finance, Super Admin, Independent Reviewer and Director.** One person can't hold two approval positions on the same action. Names are evidence in Part C2 | Without an Independent Reviewer, appeals and conflicted cases can't be decided | ☐ Approve ☐ Amend ☐ Reject | |
| 10 | **B18** | Direct generator sales | **Prohibited during the pilot** | Allowing them adds major Release A scope | ☐ Approve ☐ Amend ☐ Reject | |
| 11 | **B23** | Hosting | **One cloud provider in its Mumbai, India region** for web, API, workers, database, private files, backups and DR copies; global CDN for static non-personal assets only after counsel's written confirmation. Provider selected only after CORP-04 verification (Part C3) | Another region or multi-provider setup changes the architecture | ☐ Approve ☐ Amend ☐ Reject | |
| 12 | **B24** | Deal claims | **Seven calendar days from receipt**; early waiver only when both party owners waive on the current determination | Length is a setting; "no waiver" disables the endpoint | ☐ Approve ☐ Amend ☐ Reject | |
| 13 | **B25** | Collection disputes | **Seven calendar days from the generator's confirmation**; no early waiver | Length is a setting | ☐ Approve ☐ Amend ☐ Reject | |
| 14 | **B27** | Deal completion | **Operational completion separate from offline settlement confirmation** (`completion_requires_settlement = false`); settlement tracked as reported, confirmed or contested | "Require" keeps deals open during settlement disputes; same setting | ☐ Approve ☐ Amend ☐ Reject | |
| 15 | **P-06** | Aggregator notice | **Five days** to respond before a cross-lot correction or collection loss is proposed | Setting | ☐ Approve ☐ Amend ☐ Reject | |
| 16 | **P-07** | Admin escalation | **Escalate after 48 hours; expire seven days after escalation, except `external_review_required`, which never expires** | Settings | ☐ Approve ☐ Amend ☐ Reject | |

**COSMY Aggregation separation and conflict exclusions** (G0 checklist item). Design in v3.2 §2.1, §5.5, §9.10, §12: separate org; mutual permission separation; 12-month membership exclusion from approvals; PAN exemption only for `operator` orgs or orgs marked internal by maker-checker (not a general bypass); internal obligations never invoiced or receivable.
*Selected: Recommended — pending formal COSMY approval.*

☐ Approve as recommended ☐ Amend: ______________________________________________

---

## Part C. Corporate evidence to attach (outstanding; not prefilled)

These items require real documents and authorised people. Nothing below has been filled in on COSMY's behalf.

### C1. CORP-02: Conflict-of-interest policy (draft adopted) — **OUTSTANDING**

Attach a draft adopted by COSMY management (counsel finalises it before G2). To be usable by the system it should cover:

| Topic | Why the system needs it |
|---|---|
| Who must declare (all COSMY staff with any platform role, including temporary reviewers) | Drives `staff_conflicts` |
| Kinds: membership, family, financial, other | Matches the system's categories |
| Staff who work for COSMY Aggregation | Mandatory exclusion from approvals involving it |
| Look-back period (the system uses 12 months for past membership) | Confirms or changes it |
| When to declare (appointment, change, before acting on a case) | Process |
| Nobody eligible: external reviewer with a temporary in-app account; no offline approval | Matches v3.2 §5.7 |
| Consequences of an undeclared conflict | HR and legal, outside the system |

☐ Draft attached (reference: ____________________) Adopted on: ____________

### C2. CORP-03: Decision owner and role holders — **OUTSTANDING**

At G0 the decision owner must be named and the roles accepted; all names must be final by G2.

| Role | Responsibilities | Named person(s) | 2FA device confirmed |
|---|---|---|---|
| **Decision owner** | Signs G0–G3 | | ☐ |
| Compliance | Verifies orgs; disputes and corrections; maker for most approvals | | ☐ |
| Finance | Commission rules, invoices, receipts, waivers, refunds (maker); verifies receipts recorded by others | | ☐ |
| Super Admin | Settings, staff roles; checker for most actions | | ☐ |
| **Independent Reviewer** | Checker and appeal decider of last resort; never a maker; no other permissions | | ☐ |
| **Director** | Third approval above the B9 threshold; differs from maker and checker | | ☐ |
| Academy Admin (Release B) | Course content, enrollments | | ☐ |
| Support (optional) | Read-only, masked personal data | | ☐ |

### C3. CORP-04: Hosting provider verification — **OUTSTANDING**

**Recommended method:** evaluate **two providers against the same checklist** and select the one with the strongest **verified** India-region data residency, backup, security, support-access and contractual protections, not simply the cheapest. Each answer needs the provider's written confirmation or a documentation reference. At G0: shortlist and answers. At G1: contract and data-processing terms signed.

| # | Question | Provider 1: ____________ | Provider 2: ____________ |
|---|---|---|---|
| H-01 | Which services are available in Mumbai: managed containers, managed PostgreSQL 16, S3-compatible storage, load balancer, WAF, secret manager/keys, logging and metrics, transactional email? | | |
| H-02 | Where are automated DB backups and PITR data stored? Can they be pinned to India? | | |
| H-03 | Where are storage snapshots and object replicas stored? | | |
| H-04 | What DR copy can be kept in India (second Indian region, or separate account in Mumbai)? | | |
| H-05 | Where are platform logs, metrics and audit trails stored and processed? | | |
| H-06 | Can provider support staff access customer data? From which countries, with what approval, and is it logged? | | |
| H-07 | Sub-processors per service, and their locations | | |
| H-08 | Data-processing terms suitable for DPDP obligations; breach-notification commitments | | |
| H-09 | Encryption at rest and in transit; customer-managed keys | | |
| H-10 | Shared-responsibility model for security | | |
| H-11 | Transactional email in Mumbai? If not, which provider and where does it process data? | | |
| H-12 | Indicative pilot pricing (2–3 small containers prod + 1 set staging, small PostgreSQL with PITR, storage, LB + WAF, logs, secrets, email, India backup copy) | | |
| | **Score / verified gaps** | | |

Selected provider: ____________________ Reason: ______________________________
☐ Answers attached and reviewed by the technical owner ☐ Counsel has reviewed H-06 to H-08

### C4. Development and QA capacity (B16 evidence) — **OUTSTANDING**

| | |
|---|---|
| Developers confirmed (number, names or vendor) | |
| QA confirmed | |
| Available from (date) | |
| Who executes the build (in-house, vendor, AI-assisted, mixed) | |

If the team is smaller than 3 developers + 1 QA, the schedule is re-planned using v3.2 §19.2 before coding starts. No P0 control is removed.

---

## Part D. Technical clarifications (prefilled)

**Every resolution below: Recommended — pending formal COSMY approval.** None changes a business rule except SPEC-09, which is a financial control and needs explicit review. Full register: `planning/spec-issues-and-implementation-requirements.md`.

| # | Ref | Recommended resolution | Approve / Amend |
|---|---|---|---|
| 1 | SPEC-01 | **E-way bill: `alert` mode. Dispatch is never blocked.** A missing number above the threshold flags the deal and queues it for Compliance. `require` mode only after the CA confirms (G2-L3). The "required" wording in v3.2 §15.1 and §4.3 is treated as outdated | ☐ Approve ☐ Amend |
| 2 | SPEC-03 | **Cross-organisation resource: return 404 Not Found**, so the system never reveals whether another organisation's record exists | ☐ Approve ☐ Amend |
| 3 | SPEC-04 | **Invoice cancellation: an explicit, append-only cancellation record** with immutable references (invoice, approval, accounting reference, reason) and audit history. The original invoice is never deleted or edited; it only moves to `cancelled` | ☐ Approve ☐ Amend |
| 4 | SPEC-05 | **G0 must finish before any repository scaffolding or implementation.** The development schedule starts on the day after G0 is signed. Staging exists only after the CORP-04 provider is verified, with synthetic data until G1 | ☐ Approve ☐ Amend |
| 5 | SPEC-06 | **Write-off functionality stays P1** (inside Release A, as v3.2 §19.1 says). The schema and the B9 Director cumulative control are built with the commission module so they are consistent with waivers. Until write-offs ship, nothing can be written off | ☐ Approve ☐ Amend |
| 6 | SPEC-09 | **B9 gross total: no reversal of any kind reduces it.** Waivers, write-offs and reversals stay separate records; the net balance is the ledger. **Financial control: explicit review required** | ☐ Approve ☐ Amend |
| 7 | IMPL-01 | **Each executed waiver or write-off permanently stores `gross_total_tested` and `threshold_applied`**, captured at execution, write-once, for audit without reconstructing history | ☐ Approve ☐ Amend |
| 8 | SPEC-10 | **DEV-001 withdrawn. No code, migrations or scaffolding before formal approval and recorded G0 evidence** | ☐ Approve ☐ Amend |

Acknowledgement only (editorial, consistent with v3.2): SPEC-02 (one founding-certificate job), SPEC-07 (Director role is mandatory in-app), SPEC-08 (e-way flag in the lifecycle definition), SPEC-11 (folder layout mapped onto v3.2). ☐ Acknowledged

---

## Part E. G0 completion certificate — **UNSIGNED**

G0 may be signed only when:
- Part A is approved (with or without recorded amendments);
- every Part B and Part D row is marked by an authorised representative, and every Amend has its replacement written;
- C1, C2 (decision owner and roles), C3 (two-provider evaluation and selection) and C4 are attached;
- no G0 item is treated as approved without a mark on this pack.

| | Name | Role | Signature | Date |
|---|---|---|---|---|
| Decision owner (CORP-03) | | | | |
| Authorised COSMY representative | | | | |
| Authorised COSMY representative | | | | |
| Technical owner (CORP-04 evidence) | | | | |

**After signature:** the gate register is updated with evidence references, the repository is created, and Milestone 0 (Foundation) begins (acceptance criteria: `planning/delivery-plan.md` §5).

---

## Appendix: what COSMY should start now (later gates; not signed now)

| Gate | Before | Start now |
|---|---|---|
| G1 | Any real participant data, including UAT | Counsel: privacy notice and consent text (G1-L); approve B20 and B22; hosting contract and DPA |
| G2 | Release A go-live | Counsel: participant agreements, B14 and B15 checklists. CA: commission invoicing and GST, e-way bill rule, TCS/TDS, internal obligations. CORP-01 entity evidence. B2, B7 value (0.5%), B8, B9 amount (₹25,000) |
| G3 | Release B and any live payment | **Razorpay merchant activation now** (long lead time). Counsel: course terms and refund policy. CA: Academy GST |
