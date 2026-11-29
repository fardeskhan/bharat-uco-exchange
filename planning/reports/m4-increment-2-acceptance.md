# M4 Increment 2 — acceptance review

Prepared 30 November 2026 for the product owner (COSMY). Branch `feat/m4-increment-2`, PR #2 (open, draft, not merged). Synthetic data only. This report does not accept the increment, approve a merge or deployment, satisfy any release gate (G0–G3) or authorise real participant data. **M4 Increment 1 remains not accepted.**

## Recommendation

**Ready for formal acceptance review as a development increment, with conditions.** No business-rule deviation was found in the SPEC-44 or SVC-08 implementation. GitHub CI is green on every milestone commit. Every role was exercised in the browser without an application error.

**Not ready for deployment.** Deployment needs work outside this increment: physical-device and real-world UAT, M5/M6 scope, the open stability and test items listed below, a deployment and security readiness review, and a separate COSMY authorisation.

Conditions before formal acceptance:

1. COSMY review of this report and of the two business-rule observations in §3 (notification scope and mail outside the transaction).
2. A decision on the protected Increment 1 corrections in `planning/spec-issues-and-implementation-requirements.md`: they are still uncommitted, and the register has no SPEC-42 to SPEC-49 or SVC-08 rows (§8).
3. A decision on M4 Increment 1 acceptance, which Increment 2 builds on.

## 1. Status at a glance

The table uses three labels on purpose:
- **Completed:** built and committed.
- **Tested:** an automated test that ran and passed in GitHub CI, or a browser check performed and recorded here.
- **Unverified:** not checked by anything that actually ran.

| Area | Completed | Tested | Unverified |
|---|---|---|---|
| DealPass flow API (propose, counter, accept, amend, dispatch, receive, quantity, quality, waiver, completion, cancellation) | Yes | CI: API suite, 284/284 tests in 22 files, six runs on `1dcb4cf` (§6) | Full deal flow in the browser with the local data (§5.3) |
| SPEC-42 to SPEC-49 (approved readings) | Yes | CI: `m4-dealflow`, `m4-commission`, `m4-integrity` and related files | — |
| SPEC-44 bilateral closure (DEC-IMPL-1) | Yes | CI (§3.1) | A browser run through a real tolerance-breach dispute (the local data has none) |
| SVC-08 eligible-reviewer notifications (DEC-IMPL-2) | Yes | CI: two `maker-checker` tests | Real mail delivery (the dev mail service only logs) |
| SPEC-50 / SPEC-51 | Yes | CI: `spec50-51.test.ts`; web `access.test.ts` | — |
| SVC-09, HASH-01, DB3-01/02/05, TEST-04 | Yes | CI | — |
| Market indicators UX-B1 to UX-B3 | Yes | CI: `ux-market.test.ts` | Behaviour with real price volumes |
| COSMY UI redesign (17 reference screens plus the aggregator dashboard, then Inventory, Collections and Organization) | Yes | Browser, all roles (§5) | Physical devices; assistive technology |
| Responsive layouts | Yes | Browser emulation at 1440, 768 and 375 px (§7) | Physical phones and tablets; other browser engines |
| Web shared layer | Yes | Local and CI: 41 web unit tests | Page rendering has no automated test (FE-R5) |

## 2. Functionality delivered in Increment 2

- **API:**
  - DealPass negotiation and acceptance with version hashes.
  - Fulfilment: dispatch, receipt, quantity determination and quality.
  - Claim window and waiver, completion, commission accrual on determinations, cancellation.
  - Escalation and maker-checker changes: SVC-08, SVC-09.
  - Integrity triggers: DB3.
  - Market indicators: UX-B1 to UX-B3.
  - SPEC-50/51 endpoints.
- **Web:**
  - Shared session, organisation, permission and API layer (FE-01 to FE-18).
  - The COSMY design system and app shell.
  - Public pages, onboarding, role dashboards (including the finance home).
  - Marketplace, listings, Bids & Offers, Orders, order detail, market rates.
  - Document centre, commission and billing, settings, admin console.
  - Inventory, Collections and Organization.
- **Not in this increment (by plan):**
  - M5 invoicing and the B8 overdue restriction.
  - The M6 dispute workflow.
  - Design gaps G-01 to G-10: OTP, membership, earnings, auctions, RFQs, verified rates, logistics, search, notifications, support.

## 3. Business-rule review against the approved decisions

### 3.1 SPEC-44 — closure by bilateral agreement

Checked against the decision record (option 1 and its conditions) and the v3.2 §11.18 row.

