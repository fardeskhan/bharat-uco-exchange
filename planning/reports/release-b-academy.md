# Release B — Bharat UCO Academy: implementation report

Date: 1 December 2026. Branch `feat/m4-increment-2`. Spec: v3.2 §7 (gateway controls), §8.1–8.5, §11.4–11.9, §11.17, §12 Academy and course payments, §13.4, §13.12, §17.
Synthetic data only. Nothing is deployed. **Paid enrolment is not live:** B21 (Razorpay merchant activation) and G3-L1 (counsel-approved terms and refund policy) are not met, and the configuration refuses live keys.

## 1. Status

| Status | Release B |
|---|---|
| Code | Done for the scope in §2; exclusions in §5 |
| Tested | 9 new Academy tests against the capture gateway (real HMAC signatures); full regression recorded in the commit message; shared tests (with 4 new lifecycles) and web tests pass |
| Browser-checked | Local build, synthetic free course: catalogue → course page → terms acceptance → enrol → lesson (minimum read time refused, then accepted) → assessment passed → certificate → public verification page "Valid" |
| Ops-verified | **No.** The Razorpay adapter follows the documented API and has never been called against Razorpay |
| Gov | B21, G3-L1 (counsel terms), B11 (GST on training fees, CA), B12 refund parameters (RECOMMENDED); DEC-RB-1 to DEC-RB-4 pending (`planning/decision-register.md` §9) |
| Deployable / Deployed | No / No |

## 2. What was built

**Database** (migration `20261204100000_academy`, additive):

- Content: courses, terms versions (🔒), price history (🔒), modules, lessons, quizzes, question bank.
- Learning: enrollments, lesson progress, quiz attempts, extra-attempt grants, certificates.
- Payments: payment orders, transactions, status events (🔒), refunds, gateway webhook events.
- Guards:
  - A price changes only together with its approved price-history version.
  - The enrollment snapshot and `first_accessed_at` are fixed, and the §11.6 status graph is enforced.
  - A scored attempt is immutable.
  - An issued certificate is fixed, and revoked is terminal.
  - Webhook events change only their processing columns.
- Aggregator applications get a foreign key to certificates.

**API**:

- `AcademyService` (learning):
  - Public catalogue and course page with the current terms.
  - Checkout at the server's price, refused unless the current terms and refund policy are counsel-approved (local and tests may bypass with `ACADEMY_ALLOW_UNAPPROVED_TERMS`).
  - Free courses activate at once.
  - Lessons served only to active or completed enrollments, with 5-minute signed media links; `first_accessed_at` set once.
  - Completion after the minimum read time (50% of the estimate). Video heartbeats must be monotonic and consistent with wall-clock time.
  - Quizzes: the server picks and shuffles the questions and options, and stores the snapshot; correct answers never serialized; attempt limits and cooldown checked under the enrollment lock; extra attempts by grant; late submissions refused; an expiry job.
  - Completion rule: required lessons + final assessment passed. The certificate has a random 16-character Crockford code and a deterministic PDF whose stored SHA-256 is checked on every download.
  - Public verification: name, course, date and status only; 30/min/IP.
- `AcademyPaymentsService`:
  - **Gateway abstraction** (`CaptureGateway` simulator for local and tests; `RazorpayGateway` REST adapter).
  - **Two confirmations:** the checkout signature (HMAC with the key secret), plus a server fetch or a webhook verified over the **raw body** with the webhook secret.
  - Idempotency: unique webhook event, unique gateway payment, conditional activation.
  - A mismatch (amount, currency, order or purpose) → `mismatch_review` with a flag, and no access.
  - A duplicate capture → `is_duplicate` and an automatic refund request.
  - Events without the `academy` purpose are stored as ignored, with a flag.
  - Reconciliation job (every 15 min; 24 h expiry; enrollment cancelled).
  - Refunds:
    - Locked remaining-amount check; a full refund equals the remainder.
    - Before approval: refunds after completion follow B12; refunds during a chargeback are blocked.
    - On approval: a full refund suspends access.
    - A dispatch job sends the refund to the gateway with the refund id as the idempotency key.
    - A processed full refund → enrollment `refunded` and certificate `revoked`.
  - Chargebacks: opened → suspended; won → restored; lost → refunded and revoked; after a refund → flag only.
