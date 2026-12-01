# UCOEX Decision Register

Source: `cosmy-master-plan-v3.2.md` §3.1–§3.3 (canonical, unmodified). Updated 10 Nov 2026 with the recommended selections supplied by the project lead.

**Status vocabulary**
- **Recommended — pending formal COSMY approval:** the working position is selected and prefilled in the sign-off pack. It is **not** approved and doesn't count toward any gate until an authorised COSMY representative signs it.
- **BLOCKED — <party>:** can't be decided without evidence from COSMY, counsel or the CA.
- **Approved:** signed by an authorised COSMY representative, with the evidence reference recorded. *No item has this status today.*

No value below changes v3.2. Where a selection is worded differently from v3.2, the v3.2 wording governs and the difference is noted.

---

## 1. G0 decisions (prefilled in the G0 sign-off pack, Part B)

| ID | Decision | Selected working position (= v3.2 §3.1) | Gate | Status |
|---|---|---|---|---|
| B1 | COSMY as an aggregator | Separate platform org "COSMY Aggregation" with strict internal separation (identities, memberships, permissions, inventory, accounting, reporting). Treated as an internal operating unit of the COSMY contracting entity unless CORP-01 documents a separate legal entity. Its own obligations are `internal`: reported to management, never invoiced, not receivables | G0 | Recommended — pending formal COSMY approval. Legal-entity status: BLOCKED — COSMY (CORP-01, G2) and CA (G2-L2) |
| B5 | Accrual event | Only on an approved Final Quantity Determination; never because a deadline passed | G0 | Recommended — pending formal COSMY approval |
| B6 | Provisional accrual | Yes, on min(dispatched, received), the documented undisputed minimum; adjusted or reversed by the final determination | G0 | Recommended — pending formal COSMY approval |
| B7 (rule) | Quantity tolerance rule | Within tolerance, the buyer's received kg is final; outside it, a quantity dispute opens automatically and follows the documented dispute process | G0 | Recommended — pending formal COSMY approval |
| B9 (model) | Waiver and write-off authority | Finance maker + independent checker for every waiver and write-off; in-app Director as a third approver when the cumulative **gross** amount of executed waivers and write-offs on the same obligation, including the proposed one, exceeds the threshold; no reversal reduces the gross total; checked atomically on the server; no offline bypass | G0 | Recommended — pending formal COSMY approval. The "gross, no reversal reduces it" reading needs explicit approval (SPEC-09) |
| B10 | Appeals | Only dispute resolutions are appealable; once per party; within 10 calendar days; decided by an uninvolved, unconflicted Super Admin or Independent Reviewer; not waivable in the pilot | G0 | Recommended — pending formal COSMY approval |
| B13 | Founding-aggregator exception | Certificate required for all new aggregators except COSMY Aggregation and at most two named founding partners (maker-checker, recorded reasons); certificate due within 60 days after Release B go-live (G3 signature), otherwise system restriction | G0 | Recommended — pending formal COSMY approval. Partner names: BLOCKED — COSMY input |
| B16 | Team and release plan | Release A planned for 3 developers + 1 QA; a smaller team extends the schedule; no P0 control removed | G0 | Recommended — pending formal COSMY approval. Actual staffing: BLOCKED — COSMY input (G0 evidence) |
| B17 (roles) | Governance roles | Compliance, Finance, Super Admin, Independent Reviewer, plus Director for B9 actions; one person can't hold two approval positions on the same action | G0 | Recommended — pending formal COSMY approval. Names: BLOCKED — COSMY input (CORP-03) |
| B18 | Generators selling directly to buyers | No (prohibited) in the pilot | G0 | Recommended — pending formal COSMY approval |
| B23 | Hosting | One cloud provider, Mumbai region, for web, API, workers, database, private files, backups and DR copies; global CDN for static non-personal assets only after counsel confirms in writing | G0 | Recommended — pending formal COSMY approval. Provider: BLOCKED — technical owner (CORP-04 verification) |
| B24 | Deal claim window | 7 calendar days from receipt; early waiver only when both party owners waive on the current determination | G0 | Recommended — pending formal COSMY approval |
| B25 | Collection claim window | 7 calendar days from the generator's confirmation; no early waiver | G0 | Recommended — pending formal COSMY approval |
| B27 | Completion vs settlement | Decouple: operational completion doesn't wait for offline settlement confirmation (`completion_requires_settlement = false`) | G0 | Recommended — pending formal COSMY approval |
| P-06 | Aggregator treatment notice window | 5 days | G0 | Recommended — pending formal COSMY approval |
| P-07 | Admin action escalation / expiry | Escalate after 48 hours; expire 7 days after escalation; `external_review_required` never expires | G0 | Recommended — pending formal COSMY approval |