| Approved condition | Implementation (`deal-fulfilment.service.ts`) | Test (CI) |
|---|---|---|
| Only after **both** parties confirm the same figure | `confirmQuantity` closes only on the branch that posts `mutual_agreement` | One-sided confirmation leaves the dispute `open` |
| Only once the `mutual_agreement` determination is posted, in the same transaction | `closeByAgreement` runs after `postInTx` inside one `$transaction` | Closure, determination and ledger asserted together |
| Only the **system-opened quantity** dispute | Filter: deal subject, category `quantity`, `raised_by_org_id` null | A party-raised quality dispute stays `open` |
| States: `open`, `under_review`, `awaiting_party`; not `determination_pending` or later | Status filter on those three states only | `under_review` closes (added 30 Nov); `determination_pending` is untouched |
| A distinct disposition and audit event, not a merits decision | Outcome `mutual_agreement`; rationale names the determination; audit `dispute.closed_by_agreement` | Asserted |
| Holds stay while another deal-affecting dispute remains | Release only when no other deal-affecting dispute is active, resolved in its appeal window, or appealed (B27-aware) | Second dispute keeps the hold; no `deal.hold_released` |
| Idempotent; races handled | Conditional update by previous status, 409 `DISPUTE_CHANGED` rolls back everything; a repeated confirmation finds no matching counterparty confirmation | Repeated confirmation posts nothing and audits nothing again (added 30 Nov); stale determination returns 409 |

- **Finding:** none against the approved rule.
- **Corrected:** a code comment said disputes "in staff review" were untouched, but `under_review` does close, as §11.18 states. The comment now says so.
- **Not tested:** the `DISPUTE_CHANGED` race path. Simulating a concurrent staff action inside the transaction needs the M6 dispute endpoints.

### 3.2 SVC-08 — Independent Reviewer notifications

Checked against option 3 as approved (least privilege, narrower notifications) and v3.2 §5.7 step 2 and §5.8.

| Approved condition | Implementation (`admin-actions.service.ts`) | Test (CI) |
|---|---|---|
| Super Admin keeps the global queue; a reviewer sees an action only once eligible | Unchanged (`inbox`, `getVisible`) | Conflicted reviewer gets 404; appointed reviewer gets 404 before the refresh and sees the action after it |
| Escalation notices go to Super Admins and the **eligible** Independent Reviewers only | `notifyEscalation` filters reviewers by `eligible` | Conflicted reviewer not emailed; eligible reviewer and Super Admin emailed |
| The assigned reviewer is notified once eligibility is recorded | `runEscalation` computes newly eligible users on escalated or external-review actions and sends `admin_action_assigned` | Notified once; a second refresh does not re-notify |

Observations for COSMY (not deviations):

1. `admin_action_assigned` goes to **any newly eligible approver** on an escalated or external-review action, not only Independent Reviewers. Every recipient can open the action, so least privilege holds, but the notice reaches a slightly wider group than "the assigned reviewer".
2. Mail is sent after each action's transaction commits. If the mail service fails, the job stops for the remaining actions in that run. The next hourly run picks them up, but that run will not re-send notices for an eligibility it has already recorded. This pattern predates SVC-08.

## 4. Security

| Control | Evidence | Status |
|---|---|---|
| Authorisation checked by the API on every request; the UI only hides actions | API permission tests in CI; browser: refused pages explain why (§5) | Tested |
| Organisation isolation | Masked seller identity until acceptance; cross-org tests in CI | Tested |
| Staff MFA (TOTP) and step-up for approve and reject (SVC-09) | CI; browser sign-in with TOTP | Tested |
| Append-only ledgers, hashes, audit, maker-checker | `m4-integrity`, `m4-commission`, `maker-checker` in CI | Tested. Residual: the owner database role can still TRUNCATE (DB2-02) |
| Commission rule fail-closed | Browser: a proposal against an offer whose seller side has no approved rule in force was refused with a clear message (§5.3) | Observed |
| Dependency audit | CI `pnpm audit --audit-level high --prod`: "No known vulnerabilities found" (`6ceea34`); effect override for GHSA-7589-6fvf-x4pw | Tested |
| Secret scanning | CI gitleaks job green on every milestone | Tested |
| Token handling | Access token kept in memory; each full page load does one refresh (`/me` 401, then refresh, then 200). This is the designed pattern, not an error | Observed |

Not done, and needed before any deployment:
- Penetration test.
- Threat-model review of the new endpoints.
- Production configuration review: CORS, cookies, CSP, rate limits (SPEC-32 open).
- Backup and restore drill.
- Monitoring.
- Infrastructure security.

