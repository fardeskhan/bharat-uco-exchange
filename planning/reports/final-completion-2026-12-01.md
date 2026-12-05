# Final completion phase report — 1 December 2026

Branch `feat/m4-increment-2` (PR #2, draft, not merged). Spec: `docs/spec/cosmy-master-plan-v3.2.md`. Synthetic data only. **Nothing is deployed.** No migration has been applied to staging or production. No real e-mail, SMS or payment has been sent or taken. This report supersedes §5 ("Not built") of `final-readiness-2026-12-01.md` for the items below; the rest of that report stands.

## 1. Commits and CI in this phase

| Commit | Content | CI run | Result |
|---|---|---|---|
| `32a0e9a` | Final documentation (readiness, as-built, tables, endpoints, runbooks) | 46634873058 | **green** |
| `9e9c45b` | M6 cross-lot inventory corrections (§10.5) | 46637002115 | **failed**: an unrelated, pre-existing flaky test (auth S-12 rate limit) crossed a one-minute window boundary in one of the six stability runs |
| `c4b8553` | M6 dispute e-mail notifications (transactional outbox) | 46638425619 | **green** (contains `9e9c45b`) |
| `41ae75d` | test(auth): keep S-12 inside one fixed window (limiter unchanged) | 46673380511 | **green** |
| `8e515ef` | Academy authoring: editing, ordering, question replacement, publication controls | 46676358980 | see §7 |
| `02ddf4f` | Academy certificate QR code (versioned layout) | 46678067601 | see §7 |
| `b10ba26` | Academy revenue (category A) and payment reconciliation reports | 46678132547 | see §7 |
| `d1beffa` | This report | — | docs only |
| `b14990c` | M6 appeal withdrawn by a mutual agreement (§9.4 step 3, §11.18) | (pushed with `0e1dee2`; CI ran on the tip) | see §8 |
| `0e1dee2` | Academy lesson PDFs watermarked with the student's name and e-mail (§8.4) | see §8 | see §8 |

No force-push, no merge, no deployment, no staging or production migration.

## 2. Local verification (Node 22.23.5, PostgreSQL 16, Windows)

| Check | Result |
|---|---|
| API tests (Vitest, integration, throwaway database per run, all 23 migrations applied fresh) | **361 / 361** in 28 files |
| Shared tests | **999 / 999** |
| Web tests | **49 / 49** |
| `pnpm -r typecheck` | clean |
| `pnpm -r lint` (incl. §16.3 module boundaries) | clean |
| `pnpm -r build` (shared, database, API, web) | pass |
| `pnpm audit --audit-level high --prod` | no known vulnerabilities |
| Migration validation | the 23 migrations apply to an empty database (every test run); the dev database applies them in order; a schema diff shows no drift for any object added in this phase (the only differences are foreign keys the schema deliberately omits, pre-existing) |
| Backup and restore drill (`ops/restore-drill.ps1`, local dev database) | **PASSED**: 86 tables, 0 row-count mismatches, 23 migrations equal, R1 / D1–D3 / mass balance 0, 25 append-only and 23 guard triggers, 367 app-role grants |
| Browser checks (local production builds, synthetic dev staff) | Academy course editor (load, locks after enrolment and attempts, served-question replacement, replaced question read-only); Reports tab with both category A reports |

There is no automated browser E2E suite in the repository; browser checks are manual in the in-app browser.

## 3. What was built

### M6
- **Cross-lot inventory corrections (§10.5).** A short receiving lot L1 can take the remainder of a downward correction from another active or quarantined lot L2 of the same aggregator, after a `cross_lot` treatment notice; lots at different storage locations need stock-count evidence on the dispute. Both movements execute in the approval transaction with full provenance (record, correction, origin lot, dispute, admin action, evidence). Cross-lot gains and cross-organisation moves are refused. No collection loss is created; the corrections report shows it as its own line.
- **Dispute e-mail notifications.** Queued inside the business transaction (a rolled-back change leaves no message) through the existing `notifications` outbox and `send-notification-email` delivery: bounded retries, idempotency key, failure logging (`mail.failed`), audit `dispute.notified`. Recipients are the active owners of the party organisations (only the organisation asked, for information requests and treatment notices); SLA breaches go to active Super Admins. In capture mode, messages are marked `provider = 'capture'`, are never delivered by any provider even if the mode changes, and close as `captured`.

### Release B Academy
- **Authoring.** Course edit, module rename and reorder, lesson edit and reorder, assessment settings, question add / edit / replace / deactivate / reactivate, publish / unpublish / archive. API and a course editor in the Academy console.
- **Integrity.** A question served in any attempt is replaced, never edited, so every attempt is scored on the key it was served with. Assessment rules freeze once attempts exist; GST mode and "required" freeze after the first enrolment; archived courses are frozen. The database enforces the served-question and assessment-shape rules and forbids deleting content.
- **Certificate QR.** The QR code encodes `<web>/verify/<code>`. The layout is versioned so that certificates issued before the QR still reproduce their stored SHA-256. The test decodes the QR from the downloaded PDF itself.
- **Revenue and reconciliation reports.** Both are category A, for Finance and Super Admin only, with audited CSV export.
  - Revenue, per course plus TOTAL: gross, duplicates, refunds, chargebacks lost, gateway fees and net.
  - Reconciliation checks: the refund ledger, access only with a verified payment, orders, duplicates, stuck refunds and mismatch review.
  - The figures are recomputed independently in the test.
- **Paid enrolment stays closed.** Checkout is refused until the terms and refund policy are counsel-approved (DEC-RB-1) and a gateway is configured. Live gateway keys are refused. All payment tests use the local capture simulator.

### Journeys covered by automated tests
- **Dispute:** open → evidence → claim → information request and response → proposal → independent approval → determination and ledger effects. Covered for quantity, quality, collection (incl. cross-lot and loss), settlement and commission disputes.
- **Appeal:** submit → uninvolved decision → closure.
- **Notifications:** queued with the transaction, then rolled back, captured, failed on render, and retried after a 503 with the same idempotency key.
- **Academy:** creation → publication → enrolment → lessons → server-scored assessment → certificate → QR → public verification.
- **Academy payments:** payments, refunds and chargebacks (simulator) → revenue and CSV.
- **Controls:** role-based refusals (403), tenant isolation (404 outside the organisation), audit entries, and database guards against the application role.

## 4. Status per feature

Legend: ✅ yes · ⚠️ partial or local only · ❌ no.

| Feature | Implemented | Locally tested | CI verified | Browser / E2E verified | External integration verified | Governance approved | Production deployable | Production deployed |
|---|---|---|---|---|---|---|---|---|
| M6 cross-lot corrections | ✅ | ✅ | ✅ (green in `c4b8553`) | ⚠️ fields present; flow not clicked through | n/a | ❌ DEC-M6-4 pending | ❌ | ❌ |
| M6 dispute e-mails | ✅ | ✅ | ✅ (`c4b8553`) | ❌ (no UI; capture mode) | ❌ Resend not configured or verified for staging; no real e-mail sent | ❌ DEC-M6-5 pending | ❌ | ❌ |
| Academy authoring (API + editor) | ✅ | ✅ | pending (§7) | ✅ (editor: load, locks, replace) | n/a | ❌ DEC-RB-AUTH-1 pending | ❌ | ❌ |
| Certificate QR | ✅ | ✅ (decoded from the PDF) | pending (§7) | ⚠️ not viewed in a PDF viewer | n/a | ❌ DEC-RB-4 pending | ❌ | ❌ |
| Academy revenue and reconciliation reports | ✅ | ✅ | pending (§7) | ✅ (Reports tab) | ❌ no real gateway data (simulator only) | ❌ DEC-RB-5 pending; B11 GST (CA) | ❌ | ❌ |
| M6 appeal withdrawn by mutual agreement | ✅ | ✅ | see §8 | ❌ (party confirm screen not re-checked) | n/a | ❌ DEC-M6-6 pending | ❌ | ❌ |
| Lesson PDF watermark | ✅ | ✅ (stamp found on every page) | see §8 | ❌ (not opened in a PDF viewer) | n/a | ❌ DEC-RB-6 pending | ❌ | ❌ |
| Academy paid enrolment | ✅ (fail closed) | ✅ (simulator) | ✅ | ⚠️ free flow only | ❌ Razorpay (B21) not activated | ❌ G3-L1 counsel terms | ❌ | ❌ |

## 5. Remaining blockers (nothing here is concealed)

- **Governance.** All DEC-M5, DEC-M6 (1–5), DEC-RB (1–5) and DEC-RB-AUTH-1 readings are pending formal COSMY Group approval, as are gates G2 and G3 and B26 (invoicing entity, BLOCKED).
- **Legal and tax.**
  - Counsel: the Academy terms and refund policy (G3-L1) and the consumer-protection disclosures.
  - CA: GST on training fees (B11), and GST and SAC on commission.
- **Providers.**
  - B23: one approved Mumbai-region host (Render, Vercel and Supabase are not production).
  - Resend domain and DNS verification for staging.
  - MSG91 with a DLT sender.
  - Turnstile keys.
  - Razorpay Academy account (B21).
- **Security.**
  - SEC-01 to SEC-05, including an independent penetration test and an enforcing web CSP.
- **Deployment.**
  - A separate authorization is needed for any staging deployment and for each migration from `20261202100000` to `20261207100000`, followed by `install-pgboss.js` and runbook §8.
- **Not built.** The B8 automatic restriction (P1); payment-evidence upload in the Finance UI; settlement-report import (P1, needs real gateway reports); offline enrolment (needs a decision); P1 charts; and rich-text lessons (DEC-RB-3, plain text by decision). The appeal withdrawal by mutual agreement and the lesson PDF watermark were built afterwards (§8).
- **Cosmetic.** The `4be30b3` subject line carries a byte-order mark. It is not rewritten, because a force-push is not authorized.

## 6. Verdict

Every feature in the final completion request is implemented and locally tested, and the M6 work is CI-green. The platform is **not** production-deployable: the governance, legal, tax, provider and security blockers in §5 remain. It is not 100% complete in the sense of being deployable, even though all builds pass.

## 7. CI for the last three commits

| Commit | Run | build-test (incl. 6× stability) | secrets-scan |
|---|---|---|---|
| `8e515ef` authoring | 46676358980 | success | success |
| `02ddf4f` certificate QR | 46678067601 | success | success |
| `b10ba26` Academy reports | 46678132547 | success | success |

The "pending (§7)" CI cells in §4 are therefore **✅ CI verified** for authoring, QR and the reports.

## 8. Follow-up: appeal withdrawal and lesson PDF watermark

| Commit | Run | build-test (incl. 6× stability) | secrets-scan |
|---|---|---|---|
| `0e1dee2` (contains `b14990c`) | 46685226391 | success | success |

The "see §8" CI cells in §4 are **✅ CI verified**. Local totals after these two commits: API **363 / 363**, web 49 / 49, lint clean, web build pass. `pdf-lib` 1.17.1 (pinned exact) was added for the watermark.
