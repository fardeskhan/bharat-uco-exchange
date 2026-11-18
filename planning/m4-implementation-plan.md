# M4 — DealPass and Reservations: implementation plan (for review before architectural changes)

Date: 12 Nov 2026 · Baseline: `ee3bc7d` on `feat/m0-foundation` · Authorisation: M4 **development only** (synthetic data; no deployment, no real participant data, no G0/G1/G2 bypass). Sources: v3.2 §4.3, §9.1–§9.7, §9.8 (posting only), §9.13, §10.3, §11.13, §11.14, §12 (marketplace and DealPass tables), §13.8–§13.9, §14 TM-I6/TM-D1, §18.

## 0. Carried conditions — done first, before any M4 code

| # | Condition | Plan |
|---|---|---|
| C1 | Recovery-code least privilege | Migration: change `ucoex_apply_grants()` so every grant refresh also runs `REVOKE DELETE, TRUNCATE ON user_recovery_codes` and replaces table-wide `UPDATE` with column-level `UPDATE (used_at, revoked_at)`. The trigger stays as defence in depth. Tests: the app role gets `permission denied` for DELETE and for UPDATE of `code_hash`/`user_id` (privilege layer, before the trigger) |
| C2 | SPEC-33 provisional | Already recorded as "Implemented (provisional) — COSMY to confirm". Kept, plus a line in every milestone report until confirmed |
| C3 | Recovery-code email | Clarify in the report and the register: the email `mfa_recovery_code_used` contains **only the number of unused codes left** (`{remaining: "9"}`), never a code. Add an explicit test that the captured email's data has exactly the key `remaining`. The existing test already checks no plaintext code appears in any response, audit row or email; extend it to the application log (capture mode prints only the template name and data) |
| C4 | SPEC-32 / UAT-08 | Unchanged and open; not touched in M4 |

## 1. Scope split (what M4 does and does not include)

**In M4**
- **DealPass lifecycle (§11.13):** propose from a published offer, counter, accept with hash check, reject, withdraw, version expiry (P-01), cancel-request/agree with reason (B19).
- **Atomic acceptance:** reserve through the existing `InventoryService.reserve()` (ordered `FOR UPDATE`), create both commission obligations as `pending`, accept the deal and reveal contacts (B20), all in one transaction.
- **Dispatch:** seller, with evidence; a `dispatch` movement; e-way bill per P-10 (`alert` stamps `eway_bill_missing_at` and queues it for Compliance; `require` rejects).
- **Receive:** buyer, with evidence; sets `claim_window_ends_at`. Within the B7 tolerance a `tolerance_rule` determination is posted. Outside it a `quantity` dispute opens automatically, plus a provisional `undisputed_minimum` determination when B6 = yes.
- **Determinations (§9.4):** `post_determination` with D1, D2 and D4 enforced by the database and the protocol, a `STALE_DETERMINATION` check and the appeal guard (interface only until M6).
- **Party-driven determinations:** `quantity/confirm` (`mutual_agreement`) and amendment acceptance in `quantity_final` (`price_adjustment`).
- **Quality:** accept, or dispute within the claim window (opens a `quality` dispute, `affects_commission = true`, `dispute_hold`).
- **Amendments:** in `accepted`, `dispatched`, `received` and `quantity_final`; only price and quality terms in `quantity_final`; the previous accepted version stays in force until both accept.
- **Claim window and waiver (§9.7, B24):** completion check on every relevant event, plus an hourly `claim-window-close` job (B27 = decouple by setting).
- **Jobs:**
  - P-03 `non_response` job: sets the flag and opens a dispute only — no status change, no accrual;
  - P-09 reservation-not-dispatched alert: alert only, never releases;
  - version-expiry job.