CI passing is not evidence of production readiness.

## 5. Browser regression (30 November 2026, local build of `1dcb4cf`, synthetic accounts)

### 5.1 Roles

| Role | Signed in | Landing | Navigation seen | Pages checked | Result |
|---|---|---|---|---|---|
| Aggregator owner | Password | Trading dashboard | Full trading, operations, organisation, documents, billing | All 13 participant pages | No errors |
| Aggregator staff | Password | Trading dashboard | Trading and operations; no Documents or Billing | Dashboard, Documents | Documents explains owner-only |
| Finance staff | Password | Finance home | Dashboard, Organization, Commission & Billing, Settings | Dashboard (4 obligations), Marketplace | Marketplace explains who can browse |
| Buyer owner | Password | Procurement dashboard | Marketplace, Bids & Offers, Orders, Market Rates, organisation, documents, billing | Dashboard, Orders (4), Inventory, Marketplace proposal | Inventory explains aggregator-only; proposal refused fail-closed (§5.3) |
| Buyer staff | Password | Procurement dashboard | No documents or billing | Dashboard, Billing | Billing explains owner and finance only |
| Generator owner | Password | Collections home | Collections, organisation, documents, billing | Collections (4), Marketplace, Billing | Marketplace refused with explanation; billing shows zero |
| Collection agent | Password | Agent home | My Pickups, Organization, Settings | My Pickups | No errors (no current assignments in the data) |
| COSMY compliance | Password and TOTP | Admin console | Console | All six console tabs | No errors |

Console: the only errors were the expected 401s on full page loads; there were no script errors.

### 5.2 Account creation

The finance-staff and aggregator-staff accounts were created on 29 Nov through the product's own invite flow:
1. The owner invites them from the Team tab.
2. The invitee registers and verifies their e-mail from the dev mail log.
3. They sign in and accept the invitation.

### 5.3 Primary workflow observation

As buyer owner, I proposed a DealPass on a marketplace offer. The API refused it with "No approved commission rule is in force for the seller side." This is the intended fail-closed control: no deal can start without an approved commission rule. The local synthetic data has no such rule in force for that seller, and creating one needs maker-checker approval, which I did not do.

The complete deal lifecycle is covered by the CI API tests rather than this browser run. The existing deals were also viewed in the browser, including the order timeline and determinations.

### 5.4 UX observation

Generator owners see "Commission & Billing" because owners hold `commission:read`, although generators do not trade on DealPasses. The page shows zero. Hiding it for generator organisations is a COSMY product choice and was not changed during the scope freeze.

## 6. Automated testing and CI

GitHub Actions runs two jobs on every push:
- **build-test:** PostgreSQL 16, restricted app role, S3-compatible storage. Steps: typecheck, lint, all workspace tests, the API suite repeated five more times to detect native process aborts on Linux (IMPL-17 evidence), build, and a high-severity dependency audit.
- **secrets-scan.**

| Commit | Content | Run | Result | Test totals (from the run log) |
|---|---|---|---|---|
| `2b5f943` | effect security override | 46149231138 | success | — |
| `f397ada` | redesign phase 1 | 46150711308 | success | — |
| `1b1bc68` | redesign phase 2 | 46155937585 | success | — |
| `3a82607` | UX validation log | 46218455340 | success | — |
| `06a2e87` | Inventory, Collections and Organization | 46223788233 | success | — |
| `6109c58` | SPEC-44, SVC-08 and docs | 46224120724 | success | — |
| `6ceea34` | finance home, responsive fixes | 46225208348 | success | shared 582/582 (3 files); web 41/41 (5 files); API 283/283 (22 files) in each of 6 runs |
| `1dcb4cf` | SPEC-44 repeat and `under_review` tests; registers | 46303691627 | success | shared 582/582; web 41/41; API 284/284 (22 files) in each of 6 runs. The new `under_review` test is one more test; the repeat-confirmation assertions extend an existing test. Audit: no known vulnerabilities |

Local checks on 30 Nov: web tests 41/41, workspace lint and both typechecks clean. The API suite needs Node 22, which is not installed on this workstation, so API results come from CI only.

## 7. Responsive validation

Every screen was checked at 1440, 768 and 375 px in Chromium device emulation; screenshots and results are in `planning/reports/ux-validation.md`, Phase 4. Three defects were found and fixed (table squeeze, search padding, admin Lots overflow).

**Unverified:** physical devices, Safari and Firefox, touch-only interaction, screen readers.

## 8. Document consistency

