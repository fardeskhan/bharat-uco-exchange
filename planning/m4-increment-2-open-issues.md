# M4 Increment 2 — open-issues register

Started 18 November 2026. Authorisation: product owner, 18 Nov 2026 (M4 Increment 2 development; target 24 Nov 2026). Synthetic data only; no deployment, real participant data or release-gate bypass. **M4 Increment 1 remains not accepted.** Nothing here is marked resolved without evidence.

## A. Carried forward from the Increment 1 review

| ID | Status in the review | Increment 2 action | Current state | Evidence |
|---|---|---|---|---|
| SVC-09 | Open — confirmed deviation from §13.12 line 1789 | Reject now requires password + TOTP like approve (controller schema, service `reauth.verify`, web inbox form) | **Implemented; awaiting review** | `maker-checker.test.ts` "SVC-09 …" (no step-up 400, wrong password 401 audited, record unchanged, then success); `m4-dealflow.test.ts` SVC-09 regression |
| SVC-12 | Closed (not a defect); add the missing Super Admin negative test | Test added: a Super Admin proposing a rule gets 403 and nothing is created | **Test added** | `m4-commission.test.ts` (SVC-12 follow-up) |
| SVC-08 | Open — specification clarification (notification vs visibility) | **Decided 23–28 Nov 2026:** option 3 (least privilege; notify eligible reviewers). §5.8 visibility unchanged; escalation notices now go to Super Admins and eligible reviewers only, and newly eligible reviewers are notified | **Approved — implemented 29 Nov 2026 (DEC-IMPL-2, `955e712`)** | `maker-checker.test.ts` (two SVC-08 tests); `m4-increment-2-decision-record.md` |
| HASH-01 | Open | `canonicalJson` refuses keys that collide after NFC and sorts keys by their NFC form | **Implemented; awaiting review** | `dealpass-hash.test.ts` (collision at top level, nested, in a version; NFC-order sort) |
| DB3-01, DB3-05 | Open | `deal_items` guard: version of the same deal, lot of the deal's seller, identity/qty frozen, movement links write-once and must be the item's own reserve/dispatch movement | **Implemented; awaiting review** | migration `20261118100000_m4_inc2_integrity`; `m4-integrity.test.ts` |
| DB3-02 | Open | `deal_confirmations` insert guard: version and determination of the same deal; org must be buyer or seller | **Implemented; awaiting review** | same |
| DB2-02 / TEST-03 | Open | Verified that the app role cannot TRUNCATE append-only and protected tables (privilege layer). Owner-role TRUNCATE is not trigger-protected (PostgreSQL row triggers do not fire on TRUNCATE) | **Test added; owner-role residual risk stays open** | `m4-integrity.test.ts` TRUNCATE block |
| TEST-04 | Proposed | Owner-role UPDATE/DELETE of `deal_confirmations` refused (APPEND_ONLY) | **Test added** | `m4-integrity.test.ts` |
| TEST-06, TEST-09 | Proposed | New deal-flow tests build orgs through the real verification API, stock through a confirmed collection record and lot receipt, offers through §13.7, deals through §13.8; version hashes are computed by the server | **Partly addressed** — Increment 1 test fixtures (`helpers-m4`) unchanged; helpers-m2 shortcuts (capability approval, agent membership, site assignment) remain | `helpers-deal.ts`, `m4-dealflow.test.ts` |
| TEST-10 | Proposed | Unchanged: `totpCode()` still resets the replay step for fixtures | **Open** | — |
| TEST-01 … TEST-27 (others) | Proposed | Not individually addressed in this increment unless listed above | **Open** | — |
| M4-STAB-01, IMPL-30 | Open | Not touched. Any recurrence during Increment 2 runs is recorded in the run log | **Open** | `planning/reports/evidence/` (gitignored logs) |
| SPEC-32 / UAT-08, SPEC-33, SPEC-37 | Open / provisional | Unchanged. SPEC-37 checks now block `POST /deals` (422 RELATED_PARTY) and raise a `deal_related_party` flag; still provisional | **Open** | `m4-dealflow.test.ts` related-party test |
| Three documentation inconsistencies (manifest batch2-run3 row; §7 opening sentence; "Count" vs "record" exit codes) | Unresolved, not authorised | Not touched | **Open — awaiting authorisation** | — |

## B. New specification readings recorded in Increment 2 (no silent policy)

**All eight readings below were approved with their proposed defaults (23 Nov 2026, confirmed 28 Nov 2026; `decision-register.md` §6).** SPEC-44 needed a code change (DEC-IMPL-1), implemented on 29 Nov 2026 (`closeByAgreement`, migration `20261129100000_spec44_dispute_agreement`); the others confirm what is built.