- **Deal settlements (Category B):** `/deals/{id}/settlements` using the M2 settlement service; `settlement_status` derived; no gateway path.
- **Counterparty contact (B20):** 403 before acceptance; every view audited as `deal.contact_viewed`; contacts never appear in other deal responses.
- **Related-party block (§4.3 / TM-I6):** buyer and seller may not share an active member, an org PAN hash or a beneficial-owner PAN hash (`422 RELATED_PARTY`).
- **Web:**
  - propose from a marketplace card;
  - the DealPass page with **three separate badges** ("Deal", "Settlement (offline, between parties)", "COSMY commission, your side");
  - an accept dialog showing the version hash;
  - dispatch, receive, quality, amendment and claim-waiver flows;
  - contact reveal;
  - staff queue entries (e-way missing, one-sided cancel requests).

**Deferred, with only the interfaces M4 needs**
- **M5 — invoices and money:** invoices, payments, allocations, credit notes, write-offs, credit refunds, coverage, B8 overdue restriction, commission corrections/waivers, R1–R4.
- **M6 — dispute workflow:** claim, review, `dispute_resolution`/`appeal_outcome` determinations by maker-checker, appeals (B10), returns (`return_in`), voids, admin price adjustments, §10.5 collection corrections, the determination letter. M4 opens the disputes (as M2 did) and sets/clears `dispute_hold`, but never decides one.
- **M7:** `statement.pdf` (see SPEC-36), reports, the nightly D2/D3/R5 integrity job (M4 adds the checks as functions and tests).

## 2. Architectural decisions that need your approval

| # | Decision | Why | Alternative |
|---|---|---|---|
| **AD-1** | **Minimal commission ledger in M4**: `commission_rules`, `commission_obligations`, `commission_ledger` 🔒 with only `accrual` and `reversal` entries (all *uncovered*, i.e. in Δ(o) — there are no invoices yet), posted only by one `commission_post_entry()` path called from `post_determination` | §9.4 step 5 requires the accrual and reversal in the **same transaction** as the determination. Building determinations without them would mean retrofitting atomicity in M5 | Defer all commission tables to M5 and make M4 determinations accrue nothing (violates §9.4/B5 semantics; Q-04, F-17 would be untestable) |
| **AD-2** | **Commission rules are data, activated by maker-checker** (`commission.rule_activate`, §5.4 row "Commission rule activation": maker Finance; checker Super Admin or Independent Reviewer; the maker excluded). Rules are versioned and effective-dated and never change existing deals (TM-A4). No rule is seeded active. With no active rule for a side, `POST /deals` and accept return `422 COMMISSION_RULE_MISSING`. Tests and UAT create synthetic rules through the maker-checker path | B2 (100 bps / 100 bps) is "Recommended — commercial validation pending" and B3 is BLOCKED on the CA. Seeding an active rule would silently turn a provisional value into policy | Seed a "provisional" active rule (rejected: converts a pending decision into behaviour) |
| **AD-3** | `post_determination` as **one TypeScript service function inside one Prisma transaction**, locking `deal_passes … FOR UPDATE` first, then both obligations buyer-first; the database enforces D1 (`UNIQUE(deal_id) WHERE supersedes_id IS NULL`, `UNIQUE(supersedes_id)`), D4 (`UNIQUE(admin_action_id)`) and the method CHECKs; determinations, versions, confirmations and ledger are append-only | Same pattern as the M0–M3 locking code; the invariants live in the database | A PL/pgSQL function like `inv_apply_movement()` (harder to test and audit for the commission maths) |
| **AD-4** | **Reservation through the existing inventory primitive** (`InventoryService.reserve`, ordered locks, `INSUFFICIENT_QUANTITY`), dispatch through `apply('dispatch')`, release on cancel through `apply('release')`. DealPass depends on inventory, commission, organizations, admin, settings, files (§16.3 matrix already allows it) | Reuses the proven O-02 path; no new quantity writer | — |
| **AD-5** | **Content hash** = SHA-256 of canonical JSON (sorted keys, no whitespace) of the version's material terms (qty, price, tolerance, quality specs, delivery terms and dates, commission rule snapshots and estimates, GST fields, kind, parent version). Stored on the version; the client must echo it | §9.1 rule 2 | — |
| **AD-6** | No new runtime dependencies. `statement.pdf` deferred (SPEC-36) | Avoid an unreviewed PDF library | Add a PDF library now |