| Source | State |
|---|---|
| v3.2 canonical specification | §0.5 lists SPEC-50/51, SPEC-44 and SVC-08; §11.18 has the bilateral-agreement row; §5.7 step 2 has the SVC-08 note. Matches the code |
| `decision-register.md` §5–§6 | All approved; SPEC-44 and SVC-08 marked implemented with references |
| `m4-increment-2-decision-record.md` | Updated 30 Nov: "Implemented" notes and decision log (it previously still said "requires implementation") |
| `m4-increment-2-open-issues.md` | Updated 30 Nov: the SPEC-44 and SVC-08 rows describe the approved behaviour (the SPEC-44 row previously said the dispute stays open) |
| `spec-issues-and-implementation-requirements.md` | **Not updated: protected.** It has rows up to SPEC-41 and SPEC-50/51 only; SPEC-42 to SPEC-49 and SVC-08 are tracked in the Increment 2 registers instead. It also holds uncommitted Increment 1 corrections (IMPL-17, M4-STAB-01, IMPL-30). Needs a COSMY decision on those corrections before the file is touched |
| Open-issues FE-R3 | Says `/admin` and the auth pages were not in the frontend review. They have since been redesigned and browser-tested, but not code-reviewed against the FE checklist. Still open |

## 9. Protected files

Verified on 30 Nov: all four protected items are still uncommitted and were not modified in this session.

| Item | State | SHA-256 (first 16) | Last modified |
|---|---|---|---|
| `planning/reports/m4-increment-1.md` | modified, uncommitted (+39 −15 lines against HEAD) | `1452CD65463D0436` | 13 Nov 2026 |
| `planning/spec-issues-and-implementation-requirements.md` | modified, uncommitted | `CECA0B66C6CD2C49` | 23 Nov 2026 |
| `database/scripts/seed-dev-m2.js` | untracked | `F1C2DC6AD38694FD` | 12 Nov 2026 |
| `planning/reports/evidence/` | untracked, 13 files | — | newest 19 Nov 2026 |

History: commit `801b369` (23 Nov) added only the SPEC-50/51 rows to the spec-issues register. Its message records that the uncommitted Increment 1 corrections were excluded. No other branch commit touches these paths except those from the Increment 1 import.

## 10. Outstanding risks and open items

| ID | Item | Severity for acceptance | Owner |
|---|---|---|---|
| Inc 1 | M4 Increment 1 not accepted | Blocking for formal acceptance | COSMY |
| M4-STAB-01 | One native exit on Windows (cause unknown); none seen in CI's Linux stability runs | Monitor | Engineering |
| IMPL-30 | Rate-limit test S-12 timing-dependent; deterministic correction pending authorisation | Low | COSMY / engineering |
| SPEC-32 | Rate-limit policy open | Before deployment | COSMY |
| SPEC-37 | Related-party checks provisional (candidate checks only) | Before real data | COSMY with CA/legal |
| SPEC-39 | No price sanity band | Before real trading | COSMY |
| SPEC-41 | Quality dispute after acceptance: reading recorded, not confirmed | Before real trading | COSMY |
| FE-R2 | API lets finance staff cancel pickups | Decision | COSMY |
| FE-R1, FE-R4, FE-R5 | Unattached uploads not cleaned up; no web ESLint; no browser end-to-end tests | Backlog | Engineering |
| DB2-02 | Owner-role TRUNCATE possible | Before deployment | Engineering / ops |
| TEST-10 and other TEST items | Test fixture shortcuts remain | Backlog | Engineering |
| — | Three Increment 1 documentation inconsistencies, not authorised to change | Decision | COSMY |
| §3.2 | SVC-08 notification scope and mail outside transaction | Decision / backlog | COSMY / engineering |
| §5.3 | Local data lacks an approved seller-side commission rule for some offers; a browser deal run needs one approved through maker-checker | UAT setup | COSMY UAT |
| — | Physical-device, cross-browser, accessibility and real-world UAT, including dispute resolution and reviewer visibility with real staff | Before deployment | COSMY UAT |
| — | M5 invoicing / B8 and the M6 dispute workflow not built | By plan | — |
| — | Deployment, infrastructure, security review and G0–G3 gates | Before deployment | COSMY |

## 11. What remains before deployment

1. Formal acceptance of Increments 1 and 2 by COSMY.
2. Real-world UAT with COSMY staff on physical devices, covering dispute resolution and reviewer visibility end to end.
3. The deployment and security readiness review (§4) and the gate approvals.
4. A separately authorised decision to merge PR #2 and to deploy.