| ID | Gap | Reading implemented | Who decides (before approval) |
|---|---|---|---|
| SPEC-42 | §11.13 dispatch: may the seller dispatch more or less than the reserved (accepted) quantity? | Dispatch is from the reservation: more than reserved is refused (`422 DISPATCH_QUANTITY_INVALID`); the undispatched remainder is released at dispatch | COSMY |
| SPEC-43 | §13.8 `POST /deals` has no counterparty field, so only the buyer can open a deal against an offer, although §4.3 says "the buyer or the seller proposes" | Buyer-initiated proposals only; the seller negotiates by countering | COSMY |
| SPEC-44 | §11.18 has no transition for a **system-opened** quantity dispute after the parties agree a figure (`mutual_agreement`); the raiser is the system, so it cannot be withdrawn | Before approval: the dispute stayed `open` for Compliance (M6). **Approved reading, implemented 29 Nov 2026 (DEC-IMPL-1):** once both parties confirm the same figure and the `mutual_agreement` determination is posted, the system-opened quantity dispute closes by recorded bilateral agreement in the same transaction (not a merits decision); holds are released only if no other deal-affecting dispute remains (v3.2 §11.18) | COSMY / M6 design |
| SPEC-45 | §9.1 rule 3 and §13.8: does the proposer also need an explicit `terms_accept`? | Yes: both owners accept the same version and hash explicitly; proposing is not accepting | COSMY (confirm) |
| SPEC-46 | §11.13 amendments: §13.8 says the counterparty accepts; §11.13 says "both parties then accept it" | Both parties' owners accept the amendment (stricter reading) | COSMY (confirm) |
| SPEC-47 | §9.7 waiver `{determination_id, content_hash}`: which content hash? | The content hash of the version in force (accepted version) | COSMY (confirm) |
| SPEC-48 | B6 had no setting key | New versioned setting `provisional_accrual_on_quantity_dispute` (financial; seeded `true` = the B6 RECOMMENDED value; maker-checker to change) | COSMY (formal approval of B6) |
| SPEC-49 | P-03 reminders on days 2 and 5: P-03 has a setting for the case day only | Implemented with days 2 and 5 as constants from §3.3 (not a setting); each reminder once per deal, audited, nothing decided | COSMY: whether the reminder days should become versioned settings |

### B2. API decisions approved on 23 November 2026

| ID | Decision | Status | Implementation and evidence |
|---|---|---|---|
| SPEC-50 | Permissions per membership in `GET /me` (UI visibility only; `GET /orgs/{id}` keeps them) | **Approved — implemented** | v3.2 §0.5, §13.2; `decision-register.md` §5; `spec50-51.test.ts`, web `access.test.ts` |
| SPEC-51 | `GET /orgs/{id}/collection-agents` (`collection:manage`; active agents; `user_id` and name only); `/members` stays owner-only; scheduling uses the same active-agent rule | **Approved — implemented** | v3.2 §0.5, §13.3, §13.6; `decision-register.md` §5; `spec50-51.test.ts` |

## E. Frontend review findings (source batches 1–4) and what was done

The web app now has one shared layer: session (`lib/session.tsx`, `/me` loaded once), organization context (`lib/use-org.ts`, `lib/orgs.ts`), permissions (`lib/permissions.ts`), API client (`lib/api.ts`), errors (`lib/errors.ts`), actions (`lib/use-action.ts`), section loading (`lib/use-load.ts`), uploads (`lib/upload.ts`), formatting (`lib/format.ts`) and labels (`lib/labels.ts`). Pages show actions by permission; the API still checks every request. Web unit tests: `apps/web/test` (run in CI).