### 2a. Approval conditions (COSMY, 12 Nov 2026 — conditional approval of AD-1 to AD-6)

The approval was given on a summary; these conditions bind the implementation.

**AD-1 — ledger compatibility**
- `commission_ledger` uses the canonical §12 columns and entry-type names, so M5 extends it rather than replacing it. In M4 only `accrual` and `reversal` are posted.
- It is append-only. A reversal must reference the entry it reverses (`reverses_entry_id`, `UNIQUE`), with an amount that is the exact negation.
- Entries commit or roll back together with their determination.

**AD-2 — commission rules**
- Maker Finance; checker Super Admin or Independent Reviewer; the maker is excluded.
- `commission_rules.test_only` (boolean). A test-only rule can be created and used only when `APP_ENV` is `local` or `test`. In any other environment the rule resolver ignores test-only rules, and creating one is refused.
- No rule is seeded. With no approved, effective rule: `422 COMMISSION_RULE_MISSING`.
- B2 and B3 are not approved by this work.

**AD-3** is unchanged.

**AD-4**
- Reuses `InventoryService.reserve()` unchanged.
- O-02: of two simultaneous acceptances on the last 500 kg, one succeeds and the other gets `409 INSUFFICIENT_QUANTITY`. Stock never goes negative.

**AD-5 — version hash**
- The server builds the canonical representation itself (`dealpass-hash-v1`) from stored values, never from client JSON:
  - deal id, version id and number, kind, parent version;
  - qty, price, tolerance, quality specs, delivery terms and dates, GST fields;
  - both commission rule snapshots and estimates;
  - expiry.
- Canonical form: keys sorted, no insignificant whitespace, numbers as fixed-scale decimal strings, timestamps in UTC ISO.
- `content_hash = sha256(canonical)`, with `hash_version` stored on the version.
- The client only echoes the hash it was shown; the server recomputes it from the stored version and compares.
- Any changed term gives a different hash. An old hash never authorises a newer version, because the version id is inside the hash.

**AD-6** — Deferred to M7. Every statement field stays available through `GET /deals/{id}`, `/versions`, `/determinations` and the audit log.

**SPEC-37 — not approved as policy**
- Implemented as three **separate, named candidate checks**, each with its own reason code and audit entry: `shared_member`, `same_org_pan`, `same_beneficial_owner_pan`.
- They are switched individually by a versioned setting, `related_party_checks` (provisional, maker-checker to change).
- They are documented as candidate checks pending COSMY and CA/legal review, not as legally equivalent tests of common control.

**SPEC-38** — A one-sided cancel request is a Compliance flag only; it never cancels automatically.

**SPEC-40** — An aggregator may buy from another eligible seller, never from its own offer. This is enforced in the service and by a database CHECK (`buyer_org_id <> seller_org_id`, already in §12).

## 3. Specification gaps to record before implementing (no silent policy)