**Values mentioned with G0 decisions but gated later.** The selections for B7 ("retain 0.5%") and B9 ("above ₹25,000") include values that v3.2 gates at **G2**. They are recorded as recommended G2 values in section 2, so signing G0 approves the rule and model only, not the amounts.

## 2. G1, G2 and G3 decisions (not part of G0; shown for completeness)

| ID | Decision | v3.2 position | Gate | Status |
|---|---|---|---|---|
| B2 | Commission rates | Buyer 100 bps, seller 100 bps, no minimum; 90-day review | G2 | Recommended — commercial validation pending |
| B3 | Commission base | Final determined kg × agreed price, excluding GST | G2 | Recommended — BLOCKED — CA for invoice and tax treatment |
| B4 | Commission on collections | No in the pilot | G2 | Recommended |
| B7 (value) | Tolerance | 0.5% (configurable) | G2 | Recommended |
| B8 | Invoicing and credit terms | Due 15 days after issue; restriction at 30 days overdue | G2 | Recommended — BLOCKED — CA approval |
| B9 (amount) | Director threshold | ₹25,000 (`b9_director_threshold_paise`) | G2 | Recommended |
| B11 | Course price and tax | ₹4,999; tax treatment per the CA | G3 | Price recommended — BLOCKED — CA (G3-L2) |
| B12 | Course refund policy | Full refund before first access less a disclosed lawful deduction; policy-based partial refunds after; none after completion | G3 | Architecture recommended — BLOCKED — counsel (G3-L1) |
| B14 | Aggregator checklist | PAN; GSTIN where applicable; registration; FSSAI and permits where applicable; storage and scale evidence | G2 | Provisional — BLOCKED — counsel |
| B15 | Buyer checklist | PAN; GSTIN where applicable; registration; facility; consents; intended use; declarations | G2 | Provisional — BLOCKED — counsel |
| B17 (names) | Named staff | — | G2 | BLOCKED — COSMY input (CORP-03) |
| B19 | Late-cancellation fee | None; reason, actor, time and stage recorded | G2 | Recommended |
| B20 | Contact reveal | Only after both owners accept the same current version and hash; every reveal and view logged | G1 | Recommended |
| B21 | Gateway and merchant entity | Razorpay, Academy-only scope; start activation now | G3 | Recommended — BLOCKED — COSMY input (entity, activation) |
| B22 | Data retention | 8 years financial/deal; KYC relationship + 8 years; photos 3 years; sessions 90 days; request logs 180 days | G1 | Recommended — counsel and CA validation |
| B26 | Commission invoicing entity | The contracting COSMY entity with verified name, PAN, GSTIN, bank account | G2 | BLOCKED — COSMY input (CORP-01) and CA |

## 3. Operating parameters P-01 to P-17

All values are as in v3.2 §3.3, stored as versioned settings. P-06 and P-07 are G0 (section 1). P-01 to P-05, P-08 to P-12 and P-15 to P-17 are G2; P-13 and P-14 are G3. All are **Recommended**; P-10 `require` mode is **BLOCKED — CA** (the system runs in `alert` mode until then).

