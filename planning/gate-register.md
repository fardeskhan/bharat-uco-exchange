# UCOEX Gate Register (G0–G3)

Source: `cosmy-master-plan-v3.2.md` §3.2, §3.5, §19.5, §22.2 · Prepared 10 Nov 2026 · Status: **living register. No gate is passed. G0 sign-off pack prefilled with recommended selections; unsigned.**

**Evidence rule.** An item is `MET` only when the evidence column points to a signed document or a `release_gate_signoffs` row. "RECOMMENDED" in v3.2 is **not** approval (§0.1). No item below has been treated as approved.

Status codes: `NOT MET` (no evidence supplied) · `DESIGN READY` (the technical design exists in v3.2, but COSMY has not signed it) · `MET` (evidence recorded).

---

## G0: before any code, migration or scaffolding

| # | Item (v3.2 §3.5) | v3.2 position | Owner | Evidence supplied | Status | Blocks |
|---|---|---|---|---|---|---|
| G0-01 | Formal approval of the v3.2 baseline (or recorded amendments) | Title: "Recommended by COSMY management, pending formal approval" | COSMY company approvers | None | **NOT MET**. Outstanding evidence (pack Part A); not prefilled | All coding |
| G0-02 | B1 COSMY Aggregation as a separate internal org | RECOMMENDED | COSMY management | None | **NOT MET**. Recommended selection prefilled (pack Part B), pending formal COSMY approval | Org model, COI, internal obligations |
| G0-03 | B5 accrual only on a determination | RECOMMENDED | COSMY management | None | **NOT MET**. Recommended selection prefilled (pack Part B), pending formal COSMY approval | Ledger |
| G0-04 | B6 provisional accrual on min(dispatched, received) | RECOMMENDED | COSMY management | None | **NOT MET**. Recommended selection prefilled (pack Part B), pending formal COSMY approval | Determinations |
| G0-05 | B7 tolerance **rule** (buyer-received kg wins within tolerance) | RECOMMENDED (value 0.5% is G2) | COSMY management | None | **NOT MET**. Recommended selection prefilled (pack Part B), pending formal COSMY approval | Receive flow |
| G0-06 | B9 **model**: in-app Director, cumulative gross per obligation, atomic | RECOMMENDED (₹25,000 amount is G2) | COSMY management | None. The master prompt (10 Nov) states the gross/cumulative rule; it still needs to be recorded as formal approval | **NOT MET**. Recommended selection prefilled (pack Part B), pending formal COSMY approval | admin_actions, commission |
| G0-07 | B10 appeal rule (10 days, once per party, uninvolved decider) | RECOMMENDED | COSMY management | None | **NOT MET**. Recommended selection prefilled (pack Part B), pending formal COSMY approval | Disputes |
| G0-08 | B13 founding exception (max 2 named partners + COSMY Aggregation; certificate due G3 + 60 days) | RECOMMENDED (names are COSMY input) | COSMY management | None | **NOT MET**. Recommended selection prefilled (pack Part B), pending formal COSMY approval | Onboarding |
| G0-09 | B16 team plan (3 dev + 1 QA) | RECOMMENDED; actual staffing is COSMY input | COSMY management | None | **NOT MET**. Recommended selection prefilled (pack Part B), pending formal COSMY approval | Schedule |
| G0-10 | B17 governance **roles** (Compliance, Finance, Super Admin, Independent Reviewer, Director) | RECOMMENDED | COSMY management | None | **NOT MET**. Recommended selection prefilled (pack Part B), pending formal COSMY approval | Roles model |
| G0-11 | B18 no direct generator sales | RECOMMENDED | COSMY management | None | **NOT MET**. Recommended selection prefilled (pack Part B), pending formal COSMY approval | Scope |
| G0-12 | B23 hosting: one provider, Mumbai region, everything in India | RECOMMENDED | COSMY management + technical owner | None | **NOT MET**. Recommended selection prefilled (pack Part B), pending formal COSMY approval | Infrastructure |
| G0-13 | B24 deal claim window 7 days, waivable by both owners | RECOMMENDED | COSMY management | None | **NOT MET**. Recommended selection prefilled (pack Part B), pending formal COSMY approval | Completion |
| G0-14 | B25 collection claim window 7 days, no waiver | RECOMMENDED | COSMY management | None | **NOT MET**. Recommended selection prefilled (pack Part B), pending formal COSMY approval | Collections |
| G0-15 | B27 completion decoupled from settlement | RECOMMENDED | COSMY management | None | **NOT MET**. Recommended selection prefilled (pack Part B), pending formal COSMY approval | Completion |
| G0-16 | P-06 aggregator treatment notice window 5 days | RECOMMENDED | COSMY management | None | **NOT MET**. Recommended selection prefilled (pack Part B), pending formal COSMY approval | Collection corrections |
| G0-17 | P-07 admin action escalation 48h / expiry 7 days | RECOMMENDED | COSMY management | None | **NOT MET**. Recommended selection prefilled (pack Part B), pending formal COSMY approval | admin_actions |
| G0-18 | CORP-02 conflict-of-interest policy, adopted in draft | — | COSMY management + counsel | None | **NOT MET**. Outstanding evidence (pack C1); not prefilled | `staff_conflicts` semantics |
| G0-19 | CORP-03 named decision owner and role holders | — | COSMY management | None | **NOT MET**. Outstanding evidence (pack C2); not prefilled | Who signs every later gate |
| G0-20 | CORP-04 hosting provider shortlisted and verified: Mumbai region per service, backup and snapshot location, DR copy location, logging, support access, sub-processors, contract terms | Provider not selected (§22.1) | Technical owner + counsel | None | **NOT MET**. Outstanding evidence (pack C3, two-provider evaluation); not prefilled | Infrastructure, staging |
| G0-21 | COSMY Aggregation separation and conflict exclusions designed | Designed in §2.1, §5.5, §9.10, §12 (`is_cosmy_internal_unit`, `treatment = internal`, PAN exemption, COI exclusion) | COSMY management (sign-off) | Design text only | **DESIGN READY**, not signed. Recommended selection prefilled (pack Part B), pending formal COSMY approval | — |
| G0-22 | Development and QA capacity confirmed | — | COSMY management | None | **NOT MET**. Outstanding evidence (pack C4); not prefilled | Schedule |
| G0-23 | No unresolved G0 item silently treated as approved | This register | Delivery lead | This file | Control in place | — |

