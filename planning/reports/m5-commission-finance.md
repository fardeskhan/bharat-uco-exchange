# M5 commission finance: implementation report

Date: 1 December 2026. Branch `feat/m4-increment-2`. Spec: `docs/spec/cosmy-master-plan-v3.2.md` §9.8–9.12, §11.15, §11.16, §11.20, §12, §13.11–13.12.
Synthetic data only. Nothing is deployed, and the migration has been applied only to the local development database and to throwaway test databases.

## 1. Status

| Status | M5 |
|---|---|
| Code | Done for the scope in §2; exclusions in §5 |
| Tested | API 326/326 on Node 22.23.5 (13 new M5 tests); shared 768/768; web 49/49; API and web typecheck, API lint and both production builds clean |
| Integrated | A real deal through the API (dispatch, receipt, determination, accrual) is followed through invoice, payment, verification, allocation, ledger and reconciliation in the tests |
| Browser-checked | Admin Console Finance tab (all views) and participant Billing (all views) against the local build. Populated invoice and payment screens are covered by API tests, not by the browser check |
| Ops-verified | No. There is no real bank, accounting system or invoicing entity |
| Gov | Pending: B26 entity, GST rate and SAC (CA), B8, B9 (see §4) |
| Deployable / Deployed | No / No |

## 2. What was built

**Database** (migration `20261202100000_m5_commission_finance`, additive):

- Tables:
  - `commission_invoice_counters`: a gapless number per financial year.
  - `commission_invoices`: guard trigger; an issued invoice is never edited or deleted.
  - `commission_invoice_lines`: one active primary line per obligation; internal obligations refused.
  - `commission_credit_notes`.
  - `commission_line_writeoffs`.
  - `commission_payments`: dedupe key; the verifier can never be the recorder (CHECK).
  - `commission_payment_allocations`.
  - `commission_credit_refunds`.
  - `commission_entry_coverage`: at most one active covering document per ledger entry.
  - `commission_coverage_releases`.
- Append-only: credit notes, write-offs, allocations, coverage and releases.
- `commission_post_entry()` now handles all §9.8 entry types, validating the sign, reference and authority of each.
- `commission_obligation_transition()`: the §11.15 status whitelist, SECURITY DEFINER. The app role still has SELECT-only on the ledger.
- Setting `commission_invoicing_entity` is seeded **null**.

**Services**:

- `FinanceService`:
  - Invoices: draft, add and remove lines, discard, issue (B26 check, GST, supply type, staleness check, coverage, due date from B8).
  - Supplementary lines and credit notes for an uninvoiced change (Δ).
  - Payments: record, verify, reject, allocate with a proportional commission and GST split.
  - Credit refunds: mark paid, mark failed.
  - Views; notifications by e-mail.
- `FinanceActions` (maker-checker): invoice cancel, payment reverse, allocation reverse, waive, write-off and write-off reversal, correct, reverse, credit refund, credit refund cancel. The B9 Director check applies to waivers and write-offs.
- `ReconciliationService`: checks R1–R5 and unapplied receipts. A nightly job (`commission-reconciliation`, 03:15 IST) raises high flags and corrects nothing.

**API**:

- `admin/commission/*` (Finance and Super Admin). Amount-changing actions are proposals (HTTP 202).
- `commission/*` for the obligor organization: invoices, invoice PDF, payments, receipt PDF, statement. Another organization gets 404.

**Shared**: the obligation lifecycle gains the M5 transitions; new invoice, payment and credit refund lifecycles. Tests keep them equal to the database CHECKs and to the transition whitelist.

**Web**:

- Admin Console → Finance:
  - Reconciliation and the corrections queue.
  - Invoicing.
  - Payment recording and verification; verification is hidden from the recorder.
  - Obligation actions.
  - Credit refunds.
- Billing: obligations, invoices with PDFs, payments with receipts, statement.

## 3. Tests (`apps/api/test/m5-finance.test.ts`)

| Scenario | Result |
|---|---|
| Issue fails closed until the B26 entity is configured; then the number, `intra_state`, ₹600 + ₹108 GST, coverage and `due`; the app role cannot edit an issued invoice; obligor view and PDF; another organization gets 404 | Pass |
| One active primary line per obligation; remove line; discard draft | Pass |
| Two concurrent issues get consecutive, unique numbers | Pass |
| Recorder cannot verify (403); duplicate payment (409); unverified payment cannot be allocated; partial allocation 30,000 + 5,400; over-allocation refused; paid; receipt PDF; allocations append-only; R1–R4 | Pass |
| Bounced payment reversed by maker-checker: every allocation reversed; invoice and obligation reopen | Pass |
| Cancel refused with activity; approved cancel releases the line and reverses GST; reissue | Pass |
| Waiver of an invoiced obligation needs a credit note reference; status `waived` | Pass |
| B9: checker, then Director, then execution | Pass |
| Write-off and its reversal | Pass |
| Downward correction after payment → credit; refund approved, paid, then failed; R1 throughout | Pass |
| Reversal of a paid, invoiced obligation → `reversed` with a refundable credit; refund paid | Pass |
| Obligation lifecycle equals the database whitelist | Pass |
| Participants cannot reach finance admin; internal obligations are never invoiced | Pass |

Each scenario ends with the reconciliation reporting no differences. The M4 test that expected M5 entry types to be "not available" was updated: each type is now refused without its document or approved action (specific error codes asserted).

Defects found by these tests and fixed:

- A raw query read the void return of the transition function; it now runs as a statement.
- The B26 setting was missing from the settings registry.
- The coverage guard needed SECURITY DEFINER to lock a ledger row.
- Cancelling an invoice that has payments now returns `INVOICE_HAS_ACTIVITY`.
- Full waivers and reversals of invoiced obligations passed through `paid` first.

## 4. Pending COSMY Group decisions (implemented as configurable, fail-closed)

| Item | Behaviour now |
|---|---|
| B26 invoicing entity (CORP-01, CA) | `commission_invoicing_entity` is null, so **issue is refused** (`INVOICING_ENTITY_NOT_CONFIGURED`). It is set by Super Admin maker-checker; GSTIN and PAN shapes are validated |
| GST rate and SAC (CA, G2-L2) | From the rule snapshot. A rule without a rate cannot be invoiced; a draft is refused with `TAX_RATE_MISSING` (seen on the dev database). Tests use synthetic 18% / 998599 on test-only rules |
| B8 due days 15, restriction at 30 days | `invoice_due_days` sets the due date; `overdue` is shown. The restriction stays manual (P0); see §5 |
| B9 ₹25,000 Director threshold | Enforced cumulatively per obligation |

## 5. Not done in M5 (carried forward)

- B8 overdue report and the manual restriction workflow: the overdue flag exists on invoices; the report goes with the M7 reports.
- Evidence file upload for payments in the Finance console: the API accepts `evidence_file_id`; the UI records payments without it.
- Real tax invoices: the PDFs are platform statements and say so. The GST tax invoice is the invoicing entity's document, referenced by `external_ref`.

## 6. Local-only notes

- The migration was edited after it was applied to the local dev database. The dev database was patched to match (coverage guard function) and its recorded checksum updated. The B26 seed *reason* text there keeps the older wording, because `system_settings_versions` is append-only and that was respected. Fresh databases get the committed text.
- Two synthetic dev users (a Finance staff user and a buyer with a draft organization) exist in the local dev database for the browser check. Their credentials are not in the repository.