## 4. Corporate, legal and tax evidence (never prefilled)

| ID | Evidence | Owner | Gate | Status |
|---|---|---|---|---|
| CORP-01 | Legal entity details; whether COSMY Aggregation is a separate entity | COSMY + CA | G2 | Outstanding |
| CORP-02 | Conflict-of-interest policy | COSMY + counsel | G0 draft / G2 final | **Outstanding (G0)** |
| CORP-03 | Decision owner and role holders | COSMY | G0 roles / G2 names | **Outstanding (G0)** |
| CORP-04 | Hosting provider verification (two providers evaluated against the same checklist) / contract | Technical owner + counsel | G0 verification / G1 contract | **Outstanding (G0)** |
| B16 evidence | Confirmed developers and QA | COSMY | G0 | **Outstanding (G0)** |
| G1-L, G2-L1, G2-L2, G2-L3, G3-L1, G3-L2 | Counsel and CA confirmations | Counsel / CA | G1–G3 | Outstanding |
| Baseline approval | Formal approval of v3.2 by authorised COSMY representatives | COSMY | G0 | **Outstanding (G0)** |

## 5. API decisions approved during M4 Increment 2

Approved by the product owner on behalf of COSMY, 23 November 2026 (M4 Increment 2 development authorisation: "All pending COSMY architecture and API decisions are now formally approved", listing SPEC-50 and SPEC-51). Recorded in v3.2 §0.5, §13.2, §13.3 and §13.6. These are API-contract decisions; they change no business, financial or legal rule. The specification readings SPEC-42 to SPEC-49 and SVC-08 are listed in §6.

| ID | Decision | Implementation | Tests | Status |
|---|---|---|---|---|
| SPEC-50 | `GET /me` returns `my_permissions` per membership, from the live role grants. `GET /orgs/{id}` keeps `my_role` and `my_permissions`. UI visibility only: the API remains the authorization boundary | `me.controller.ts`; web `lib/permissions.ts`, `lib/orgs.ts`, every participant page | `apps/api/test/spec50-51.test.ts` (grants equal `role_permissions` for all four roles; per-org lists; removal); `apps/web/test/access.test.ts` | **Approved** (23 Nov 2026) |
| SPEC-51 | `GET /orgs/{id}/collection-agents`, `collection:manage`, active agents only, `user_id` and name only; `/members` stays owner-only. Active agent: role `collection_agent`, membership `active` and not removed, linked to a user whose account is `active`. Scheduling and reassignment use the same rule | `orgs.controller.ts`, `orgs.service.ts` `listCollectionAgents`; `collections.service.ts` `assertAgent` (adds the account-status condition); web Collections agent picker (no free-text user ID) | `spec50-51.test.ts` (owner/staff 200, finance/agent 403, cross-org 404, 401, exclusions, suspended agent `AGENT_NOT_ELIGIBLE`, `/members` 403 for non-owners) | **Approved** (23 Nov 2026) |

## 6. M4 Increment 2 specification readings (SPEC-42 to SPEC-49, SVC-08)

Approved with the proposed default of each item by the product owner on behalf of COSMY: "all pending COSMY architecture and API decisions" (23 Nov 2026), confirmed on 28 Nov 2026 as including these nine. Full options and references: `planning/m4-increment-2-decision-record.md`.