**G0 result: 0 of 22 items met. Coding is blocked.**

- 17 items (G0-02 to G0-17, G0-21) have a recommended selection prefilled in the sign-off pack. They still need an authorised COSMY mark and signature; a prefilled selection is NOT MET.
- 5 items (G0-01 baseline approval, G0-18 CORP-02, G0-19 CORP-03, G0-20 CORP-04, G0-22 team) need real evidence and are not prefilled.
- Selections: [decision-register.md](decision-register.md). Technical clarifications: [spec-issues-and-implementation-requirements.md](spec-issues-and-implementation-requirements.md).

**Sign-off route:** every G0 row above is collected in [g0-signoff-pack.md](g0-signoff-pack.md) (Parts A–E). When the signed pack comes back, each row's evidence column gets the pack reference and the relevant attachment.

**Technical clarifications settled at the same sign-off** (pack Part D, prefilled, pending formal COSMY approval): SPEC-01, SPEC-03, SPEC-04, SPEC-05, SPEC-06, SPEC-09 (explicit review: financial control), IMPL-01, SPEC-10 (DEV-001 withdrawn).

---

## G1: before any real participant data, in any environment

| # | Item | Owner | Evidence | Status |
|---|---|---|---|---|
| G1-01 | B20 contact reveal rule approved | COSMY management | None | NOT MET |
| G1-02 | B22 retention periods approved (counsel and CA validation) | COSMY + counsel + CA | None | NOT MET |
| G1-03 | G1-L privacy notice, consent text, purposes, retention and deletion wording, grievance route | Counsel | None | NOT MET |
| G1-04 | CORP-04 hosting contract and data-processing terms signed | Technical owner + counsel | None | NOT MET |
| G1-05 | Staging has production-grade access controls; purge plan (≤ 7 days after UAT sign-off) documented | Technical owner | None | NOT MET |
| G1-06 | Least-privilege, audited data access | Technical owner | None | NOT MET |
| G1-07 | No real participant data used before G1 is signed | Everyone | — | Control |

## G2: before Release A go-live

| # | Item | Owner | Status |
|---|---|---|---|
| G2-01 | B2 (1% + 1%), B3, B4, B7 value (0.5%), B8 (15 days / 30 days), B9 amount (₹25,000), B14, B15, B17 names, B19, B26 resolved | COSMY, counsel, CA | NOT MET |
| G2-02 | P-01 to P-05, P-08 to P-12, P-15 to P-17 approved | COSMY | NOT MET |
| G2-03 | G2-L1 participant agreements (counsel) | Counsel | NOT MET |
| G2-04 | G2-L2 CA sign-off: commission invoicing, GST fields, credit notes, cancellation, write-offs, credit refunds, TCS/TDS, internal obligations, obligors without GSTIN | CA | NOT MET |
| G2-05 | G2-L3 CA e-way bill confirmation (sets `eway_bill_mode`) | CA | NOT MET (system stays in `alert`) |
| G2-06 | CORP-01 entity evidence; COSMY Aggregation internal/external confirmed | COSMY + CA | NOT MET |
| G2-07 | CORP-02 final policy; CORP-03 named staff incl. Independent Reviewer and Director | COSMY | NOT MET |
| G2-08 | Staff roles and maker-checker assignments active and tested | Delivery + COSMY | NOT MET |
| G2-09 | Security, cross-tenant, integrity (R1–R5, D1–D3, mass balance) green; restore drill passed | Delivery | NOT MET |
| G2-10 | Zero open P0 defects | Delivery | NOT MET |
| G2-11 | COSMY UAT sign-off and production go/no-go | COSMY | NOT MET |

## G3: before Release B go-live and any live Academy payment

| # | Item | Owner | Status |
|---|---|---|---|
| G3-01 | B11 price (₹4,999) and tax treatment; B12 refund policy; B21 gateway and merchant entity | COSMY, counsel, CA | NOT MET |
| G3-02 | P-13, P-14 approved | COSMY | NOT MET |
| G3-03 | G3-L1 Academy terms, refund policy, certificate disclaimer (counsel) | Counsel | NOT MET |
| G3-04 | G3-L2 Academy GST, legal supplier, receipt format (CA) | CA | NOT MET |
| G3-05 | Razorpay merchant activation for the selling entity; webhook verification | COSMY | NOT MET. **Start activation now (long lead time).** |
| G3-06 | Test-mode payment, refund, replay, duplicate-webhook, reconciliation tests pass | Delivery | NOT MET |
| G3-07 | Any live test transaction authorised, reconciled and refunded | COSMY Finance | NOT MET |
| G3-08 | COSMY signs Release B go-live (also sets founding `certificate_due_by`) | COSMY | NOT MET |

---

## How a gate gets recorded

1. COSMY supplies evidence per row (signed approval, policy draft, provider verification pack, etc.).
2. The evidence reference is added to the row, and the status changes to `MET`.
3. When every row is `MET`, the named decision owner (CORP-03) signs the gate. Once the system exists, that signature is also stored in `release_gate_signoffs` (`POST /admin/release-gates/{gate}/signoff`). Until then this file is the record.