| ID | Finding | Resolution | Status |
|---|---|---|---|
| FE-01 | No shared permission model; pages checked `role` strings | `can(membership, permission)` from `/me` `my_permissions` (SPEC-50) on every participant page | Fixed |
| FE-02 | Organization selection rules differed per page; marketplace offered unverified orgs and collection agents | One eligibility rule per page in `lib/orgs.ts` (`FEATURES`), shared by the dashboard links and the pages | Fixed |
| FE-03 | Deal page showed every action regardless of permission | Accept, amendment decisions, cancel, quantity, quality acceptance and waiver need `deal:accept`; counter, reject, withdraw, dispatch, receive, quality dispute and amendments need `deal:propose`; settlement actions need `settlement:report` | Fixed |
| FE-04 | Collections showed Confirm / Report a problem to org staff, the request form to finance staff, the CSV link to non-owners, management and payout actions to finance staff | Each action gated by its endpoint's permission (`collection:request/confirm/manage/execute`, `settlement:report`, `org:manage` for the CSV); finance staff no longer reach the page | Fixed |
| FE-05 | Inventory offered to finance staff, who get 403 everywhere | Inventory needs `inventory:manage`; offers section needs `offer:manage` | Fixed |
| FE-06 | Org page gated on `my_role`; read `?org=` once from `window.location` | Gated on `org:manage`; org context from the URL via `useSearchParams` | Fixed |
| FE-07 | Org context lost between pages | `?org=` kept on every link (`orgHref`), remembered for the browser tab, invalid or ineligible values replaced | Fixed |
| FE-08 | Staff could not list agents; free-text agent user ID | Agent picker from `GET /orgs/{id}/collection-agents` (SPEC-51); free-text field removed | Fixed |
| FE-09 | `/offers` errors silently swallowed; commission errors always read "not visible to your role" | Errors shown per section; commission is requested only with `commission:read` and a load failure reads "Could not be loaded" | Fixed |
| FE-10 | `Promise.all` blanked whole pages; `load()` didn't handle 401 | Each section loads independently (`useLoad`); an unrecoverable 401 anywhere sends the user to sign in (session layer) | Fixed |
| FE-11 | Idempotency key was per HTTP call and regenerated on the post-refresh retry | Key fixed per call across the refresh retry; per user action in `useAction` (kept until the action succeeds) | Fixed |
| FE-12 | Evidence uploaded before the action was validated; an API refusal left unused uploads | All fields and files validated (type, size, count) and the action confirmed before any upload; a resubmitted file reuses its verified upload. **Residual:** an upload followed by an API refusal still leaves one unattached file; the API has no clean-up of unattached files (FE-R1) | Mitigated |
| FE-13 | Three upload implementations; duplicated `msg`/`rupees`/`toPaise`/`act` helpers | One each in `lib/` | Fixed |
| FE-14 | Empty amendment could be submitted; prompt reasons shorter than 5 characters silently ignored | Amendment needs a price or quantity; short reasons are reported | Fixed |
| FE-15 | "Close lot" depended on the `'0.000'` format; live record chosen with `.at(-1)` | `isZeroQty`; live record chosen by `server_received_at` | Fixed |
| FE-16 | Adjustment help text claimed owner-only large adjustments (unverified) | Verified against `inventory.service.ts` (above the threshold only the owner may request); wording kept, clarified | Verified |
| FE-17 | Missing confirmations on binding or irreversible actions; `href="#"` CSV anchor | Confirmations added (reject, withdraw, dispatch, receive, decline amendment, cancel agreement, quality acceptance, settlement confirmation, collection confirmation, record correction, agreement, submission, archiving); CSV is a button | Fixed |
| FE-18 | Header always showed Sign in / Register | Signed-in users see Dashboard and Sign out | Fixed |

**Residual and new items (not fixed here):**

| ID | Item | Owner |
|---|---|---|
| FE-R1 | No server-side clean-up of verified but unattached files (uploads whose action was then refused) | API backlog (files module) |
| FE-R2 | `POST /collections/{id}/cancel` is `@OrgPermission(null)`: the API lets finance staff cancel pickups (only agents are refused). The UI now shows cancel only with `collection:request` (generator) or `collection:manage` (aggregator). Whether the API should require those permissions is a COSMY decision; the API was not changed | COSMY decision |
| FE-R3 | The COSMY console (`/admin`), login, register, invite and verify-email pages were not part of the reviewed batches and are unchanged apart from sharing the API client | Later review |
| FE-R4 | The web app has no ESLint configuration (`pnpm -r lint` covers the API only) | Tooling backlog |
| FE-R5 | No browser end-to-end tests yet (planned with Playwright); the web unit tests cover the shared layer, not page rendering | Test backlog |

## D. Defects found during Increment 2

| ID | Found by | Defect | Fix | Evidence |
|---|---|---|---|---|
| INC2-D1 | First GitHub CI run (Linux), stability run 5 of 5 | Two concurrent acceptances on the same lot deadlocked (40P01 → 500 instead of 409): the deal item's FK took KEY SHARE on the lot before the reservation's FOR UPDATE | Lock the lot FOR UPDATE before inserting the deal item (acceptance and quantity amendment) | O-02 test now repeats the race 5 times; local full suite 262/262; Linux CI run 44486730331: success, stability loop 5/5 |
| INC2-D2 | First GitHub CI run | The workflow file never parsed, so CI had never run in any repository | Quoted step name (`af76e01`) | CI executed on 18 Nov |
| INC2-D3 | First GitHub CI run | secrets-scan (gitleaks) failed before scanning: missing `pull-requests: read` | Job-level permission added | CI run 44486730331: secrets scan success |
| UAT-D1 | Browser UAT | Parallel token refreshes after a full page load: the second failed and the deal pages showed "Authentication is required." | Single in-flight refresh in the web API client | UAT re-test PASS |
| UAT-D2 | Browser UAT | Deal page did not show who had accepted the current version | Acceptance status shown; Accept/Withdraw hidden when no longer valid | UAT re-test PASS |
| UAT-D3 | Browser UAT | Missing e-way bill (alert mode) not shown on the deal page | Chip added | UAT re-test PASS |

## C. Known limitations of this increment so far

- B8 overdue-commission restriction on new deals is M5 (not enforced).
- Web UI for the participant DealPass flows: see the delivery checklist.
- Owner-role TRUNCATE remains possible (DB2-02 residual).
- `deal.claim_window_closed` is audited when both parties waive; when the window simply passes, completion is audited but no separate `claim_window_closed` entry is written.