- **Maker-checker** (`AcademyActions`, §5.4):
  - Price change: Academy Admin → Finance or Super Admin.
  - Terms version, approved when it carries a counsel reference: Academy Admin → Finance or Super Admin.
  - Enrollment or certificate revoke: the holder excluded.
  - Refund and refund cancellation: Finance → Super Admin, Independent Reviewer or a second Finance user; the requester and the student excluded.
  - Payment mismatch resolution.
- **Admin:** content authoring API (courses, modules, lessons with server-side tag stripping, quizzes, questions, academy content uploads), publish with completeness checks, enrollment suspend / reinstate (blocked while a full refund or chargeback is pending), extra attempts, progress reset, certificate suspend / reinstate.
- **Aggregator application** (§8.3): the applicant's valid certificate is now a basis for submission. Approval remains the separate maker-checker capability grant.
- **Configuration:** `ACADEMY_GATEWAY_MODE` (`off` | `capture` | `razorpay`). Capture is refused on staging; live (`rzp_live_`) keys are refused; HTTPS required.

**Web**:

- Academy catalogue and "My courses" (nav entry for every signed-in user).
- Course page: price, contents, terms and refund policy, an acceptance box that is not pre-ticked, and the Razorpay Checkout handoff when the gateway is Razorpay.
- Learning view (lessons, mark complete, assessment, certificate download).
- Public `/verify/<code>` page.
- Admin Console Academy tab: courses, enrollments, payments, refunds.

## 3. Tests (`apps/api/test/academy.test.ts`)

| Scenario | Result |
|---|---|
| Enrollment lifecycle equals the guard whitelist | Pass |
| No terms → `TERMS_NOT_AVAILABLE`; unapproved terms → `TERMS_NOT_APPROVED`; stale terms → `TERMS_CHANGED`; approved → order at the server price; no lesson access before payment | Pass |
| Forged signature refused; valid signature + fetch activates once; replay idempotent; forged webhook 400; non-academy purpose ignored; duplicate event deduplicated | Pass |
| Amount mismatch → `mismatch_review`, flag, no access; Finance maker cannot approve; a second Finance user resolves it | Pass |
| Minimum read time; no correct answers in the attempt payload; failed attempt → cooldown → extra attempt → pass; scored attempt immutable; completion; certificate code format; public verification fields; PDF hash; certificate immutable; revoke by maker-checker → "Revoked" | Pass |
| Price change by maker-checker; app role cannot change a price; enrollment snapshot unchanged | Pass |
| Refund: over-refund refused; requester cannot approve; second Finance user approves → suspended; dispatched once (idempotent); processed → enrollment refunded, transaction refunded | Pass |
| Chargeback: suspended, refund blocked (`PAYMENT_DISPUTED`), won restores; a lost one ends access | Pass |
| Unpaid order expires after 24 h; the enrollment is cancelled | Pass |

## 4. Pending decisions and gates

See `planning/decision-register.md` §9:

- DEC-RB-1: checkout terms gate and the local bypass.
- DEC-RB-2: webhooks processed inline rather than queued.
- DEC-RB-3: text lessons stored as plain text.
- DEC-RB-4: certificate QR deferred.

Gates: B21 activation and live keys (CORP-04), G3-L1 counsel-approved terms, B11 GST on fees (CA), and the consumer-protection disclosures (counsel).

## 5. Not built (carried forward)

- QR code image on the certificate PDF (the verification URL is printed); PDF watermark of the student's name on lesson PDFs.
- Lesson and question editing UI beyond course / module / final-assessment creation (the API covers lessons, quizzes and questions).
- Settlement-report import and nightly gateway comparison (spec: "Later").
- Academy reports A (gross / refunds / fees / net) in the M7 report set.
- Academy offline enrolment (CR3 requires a gateway; needs a COSMY Group decision).