| ID | Gap | Proposed handling |
|---|---|---|
| SPEC-34 | Commission posting is needed by M4 determinations but the ledger is M5 | AD-1 |
| SPEC-35 | No approved commission rule exists (B2/B3 pending) | AD-2: refuse with `COMMISSION_RULE_MISSING`; never seed an active rule |
| SPEC-36 | `GET /deals/{id}/statement.pdf` needs a PDF renderer | Defer to M7 with the reports; `GET /deals/{id}` already exposes every value the statement shows |
| SPEC-37 | Related-party block: "share a member or an owner PAN" — "owner PAN" undefined | **Not approved as policy (see §2a).** Three separately switchable *candidate* checks (`shared_member`, `same_org_pan`, `same_beneficial_owner_pan`) under the provisional setting `related_party_checks`; pending COSMY and CA/legal review. The TM-I6 fraud flag is raised from the compliance module, which `dealpass` may not call (§16.3), so it is deferred to the increment that wires the proposal endpoint |
| SPEC-38 | "A one-sided cancel request goes to admin review" — no admin endpoint is specified | M4 records it (`cancel_request` confirmation), flags the deal for the Compliance queue and notifies; resolution is an ordinary dispute in M6. No automatic cancellation |
| SPEC-39 | `deal_versions`: "price within the configured sanity band" — no setting exists | No band enforced until COSMY defines one (would be a new P-parameter); record it |
| SPEC-40 | Can an approved aggregator buy from another aggregator's offer (§13.7 browse allows it)? | Allow buyer = verified buyer **or** approved aggregator, as §11.13 (create) states; never the seller's own org |

## 4. Data model (one migration, `…_m4_dealpass`)

`deal_passes`, `deal_versions` 🔒, `deal_confirmations` 🔒, `deal_items`, `deal_quantity_determinations` 🔒, `commission_rules`, `commission_obligations`, `commission_ledger` 🔒 — columns, uniques and CHECKs exactly as §12. Additions limited to:
- `deal_passes.eway_bill_missing_at` / `eway_bill_mode_at_dispatch` (already in §12);
- `cancel_requested_*` flags for SPEC-38.

Lifecycles added to `@ucoex/shared`: `DEAL_LIFECYCLE`, `DEAL_QUALITY_LIFECYCLE`, `COMMISSION_OBLIGATION_LIFECYCLE` (M4 transitions only: `pending → accrued`, `→ reversed`). Each gets the generated L-01 tests and the DB CHECK alignment test.

## 5. Test plan (canonical IDs)

| Area | IDs in M4 | Deferred (milestone) |
|---|---|---|
| Lifecycle | F-15, F-16, F-20 (hold, history kept), OUT-08, L-01/L-02 for the new lifecycles | — |
| Reservation and concurrency | **O-02 via two simultaneous acceptances on the last 500 kg**; crossing multi-lot accepts; cancel releases; mass balance after accept/dispatch/cancel | — |
| Version and hash | F-15, accept with a stale or expired version (409 VERSION_CONFLICT / 410 VERSION_EXPIRED), wrong hash, **both owners must accept the same version and hash**, staff without `deal:accept` 403 | — |
| Determinations | F-17/Q-04 (tolerance 998), F-18/Q-06 (B6 = no), Q-05 (B6 = yes, provisional then mutual agreement at 950 — the admin-resolution half is M6), Q-07 via amendment, AMD-01, AMD-02, D1/D2/D4 constraints, concurrent `quantity/confirm` → one succeeds, other 409 STALE_DETERMINATION | CON-01, CON-02 (admin/appeal paths, M6); CON-05 (invoices, M5) |
| Claim window and completion | CLM-01–09, CLM-12, CMP-01–04 | CLM-10, CLM-11 (dispute resolution, M6) |
| Settlement separation | F-19, SEP-02 (paid half after M5), SEP-04 (UI) | SEP-01 "due", SEP-03 overdue (M5) |
| Other | EWB-01/02, CTC-01, CAN-01, O-06, P-09 alert (alert only, nothing released), RELATED_PARTY | Q-01–03 admin outcome (M6) |
| Security | S-01 sweep over every new route, cross-org probes (deal of another org → 404), contact never in other responses, three-badge separation | — |
| Browser UAT | propose → counter → both accept (hash shown) → contact reveal → dispatch → receive → tolerance determination → quality accept → claim waiver → completed; plus an outside-tolerance deal and a cancellation | — |

## 6. Sequence and checkpoints