| ID | Approved position | Code |
|---|---|---|
| SPEC-42 | Dispatch capped at the reservation; the undispatched remainder is released in the seller's dispatch action (never by a job) | Implemented |
| SPEC-43 | Buyer-initiated proposals against published offers (pilot); narrower reading of §4.3 step 2 | Implemented |
| SPEC-44 | A system-opened quantity dispute closes by recorded bilateral agreement once the `mutual_agreement` determination is posted; distinct disposition and audit; other disputes and holds unchanged | **Implemented (DEC-IMPL-1, 29 Nov 2026)**: `deal-fulfilment.service.ts` `closeByAgreement`; migration `20261129100000_spec44_dispute_agreement` (outcome `mutual_agreement`); v3.2 §11.18; tests in `m4-dealflow.test.ts` (S2, other open dispute keeps the hold, `determination_pending` untouched, one-sided confirmation closes nothing) |
| SPEC-45 | Proposer and counterparty each explicitly accept the same version and hash | Implemented |
| SPEC-46 | Both parties accept an amendment | Implemented |
| SPEC-47 | Claim waiver echoes the content hash of the accepted version in force | Implemented |
| SPEC-48 | B6 = yes (`provisional_accrual_on_quantity_dispute` = true) | Implemented |
| SPEC-49 | P-03 reminders fixed on days 2 and 5; case day versioned (P-03 exception to §3.3) | Implemented |
| SVC-08 | Least privilege: Super Admin global queue; Independent Reviewers see actions only once eligible; escalation notifications to eligible reviewers | **Implemented (DEC-IMPL-2, 29 Nov 2026)**: visibility was already least-privilege; `admin-actions.service.ts` `notifyEscalation` (Super Admins + eligible reviewers) and `notifyAssigned` (newly eligible reviewers on escalated / external-review actions); v3.2 §5.7; tests in `maker-checker.test.ts` |

## 7. Mobile OTP sign-in brought forward from P1 (DEC-OTP-1)

**Status: pending formal COSMY Group approval.** Instructed by the product owner on 1 December 2026, with the sub-decisions below chosen by the product owner in the session. The code is implemented and tested. It is not an approved change to the v3.2 baseline until COSMY Group's decision owner signs it.

| ID | Decision | Spec reference | Status |
|---|---|---|---|
| DEC-OTP-1 | Bring mobile number + OTP sign-in and mobile-number verification forward from P1 into the current build | v3.2 §3 item 6 ("Mobile OTP needs TRAI DLT sender registration, so it's P1"), TM-I4, §18 Auth row | **Pending formal COSMY Group approval** |
| DEC-OTP-2 | SMS provider: MSG91 (Flow API, DLT-approved template) | TM-T11; B23 / CORP-04 (provider verification) | Pending formal approval; provider not yet verified under CORP-04 |
| DEC-OTP-3 | CAPTCHA after 2 OTP requests per number or IP: Cloudflare Turnstile; without a configured secret, requests past the threshold are refused (fail closed) | TM-T11 | Pending formal approval |
| DEC-OTP-4 | COSMY Group staff cannot use OTP sign-in; staff keep password + TOTP | §5, §16.5 | Pending formal approval |

Operational blockers before real use:
- COSMY Group DLT entity, sender ID and approved OTP template;
- MSG91 account and keys;
- Turnstile keys;
- a verified real delivery on staging;
- counsel review of the SMS wording;
- CORP-04 verification of MSG91;
- gate G1 before any real participant data.

Configuration and steps: `docs/deployment/environment.md` §3a. Code: `apps/api/src/modules/identity/otp.service.ts`, migration `20261201100000_mobile_otp`, tests `apps/api/test/otp.test.ts`.
## 8. M5 and M6 implementation readings (pending formal COSMY Group approval)

Recorded on 1 December 2026 under the master implementation authorisation. Each one is implemented as described, configurable where stated, and is **not** an approved change to the v3.2 baseline until COSMY Group's decision owner signs it.