1. C1–C3 (carried conditions), with tests, as a separate small commit.
2. Register SPEC-34–40; schema, migration and lifecycles; drift check.
3. Commission rules, obligations and the posting path (AD-1/AD-2) with golden tests.
4. DealPass propose/counter/accept/reject/withdraw/expiry and atomic reservation.
5. Dispatch, receive, `post_determination`, tolerance and provisional paths, quantity confirm, quality, amendments.
6. Claim window, waiver, completion, jobs (P-01, P-03, P-09, hourly completion), deal settlements, contacts, related-party block.
7. Web UI; browser UAT.
8. Full verification on Node 22 (API + shared, lint, typecheck, builds, audits, migrations, drift); report `planning/reports/m4.md` with the decision and deviation registers; separate commit.

## 7. Increment 1 (authorised 12 Nov 2026; later increments are not authorised)

**In Increment 1**
- Register SPEC-34–40 with their approved interpretations and the unresolved policy gaps.
- **Schema** (migration `…_m4_dealpass`, its own commit) for all eight tables:
  - constraints per §12 and §9.4: D1/D4 uniques, method CHECKs, `buyer_org_id <> seller_org_id`, ledger uniques;
  - append-only registration;
  - `commission_post_entry()` (SECURITY DEFINER) as the only ledger writer — the app role has no INSERT on `commission_ledger` and cannot write obligation caches;
  - a `deal_passes` guard trigger refusing status changes the §11.13 graph does not allow, and changes to party or identity columns;
  - `commission_rules.test_only`, plus validation references and an exclusion constraint against overlapping active rules (`btree_gist`).
- **Lifecycles** in `@ucoex/shared`, with the generated L-01 tests and the L-02 DB alignment test (separate commit):
  - `DEAL_LIFECYCLE` (all of §11.13 as data);
  - `DEAL_QUALITY_LIFECYCLE`;
  - `COMMISSION_OBLIGATION_LIFECYCLE` — §11.15 states; transitions limited to the M4 ones (`accrue`, `repost`, `reverse_unaccrued`). Invoice, payment, waiver and write-off transitions are M5.
- **Version hash** `dealpass-hash-v1`: canonicaliser and verifier in `@ucoex/shared`, with golden tests. It is not yet wired to an accept endpoint (Increment 2).
- **Commission rules:**
  - `POST /admin/commission/rules` creates a `pending_approval` rule and a `commission.rule_activate` action;
  - approval activates it; rejection returns it to `draft`;
  - a non-test rule needs a commercial-validation reference and a CA-validation reference, or the proposal is refused;
  - test-only rules are allowed only when `APP_ENV` is `local` or `test`;
  - the resolver fails closed with `COMMISSION_RULE_MISSING`;
  - `GET /admin/commission/rules`.
- **Obligations and determination posting:**
  - `CommissionService.createObligations()` (rule snapshot, `treatment` from `is_cosmy_internal_unit`);
  - `DeterminationService.post()` following §9.4 steps 1–6 for the methods M4 produces (`tolerance_rule`, `mutual_agreement`, `undisputed_minimum`, `price_adjustment`). Methods that need a dispute resolution (`dispute_resolution`, `appeal_outcome`, `return`) are refused until M6.
- **Read-only party endpoints** for the isolation tests: `GET /deals/{id}`, `/deals/{id}/versions`, `/deals/{id}/determinations`, `GET /commission/obligations`.
- **Related-party candidate checks** as a service under the provisional `related_party_checks` setting. Not yet called by an endpoint.

**Not in Increment 1:** propose, counter, accept, reserve, contacts, dispatch, receive, quality, amendments, the claim window, completion, jobs, settlements and the web UI (Increment 2 onwards). Also nothing from M5 or M6.

**Nothing in M4 will:**
- release a reservation automatically;
- decide a dispute;
- accrue commission because a deadline passed;
- confirm a collection;
- weaken an existing control.