| ID | Decision | Spec reference | Status |
|---|---|---|---|
| DEC-M5-1 | Commission invoices are issued only after COSMY Group configures the invoicing entity (setting `commission_invoicing_entity`, Super Admin maker-checker). Until then, issue is refused (`INVOICING_ENTITY_NOT_CONFIGURED`). Invoice PDFs are platform statements; the GST tax invoice is the entity's document, referenced by `external_ref` | B26, CORP-01 | **Pending formal COSMY Group approval**; B26 remains BLOCKED |
| DEC-M5-3 | B8 ladder automation (§9.10, P1): a daily job sends one reminder per stage (D+0, D+7, D+15; a late first run sends only the highest stage reached) through the e-mail outbox. Automatic restriction at `overdue_restriction_days` runs only when the new setting `overdue_auto_restriction_enabled` is on; it is **seeded off**, so restriction stays manual (a candidate flag is raised) until COSMY Group approves B8. Restriction blocks new offers and deals only, never existing deals; reinstatement and suspension stay staff decisions | B8, §9.10 | **Pending formal COSMY Group approval** (B8 needs CA approval) |
| DEC-M5-2 | A commission rule without a CA-confirmed GST rate cannot be invoiced (`TAX_RATE_MISSING`, also at draft) | G2-L2 | Pending formal approval |
| DEC-M6-1 | An appeal decision is recorded as maker-checker: an uninvolved Super Admin proposes it and an uninvolved Independent Reviewer (never a maker, by its seeded role definition) or a second uninvolved Super Admin confirms it. §5.4 lists no maker; the database requires an admin action for an `appeal_outcome` determination, and the second person is an added control | §5.4 "Appeal decision", B10 | Pending formal approval |
| DEC-M6-2 | A collection dispute resolution with outcome `rejected`, `upheld` or `insufficient_evidence` re-issues the record unchanged as a `dispute_resolution` correction, so the decided record is confirmed without a new generator confirmation (§10.4) | §10.4, §11.10 | Pending formal approval |
| DEC-M6-3 | Quality, collection and settlement disputes are raised from the DealPass, the collection and the settlement (existing endpoints); `POST /disputes` covers quantity, non-delivery, other and commission disputes | §13.10 | Pending formal approval |
| DEC-M6-4 | Voiding a deal whose commission is already invoiced is refused (`OBLIGATION_INVOICED`): Finance cancels the invoice or reverses the obligation first. When the receiving lot is short, the remainder is either a collection loss (after a `collection_loss` notice) or, if the proposal names one, a cross-lot adjustment on another active or quarantined lot of the same aggregator (after a `cross_lot` notice; a different storage location needs stock-count evidence on the dispute). Cross-lot gains are refused | §10.5, §11.13 | Pending formal approval (cross-lot implemented in 9e9c45b) |
| DEC-M6-6 | When both parties confirm the same quantity while a deal dispute is appealed, the `mutual_agreement` determination posts, the dispute closes and every undecided appeal is recorded as `withdrawn` in the same transaction (§9.4 step 3, §11.18). The resolution's merits outcome is kept on the dispute (the agreed quantity is the new current determination); the appeal is recorded as decided by the party user whose confirmation completed the agreement; a pending appeal-decision proposal then fails as stale | §9.4, §11.18 | Pending formal approval |
| DEC-M6-5 | Dispute e-mails go through the transactional notifications outbox to the active owners of the party organisations (only the organisation asked, for an information request or an aggregator notice) and SLA breaches to the active Super Admins. E-mails carry the short dispute reference, category and dates only, never amounts, evidence or personal data. Messages queued in capture mode are never delivered by a provider | §11.18, §16.9 | Pending formal approval; real delivery needs the staging provider configuration and approval |

## 8a. Internal administrator account (pending formal COSMY Group approval)

| ID | Decision | Spec reference | Status |
|---|---|---|---|
| DEC-ADMIN-1 | The internal account `dev@bucoex.com` exists in the local development database only, created through registration and e-mail verification, with a forced password change at first sign-in and 2FA required for every staff screen. No staff role was granted: after the first role, grants are maker-checker (`staff.grant_role`, two different Super Admins). The highest role is `super_admin`; it does not include the Finance, Compliance and Academy maker permissions, and combining those roles in one person concentrates duties that §5.4 separates, so that combination needs an explicit COSMY decision. No staging or production account until the identity and authorisation policy is approved; the `bucoex.com` domain's control is unverified, so nothing is sent to it | §5.3, §5.4, B17, CORP-03 | **Pending formal COSMY Group approval** |

## 9. Release B Academy readings (pending formal COSMY Group approval)

| ID | Decision | Spec reference | Status |
|---|---|---|---|
| DEC-RB-1 | Checkout is refused unless the current course terms and refund policy carry a counsel approval reference. Only local and test environments may bypass it (`ACADEMY_ALLOW_UNAPPROVED_TERMS`, refused on staging) | §8.4 "Versioned, legally reviewed terms", G3-L1 | **Pending formal COSMY Group approval** |
| DEC-RB-2 | Verified webhooks are stored and applied inline in the request (idempotent; the event row is the deduplication key) rather than through a queue; the reconciliation job covers missed events | §7 control 3 ("enqueue job") | Pending formal approval |
| DEC-RB-3 | Text lessons are stored as plain text (tags stripped on the server) and rendered as text; rich formatting is not supported in the pilot | §8.1 "sanitized rich text" | Pending formal approval |
| DEC-RB-4 | The certificate PDF prints the verification URL and, for certificates issued from migration 20261207100000 on (layout 2), a QR code that encodes the same public verification URL. Certificates issued earlier keep layout 1 (text only) so their stored SHA-256 still verifies; they are never re-issued silently. The verification page remains the authority | §8.2 | Pending formal approval |
| DEC-RB-5 | Academy revenue (category A) is reported per course: gross = payments captured in the period (including later-refunded, disputed and duplicate payments, which are shown separately); refunds by the date the gateway processed them; chargebacks lost by the date of the gateway's decision; net = gross - refunds - chargebacks lost - gateway fees (incl. tax). Amounts are gross of GST until the CA confirms the treatment of training fees (B11). Only Finance and Super Admins read it | §7.1, §8.5, §17 | Pending formal approval (finance reporting basis to be confirmed by COSMY Group Finance and the CA) |
| DEC-RB-6 | Lesson PDFs are never handed out as storage links: the API streams them, stamped on every page with the student's name and e-mail and the download time (footer plus a faint diagonal mark), and audits each download. Names outside the standard PDF font's Latin character set are written with `?` substitutions; the e-mail is always exact. Deterrence and traceability, not DRM | §8.4 "Content protection" | Pending formal approval |
| DEC-RB-7 | Settlement-report import (§8.4 item 5, P1) is a Finance upload of the gateway's settlement reconciliation CSV, matched line by line against captured payments and processed refunds; it is reconciliation only (no record is changed), one file once (SHA-256), mismatches raise a high flag. The column mapping (`entity_id`, `type`, `amount`, `fee`, `tax`, `settlement_id`, `settled_at`, paise) follows Razorpay's settlement recon format and **must be confirmed against a real export** before go-live; automatic download from the gateway API is not built (needs the live Academy account, B21) | §8.4 | Pending formal approval; external verification pending |
| DEC-RB-AUTH-1 | Authoring once learners are involved: an archived course is frozen; titles, texts, files, estimated minutes and ordering may change on a published course; pass mark, attempt limit and cooldown change only while the course has no attempts, and an assessment's questions per attempt and time limit only while it has none (database-enforced); GST mode and "required" change only before any enrolment; a question served in an attempt is replaced, never edited (database-enforced), so every attempt keeps the key it was served with; a published course returns to draft only while nobody has enrolled; a published assessment keeps at least as many active questions as it serves | §8.1, §8.4, §17 | Pending formal approval |

Blockers before paid enrolment: B21 Razorpay merchant activation and a dedicated Academy account (CORP-04), counsel-approved terms and refund policy (G3-L1), the GST treatment of training fees (B11, CA), the consumer-protection disclosures (counsel), and gate G3.
