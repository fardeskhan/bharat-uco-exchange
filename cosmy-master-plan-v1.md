# COSMY UCO Exchange: Master Product & Technical Plan (v1, for approval)

Prepared for: Ikram, COSMY Group · Date: 7 Nov 2026 · Status: **Draft for review. No code will be written until explicit approval.**

How to read this document:
- **Confirmed** means COSMY has stated it.
- **Recommended default** means my proposal. You can override any of these, and the trade-off is explained each time.
- **Verify** means it needs Indian legal counsel, a CA, or a regulator to confirm before launch.

Priorities are **P0** (required before live pilot transactions), **P1** (soon after the pilot), and **P2** (when scaling).


**Contents:** 1 Executive summary · 2 Business model · 3 Confirmed rules vs open decisions · 4 User journeys · 5 Roles & permissions · 6 Marketplace · 7 Academy · 8 Payment separation · 9 DealPass & commission · 10 Collections & inventory · 11 Threat model · 12 Risk register · 13 India compliance · 14 System architecture (incl. security & privacy) · 15 ER diagram · 16 Database schema · 17 API · 18 State machines · 19 Admin & reports · 20 UI/UX · 21 Pilot plan · 22 Testing · 23 Deployment & ops · 24 Open decisions · 25 Recommendation · Questions for COSMY

---

## 1. Executive summary

COSMY UCO Exchange is a **controlled B2B operating platform**, not an open classifieds marketplace. It covers four things:
1. **Collections**: from generators (restaurants, hotels, cafes, caterers, food manufacturers) to approved aggregators.
2. **Inventory and lots**: what aggregators hold and where it came from.
3. **DealPass**: versioned, two-party-confirmed deal records between sellers and eligible buyers.
4. **COSMY Aggregator Academy**: paid online training that feeds into, but never replaces, aggregator approval.

The design rests on three hard separations:

| Money category | Where it moves | What the platform does |
|---|---|---|
| **A. Academy course fees** | Online, through an integrated gateway (recommended: Razorpay) | Creates gateway orders, verifies payment server-side through signature checks, webhooks and an API fetch, and activates access only after verified capture. |
| **B. Buyer–seller UCO settlement** | Directly between the parties, **outside** COSMY | **Records** terms, quantities, reported settlement and each party's confirmation. It never processes, holds or routes these funds. |
| **C. COSMY commission (buyer side and seller side)** | Separately, outside the deal settlement (bank transfer to COSMY in the pilot) | Calculates commission, accrues it as a receivable, tracks invoices, payments and overdue amounts, and keeps a ledger nobody can edit. |

**Architecture:** a modular monolith. Next.js (web) and NestJS (API) in TypeScript, PostgreSQL (Supabase, Mumbai region) for data and file storage, and a job queue that runs inside Postgres. **Financial and deal records are append-only and enforced at database level.** Every authorization check runs on the server and is scoped to the user's organization.

**Pilot realism (the most important honest statement in this plan):**
- The full P0 scope is about **35 to 40 developer-days**, including tests.
- **A three-person team (two developers plus QA/frontend) can deliver all of P0 in 15 working days**, with live Academy payments, if COSMY's external dependencies are ready on time.
- **Two developers:** the operations core (collections, inventory, DealPass, commission, admin) is ready around day 13 to 15, and the Academy with live payments around day 19 to 20.
- **One developer:** operations around day 25, and the Academy about two weeks after that. Delivering all of it in 15 days with one developer wouldn't be safe.
- External dependencies may set the real launch date regardless of coding speed: Razorpay merchant activation, course content, legal terms, and the CA's tax confirmation. See §21.

---

## 2. Business model and assumptions

**Participants**
- **Generators** create UCO and request collection. They may receive payment for their UCO from the aggregator, settled offline.
- **Aggregators** are approved by COSMY. They collect, consolidate, store, and sell lots to buyers.
- **Buyers** are verified, eligible companies such as biodiesel manufacturers. They negotiate and confirm deals and settle offline with the seller.
- **COSMY Platform Operator** runs governance, verification, the Academy, commission, disputes and compliance.
- **COSMY as an aggregator (if confirmed)** is modelled as a **separate organization** (for example "COSMY Aggregation" with type `aggregator`). It has its own staff memberships, inventory, deals and commission ledger lines. Operator staff permissions never grant aggregator actions, and the reverse is also true. Anyone who holds both an operator role and a COSMY-aggregator membership is flagged, and they can't approve, waive or resolve anything involving the COSMY aggregator org (conflict-of-interest rule).

**Revenue (for COSMY reporting)**
- Academy net revenue: gross minus refunds minus gateway fees.
- Commission collected.
- **UCO deal value is never COSMY revenue.** It's shown only as "Gross deal value facilitated".

**Assumptions I've made (please confirm or correct)**
1. Commission applies to **aggregator-to-buyer DealPasses**. Generator-to-aggregator collections don't carry commission in the pilot. (Open decision D3.)
2. Generators are paid by aggregators offline. The platform records that payment the same way it records Category B settlement.
3. Commission is collected offline by bank transfer or UPI to COSMY's account and recorded by COSMY Finance. It doesn't use the Academy gateway. (Rule C9.)
4. COSMY issues GST invoices for commission from its existing accounting system in the pilot. The platform holds the commission statement and the invoice number and PDF. (P1: generating invoices on the platform.)
5. English UI first. Marathi and Hindi in P1.
6. Login is email and password with email verification. Mobile OTP needs SMS sender registration under TRAI DLT, so it moves to P1. **Recommend starting DLT registration now.**

---

## 3. Confirmed rules vs unresolved decisions

**Confirmed by COSMY**

| # | Rule |
|---|---|
| C1 | Pilot in Maharashtra, India, starting with Aurangabad (Chhatrapati Sambhajinagar) and nearby areas. INR only. |
| C2 | A mobile-first responsive web app, not native apps. |
| C3 | Academy fees go through an online gateway, verified on the server, with webhooks checked by signature and processed idempotently. |
| C4 | Buyer–seller UCO settlement happens offline between the parties. No gateway, wallet, escrow or custody. |
| C5 | Commission is charged to **both** buyer and seller independently, recorded as a receivable, and collected separately. |
| C6 | Course payment and course completion **do not** equal aggregator approval. |
| C7 | Deal and financial history can't be deleted or silently changed. Corrections are made only through new versions or reversing entries. |
| C8 | COSMY's operator role and aggregator role are separated in data, accounting and permissions. |
| C9 | The certificate is called "COSMY Aggregator Academy Completion Certificate". It is not a government licence. |

**Unresolved decisions (each has a recommended default; full list in §24)**

| # | Decision | Recommended default | Trade-off |
|---|---|---|---|
| D1 | Does COSMY operate as an aggregator in the pilot? | Yes, as a separate org | Simpler supply at launch, but needs conflict-of-interest controls. |
| D2 | Commission model and rates | Percentage of taxable deal value (before GST), set separately for buyer and seller | Simple and understandable. Doesn't cover minimum fees. |
| D3 | Commission on generator collections? | No, in the pilot | Less friction with generators. COSMY earns nothing on that leg. |
| D4 | When commission accrues | When **both parties confirm the final delivered quantity** | The fairest point. A party can stall confirmation, which is why there's an auto-escalation rule. |
| D5 | Commission credit period | 15 days from invoice | Has to match the participant agreements. |
| D6 | Course price, passing score, retakes, refund window | Price: COSMY to set. Pass at 70%. 3 attempts, 24h cooldown. Refund policy left for COSMY and counsel to write. | Refund terms must be legal-reviewed before launch. |
| D7 | Can verified generators sell lots directly to buyers? | Not in the pilot. Only approved aggregators create lots. | Fewer edge cases. Large manufacturers wait. |
| D8 | Practical field training | Optional and recorded by an admin. Not required in the pilot. | |
| D9 | Buyer eligibility documents | See §13. Final list to be confirmed by counsel. | |
| D10 | Gateway | Razorpay (Cashfree as the alternative) | Razorpay's docs and webhooks are mature. Pricing and activation still need checking. |

---

## 4. Full user journeys

**J1. Generator onboarding and collection**
1. Register with email and mobile number, then verify the email.
2. Create an organization: type `generator`, subtype (restaurant, hotel, cafe, caterer, food manufacturer, other).
3. Enter business details (legal name, GSTIN if registered, PAN, FSSAI licence or registration number), pickup sites (address, pincode, map pin), estimated UCO per week, and preferred collection frequency.
4. Accept the Generator Agreement (versioned) and the Privacy Notice. Consent is recorded.
5. Upload the FSSAI licence and an optional GST certificate. The status becomes `pending_verification`.
6. COSMY Compliance verifies the organization, rejects it, or requests information.
7. Once verified, the generator can raise collection requests. Before that it can only view.
8. Raise a request: estimated quantity, UCO type, preferred date and time window, site, and instructions.
9. An aggregator is assigned. In the pilot this is COSMY dispatch, or the aggregator linked to the site. The aggregator accepts and schedules, and the generator is notified.
10. The collection agent arrives and records actual kg, scale-photo evidence, quality observations, and the site geolocation.
11. The generator confirms the quantity in-app, or raises a discrepancy within 48h. If they don't respond, an auto-escalation flag is raised. **Nothing is ever auto-confirmed.**
12. If the aggregator pays the generator, the offline settlement is recorded and both sides confirm it.
13. The generator dashboard shows history, a CSV of the FSSAI-style disposal record, and documents.

**J2. Academy to approved aggregator** (the 24 steps you listed, mapped onto states)
1. A visitor opens the Academy, registers, and verifies their email (mobile OTP is P1).
2. They view course details: price, syllabus, duration and requirements.
3. They accept the course terms and refund policy. The terms version and a timestamp are stored.
4. They click Pay. The **backend** reads the price from the database and creates a `course_payment_order` and a Razorpay Order. Checkout opens.
5. After payment, the checkout handler sends `{order_id, payment_id, signature}` to the backend. The backend verifies the HMAC and then **fetches the payment from the Razorpay API** to confirm `captured`, the amount and the currency.
6. The webhook (`payment.captured` / `order.paid`) is verified independently and processed idempotently. **Either path activates the enrollment, and only after verified capture with an exact match on amount and currency.**
7. The enrollment becomes `active` and the student can access lessons. Progress is saved on the server.
8. Quizzes and the final assessment are scored on the server. Pass mark and attempt limits are settings.
9. When every required lesson is complete and the assessment is passed, the system issues the certificate automatically. It gets a random 16-character verification ID and a public verification page.
10. Optional practical training is recorded by an admin, with evidence.
11. The student submits an **aggregator application**: business details, KYC and business documents, service area, storage location, vehicles.
12. COSMY Compliance reviews it and approves, rejects (with a reason code) or requests information. Reapplication follows a cooldown rule.
13. On approval, a **separate** action grants the `aggregator` org type privileges. The org owner gets the dashboard, and staff and agents are invited with limited permissions.

**J3. Aggregator operations**
1. Accept and schedule collections, then assign an agent.
2. The agent executes the collection.
3. The collection is received into a storage location, which creates or extends an inventory lot through an inventory movement.
4. Record quality (FFA %, moisture %, MIU %, TPC % if tested).
5. Publish the lot as an offer.
6. Negotiate DealPasses with buyers.
7. Reserve quantity, dispatch and deliver, confirm the final quantity, and record settlement.
8. Review commission statements and pay COSMY.

**J4. Buyer**
1. Register and verify the buyer org. Eligibility documents go through Compliance.
2. Post requirements (P1) or browse offers.
3. Propose a DealPass, or accept or counter the seller's proposal.
4. Confirm the delivered quantity and quality.
5. Record offline settlement with the seller.
6. Receive the buyer-side commission statement and pay COSMY.

**J5. COSMY staff**
1. Support handles users and tickets.
2. Compliance handles verification, applications, documents, fraud flags and disputes.
3. Finance handles reconciliation, refunds, commission invoices and payments, as maker or checker.
4. Academy Admin handles courses, content and the question bank.
5. Super Admin handles roles, settings and emergency suspension.

---

## 5. Role and permission matrix

Permissions are named `resource:action`. **Platform roles** (COSMY staff) and **organization roles** (members of participant orgs) are separate tables, and a user can hold one of each. Every API checks four things in order:
1. The user is authenticated and their account is `active`.
2. The permission is granted by their role.
3. The resource belongs to the user's org, or the user holds a platform role with that permission.
4. The resource is in a state that allows the action.

Legend: ✓ allowed · own = only own org's resources · — denied · R = read-only

| Capability | Unverified account | Verified generator | Academy student | Aggregator applicant | Approved aggregator (owner) | Aggregator staff | Collection agent | Verified buyer (owner) | Buyer staff | COSMY Support | COSMY Compliance | COSMY Finance | COSMY Academy Admin | COSMY Super Admin |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Edit own profile, submit documents | ✓ | ✓ | ✓ | ✓ | ✓ | — | — | ✓ | — | — | — | — | — | — |
| Browse public offers (no counterparty contact details) | — | — | — | — | ✓ | ✓ | — | ✓ | ✓ | R | R | R | — | R |
| Raise collection request | — | ✓ own | — | — | — | — | — | — | — | — | — | — | — | — |
| Accept/schedule collection, assign agent | — | — | — | — | ✓ own | ✓ own | — | — | — | — | — | — | — | — |
| Execute collection (record kg, evidence) | — | — | — | — | ✓ own | — | ✓ assigned only | — | — | — | — | — | — | — |
| Confirm collection quantity | — | ✓ own | — | — | ✓ own | ✓ own | — | — | — | — | — | — | — | — |
| Manage storage, lots, receive inventory | — | — | — | — | ✓ own | ✓ own | — | — | — | — | — | — | — | — |
| Inventory adjustment (loss, correction) | — | — | — | — | Request | Request | — | — | — | — | Approve | — | — | Approve |
| Create offer, propose DealPass | — | — | — | — | ✓ own | ✓ own (if permitted) | — | ✓ own | ✓ own (if permitted) | — | — | — | — | — |
| Accept DealPass terms (binding) | — | — | — | — | ✓ own | — | — | ✓ own | — | — | — | — | — | — |
| Record or confirm offline settlement | — | ✓ own (collections) | — | — | ✓ own | ✓ own | — | ✓ own | ✓ own | — | — | R | — | R |
| View own commission statements | — | — | — | — | ✓ own | — | — | ✓ own | — | — | — | ✓ all | — | R |
| Raise dispute | — | ✓ own | ✓ (Academy) | ✓ | ✓ own | ✓ own | — | ✓ own | ✓ own | — | — | — | — | — |
| Buy course, learn, take quizzes | ✓ (after email verified) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — | — | — | — | — | — | — |
| Submit aggregator application | — | — | ✓ (with certificate) | ✓ | — | — | — | — | — | — | — | — | — | — |
| Invite members, change org roles | — | ✓ own | — | — | ✓ own | — | — | ✓ own | — | — | — | — | — | — |
| Verify orgs, review KYC documents | — | — | — | — | — | — | — | — | — | — | ✓ | — | — | ✓ |
| Approve aggregator application | — | — | — | — | — | — | — | — | — | — | ✓ (maker) | — | — | ✓ (checker) |
| Suspend or reinstate user or org | — | — | — | — | — | — | — | — | — | Request | ✓ | — | — | ✓ |
| Resolve dispute | — | — | — | — | — | — | — | — | — | — | ✓ | ✓ (finance disputes) | — | ✓ |
| Commission rules (create, change) | — | — | — | — | — | — | — | — | — | — | — | Maker | — | Checker |
| Commission waiver or reversal | — | — | — | — | — | — | — | — | — | — | — | Maker | — | Checker |
| Record commission payment | — | — | — | — | — | — | — | — | — | — | — | ✓ | — | — |
| Course refund | — | — | — | — | — | — | — | — | — | Request | — | Maker | — | Checker |
| Course, lesson and question bank editing | — | — | — | — | — | — | — | — | — | — | — | — | ✓ | ✓ |
| Course price change | — | — | — | — | — | — | — | — | — | — | — | Checker | Maker | ✓ |
| Revoke certificate | — | — | — | — | — | — | — | — | — | — | Maker | — | Maker | Checker |
| View audit logs | — | — | — | — | — | — | — | — | — | — | ✓ | ✓ (finance) | — | ✓ |
| Manage platform roles and settings | — | — | — | — | — | — | — | — | — | — | — | — | — | ✓ (and a second super admin approves role grants) |

**Rules behind the matrix**
- **Unverified orgs can't take high-risk actions.** That means no collection requests, offers, deals, applications or member invites. They can complete their profile, upload documents, and buy and take courses.
- **Collection agents** see only the collections assigned to them, plus the minimum address and contact details needed. They can't see prices, deals or commission.
- **COSMY Support** can view basic account information, plus documents only through a "view with reason" action that is logged. Support can't approve, waive, refund or edit financial records.
- **Separation of duties:** the maker and the checker must be different users. The system blocks self-approval. **Pilot fallback:** with only two COSMY admins, the super admin can be checker for everything, but never for a request they made themselves.
- **Role grants for platform staff** need a second super admin to approve, or are restricted to one root account protected by 2FA during the pilot.

---

## 6. Marketplace architecture

**Objects:** `inventory_lots` (what the aggregator holds), `marketplace_offers` (a lot or a share of a lot published for sale), `buyer_requirements` (P1), and `deal_passes` (the negotiated and confirmed deal).

**Discovery without circumvention**
- Offers show the seller's verified status, city or district, quantity, quality specs, indicative ₹/kg and delivery terms.
- They **don't show** phone numbers, email addresses, exact address, or GSTIN.
- Counterparty contact details are revealed only after the DealPass is **accepted by both sides**. Every reveal is logged in `contact_reveals` (inside `audit_logs` in the pilot).
- This doesn't stop anyone trading off the platform. What it does is give an evidential trail: who was introduced to whom, and when.

**Negotiation:** a DealPass *is* the negotiation.
- The buyer or seller proposes, which creates v1.
- The other side can accept, reject, or counter. A counter creates v2.
- Each version expires after a configurable period (default 72h).
- Only the latest pending version can be accepted.
- Acceptance of version N by both parties locks the commercial terms.

**Eligibility gates (all checked on the server)**
- A seller must be an approved aggregator org, with an active verification and no overdue commission above the blocking threshold.
- A buyer must be a verified buyer org with eligibility documents unexpired.
- Both orgs must have status `active`.
- The offer must be `published`, with quantity available at the moment of reservation.

**Ratings and reviews:** P2. Rating fraud and defamation risk aren't worth it in a small pilot.

---

## 7. Academy architecture

**Content model:** course, then modules, then lessons. A lesson is text (sanitized rich text), PDF, or video.
- Quizzes belong to a lesson or module. The final assessment is a quiz with `is_final = true`.
- **Video:** use a hosting provider with signed or expiring playback URLs (for example Bunny Stream or Cloudflare Stream; verify pricing). Don't use public or unlisted YouTube for paid content. **Pilot minimum:** private files in storage served by signed URLs with a short lifetime, plus a visible watermark with the student's name and email inside PDFs (P1 for video).
- **Course access check:** every lesson fetch checks for `enrollment.status = active` on the server. A refund, revocation or suspension removes access immediately.

**Lesson completion**
- **Text and PDF:** completion is recorded on the server when the student requests "mark complete". The server keeps a minimum gap since the lesson was first opened (a configurable minimum read time, default 50% of the estimated time) and records first-opened and completed times.
- **Video:** the client sends heartbeat progress. The server accepts progress only if it is monotonic and consistent with wall-clock time (no 60-minute video "watched" in 10 seconds). This is a deterrent, not proof.

**Quiz engine**
- Questions are drawn from a bank (`academy_questions`). The server picks N per attempt, randomizes the order of questions and options, and stores the **snapshot of questions served** on the attempt.
- **Correct answers never leave the server.** The API returns question text and options only.
- Scoring happens on the server at submit time. The attempt has a server-side deadline, and late submissions are rejected.
- Attempt limits and cooldowns are enforced with a database count inside a transaction, not by the UI.
- After submission, the student sees their score and which questions were wrong. P1 setting: whether to reveal correct answers.

**Certificate**
- Issued **only** by the system rule "all required lessons completed + final assessment passed + enrollment active". There's no "issue certificate" button for admins.
- Manual issuance (for example, for practical-training exceptions) is P1 and needs maker-checker approval with a reason.
- The certificate has a random 16-character Crockford-base32 verification code (about 80 bits). Codes are never sequential and are rate-limited on lookup.
- The public page `/verify/{code}` shows the name, course, issue date and status (valid or revoked), and nothing else.
- The PDF includes a QR code linking to the verification page, and stores a SHA-256 hash of the issued PDF.
- Certificates can be revoked (with a reason, through maker-checker). Revoked certificates still verify, with the status "Revoked".

**Wording on every certificate and course page:** "COSMY Aggregator Academy Completion Certificate. This certificate confirms completion of a COSMY training programme. It is not a government licence, registration or statutory certification, and it does not by itself authorise anyone to collect, transport, store or trade used cooking oil."

**Aggregator application** (`aggregator_applications`)
- Prerequisite: a valid certificate (configurable; practical training optional).
- Contents: the org's business details and KYC documents (see §13), proposed service pincodes, storage locations, vehicles, and a declaration.
- Statuses: `draft`, `submitted`, `under_review`, `info_requested`, `approved` or `rejected`, plus `withdrawn`.
- **Approval creates an `org_capability_grant` (aggregator).** That grant is a separate, audited write, made by a Compliance maker and a Super Admin checker.
- Rejection carries a reason code and note. Reapplication is allowed after a cooldown (default 30 days), and is blocked if the reason was fraud.
- **Duplicate-identity checks** on submission: the same PAN, GSTIN, mobile, email or bank account (P1) as a rejected or suspended org raises a flag for the reviewer.

**Academy analytics:** P0 counts (enrolments, paid, completed, pass rate, refunds). P1 funnels.

---

## 8. Payment separation architecture

These rules are enforced in **schema, code, UI and reports**.

| | A. Academy fee | B. Deal settlement | C. Commission |
|---|---|---|---|
| Tables | `course_payment_orders`, `course_payment_transactions`, `course_payment_refunds`, `gateway_webhook_events` | `offline_settlement_records` | `commission_rules`, `commission_ledger`, `commission_invoices`, `commission_payments` |
| Money moves through COSMY? | **Yes** (via the gateway, to COSMY's merchant account) | **Never** | Yes, but **directly to COSMY's bank account, outside the platform** (pilot) |
| Who confirms success | Gateway, verified on the server (signature check, webhook, API fetch) | Both parties' declarations, plus optional evidence | COSMY Finance records the receipt against a bank statement |
| Code module | `academy-payments` (the only module allowed to call the gateway SDK) | `settlements` (has no gateway dependency; a lint rule bans the import) | `commission` (has no gateway dependency) |
| UI label | "Paid online via Razorpay" | "**Offline settlement — completed directly between buyer and seller. COSMY does not process or hold these funds.**" | "Commission payable to COSMY. Separate from your deal settlement." |
| Report bucket | Academy gross, refunds, fees, net | "Gross deal value facilitated" (not revenue) | Commission accrued, invoiced, collected, outstanding |

**Hard rules**
- The **only** route to the gateway is `academy-payments`. The gateway keys are only in the API's environment, and the webhook endpoint accepts only Academy event types. Unknown event types are stored and ignored.
- No table has a "wallet", "balance held" or "escrow" concept. `offline_settlement_records` has no foreign key to any gateway table.
- The settlement amount is **reported**. The platform shows "Reported by buyer: ₹X · Reported by seller: ₹Y" and flags mismatches. It never shows "Verified payment" for Category B.
- **Card numbers, CVV, UPI PIN, net-banking credentials are never collected or stored.** Gateway checkout is hosted by the gateway, and the platform stores only gateway IDs, status and amounts.
- **Bank-account details for commission payment instructions** are shown as COSMY's own account. Participant bank accounts aren't required in the pilot.

### Razorpay integration flow (recommended gateway; verified against Razorpay docs, see §13 sources)

```mermaid
sequenceDiagram
  participant U as Student browser
  participant API as COSMY API
  participant DB as Postgres
  participant RP as Razorpay
  U->>API: POST /academy/courses/{id}/checkout (terms_version, Idempotency-Key)
  API->>DB: read price from DB, create course_payment_order(created)
  API->>RP: Create Order(amount, INR, receipt=cpo_id, notes)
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
1. **Price** is taken only from `academy_courses.price` (versioned). The client never sends an amount.
2. **Two independent confirmations:** the checkout signature (checked with the key secret) *and* an API fetch or webhook (checked with the **webhook secret**, over the **raw request body**, which must not be parsed or re-serialized before verification). Per Razorpay docs, the same event can arrive more than once and the order isn't guaranteed.
3. **Idempotency**
   - `gateway_webhook_events.event_id` is unique.
   - `course_payment_transactions.gateway_payment_id` is unique.
   - Activating an enrollment is a conditional update: `WHERE status IN ('pending_payment')`.
   - Client POSTs carry an `Idempotency-Key` header, stored with a 24h window.
4. **Mismatch handling:** if the amount, currency or order doesn't match, the payment goes to `mismatch_review` and is **not** activated. Finance is alerted.
5. **Interrupted checkout:** an order with no capture after 30 minutes is picked up by a **reconciliation job** that fetches the order's payments from Razorpay. A nightly full reconciliation compares captured payments against settlement reports (P1: automate the import of settlement reports).
6. **Refunds**
   - A Finance maker initiates the refund with a reason. A different checker approves it.
   - The API calls the Razorpay refund API. Status moves `refund_pending`, then `refunded` or `partially_refunded` when the `refund.processed` webhook arrives.
   - **Enrollment access is suspended at the moment of approval**, not at webhook time.
   - Certificates issued before a full refund are revoked automatically. For partial refunds, it's a policy decision (D6).
7. **Disputes and chargebacks:** dispute webhooks (verify the event names in current Razorpay docs during build) move the payment to `disputed` and suspend the enrollment, pending Finance review.
8. **Gateway onboarding needs live website policies** (terms, privacy, refund and cancellation, contact, pricing). **Verify** with Razorpay during merchant activation. Start activation now, because it is a launch dependency.

---

## 9. DealPass and commission enforcement design

### DealPass structure
- `deal_passes`: identity and current pointers. It holds `deal_code` (for example `DP-2026-000123`), buyer org, seller org, aggregator org (normally the same as the seller), `current_version_id`, `accepted_version_id`, `status`, `settlement_status`, `fulfilment_status`, `dispute_status`, and `commission_status` (derived).
- `deal_versions`: **immutable**, one row per proposal or counter. Columns:
  - `version_no`, `proposed_by_org`, `proposed_by_user`
  - UCO type and grade, quality specs (FFA, moisture, MIU, TPC limits)
  - `quantity` with `unit` (kg, the canonical unit) and tolerance %
  - `price_per_unit_paise`, `currency = INR`, `taxable_value_paise`
  - GST treatment (fields only, rate from settings, **verify**)
  - Incoterm-like terms (`ex_storage` or `delivered`), pickup or delivery location, agreed dates
  - Buyer and seller commission terms, snapshotted from the active `commission_rules` (rule ID, basis, rate, minimum)
  - `expires_at`, and `content_hash` (SHA-256 of canonical JSON)
- `deal_items`: which lots, and how much from each, are allocated to the accepted version. This is the traceability link.
- `deal_confirmations`: append-only. Columns:
  - `deal_version_id` and `confirmation_type`: `terms_accept`, `terms_reject`, `dispatch`, `delivery_quantity`, `quality_accept`, `settlement_paid`, `settlement_received`, `cancel_request`, or `cancel_agree`
  - org, user, role, timestamp, IP and user-agent hash
  - `confirmed_values` JSON (for example the delivered kg), the `content_hash` seen by the confirmer, and the T&C version

**Confirmation rules**
1. Only an org owner, or staff with `deal:propose`, can create a proposal for their own org. The other side's binding acceptance needs `deal:accept`, which is owner-only by default.
2. **Acceptance checks the hash.** The accepting client sends the `content_hash` of the version it displayed. The server rejects the request if that version isn't the latest, or if the hash differs. This prevents someone accepting stale terms.
3. Terms are locked once **both** parties have a `terms_accept` on the same version. The status becomes `accepted`, inventory is reserved, and contacts are revealed.
4. **Material fields** are quantity (outside tolerance), price, quality specs, commission terms, delivery terms and dates. Changing any of them after acceptance requires an **amendment**: a new version, then reconfirmation by both sides. Until both confirm, the previous accepted version stays in force. Nothing is overwritten.
5. **Final quantity:** the seller records the dispatched kg (with weighbridge slip or scale-photo evidence). The buyer records the received kg.
   - Within tolerance (default ±0.5%, configurable), the final quantity is the buyer's received kg. *(Recommended default; the alternative is the weighbridge figure. **Decision D11.**)*
   - Outside tolerance, an automatic quantity dispute is opened.
6. **Commission accrual event:** when *both* parties have confirmed the delivered quantity (`delivery_confirmed`). At that point two ledger entries (buyer-side and seller-side) of type `accrual` are written, calculated from **accepted price × final quantity**.
7. **Stalling protection:** if one party hasn't confirmed within 7 days of the other's confirmation, the deal becomes `confirmation_overdue`. Compliance can then decide on the evidence, which is a recorded admin determination with a reason and maker-checker approval. This prevents a party avoiding commission just by staying silent.
8. **Cancellation**
   - **Before acceptance:** either side can withdraw. No commission.
   - **After acceptance, before dispatch:** needs mutual `cancel_request` and `cancel_agree`. The reservation is released and no commission is charged. A one-sided cancel goes to admin review. (Late-cancellation fee: **D12**, default none.)
   - **After dispatch or delivery:** no cancellation. Only a dispute or a credit-note-style amendment is possible.
9. **Disputes** freeze state transitions on the deal (except evidence upload) but **never delete or change history**. Commission on a disputed deal moves to `disputed` and stays a receivable until resolution decides `confirm`, `adjust` (reversing entry plus new accrual) or `reverse`.
10. Accrual, invoicing and payment are three different tables, linked by IDs and never merged.

### Commission calculation (recommended default, D2)
- **Base:** taxable value = final confirmed quantity (kg) × accepted price per kg, **before GST**. *(Trade-off: a base that excludes GST avoids charging commission on tax. COSMY may prefer a base that includes GST. That's a **D2 decision**, confirmed with the CA.)*
- **Two independent rules:**
  - `buyer_commission = round_half_up(base × buyer_rate_bps / 10000)`
  - `seller_commission = round_half_up(base × seller_rate_bps / 10000)`
  - Optional `min_amount` and `max_amount` per side.
  - Rates are stored in **basis points**. Amounts are stored in **paise as BIGINT**, and percentages as NUMERIC(7,4).
- **GST on commission:** COSMY's commission is a service supplied by COSMY, so GST would normally apply to COSMY's invoice. The rate and SAC code have to be confirmed by the CA (**verify**). The ledger stores the commission (taxable) and the GST on commission as separate columns.
- **Rule precedence:** a deal-specific override approved by maker-checker, then an org-specific rule, then the default rule. The **rule is snapshotted onto the deal version at proposal**, so later rule changes never alter existing deals.
- **Effects of changes**
  - **Quantity change:** an amendment gives a new final quantity. A reversing entry cancels the old accrual and a new accrual is written.
  - **Cancellation before accrual:** nothing is accrued.
  - **Cancellation after accrual:** only through a maker-checker reversal.
  - **Dispute:** the commission status is `disputed` and the balance remains.
  - **Waiver:** a ledger entry of type `waiver`, made by a maker with a reason and approved by a checker.
- **Statuses** (derived from ledger, invoice and payment rows): `estimated` (shown on a proposed version, not in the ledger), `accrued`, `invoiced`, `due`, `partially_paid`, `paid`, `overdue`, `disputed`, `waived`, `reversed`.
- **Never shown as guaranteed.** The UI says "Commission receivable", not "Commission earned".

### Circumvention (bypass) controls. These are realistic: they **reduce and evidence** bypass, but can't prevent it.
| Control | Purpose | Pilot |
|---|---|---|
| Participant agreements with commission obligation and a non-circumvention clause (for example a 12–24 month tail on introduced counterparties) | Legal basis for recovery. **Counsel must draft; enforceability in India needs review** (restraint-of-trade concerns). | P0 (signed or click-accepted, with the version stored) |
| Contact details hidden until DealPass acceptance; reveals logged | Evidence of introduction | P0 |
| Repeat-pair tracking: buyer and seller with a first deal and then no further deals, while both remain active | Detects likely off-platform continuation | P1 report |
| Volume anomaly: an aggregator's collections in kg far exceed the kg sold on the platform over 60 days | Detects selling outside the platform | P1 |
| Overdue commission ladder: reminder at D+0, D+7, D+15, then **restrict new deals** at D+30 (configurable), then suspend after review | Risk-based restriction | P0 (manual restriction by admin), P1 (automatic) |
| Commission statements per org, monthly | Clear obligations | P0 (on demand), P1 (scheduled) |
| Pricing incentive: published platform benefits (verification badge, Academy access, traceability documents buyers need) | Makes staying on the platform worth it | Business decision |

---

## 10. Collection and inventory architecture

**Collection request lifecycle**
- Statuses: `requested`, then `accepted` (or `declined`, which goes back to the dispatch queue), `scheduled`, `assigned`, `in_progress`, `collected`, `confirmed`. A request can also become `discrepancy`, `cancelled` or `no_show`.
- `collection_assignments` holds the agent, vehicle, time window and re-assignments. Each re-assignment is a new row, never an edit.
- `collection_records` is **immutable** once submitted. A correction is a new record that supersedes the old one, with `supersedes_id` and a reason.
  - Columns: `actual_qty`, `unit` (kg, or litres converted using a configurable density; **record both values**), `measurement_method` (platform scale, hanging scale, weighbridge), quality observations (colour, water, debris, smell, TPC reading if tested), contamination flag, and agent geolocation (lat, lng, accuracy, server time).
  - Optional generator-signature image, plus a generator confirmation on their own account.
- `collection_evidence`: scale-display photo (required), container photo (optional), weighbridge slip. Each file stores a SHA-256 hash, server receipt time and EXIF capture time if present. A **duplicate hash anywhere on the platform raises a fraud flag**.

**Discrepancy rules (defaults are configurable)**
- If actual kg is more than 30% away from the estimate, the record is flagged to the aggregator (information only).
- If the generator disputes the kg within 48h, a dispute is opened.
- If the GPS reading is more than 300 m from the site pin, or accuracy is worse than 200 m, the record is flagged (not blocked, because indoor GPS is unreliable).
- If the agent completes more than N collections in an impossible time or distance, the agent is flagged.

**Inventory model:** the ledger pattern, with balances guarded by constraints.
- `storage_locations` belong to the aggregator org: address, capacity in kg, and whether they're the aggregator's own or third-party.
- `inventory_lots`
  - Fields: `lot_code`, org, storage location, UCO grade, quality specs, `status`, and the quantities `qty_received`, `qty_reserved`, `qty_sold`, `qty_adjusted`, `qty_available`.
  - Each quantity is NUMERIC(14,3) in kg, with `CHECK (qty_available >= 0)` and `CHECK (qty_available = qty_received - qty_reserved - qty_sold - qty_adjusted)`. The quantity columns are maintained only by a stored function.
- `inventory_movements`: append-only. Types are `receipt` (from a `collection_record_id`), `reserve`, `release`, `dispatch` (sold, linked to a `deal_item_id`), `adjust_loss`, `adjust_gain`, `transfer_out`, `transfer_in`, `split` and `merge`. Each has a quantity, actor, reason, an approval reference (for adjustments) and a timestamp.

**Concurrency: no double-selling.** Reservation happens inside one database transaction:
1. `SELECT … FROM inventory_lots WHERE id = ANY($lots) FOR UPDATE` locks the lot rows in a consistent ID order, which avoids deadlocks.
2. Check `qty_available >= requested` for each lot.
3. Insert the `reserve` movements and update the quantities. The CHECK constraint is the last line of defence.
4. Set the DealPass to `accepted`, and commit.

If two buyers accept at the same moment, one transaction waits and then fails the availability check with a clean "Insufficient quantity" error.

**Other inventory rules**
- **Reservation expiry:** a reservation not dispatched within N days (default 14) raises an alert. It isn't auto-released, because the deal is legally accepted.
- **Adjustments:** losses, leakage and corrections are *requested* by the aggregator with a reason and evidence. Below 2% of the lot they apply instantly but are flagged. Above that, Compliance must approve. Every adjustment is a movement, never an edit.
- **Traceability**
  - Each deal item links to a lot, the lot's `receipt` movements link to collection records, and each collection record links to a generator site.
  - **Mass balance per lot:** received = sold + reserved + adjusted + available, and the database enforces it.
  - When lots are merged, the merged lot keeps parent links, so traceability is proportional (P1: export per-deal origin reports for ISCC-type audits).

---

## 11. Loophole and fraud threat model

**Method:** for each workflow, assume either a dishonest participant, a compromised account, or a dishonest insider, and ask four questions. What can they fake? What can they change after the fact? What can they avoid paying? What can they see that they shouldn't?

**Key to the table columns**
- **L/S** is likelihood and severity, each rated H (high), M (medium) or L (low).
- **Audit** is what gets recorded in `audit_logs` (or a domain event) in addition to normal logging.
- **Pri** is the priority. Everything marked P0 is **mandatory before launch**.

### 11.1 Identity and organization

| ID | Threat scenario | Business impact | L/S | Preventive control | Detective control | Response | Audit | Pri |
|---|---|---|---|---|---|---|---|---|
| I1 | Fake business registers with invented details | Fake deals, reputational harm | M/H | Org can't transact until Compliance verifies documents. GSTIN and PAN format validation. Manual check of GSTIN on the government GST portal, with a screenshot attached | Reviewer checklist. Flag if the GST legal name differs from the entered name | Reject or suspend. Block the identifiers | verification decision, checklist, reviewer, reason | P0 |
| I2 | Duplicate org (same business twice) to dodge overdue commission or a rejection | Commission evasion | M/H | Unique GSTIN among active orgs. PAN, mobile and email duplicate check against all orgs, including rejected and suspended ones | Duplicate-identity flag on review | Link the records, then merge or reject | flag raised, decision | P0 |
| I3 | Stolen identity or documents used | Legal liability | L/H | Business documents must match the GSTIN legal name. Contact phone call by Compliance before approving aggregators (pilot) | Mismatch flags | Suspend. Report if required (counsel) | call note, decision | P0 (aggregators, buyers) / P1 (generators) |
| I4 | Fake email or phone verification | Unreachable or fake accounts | M/M | Email verification by a single-use, hashed, 30-minute token. Mobile OTP in P1 (DLT). Pilot: Compliance confirms the mobile by phone for high-risk orgs | Bounce tracking | Lock the account | verification events | P0 email / P1 OTP |
| I5 | Unauthorized staff access (an ex-employee keeps access) | Data leak, fake actions | M/H | Owner removes members, which revokes all their sessions immediately. Invitations expire in 7 days and are tied to one email | Member list with last-active time. Alert when someone logs in from a new device (P1) | Remove the member, revoke sessions | membership change, session revoke | P0 |
| I6 | One person controls several orgs (for example as both buyer and seller) to fake deals | Fake volume, wash trades, commission games | M/H | Every org declares its beneficial owner. The same PAN, mobile, email or device across orgs is flagged. **A DealPass is blocked if the buyer and seller share a member or owner PAN** | Related-party report | Block the deal, review | flag, block reason | P0 (blocking same member or PAN) / P1 (device fingerprint) |
| I7 | Organization ownership dispute (two people claim ownership) | Lock-out, fraud | L/M | Exactly one owner per org. Transferring ownership needs the current owner plus Compliance approval with documents | Owner-change alerts to all owners and admins | Freeze the org pending review | ownership transfer request and approval | P1 (process). P0: only admins can change the owner |
| I8 | Someone impersonates a known buyer or seller (lookalike name) | Deals with impostors | M/H | Verified badge, and display name = GST legal name. Contacts are revealed only after the DealPass is accepted and both orgs are verified | Lookalike name check on registration (P1) | Suspend | | P0 (verified-only deals) |
| I9 | Fraudulent documents (edited PDFs) | Unlicensed operators | M/H | Reviewer checks the FSSAI number on the FSSAI FoSCoS portal and the GSTIN on the GST portal, with evidence attached. Documents are kept with a hash and expiry date | Document expiry job. Re-verify every year | Revoke verification | doc review record | P0 (manual portal check) |
| I10 | Rejected applicant re-registers | Bypass of rejection | M/M | Duplicate-identity checks (I2). Reason-coded rejection with a cooldown, and a blocklist for fraud rejections | Flag | Reject | | P0 |

### 11.2 Deals

| ID | Threat | Impact | L/S | Preventive | Detective | Response | Audit | Pri |
|---|---|---|---|---|---|---|---|---|
| D1 | Fake deal between colluding parties (to inflate volume, or to hurt a competitor) | Misleading metrics | M/M | Verified orgs only. The related-party block (I6). Accrual requires delivery evidence | Deals with no linked collection lots, and unusual counterparties | Freeze, investigate | | P0 (evidence) / P1 (analytics) |
| D2 | Terms changed after acceptance | Disputes, commission loss | H/H | Versions are immutable (the database blocks UPDATE). Amendments require a new version and reconfirmation by both sides. Hash-check on accept | Version diff view | n/a | version create, accept | **P0** |
| D3 | Quantity manipulation (under-reporting delivered kg to cut commission) | Commission loss | H/H | Both parties confirm, with weighbridge or scale-photo evidence. A tolerance rule. Mismatch auto-opens a dispute | Final kg compared with lot movements and reserved kg | Dispute, then admin determination | confirmations, evidence hashes | **P0** |
| D4 | Price manipulation (low price on the platform, a side payment off it) | Commission loss | M/H | Minimum commission per side (optional). Price-band alert against the regional reference ₹/kg | Outlier price report | Review, invoke the agreement | | P1 |
| D5 | Commission avoidance by cancelling after delivery | Commission loss | M/H | No cancellation after dispatch. Only a dispute or an amendment is possible | Cancellation-rate report | | | **P0** |
| D6 | Off-platform circumvention after introduction | Revenue loss | H/H | See the circumvention controls in §9. Agreements | Repeat-pair and volume-gap analytics | Contractual recovery | contact reveal log | P0 (agreements, reveal log) / P1 (analytics) |
| D7 | False settlement confirmation ("paid" claimed, but not paid) | Disputes between parties | M/M | Settlement is shown as *reported by each party*, never "verified". Both sides must confirm before it shows as `settled_confirmed` | One-sided claims older than 7 days are flagged | Dispute | | **P0** |
| D8 | False collection confirmation | Inventory fraud | M/H | Generator confirms on their own account, plus geolocation and photo evidence | GPS and hash flags | Dispute | | **P0** |
| D9 | Buyer or seller denies agreeing to a deal | Legal exposure | M/H | The confirmation records user, org, time, IP, UA hash, T&C version and content hash. Click-accept under the agreement's e-acceptance clause (counsel reviews Information Technology Act 2000 e-contract validity) | | Produce the evidence pack | **P0** |
| D10 | Fake payment evidence (an edited UTR screenshot) | Disputes | H/M | Evidence is labelled "uploaded by party, not verified by COSMY". The counterparty's confirmation is required | Duplicate hash or reused UTR number flagged | Dispute | | P0 (hash, UTR uniqueness check) |
| D11 | Duplicate deal records for the same physical delivery | Double counting | M/M | `deal_items` must draw from reserved lot quantity. The same lot quantity can't be sold twice (the inventory CHECK constraint) | | | | **P0** |
| D12 | Collusion: aggregator and buyer agree to under-declare quantity | Commission loss | M/H | Evidence requirements, and lot mass balance (collected kg must go *somewhere*) | Volume gap between collected and sold kg | Audit the aggregator's storage (field visit) | | P1 |
| D13 | Backdated deals | Hides history | L/M | All timestamps come from the server only. Client dates are just "agreed dates" | | | | **P0** |
| D14 | A dispute used to delay commission indefinitely | Revenue loss | M/M | SLA on disputes. The commission stays a receivable while disputed. A pattern of disputes counts toward the risk score | Ageing report | Admin determination | | P0 (SLA, receivable kept) |

### 11.3 Collection and inventory

| ID | Threat | Impact | L/S | Preventive | Detective | Response | Audit | Pri |
|---|---|---|---|---|---|---|---|---|
| C1 | Fake collection (it never happened) | Phantom inventory | M/H | Generator confirmation on their own account, a required scale photo, geolocation and server time | GPS distance and duplicate-hash flags | Void through a superseding record, investigate | | **P0** |
| C2 | Reused weighing photo | Inflated weight | H/M | SHA-256 hash uniqueness across the platform | Perceptual-hash similarity (P1) | Flag | | P0 (exact hash) / P1 (perceptual) |
| C3 | Inflated weight | Inventory and finance error | M/M | Generator confirmation. Weight compared against the generator's declared rate | Outlier detection versus the site's history | Dispute | | P0 / P1 |
| C4 | Duplicate collection submissions (double tap, offline retry) | Double inventory | H/M | Idempotency key on submit. Unique (assignment_id) for the active record | | | | **P0** |
| C5 | Contaminated UCO (water, food debris) | Buyer rejection | M/M | Quality fields required, plus lot quality specs. Buyer quality acceptance step | Rejection rate per source | Quality dispute | | P0 (fields) |
| C6 | Lot substitution (selling a worse lot as a better one) | Buyer harm | L/H | Specs locked on the accepted version. Buyer quality check before confirming quantity | | Dispute | | P0 |
| C7 | Inventory theft or loss, unreported | Mass-balance gap | M/M | Adjustment approval above a threshold. Periodic stock count (P1) | Lots whose `available` hasn't moved in N days | Count, adjust with approval | | P1 |
| C8 | Negative inventory or double-selling | Defaults on contracts | M/H | CHECK constraints, row locks, and quantities changed only by a function | | | | **P0** |
| C9 | Unauthorized inventory adjustment | Concealed theft | M/H | Permission plus approval above the threshold. Append-only movements | Adjustment report | | movement with approver | **P0** |
| C10 | False delivery confirmation | Commission trigger abuse | M/M | Both sides must confirm | | | | **P0** |
| C11 | Storage loss or leakage | Shortfall | M/L | Loss adjustment workflow | Loss % per location | | | P1 |
| C12 | Fraudulent collection agent | Theft from generators | M/M | Agent account linked to the aggregator with a photo ID collected by the aggregator. The agent sees only assigned jobs | Generator rating of the pickup (P2) | Deactivate | | P0 (scoping) |
| C13 | Untracked manual changes (someone edits the DB directly) | Fraud hidden | L/H | The app database role can't UPDATE or DELETE immutable tables. Production DB access is limited to 2 people with MFA. A break-glass procedure | DB audit (pgaudit, P1). The audit log hash chain (P1) | | | P0 (role grants) |

### 11.4 Financial

| ID | Threat | Impact | L/S | Preventive | Detective | Response | Audit | Pri |
|---|---|---|---|---|---|---|---|---|
| F1 | Course payment spoofing (a forged success redirect or a fake JS callback) | Free access | H/H | Activate only after the server checks the signature **and** fetches the payment from the API or receives a verified webhook. The client "success" flag is ignored | Activations with no captured transaction (should be zero) | Revoke | **P0** |
| F2 | Duplicate payment (paid twice) | Refund workload | M/L | Reuse the open order for the same enrollment. Second captures are auto-flagged for refund | Reconciliation | Refund | P0 |
| F3 | Webhook replay or spoof | False activation | M/H | HMAC check with the webhook secret over the raw body. Unique event ID. Check the gateway order ID matches our order. Amount and currency match | Signature-failure alerts | Rotate the secret | rejected webhook log | **P0** |
| F4 | Refund abuse (consume the content, then refund) | Revenue loss | M/M | Refund policy (counsel). Access suspended when the refund is approved. Certificate revoked. Progress-based eligibility (for example, no refund after the final assessment is attempted, **if legally permissible**) | Refund-rate report | | P0 (policy and controls) |
| F5 | Commission evasion | Revenue loss | H/H | §9 | §9 | §9 | | P0 / P1 |
| F6 | Wrong commission base | Over- or under-charging | M/H | Single calculation function, unit tests with golden values, the rule snapshot | Recalculation check job | Reversal plus re-accrual | | **P0** |
| F7 | Unauthorized commission waiver | Revenue loss, insider fraud | M/H | Maker-checker. Reason required | Waiver report to the Super Admin | | **P0** |
| F8 | Manual ledger manipulation | Hidden fraud | L/H | Append-only ledger enforced by a DB trigger and role grants. Corrections only by reversing entries | Ledger sums compared with invoice and payment allocations | | **P0** |
| F9 | Duplicate commission invoices | Double billing | M/M | Unique (ledger_entry) per invoice line. Unique invoice number sequence per financial year | | | P0 |
| F10 | Unreconciled course payments | Revenue leakage | M/M | Reconciliation job, plus daily Finance review of pending and mismatched payments | Dashboard | | P0 (job) / P1 (settlement import) |
| F11 | Tax calculation mistakes | Penalties | M/H | Rates and SAC/HSN codes are settings confirmed by the CA. Integer paise arithmetic. The CA signs off sample invoices | Monthly CA review | Credit notes | | P0 (CA sign-off) |
| F12 | Misleading reports (deal value shown as revenue) | Bad decisions | M/M | Separate report buckets with explicit labels (§15) | | | P0 |
| F13 | Unauthorized financial data access | Confidentiality | M/H | Finance permissions, org scoping. Exports logged | Export log | | **P0** |
| F14 | Course fee changed without authorization | Revenue or legal issue | L/M | Price change by maker-checker. Price versioned, and orders snapshot the price | | | P0 |

### 11.5 Platform and technical

| ID | Threat | Control (prevent / detect) | Pri |
|---|---|---|---|
| T1 | Broken access control, IDOR/BOLA (changing `/deals/123` to `/deals/124`) | **Prevent:** UUIDv7 IDs (not guessable, but **never** relied on alone). A central `authorize(user, action, resource)` policy layer. Every repository query filters by `org_id` from the session, never from the request. **Detect:** automated tests that run every endpoint as a user from another org | **P0** |
| T2 | Cross-tenant leakage in lists or search | Repository base class adds the tenant filter. Integration tests per list endpoint. P1: Postgres row-level security as defence in depth | **P0** |
| T3 | Privilege escalation (a user sets `role=admin` in the body) | DTO whitelisting (unknown fields rejected). Roles changed only through dedicated admin endpoints. Platform roles live in a separate table | **P0** |
| T4 | SQL injection | Prisma parameterized queries. Raw SQL only through tagged templates, and reviewed | **P0** |
| T5 | XSS (lesson content, names, notes) | React escaping. Lesson rich text sanitized on the server (DOMPurify/sanitize-html allowlist). Strict CSP. No `dangerouslySetInnerHTML` except sanitized lessons | **P0** |
| T6 | CSRF | Access token in memory, refresh in an httpOnly SameSite=Strict cookie on the API domain. State-changing requests need a bearer token. CSRF token on the refresh endpoint | **P0** |
| T7 | SSRF | The server never fetches user-supplied URLs. Lesson video URLs come only from an allowlisted provider | P0 |
| T8 | File upload abuse | Direct-to-storage presigned PUT with content-type and size limits (10 MB docs, 8 MB images). The server checks magic bytes after upload. Only PDF, JPEG, PNG and WebP are allowed. Images are re-encoded for display, and the original is kept private. Files are served only through short-lived signed URLs with `Content-Disposition: attachment` for PDFs | **P0** |
| T9 | Malware in documents | P0: the compensating controls in T8, and admins open documents in the browser's sandboxed viewer, not by download-and-run. P1: a ClamAV scan worker. Files are quarantined until clean | P1 (scan) |
| T10 | Weak password reset | Single-use hashed token, 30-minute expiry. The reset revokes all sessions and notifies by email. Responses are generic so they don't reveal which emails exist. Rate-limited | **P0** |
| T11 | OTP abuse (SMS pumping) | When OTP arrives (P1): per-number and per-IP limits, a CAPTCHA after 2 attempts, and India-only numbers | P1 |
| T12 | Session theft | Access JWT lasts 10 minutes. Refresh token rotation with reuse detection (reuse revokes the token family). Sessions are listed in `user_sessions` and can be revoked. Admins re-authenticate for sensitive actions | **P0** |
| T13 | Rate-limit bypass and API abuse | Per-IP and per-user limits, kept in a Postgres-backed store for the pilot. Stricter limits on login, verify and certificate lookup. Cloudflare in front (free tier) for bot and DDoS basics | **P0** |
| T14 | Secrets exposed in the frontend | Only `NEXT_PUBLIC_` values that are safe, such as the Razorpay *key_id*. CI secret scanning (gitleaks). Secrets kept in the host's secret store | **P0** |
| T15 | Webhook endpoint abuse (floods) | Signature checked first, before any database work. A body size limit. Rate limit. Return 200 fast and process asynchronously | **P0** |
| T16 | Audit log deletion | Append-only table. The app role has INSERT only. A trigger blocks UPDATE and DELETE. P1: a hash chain plus a daily export to write-once storage | P0 / P1 |
| T17 | Backup failure | Managed daily backups, plus point-in-time recovery if the plan allows. **Restore is tested before launch** and monthly | **P0** |
| T18 | Database compromise | DB credentials known only to the API. Network restricted (Supabase network restrictions). TLS. Encryption at rest is provided by the host. Rotation procedure | P0 |
| T19 | Dependency vulnerabilities | Lockfile, Dependabot or Renovate, `npm audit` in CI with a high-severity gate | P0 |
| T20 | Insecure admin dashboard | The same app, but behind `/admin` with platform-role guards on the server. TOTP 2FA required for every COSMY staff account. IP allowlist optional (P1) | **P0** |
| T21 | Excessive data retention | Retention schedule (§14.7). Purge jobs in P1 | P1 |

### 11.6 Admin and insider

| ID | Threat | Control | Pri |
|---|---|---|---|
| A1 | Admin impersonation (phishing an admin's login) | TOTP 2FA, short admin sessions (8h max), re-authentication for sensitive actions, login alerts | **P0** |
| A2 | Unauthorized approval (verification or aggregator) | Aggregator approval by maker-checker. Verification needs a completed checklist and evidence | **P0** |
| A3 | Certificates issued without meeting the criteria | No manual issue in the pilot. Issuance is rule-based only | **P0** |
| A4 | Unauthorized commission rule changes | Maker-checker. Rules are versioned and effective-dated, and they don't change existing deals | **P0** |
| A5 | Waiver without approval | Maker-checker plus a reason | **P0** |
| A6 | Deleting records to hide fraud | No delete endpoints for business records. Status changes only. The DB role has no DELETE on core tables | **P0** |
| A7 | Modifying historical deal details | Deal versions immutable at DB level | **P0** |
| A8 | Viewing documents without justification | "View document" requires a reason code and is logged with who, what and when. Weekly report of document access | P0 (log) / P1 (report) |
| A9 | Support staff abusing privileges | Support is read-only, with masked PII (phone shows as 98•••••210) unless they reveal it with a reason | P0 |
| A10 | Collusion between an admin and a participant | Maker-checker on everything with financial effect. The conflict-of-interest rule (C8). An audit review by a Super Admin every month | P0 (maker-checker) / P1 (reviews) |

**Residual risks (stated plainly)**
- No platform can stop parties trading off-platform once introduced, or force them to report quantities honestly. Controls reduce the risk, provide evidence, and support contractual recovery.
- Offline settlement evidence can't be verified by COSMY.
- Photos and GPS from a web browser can be spoofed by a determined user.
- Document authenticity relies on manual portal checks in the pilot.
- A small COSMY team weakens maker-checker separation.
- Video content can be screen-recorded.

---

## 12. Risk register: P0 / P1 / P2 summary

**P0: must be in place before live pilot transactions**
- **Access control:** a server-side policy layer with org scoping and cross-tenant tests (T1–T3). TOTP 2FA for COSMY staff (T20, A1). Session rotation and reset security (T10, T12). Rate limits and Cloudflare (T13). Upload controls (T8). Secret hygiene (T14). Tested backup restore (T17).
- **Academy payments:** activation after server verification, webhook HMAC with idempotency, amount match, and a reconciliation job (F1–F3, F10). Refunds by maker-checker with immediate access suspension (F4).
- **Deal and finance integrity:** immutable deal versions, hash-checked acceptance, confirmation by both sides, no cancellation after dispatch, dispute SLA (D2, D3, D5, D7–D11, D13, D14). Append-only ledger, maker-checker on waivers and rule changes, a single calculation function, and CA sign-off on tax (F6–F9, F11, A4, A5, A7).
- **Inventory:** CHECK constraints, row locks, and approval for adjustments (C8, C9). Idempotent collection submission (C4).
- **Identity:** verified-only transactions, duplicate-identity flags, manual portal checks, and the related-party deal block (I1, I2, I6, I9, I10).
- **Records:** the audit log (INSERT-only) and document-access logging (T16, A8).
- **Legal:** participant agreements, course terms and refund policy, privacy notice, consent capture. **All reviewed by counsel.**

**P1: within about 4–8 weeks after the pilot starts**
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

**P2: when scaling**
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

## 13. India compliance and regulatory review

**How to read this:**
- ✅ **Verified** means I read it in an official or primary source, cited below.
- 🟡 **Secondary** means it was reported by a reputable secondary source and needs confirming against the official notification.
- 🔴 **Verify** is my assumption or an open area, and needs counsel, a CA or a regulator to confirm.

**A platform feature is never regulatory approval.** COSMY verification shows that COSMY checked documents. It is not a licence.

| Area | What we know | Status | Platform implication | Who confirms |
|---|---|---|---|---|
| **FSSAI: UCO handling (RUCO)** | FSSAI Guidance Note No. 06/2018 says oil with Total Polar Compounds **above 25%** is unsafe and must be discarded. FBOs whose frying-oil consumption is **more than 50 kg or litres per day** must keep records. UCO should be discarded "preferably" by giving it to authorised aggregators or collection agencies registered with State Biodiesel Boards, the Biodiesel Association of India, or other agencies nominated by the state government. The note itself says it "does not have any force of law". | ✅ (guidance note) | Capture TPC readings. Generator onboarding asks for daily frying-oil consumption (above or below 50/day). Generator export uses the FSSAI record columns. | Counsel: which binding regulation underlies the TPC limit and record-keeping |
| **FSSAI record format (2022)** | Revised UCO disposal record format for FBOs above 50 L/day, "effective immediately". The columns include date, oil type, oil consumed, UCO generated, disposal date and quantity, collection agency name and address, and "*Collection agency/aggregator is FSSAI recognized?*" | 🟡 (Lexplosion, 7 Mar 2022, citing an FSSAI direction dated about 23 Feb 2022) | Build the generator CSV/PDF export with exactly these columns (P0). The aggregator profile stores its FSSAI recognition or RUCO enrolment reference. | Fetch the official FSSAI direction. Counsel confirms current applicability |
| **Aggregator recognition** | Current FSSAI process for recognising or enrolling UCO aggregators. Which state body applies in Maharashtra. | 🔴 | Aggregator application includes "FSSAI licence/registration no." and "RUCO recognition/enrolment ref (if any)". Approval checklist item. | Regulatory consultant |
| **State permissions (Maharashtra)** | Whether collection, storage or transport of UCO needs MPCB consent, trade licence or other local permits. Whether UCO is covered by the Hazardous and Other Wastes Rules 2016 or solid-waste rules. | 🔴 | Document types are **configurable**, so required documents can be added without code. | Counsel and MPCB enquiry |
| **Buyer eligibility** | Biodiesel manufacturers in India generally follow the National Policy on Biofuels and the BIS biodiesel specification (IS 15607), and need factory, pollution-control and possibly storage approvals. **The exact list isn't verified.** | 🔴 | Buyer verification requires GSTIN plus configurable eligibility documents. Buyers can't deal until Compliance approves. | Counsel |
| **GST on UCO sales** | The HSN classification and rate for used cooking oil are **not verified**. The ruling I checked (Karnataka AAR KAR ADRG 11/2019) concerns non-edible lamp oils, not UCO. | 🔴 | GST rate and HSN are **settings**, and the platform records parties' own invoices. It doesn't compute the tax liability on the UCO trade in the pilot. | CA |
| **GST on Academy fees** | Taxability of private, non-statutory training fees, and the SAC code. | 🔴 | Course price is stored inclusive or exclusive of GST (setting). Receipts show GSTIN and tax lines once confirmed. | CA |
| **GST on COSMY commission** | Commission is COSMY's own supply of service. The rate, SAC and place of supply need confirming. E-invoicing applicability depends on COSMY's turnover. | 🔴 | Separate commission and GST columns in the ledger. Invoices issued from COSMY's accounting system in the pilot. | CA |
| **E-way bill** | CGST Rule 138 generally requires an e-way bill for movement of goods with consignment value above ₹50,000. States set their own intra-state thresholds and exemptions. | 🟡 (secondary sources) | DealPass dispatch step has an e-way bill number field, required when the consignment value is above the configured threshold. | CA (Maharashtra intra-state rule) |
| **E-commerce operator TCS/TDS** | GST TCS (CGST Act s.52) and income-tax TDS (s.194-O) apply to e-commerce operators in certain models. **COSMY doesn't collect deal consideration**, which may take it out of scope. This must be confirmed. | 🔴 | This is another reason to keep Category B strictly offline. | CA (high priority) |
| **Payment regulation** | Holding or routing third-party funds can make an entity a payment aggregator under RBI rules (Payment and Settlement Systems Act 2007). | 🔴 | Category B design: no wallet, escrow or pass-through. Course fees are COSMY's own revenue through a licensed gateway. | Counsel |
| **Data protection: DPDP Act 2023 and DPDP Rules 2025** | Rules notified **13 Nov 2025** with phased commencement. Phase 1 (immediate) covers the Board and definitions. Phase 2 (about 12–13 Nov 2026) covers consent managers. **Phase 3 (about 12–13 May 2027)** covers notice and consent, security safeguards, breach notification, retention and erasure, and data-principal rights. | 🟡 (AZB & Partners summary, 14 Nov 2025; confirm against the MeitY Gazette) | **Build for Phase 3 now:** a privacy notice, consent records (`consents` table), purpose-limited collection, security safeguards, a breach response plan, a retention schedule, and access, correction and erasure request handling (manual in the pilot). | Counsel |
| **IT Act 2000: e-contracts and records** | Electronic contracts are generally recognised (s.10A). A click-accept isn't an "electronic signature" under s.3A. | 🔴 (confirm) | Store an evidence pack per acceptance: user, time, IP, terms version, content hash. Aadhaar eSign or DSC for agreements is P2. | Counsel |
| **CERT-In Directions (28 Apr 2022)** | Covered entities must report specified cyber incidents within 6 hours and keep logs for 180 days within India. | 🔴 (applicability to COSMY to be confirmed) | Incident runbook with a 6-hour reporting step. Retain logs for at least 180 days. | Counsel |
| **Consumer protection (Academy)** | Individuals who buy courses may be "consumers" under the Consumer Protection Act 2019. The Consumer Protection (E-Commerce) Rules 2020 may require seller details, a grievance officer, and clear price and refund terms. Dark-pattern guidelines (2023) restrict tactics like fake urgency or drip pricing. | 🔴 | Course page shows the total price including taxes, refund policy, grievance contact, and no pre-ticked consents. | Counsel |
| **Intermediary obligations** | Whether COSMY counts as an "intermediary" (IT Rules 2021), which would mean a grievance officer and takedown processes. | 🔴 | Grievance officer contact on the website (low-cost to add anyway). | Counsel |
| **Contract enforceability: non-circumvention** | Indian Contract Act 1872 s.27 voids agreements in restraint of trade, with narrow exceptions. The enforceability of non-circumvention and tail-commission clauses is uncertain. | 🔴 | Rely on commission-on-introduction clauses and evidence trails, not on non-competes alone. | Counsel (high priority) |
| **Legal metrology** | Scales used in trade generally need to be verified and stamped under the Legal Metrology Act 2009. | 🔴 | The collection record stores the scale ID and stamping certificate (P1: required for aggregators). | Counsel |
| **Business registration** | COSMY entity registration, GST registration, Maharashtra Shops & Establishments registration. Aggregator business registration. | 🔴 | Aggregator KYB checklist. | CA / counsel |
| **Records retention** | GST law and other laws require books and records for set periods. | 🔴 | Default: **keep financial and deal records for at least 8 years** (assumption, to be confirmed). Never hard-delete them. Anonymise personal fields on erasure requests where the law allows. | CA |

**Sources consulted (7 Nov 2026)**
- FSSAI Guidance Note 06/2018 on handling and disposal of UCO: https://eastregion.fssai.gov.in/pdf/Guidance-note-%20RUCO.pdf
- FSSAI press coverage of the UCO guidance (Nov 2018): https://fssai.gov.in/upload/media/FSSAI_News_Cookingoil_FNB_19_11_2018.pdf
- Lexplosion, "FSSAI revises format for maintaining record of disposal and collection of used cooking oil" (7 Mar 2022): https://lexplosion.in/fssai-revises-format-for-maintaining-record-of-disposal-and-collection-of-used-cooking-oil-applicable-to-food-business-operators-consuming-more-than-50-litres-of-edible-oil-per-day-effective-immedia/
- Karnataka AAR KAR ADRG 11/2019 (25 Jun 2019); checked, and it does **not** cover UCO: https://gstcouncil.gov.in/sites/default/files/AAR/krntk_aar-11-2019-kanyaparmeswari.pdf
- Razorpay, "Validate and Test Webhooks": https://razorpay.com/docs/webhooks/validate-test/
- AZB & Partners, "India's DPDP Act: phased rollout" (14 Nov 2025): https://www.azbpartners.com/bank/indias-digital-personal-data-protection-act-phased-rollout-and-key-compliance-milestones/
- Consumer Protection (E-Commerce) Rules 2020 (text): https://taxguru.in/wp-content/uploads/2020/07/Consumer-Protection-E-Commerce-Rules-2020.pdf

**Compliance actions before launch (P0)**
1. Counsel reviews the participant agreements, course terms and refund policy, the privacy notice, the non-circumvention and commission clauses, and the payment-aggregator analysis.
2. The CA confirms the GST treatment of course fees, commission, and UCO trade fields, plus TCS/TDS applicability and the e-way bill rule.
3. A regulatory consultant confirms the documents required from aggregators and buyers in Maharashtra.

---

## 14. System architecture

### 14.1 Stack review and recommendation
**Recommendation: keep Next.js + NestJS + PostgreSQL**, as a **modular monolith in a single repo**. The expanded scope makes NestJS *more* justified than before. Guards, interceptors, DTO validation and module boundaries map directly onto permissions, idempotency, audit and payment separation.

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| Next.js (web) + NestJS (API) + Postgres | Clear server-side authorization layer. Webhooks and jobs live in a real server process. Mobile-ready API later. Large hiring pool in India | Two deployables. CORS and cookie setup | **Recommended** |
| Next.js only (server actions and route handlers) | One deployable. Fastest for one developer | Authorization logic tends to spread across many files. Long-running jobs and webhooks are awkward on serverless | Fallback for one developer only |
| Supabase as the backend (RLS + Edge Functions) | Very fast CRUD | Complex money and state logic in RLS and SQL is hard to test and review. Webhook and job handling is fragmented | Not recommended for this risk profile |
| Laravel or Django monolith | Mature, batteries included | Separate language from the frontend, so types aren't shared | Fine if the team already knows it |

**Concrete choices**
- **Monorepo:** pnpm workspaces with `apps/web` (Next.js App Router, TypeScript, Tailwind, shadcn/ui, TanStack Query, React Hook Form + Zod), `apps/api` (NestJS, Prisma, Zod-validated DTOs), and `packages/shared` (Zod schemas, enums, state-machine definitions, money and quantity utilities).
- **Database:** PostgreSQL 16 on **Supabase (Mumbai, ap-south-1)**. Supabase provides only Postgres and Storage. **Auth is our own**, to avoid lock-in and keep authorization in one place.
- **Jobs:** **pg-boss**, a queue stored in Postgres. Worker process: same codebase, separate start command.
- **Files:** Supabase Storage (S3-compatible), private buckets: `kyc`, `evidence`, `academy`, `certificates`.
- **Video:** a provider with signed playback (P1). For the pilot, short videos are served from the private bucket through signed URLs.
- **Email:** Resend or Amazon SES. **Errors:** Sentry. **Uptime:** Better Stack or UptimeRobot.
- **Edge:** Cloudflare DNS, proxy and WAF (free tier).
- **Hosting:** Vercel (web, Mumbai function region) and **Render** (API plus worker; Singapore region today, or AWS Mumbai App Runner if strict India hosting is preferred). The database and files stay in Mumbai.

### 14.2 System architecture diagram

```mermaid
flowchart LR
  subgraph Clients
    W[Mobile/desktop browser]
  end
  subgraph Edge
    CF[Cloudflare DNS/WAF]
  end
  subgraph Vercel
    WEB[Next.js web app<br/>public site, dashboards, admin UI]
  end
  subgraph Render
    API[NestJS API<br/>modular monolith]
    WK[Worker<br/>pg-boss jobs]
  end
  subgraph Supabase_Mumbai
    PG[(PostgreSQL<br/>app data, audit, ledger, queue)]
    ST[(Private object storage<br/>KYC, evidence, academy, certificates)]
  end
  RP[Razorpay<br/>Academy fees only]
  EM[Email provider]
  SEN[Sentry / uptime / logs]

  W --> CF --> WEB
  WEB -- HTTPS JSON /api/v1 --> API
  W -- presigned PUT/GET --> ST
  API --> PG
  API --> ST
  WK --> PG
  WK --> EM
  API -- create order / fetch / refund --> RP
  RP -- signed webhooks --> API
  API --> SEN
  WK --> SEN
```

### 14.3 Module boundaries (inside the API)

| Module | Owns tables | May call | Must not |
|---|---|---|---|
| identity | users, user_sessions, consents, roles, permissions | audit | |
| organizations | organizations, organization_members, sites, generators, aggregators, buyers, organization_verifications, documents | identity, audit, notifications | |
| aggregator-onboarding | aggregator_applications, org_capability_grants | academy (read certificate), organizations, audit | |
| academy | courses, modules, lessons, quizzes, questions, enrollments, progress, attempts, certificates | academy-payments (read status), audit | call the gateway |
| academy-payments | course_payment_orders, transactions, refunds, gateway_webhook_events | gateway SDK, academy (activate or suspend enrollment through an interface) | touch deals, settlements or commission |
| collections | collection_requests, assignments, records, evidence | organizations, inventory, audit | |
| inventory | storage_locations, inventory_lots, inventory_movements | audit | change quantities outside its own functions |
| marketplace | marketplace_offers, buyer_requirements | inventory (read), organizations | |
| dealpass | deal_passes, deal_versions, deal_confirmations, deal_items | inventory (reserve, dispatch), commission (accrue), audit | write the ledger directly |
| settlements | offline_settlement_records | dealpass, collections | import the gateway SDK |
| commission | commission_rules, commission_ledger, commission_invoices, commission_payments | audit | import the gateway SDK |
| disputes | disputes, dispute_evidence | dealpass, collections, commission (set disputed), audit | |
| compliance | fraud_flags, document reviews | all modules (read) | |
| notifications | notifications | email provider | |
| admin | admin_actions (maker-checker) | the other modules' service interfaces | bypass the services to write tables |
| audit | audit_logs | | allow update or delete |
| reporting | read-only views | all modules (read) | write anything |

Module boundaries are enforced with ESLint import rules (`eslint-plugin-boundaries`). That's how "settlements and commission can't import the gateway SDK" is enforced.

### 14.4 Data flows (key)
1. **Collection to inventory:** `collection_record` confirmed, then an `inventory_movement(receipt)`, then the lot quantity increases.
2. **Deal acceptance:** an atomic transaction that adds the `deal_confirmation`, adds `inventory_movements(reserve)`, updates the deal status, writes the audit log, and enqueues notifications.
3. **Delivery confirmed by both parties:** an atomic transaction that writes the `dispatch` movement and two `commission_ledger` accruals, then updates the deal status.
4. **Course payment:** webhook, then `gateway_webhook_events` (deduplicated), then a job, then `course_payment_transactions`, then the enrollment is activated.
5. **Commission collection:** Finance records a `commission_payment` against the bank reference, and allocations are written to the ledger.

### 14.5 Authentication strategy
- Email and password with **argon2id** hashing. Minimum 10 characters, and passwords are checked against a breached-password list (k-anonymity HIBP API, optional).
- Email verification is required before any write action except profile completion.
- **Tokens**
  - Access JWT lasts 10 minutes. It's signed with a key from an asymmetric pair (EdDSA) and carries `sub`, `sid` and a role version. The org is **not** trusted from the token alone; it's checked against membership.
  - The refresh token is opaque and random. Only its hash is stored in `user_sessions`. It lives in a `Secure; HttpOnly; SameSite=Strict` cookie scoped to the API. It's rotated on every use, and **reuse detection revokes the whole session family**.
- **Lockout:** 5 failed logins trigger exponential backoff, plus an email alert.
- **COSMY staff:** mandatory TOTP 2FA, with recovery codes stored hashed. Admin sessions last at most 8 hours, and staff must re-authenticate (password plus TOTP) for maker-checker approvals, refunds, waivers and role changes.
- **Password reset:** single-use hashed token, 30 minutes. It revokes all sessions.
- **Org context:** the client sends `X-Org-Id`. The server verifies an active membership with the required permission on **every** request.

### 14.6 Authorization strategy
- **RBAC plus ownership plus state.** A NestJS guard checks `permission` (from role mappings that are seeded and versioned). A policy service checks `resource.org_id ∈ user's active memberships`, or a platform role, **and** that the requested state transition is allowed by the shared state-machine definition.
- **Repositories** require an `OrgScope` parameter. You can't fetch an org-owned row without it, which is enforced by the API design and lint.
- **Admin endpoints** live under `/api/v1/admin/*` with a separate guard that requires a platform role and 2FA-verified session. They aren't exposed in public OpenAPI docs.
- **Postgres RLS** as defence in depth: P1.

### 14.7 Security and privacy architecture (detail)

| Control | Design |
|---|---|
| Encryption in transit | TLS everywhere (HSTS on the web app and the API). DB connections over TLS |
| Encryption at rest | Provided by the managed DB and storage. **Field-level encryption** (AES-256-GCM, key kept in the env secret store) for PAN, Aadhaar (avoid collecting it; if it's needed, store only the last 4 digits) and bank details (P1) |
| Secrets | Host secret stores (Render and Vercel). No secrets in the repo. Gitleaks in CI. Rotate the gateway and DB keys every quarter, and immediately on staff exit |
| File uploads | §11 T8/T9 |
| Rate limiting | Global 300 requests/min per user. Auth endpoints 10/min per IP. Certificate verification 30/min per IP |
| Audit logging | Fields: `id, occurred_at, actor_user_id, actor_platform_role, actor_org_id, action, resource_type, resource_id, before jsonb, after jsonb, reason, request_id, ip (truncated /24 for participants, full for admins), user_agent_hash, maker_checker_id`. The table is INSERT-only. Sensitive fields are redacted from before/after |
| Correcting records without erasing history | Business tables: a new version or superseding record with a reason. Ledger: reversing entries. Profiles: normal update, with before/after in the audit log |
| Error handling | Uniform `{error:{code, message, request_id, details}}`. No stack traces sent to clients. All 5xx sent to Sentry with PII scrubbing |
| Monitoring | Sentry (errors and performance). Uptime checks on web, API `/health` and the webhook path. Alerts on webhook signature failures, payment mismatches, job failures, and 5xx rate |
| Backup and DR | Supabase daily backups. Point-in-time recovery add-on recommended once real payments start. Weekly `pg_dump` to a separate storage account (encrypted). **Targets: RPO ≤ 24h (pilot), ≤ 5 min with PITR. RTO ≤ 4h.** Restore drill before launch and every month |
| Incident response | A runbook covering detection, triage (who is on call), containment (revoke sessions, rotate keys, disable a module with a feature flag), notification (counsel decides CERT-In, DPDP Board and affected users within the required time), and a post-mortem |
| Data retention | Financial and deal records: 8 years (to confirm). KYC documents: life of the relationship plus 8 years (to confirm). Collection evidence photos: 3 years. Session records: 90 days. Request logs: 180 days. Marketing consent: until withdrawn |
| Deletion | An erasure request anonymises personal fields (name, phone, email) where there's no legal duty to retain. Business and financial records are kept with a pseudonymised actor |
| Privacy notice and consent | Versioned notice. A `consents` table (user, purpose, notice_version, granted_at, withdrawn_at). Separate optional consent for marketing |

### 14.8 Payment gateway and webhook architecture
- Covered in §8.
- **Webhook endpoint** `POST /api/v1/webhooks/razorpay`:
  1. Read the raw body (body parser disabled for this route).
  2. Check the HMAC against the webhook secret. If it fails, return 400 and log a security event.
  3. Insert into `gateway_webhook_events` with ON CONFLICT (event_id) DO NOTHING.
  4. Enqueue the job and return 200 within about 100 ms.
  5. **Processing job:** re-fetch the payment or refund from the Razorpay API (so we never trust the payload alone), apply the state transition conditionally, and mark the event processed.
- Failures retry with backoff. After 5 failures, the job goes to the dead-letter queue and Finance is alerted.
- **Test mode and live mode keys are separate**, per environment.

### 14.9 Background jobs (pg-boss)

| Job | Schedule or trigger |
|---|---|
| process-webhook-event | on insert |
| reconcile-pending-course-payments | every 15 min (orders over 30 min old without capture) |
| nightly-payment-reconciliation | 02:00 IST |
| send-notification-email | on event, with retries |
| deal-version-expiry | every 15 min |
| confirmation-overdue-escalation | hourly |
| commission-overdue-marking | daily 06:00 IST |
| document-expiry-check | daily |
| fraud-rule-checks (duplicate hash, GPS distance, related party) | on event |
| backup-export-verify | weekly |
| certificate-pdf-render | on issue |

### 14.10 Storage strategy
- Every bucket is private.
- Object keys are `/{bucket}/{org_id}/{yyyy}/{uuid}.{ext}`. No user-supplied filenames go into keys.
- File metadata (hash, mime, size, uploader, purpose) is in a `files` table referenced by documents and evidence.
- Signed GET URLs last 5 minutes. Presigned PUT URLs last 10 minutes with fixed content-type and size.
- Certificates are rendered as PDFs and stored immutably (with a hash).

### 14.11 Environments, deployment and dev setup
- **Local:** Docker Compose (Postgres 16, MinIO, MailHog), seed script, and Razorpay **test mode**.
- **Staging:** a separate Supabase project, Render services and Vercel preview, using Razorpay test keys. Production data never goes into staging.
- **Production:** separate project and keys. Only 2 named people have DB access, with MFA.
- **CI (GitHub Actions):** typecheck, lint (including boundary rules), unit tests, integration tests (Postgres service container), `npm audit`, gitleaks, build.
- **CD:** merging to `main` deploys to staging and runs migrations (Prisma migrate deploy) before the API starts. Production deploys on a manual approval from a release tag.
- **Migrations:** forward-only, with backward-compatible changes (expand/contract).
- **Rollback:** redeploy the previous image (Render) or deployment (Vercel). Migrations are always backward-compatible, so code can roll back without a DB rollback. Feature flags (a `system_settings` row) let us switch off Academy checkout or deal creation instantly.

### 14.12 Pilot-scale cost assumptions (estimates; **verify current pricing**)

| Item | Monthly (approx.) |
|---|---|
| Vercel Pro | US$20 per seat |
| Render: API plus worker (2 small instances) | US$15–50 |
| Supabase Pro (+ small compute, PITR optional extra) | US$25–60 (PITR adds roughly US$100+) |
| Sentry (Team) / uptime / logs | US$0–50 |
| Email (Resend / SES) | US$0–20 |
| Cloudflare | Free |
| Video hosting (P1) | US$5–20 |
| Razorpay | Per-transaction fee on Academy payments (verify the current rate and GST on fees) |
| **Total excluding gateway fees** | **about US$85–220 (₹7k–19k)**, depending mostly on PITR |

---

## 15. Database ER diagram (core relationships)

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
  deal_passes ||--o{ commission_ledger : accrues
  commission_ledger }o--o| commission_invoices : "billed on"
  commission_invoices ||--o{ commission_payments : "paid by"
  deal_passes ||--o{ disputes : "may have"
  disputes ||--o{ dispute_evidence : has
  users ||--o{ audit_logs : actor
  users ||--o{ admin_actions : "maker/checker"
```

---

## 16. Database schema

**Conventions (they apply to every table unless stated otherwise)**
- **Primary keys:** `id UUID` (UUIDv7, sortable), plus `created_at timestamptz NOT NULL DEFAULT now()` and `updated_at timestamptz`. Everything is stored in **UTC** and displayed in **Asia/Kolkata**.
- **Money:** `*_paise BIGINT` with `currency CHAR(3) NOT NULL DEFAULT 'INR'`. No floats anywhere.
- **Quantities:** `NUMERIC(14,3)` with `unit` in (`kg`, `l`). **kg is canonical.** If litres are entered, store `qty_l`, the conversion `density_kg_per_l` (setting, recorded on the row), and the resulting `qty_kg`.
- **Rates:** basis points `INTEGER`, or `NUMERIC(7,4)` for quality percentages.
- **Immutable (INSERT-only)** tables are marked 🔒. The app DB role has no UPDATE or DELETE on them, and a trigger raises an exception on UPDATE or DELETE as defence in depth.
- **Soft delete** is only used on `sites`, `storage_locations` and academy content (`archived_at`). It's never used on financial, deal, collection, audit or verification records.
- **Tenant scope** is shown as **org** (owned by `org_id`), **user**, **platform** (COSMY only) or **public**.
- **Sensitivity:** **S3** is high (KYC, PII, financial), **S2** is confidential business data, **S1** is internal, **S0** is public.
- **Idempotency:** the `idempotency_keys` table (key, user_id, endpoint, request_hash, response, expires_at) is unique on (user_id, key).

### Identity and access
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States / validation |
|---|---|---|---|---|---|
| users | Login identities | email (citext), email_verified_at, mobile_e164, mobile_verified_at, password_hash, totp_secret_enc, status, failed_login_count, locked_until, last_login_at | UNIQUE(email). UNIQUE(mobile_e164) where not null. idx(status) | user / S3 | `pending_verification → active ↔ locked → suspended → closed` |
| user_sessions | Refresh-token sessions | user_id FK, family_id, refresh_hash, ip, ua_hash, created_at, last_used_at, expires_at, revoked_at, revoke_reason | UNIQUE(refresh_hash). idx(user_id, revoked_at) | user / S3 | rotated on use; reuse revokes the family |
| consents | DPDP consent records | user_id, purpose, notice_version, granted_at, withdrawn_at | idx(user_id, purpose) | user / S2 | append, withdraw |
| roles | Role catalogue | code, scope (`platform`/`org`), org_type (nullable), description | UNIQUE(code) | platform / S1 | seeded |
| permissions | Permission catalogue | code (`deal:accept`) | UNIQUE(code) | platform / S1 | seeded |
| role_permissions | Mapping | role_id, permission_id | PK(role_id, permission_id) | platform / S1 | changed only through migration or maker-checker |
| platform_staff_roles | COSMY staff role grants | user_id, role_id, granted_by, approved_by, granted_at, revoked_at | UNIQUE(user_id, role_id) where revoked_at null | platform / S2 | grant needs approval |

### Organizations and verification
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States / validation |
|---|---|---|---|---|---|
| organizations | Participant businesses (including the COSMY aggregator as its own row) | org_type (`generator`/`aggregator`/`buyer`/`operator`), subtype, legal_name, trade_name, gstin, pan_enc, pan_hash, udyam_no, fssai_no, address fields, pincode, district, state, lat/lng, status, verification_status, risk_level, beneficial_owner_name, beneficial_owner_pan_hash | UNIQUE(gstin) WHERE status <> 'rejected'. idx(pan_hash), idx(org_type, verification_status), idx(pincode) | org / S3 | status: `active/restricted/suspended/closed`. Verification: see §18 |
| organization_members | Membership and org role | org_id, user_id, role_id, status, invited_by, invited_email, invite_token_hash, invite_expires_at, joined_at, removed_at | UNIQUE(org_id, user_id) where removed_at null. **Partial unique index: one `owner` per org** | org / S2 | `invited → active → removed` |
| sites | Generator pickup sites | org_id, name, address, pincode, lat/lng, contact_name, contact_mobile, est_kg_per_week, frying_oil_per_day_band (`<=50`/`>50`), collection_frequency, assigned_aggregator_org_id | idx(org_id), idx(pincode), idx(assigned_aggregator_org_id) | org / S2 | archived, not deleted |
| generators | Generator profile | org_id PK/FK, agreement_version, agreement_accepted_at | | org / S2 | |
| aggregators | Aggregator profile and capability | org_id PK/FK, capability_status (`none/applicant/approved/restricted/suspended`), approved_at, approved_application_id, service_pincodes text[], fssai_recognition_ref | GIN(service_pincodes) | org / S2 | changed only through an application approval or an admin action |
| buyers | Buyer profile | org_id PK/FK, eligibility_status, requirements_note | | org / S2 | |
| organization_verifications | Verification review history 🔒 | org_id, decision (`approved/rejected/info_requested`), checklist jsonb, reason_code, note, reviewer_id, checker_id, decided_at | idx(org_id, decided_at) | platform / S2 | append-only |
| documents | KYC and compliance documents | org_id, doc_type, file_id FK files, doc_number, issued_on, expires_on, status (`uploaded/accepted/rejected/expired/superseded`), reviewed_by, reviewed_at, review_note, supersedes_id | idx(org_id, doc_type, status), idx(expires_on) | org / S3 | new upload supersedes; never overwritten |
| files | Stored objects | bucket, object_key, sha256, mime, size_bytes, uploaded_by, purpose, exif_taken_at, scan_status | UNIQUE(object_key). idx(sha256) | per owner / S2–S3 | `pending_scan → clean/quarantined` (scan in P1) |
| document_access_log 🔒 | Who viewed which document and why | file_id, viewer_id, reason_code, viewed_at | idx(file_id) | platform / S2 | (can be merged into audit_logs in the pilot) |
| fraud_flags | Detected anomalies | rule_code, severity, resource_type, resource_id, org_id, details jsonb, status (`open/dismissed/actioned`), handled_by, note | idx(status, severity) | platform / S2 | |

### Aggregator onboarding
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States |
|---|---|---|---|---|---|
| aggregator_applications | Application for aggregator capability | org_id, applicant_user_id, certificate_id FK, practical_training_status, service_pincodes, storage_summary, vehicles jsonb, declaration_version, status, reason_code, review_note, reviewer_id, checker_id, submitted_at, decided_at, reapply_after | Partial UNIQUE(org_id) where status in (`submitted`,`under_review`,`info_requested`). idx(status) | org / S2 | §18 |
| org_capability_grants 🔒 | Record that a capability was granted or revoked | org_id, capability, action (`grant/restrict/suspend/revoke/reinstate`), application_id, maker_id, checker_id, reason, at | idx(org_id) | platform / S2 | append-only; `aggregators.capability_status` is derived from it |

### Academy
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States / validation |
|---|---|---|---|---|---|
| academy_courses | Course catalogue | slug, title, summary, syllabus, duration_hours, price_paise, gst_mode, price_version, status (`draft/published/archived`), terms_version, refund_policy_version, pass_mark_pct, max_attempts, cooldown_hours | UNIQUE(slug) | public (published) / S0 | price changed by maker-checker; changes bump `price_version` |
| academy_course_price_history 🔒 | Price audit | course_id, price_paise, price_version, maker_id, checker_id, effective_at | | platform / S1 | |
| academy_modules | Modules | course_id, position, title | UNIQUE(course_id, position) | public / S0 | |
| academy_lessons | Lessons | module_id, position, type (`text/pdf/video`), body_sanitized, file_id, video_ref, est_minutes, required bool | UNIQUE(module_id, position) | enrolled / S1 | |
| academy_quizzes | Quizzes and assessments | lesson_id or module_id or course_id, is_final, questions_per_attempt, time_limit_min | | enrolled / S1 | |
| academy_questions | Question bank | quiz_id, stem, options jsonb, correct_option_ids (**never serialized to clients**), active | idx(quiz_id, active) | platform / S2 | |
| academy_enrollments | User enrolled in a course | user_id, course_id, status, price_paise_snapshot, price_version, terms_version_accepted, terms_accepted_at, activated_at, completed_at, suspended_at, revoked_at | Partial UNIQUE(user_id, course_id) where status not in (`cancelled`,`refunded`) | user / S2 | §18 |
| academy_lesson_progress | Lesson progress | enrollment_id, lesson_id, first_opened_at, last_heartbeat_at, video_seconds, completed_at | UNIQUE(enrollment_id, lesson_id) | user / S1 | completion only when the server-side rules pass |
| academy_quiz_attempts | Quiz attempts | enrollment_id, quiz_id, attempt_no, questions_snapshot jsonb, answers jsonb, started_at, deadline_at, submitted_at, score_pct, passed | UNIQUE(enrollment_id, quiz_id, attempt_no) | user / S1 | `in_progress → submitted/expired`; immutable after submit |
| academy_certificates | Issued certificates | enrollment_id UNIQUE, user_id, verification_code UNIQUE, holder_name_snapshot, course_title_snapshot, issued_at, pdf_file_id, pdf_sha256, status (`valid/revoked`), revoked_at, revoke_reason | UNIQUE(verification_code) | public (verify page) / S1 | §18 |
| academy_certificate_verifications | Lookup log (abuse detection) | code_tried, found bool, ip_hash, at | idx(at) | platform / S1 | P1 (rate-limit only in the pilot) |
| academy_practical_trainings | Optional field training | enrollment_id, trainer_id, date, result, evidence_file_id | | user / S1 | P1 |

### Course payments (Category A only)
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States |
|---|---|---|---|---|---|
| course_payment_orders | Our order and the gateway order | enrollment_id, amount_paise, currency, price_version, gateway (`razorpay`), gateway_order_id, receipt, status, idempotency_key, created_by, expires_at | UNIQUE(gateway_order_id). UNIQUE(enrollment_id) WHERE status in (`created`,`attempted`) | user / S2 | §18 |
| course_payment_transactions 🔒 (status appends as events) | Gateway payment facts | order_id, gateway_payment_id, amount_paise, currency, method (from gateway, informational), status (`authorized/captured/failed/refunded/partially_refunded/disputed`), gateway_fee_paise, gateway_tax_paise, captured_at, raw_ref_event_id | UNIQUE(gateway_payment_id) | user / S2 | Status changes are written as rows in `course_payment_status_events` (🔒) |
| course_payment_refunds | Refunds | transaction_id, amount_paise, reason, requested_by, approved_by, gateway_refund_id, status (`requested/approved/rejected/pending/processed/failed`), processed_at | UNIQUE(gateway_refund_id). CHECK the sum of refunds ≤ captured | platform / S2 | maker ≠ checker |
| gateway_webhook_events 🔒 | Raw received events | gateway, event_id, event_type, signature_valid, payload jsonb, received_at, processed_at, process_status, error | UNIQUE(gateway, event_id) | platform / S2 | `received → processed/ignored/failed` (processing fields are the only updatable columns) |

### Collections and inventory
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States / validation |
|---|---|---|---|---|---|
| collection_requests | Generator asks for a pickup | generator_org_id, site_id, est_qty, unit, uco_type, preferred_date, window, instructions, aggregator_org_id, status, cancelled_reason | idx(aggregator_org_id, status), idx(generator_org_id, status), idx(preferred_date) | org (generator and assigned aggregator) / S2 | §18; `est_qty > 0` and ≤ 5000 kg (setting) |
| collection_assignments | Agent and time slot | request_id, agent_user_id, vehicle_no, scheduled_start, scheduled_end, status, assigned_by, superseded_by | Partial UNIQUE(request_id) where status = `active` | org / S2 | `active → completed/reassigned/cancelled` |
| collection_records 🔒 | What was actually collected | assignment_id, request_id, qty_kg, qty_l, density, measurement_method, scale_ref, quality jsonb (colour, water, debris, smell, tpc_pct), contamination bool, lat, lng, gps_accuracy_m, client_submitted_at, server_received_at, agent_user_id, supersedes_id, supersede_reason, idempotency_key | UNIQUE(idempotency_key). Partial UNIQUE(assignment_id) where it isn't superseded | org / S2 | `qty_kg > 0`; corrections only by superseding |
| collection_confirmations 🔒 | Generator and aggregator confirmations | record_id, party (`generator/aggregator`), decision (`confirm/dispute`), user_id, at, note | UNIQUE(record_id, party) | org / S2 | |
| collection_evidence | Evidence files | record_id, file_id, kind (`scale_photo/container/weighbridge/signature`) | idx(file_id). Duplicate-hash flag through `files.sha256` | org / S2 | at least one `scale_photo` required |
| storage_locations | Aggregator storage | org_id, name, address, pincode, capacity_kg, ownership | idx(org_id) | org / S2 | archive only |
| inventory_lots | Stock unit | org_id, lot_code, storage_location_id, uco_grade, quality jsonb, qty_received, qty_reserved, qty_sold, qty_adjusted, qty_available, status, parent_lot_ids uuid[] | UNIQUE(org_id, lot_code). `CHECK(qty_available >= 0 AND qty_reserved >= 0 …)`, `CHECK(qty_available = qty_received - qty_reserved - qty_sold - qty_adjusted)` | org / S2 | §18; quantities changed only by the `inv_apply_movement()` function |
| inventory_movements 🔒 | Inventory ledger | lot_id, type, qty_kg (signed), collection_record_id, deal_item_id, reason, evidence_file_id, approved_by, actor_id, at | idx(lot_id, at). UNIQUE(collection_record_id) where type = `receipt` | org / S2 | adjustments above threshold need `approved_by` |

### Marketplace and DealPass
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States / validation |
|---|---|---|---|---|---|
| marketplace_offers | Published availability | seller_org_id, lot_id, qty_offered, min_order_kg, indicative_price_paise_per_kg, quality jsonb, delivery_terms, district, valid_until, status | idx(status, district) | public to verified buyers (masked) / S2 | `draft → published → paused/expired/closed`; `qty_offered ≤ lot.qty_available` checked at publish |
| buyer_requirements | Buyer demand (P1) | buyer_org_id, qty_kg, quality_min jsonb, price_max, districts, valid_until, status | | public to approved aggregators / S2 | P1 |
| deal_passes | Deal identity and status | deal_code, buyer_org_id, seller_org_id, aggregator_org_id, offer_id, current_version_id, accepted_version_id, status, fulfilment_status, settlement_status, dispute_status, final_qty_kg, accepted_at, delivery_confirmed_at | UNIQUE(deal_code). idx(buyer_org_id, status), idx(seller_org_id, status). `CHECK(buyer_org_id <> seller_org_id)` | org (both parties) / S2 | §18 |
| deal_versions 🔒 | Immutable terms | deal_id, version_no, proposed_by_org_id, proposed_by_user_id, terms jsonb (specs, delivery, dates), qty_kg, tolerance_bps, price_paise_per_kg, taxable_value_paise, gst_fields jsonb, buyer_commission_rule_snapshot jsonb, seller_commission_rule_snapshot jsonb, est_buyer_commission_paise, est_seller_commission_paise, expires_at, content_hash, kind (`proposal/counter/amendment`) | UNIQUE(deal_id, version_no) | org / S2 | `qty_kg > 0`; price within the configured sanity band |
| deal_confirmations 🔒 | Each party action | deal_id, deal_version_id, org_id, user_id, type, confirmed_values jsonb, content_hash_seen, terms_version, ip, ua_hash, at | idx(deal_id, type). UNIQUE(deal_version_id, org_id, type) | org / S2 | |
| deal_items | Lot allocations | deal_id, deal_version_id, lot_id, qty_kg, reserve_movement_id, dispatch_movement_id | idx(lot_id) | org / S2 | sum = version qty_kg |
| offline_settlement_records | Category B (and generator payouts) | context (`deal`/`collection`), deal_id or collection_record_id, payer_org_id, payee_org_id, reported_amount_paise, method (informational: UPI/NEFT/RTGS/IMPS/cheque/cash/other), reference_no, settled_on, reported_by_org_id, reported_by_user_id, evidence_file_id, status, counterparty_confirmed_at, counterparty_user_id, mismatch_note | idx(deal_id), idx(collection_record_id). UNIQUE(payer_org_id, reference_no) where reference_no isn't null (flags reuse) | org / S2 | §18; **no FK to any gateway table** |

### Commission (Category C)
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States / validation |
|---|---|---|---|---|---|
| commission_rules | Versioned rules | side (`buyer/seller`), scope (`default/org/deal`), org_id, basis (`taxable_value`), rate_bps, min_paise, max_paise, gst_rate_bps (from the CA), sac_code, effective_from, effective_to, status, maker_id, checker_id | idx(side, scope, org_id, effective_from) | platform / S2 | `draft → pending_approval → active → retired`; no overlapping active rules for the same scope |
| commission_ledger 🔒 | Receivable ledger | deal_id, org_id (the obligor), side, entry_type (`accrual/adjustment/reversal/waiver/payment_allocation/write_off`), amount_paise (signed: + increases the receivable), gst_paise, basis_paise, rule_snapshot jsonb, reverses_entry_id, admin_action_id, reason, at | idx(org_id, side), idx(deal_id). UNIQUE(deal_id, side) where entry_type = `accrual` and not reversed | org (obligor read) / S2 | balance = sum(amount) per (deal, side) |
| commission_invoices | COSMY invoices | org_id, invoice_no, fy, invoice_date, due_date, total_paise, gst_paise, status, external_ref (accounting system), pdf_file_id, issued_by | UNIQUE(fy, invoice_no) | org / S2 | §18 |
| commission_invoice_lines | Ledger lines on an invoice | invoice_id, ledger_entry_id | UNIQUE(ledger_entry_id) where the invoice isn't cancelled | org / S2 | |
| commission_payments | Money received by COSMY | org_id, amount_paise, received_on, method, bank_reference, recorded_by, verified_by, status (`recorded/verified/reversed`) | UNIQUE(bank_reference, received_on) | org / S2 | verification by a second Finance user (P0 if two exist) |
| commission_payment_allocations 🔒 | Payment matched to invoice | payment_id, invoice_id, amount_paise | | org / S2 | sum ≤ payment amount |

### Disputes, notifications, audit, admin, settings
| Table | Purpose | Key columns | Constraints / indexes | Scope / Sens. | States |
|---|---|---|---|---|---|
| disputes | Disputes on any object | subject_type (`deal/collection/settlement/commission/course_payment`), subject_id, raised_by_org_id, raised_by_user_id, category, description, status, sla_due_at, assigned_to, resolution (`upheld/rejected/adjusted/withdrawn`), resolution_note, resolved_by, checker_id | idx(status, sla_due_at), idx(subject_type, subject_id) | org (parties) / S2 | §18 |
| dispute_evidence 🔒 | Evidence and comments | dispute_id, org_id, user_id, file_id, comment, at | idx(dispute_id) | org / S2 | |
| notifications | In-app and email | user_id, type, payload jsonb, channel, sent_at, read_at, status, attempts | idx(user_id, read_at) | user / S1 | |
| audit_logs 🔒 | See §14.7 | | idx(resource_type, resource_id), idx(actor_user_id, occurred_at), idx(occurred_at) | platform / S2 | INSERT only |
| admin_actions | Maker-checker requests | action_type, target_type, target_id, payload jsonb, reason, maker_id, maker_at, checker_id, checker_at, decision (`pending/approved/rejected/expired`), executed_at | `CHECK(maker_id <> checker_id)`. idx(decision) | platform / S2 | `pending → approved (executes) / rejected / expired (72h)` |
| system_settings | Configuration and feature flags | key, value jsonb, updated_by, version | UNIQUE(key) | platform / S1 | sensitive keys (commission defaults, refund window) through admin_actions |
| idempotency_keys | API idempotency | user_id, key, endpoint, request_hash, response_status, response_body, expires_at | UNIQUE(user_id, key) | user / S1 | 24h TTL |

**Can be deferred:** `buyer_requirements`, `academy_certificate_verifications`, `academy_practical_trainings`, `document_access_log` (use audit_logs), `commission_payment_allocations` (P0 if invoices are issued through the platform; otherwise invoices are paid in full), separate `generators`/`buyers` profile tables (columns can live on `organizations` in the pilot), and field-level encryption beyond PAN.

---

## 17. API endpoint specification

**Global rules**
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

### Authentication
| Method | Endpoint | Purpose | Auth / permission | Idem | Aud | Notes |
|---|---|---|---|---|---|---|
| POST | /auth/register | Create user | Public, rate-limited | — | ✓ | email, password, name, mobile, consent[] → 201 `{user_id}`. Generic response if the email already exists |
| POST | /auth/verify-email | Confirm the email token | Public | — | ✓ | single-use token |
| POST | /auth/login | Log in | Public, rate-limited | — | ✓ | → access token plus refresh cookie. Staff: `{mfa_required:true, challenge_id}` |
| POST | /auth/mfa/verify | TOTP step | Challenge | — | ✓ | |
| POST | /auth/refresh | Rotate the refresh token | Refresh cookie plus CSRF token | — | — | reuse revokes the family |
| POST | /auth/logout | Revoke the session | Auth | — | ✓ | |
| POST | /auth/password/forgot, /auth/password/reset | Reset | Public, rate-limited | — | ✓ | generic responses; reset revokes all sessions |
| GET | /me, /me/sessions; DELETE /me/sessions/{id} | Profile, sessions | Auth | — | ✓ (revoke) | |

### Organizations and verification
| Method | Endpoint | Purpose | Auth / permission | Idem | Aud |
|---|---|---|---|---|---|
| POST | /orgs | Create org (type, subtype, legal details) | Auth (email verified) | Idem | ✓ |
| GET/PATCH | /orgs/{id} | View and edit profile (not allowed after verification for legal fields; those need re-verification) | Org `org:manage` | — | ✓ |
| POST | /orgs/{id}/sites; PATCH/DELETE (archive) /orgs/{id}/sites/{sid} | Pickup sites | Org `org:manage` | — | ✓ |
| POST | /files/upload-url | Presigned PUT (purpose, mime, size) | Auth | — | — |
| POST | /orgs/{id}/documents | Register an uploaded document (file_id, doc_type, number, expiry) | Org `org:manage` | Idem | ✓ |
| POST | /orgs/{id}/submit-verification | Move to pending review | Org owner | — | ✓ |
| POST/GET | /orgs/{id}/members; DELETE /orgs/{id}/members/{mid} | Invite, list, remove | Org owner | — | ✓ |
| GET | /files/{id}/download-url | Signed GET | Owner org or authorized platform role (+ reason for staff) | — | ✓ (staff) |

### Academy and certificates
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
- Errors: `409 ALREADY_ENROLLED`, `422 TERMS_OUTDATED`.

**`POST /webhooks/razorpay`**
- Raw body. Headers: `X-Razorpay-Signature`, `x-razorpay-event-id`.
- Returns 200 once the event is stored, or for a duplicate. Returns 400 for a bad signature.
- Events not related to the Academy are stored and ignored.

### Aggregator onboarding
| Method | Endpoint | Purpose | Auth / permission | Idem | Aud |
|---|---|---|---|---|---|
| POST/PATCH | /aggregator-applications, /aggregator-applications/{id} | Create or edit a draft | Org owner (org type aggregator-applicant) | Idem | ✓ |
| POST | /aggregator-applications/{id}/submit | Submit | Owner. Requires a valid certificate, required documents, and the reapply cooldown passed | — | ✓ |
| POST | /aggregator-applications/{id}/respond | Answer an info request | Owner | — | ✓ |
| POST | /aggregator-applications/{id}/withdraw | Withdraw | Owner | — | ✓ |

### Collections
| Method | Endpoint | Purpose | Auth / permission | Idem | Aud |
|---|---|---|---|---|---|
| POST | /collections | Create a request | Verified generator `collection:request` | **Idem** | ✓ |
| GET | /collections | List (scoped: the generator's own, or the aggregator's assigned) | Org | — | — |
| POST | /collections/{id}/accept · /decline · /schedule · /assign | Aggregator actions | Approved aggregator `collection:manage` | — | ✓ |
| POST | /collections/{id}/cancel | Cancel before collection | Generator or aggregator (rules by state), R | — | ✓ |
| POST | /collections/{id}/records | Submit what was collected (qty, unit, method, quality, gps, evidence file_ids) | Assigned agent or aggregator owner | **Idem** | ✓ |
| POST | /collections/{id}/records/{rid}/supersede | Correct a record (reason required) | Aggregator owner. Only before the generator confirms; afterwards it goes through a dispute | Idem | ✓ R |
| POST | /collections/{id}/records/{rid}/confirm · /dispute | Generator decision | Generator `collection:confirm` | Idem | ✓ |
| GET | /orgs/{id}/exports/uco-disposal.csv | FSSAI-style disposal register | Generator owner | — | ✓ |

### Inventory and offers
| Method | Endpoint | Purpose | Auth / permission | Idem | Aud |
|---|---|---|---|---|---|
| POST/GET | /storage-locations | Storage | Aggregator `inventory:manage` | — | ✓ |
| POST | /lots; GET /lots, /lots/{id}, /lots/{id}/movements | Lots and history | Aggregator | Idem | ✓ |
| POST | /lots/{id}/receive | Receive confirmed collection record(s) into a lot | Aggregator `inventory:manage`. Each record can only be received once | Idem | ✓ |
| POST | /lots/{id}/adjustments | Request a loss or gain adjustment (qty, reason, evidence) | Aggregator. Applies instantly if ≤ threshold, otherwise it creates an admin_action | Idem | ✓ R |
| POST | /lots/merge, /lots/{id}/split | Merge or split | Aggregator | Idem | ✓ |
| POST/PATCH | /offers; POST /offers/{id}/publish · /pause · /close | Offers | Aggregator `offer:manage`, org not restricted | — | ✓ |
| GET | /marketplace/offers | Browse (masked seller contact) | Verified buyer or approved aggregator | — | — |

### DealPass and settlement
| Method | Endpoint | Purpose | Auth / permission | Idem | Aud |
|---|---|---|---|---|---|
| POST | /deals | Propose a deal (offer_id or counterparty_org_id, terms) | Verified buyer or approved aggregator `deal:propose`. Related-party block. Not restricted | **Idem** | ✓ |
| GET | /deals, /deals/{id}, /deals/{id}/versions | View (only the two parties) | Org | — | — |
| POST | /deals/{id}/counter | New version with changed terms | Counterparty `deal:propose`. Only on the latest pending version | **Idem** | ✓ |
| POST | /deals/{id}/accept | Binding acceptance `{version_id, content_hash}` | `deal:accept` (owner). Must be the latest version and the hash must match. When both have accepted, the inventory reservation runs atomically | **Idem** | ✓ |
| POST | /deals/{id}/reject · /withdraw | Before acceptance | Party | — | ✓ |
| POST | /deals/{id}/amend | Propose a material amendment after acceptance | Party | Idem | ✓ R |
| POST | /deals/{id}/dispatch | Seller dispatch `{qty_kg, evidence_file_ids, eway_bill_no?}` | Seller | Idem | ✓ |
| POST | /deals/{id}/confirm-delivery | Buyer received `{qty_kg, quality_accept, evidence}`. The final quantity rule runs. If both have confirmed, commission accrues | Buyer | Idem | ✓ |
| POST | /deals/{id}/cancel-request · /cancel-agree | Mutual cancellation (state rules) | Parties | Idem | ✓ R |
| POST | /deals/{id}/settlements | Report offline settlement `{reported_amount_paise, method, reference_no, settled_on, evidence_file_id}` | Payer or payee party | **Idem** | ✓ |
| POST | /settlements/{id}/confirm · /contest | Counterparty confirms or contests | Counterparty | Idem | ✓ |
| POST | /collections/{id}/records/{rid}/settlements | Generator payout record (same model) | Aggregator or generator | Idem | ✓ |
| GET | /deals/{id}/statement.pdf | DealPass statement (terms, confirmations, the offline-settlement label) | Parties | — | ✓ |

**`POST /deals/{id}/accept`**
- Request: `{ version_id, content_hash }`
- The server runs the following in one transaction:
  1. Lock the deal row with `SELECT … FOR UPDATE`.
  2. Check that the version is the latest and pending, that it hasn't expired, and that the hash matches.
  3. Check that the user's org is a party and isn't the proposer of this version (unless the counterparty has already accepted).
  4. Write the confirmation.
  5. If both parties have accepted: allocate lots (FIFO, or the lots named in the offer), lock the lots, check availability, write reserve movements, set the deal to `accepted`, and reveal contacts.
- Response: `200 { deal: {status, accepted_version_id, ...} }`
- Errors: `409 VERSION_CONFLICT`, `409 INSUFFICIENT_QUANTITY`, `422 ORG_RESTRICTED`.

### Commission
| Method | Endpoint | Purpose | Auth / permission | Idem | Aud |
|---|---|---|---|---|---|
| GET | /commission/statement?from&to | My org's commission ledger, invoices and balance | Org owner or finance staff | — | — |
| GET | /commission/invoices/{id}/pdf | Invoice | Obligor org | — | — |
| POST | /disputes | Raise a dispute (subject, category, description, evidence) | Party to the subject | Idem | ✓ |
| POST | /disputes/{id}/evidence | Add evidence or comment | Party | Idem | ✓ |

### Admin (platform roles only)
| Method | Endpoint | Purpose | Permission | Aud |
|---|---|---|---|---|
| GET | /admin/verification-queue; POST /admin/orgs/{id}/verify `{decision, checklist, reason_code, note}` | Org verification | `verify:org` | ✓ R |
| POST | /admin/orgs/{id}/restrict · /suspend · /reinstate | Org status | `org:suspend` | ✓ R |
| GET/POST | /admin/aggregator-applications/{id}/decision | Maker decision, which creates an admin_action for the checker | `aggregator:review` | ✓ R |
| GET/POST | /admin/actions, /admin/actions/{id}/approve · /reject | **Maker-checker queue** (checker ≠ maker, re-authentication required) | Depends on the action type | ✓ R |
| CRUD | /admin/academy/courses, modules, lessons, quizzes, questions | Content | `academy:manage` (price changes go through admin_actions) | ✓ |
| GET | /admin/academy/payments?status; POST /admin/academy/payments/{id}/reconcile | Payment reconciliation | `finance:payments` | ✓ |
| POST | /admin/academy/refunds `{transaction_id, amount_paise, reason}` | Refund request (maker) | `finance:refund` | ✓ R |
| POST | /admin/academy/certificates/{id}/revoke | Revocation (maker) | `academy:certificate` | ✓ R |
| GET | /admin/collections, /admin/lots, /admin/deals (read-only, filterable) | Monitoring | `ops:read` | — |
| POST | /admin/lots/{id}/adjustments/{aid}/approve | Inventory adjustment approval | `inventory:approve` | ✓ R |
| CRUD | /admin/commission/rules (create = maker) | Rules | `finance:commission` | ✓ R |
| POST | /admin/commission/ledger/adjust · /waive · /reverse | Ledger corrections (maker) | `finance:commission` | ✓ R |
| POST | /admin/commission/invoices; /admin/commission/payments | Issue invoice (record), record payment | `finance:commission` | ✓ |
| GET/POST | /admin/disputes, /admin/disputes/{id}/assign · /resolve | Disputes (financial outcomes go through maker-checker) | `dispute:resolve` | ✓ R |
| GET/POST | /admin/fraud-flags, /admin/fraud-flags/{id}/action | Fraud | `compliance:fraud` | ✓ R |
| GET | /admin/audit-logs | Audit search (read-only) | `audit:read` | ✓ (access is itself logged) |
| GET | /admin/reports/{name}.csv | Reports | `reports:read` (finance reports need `finance:*`) | ✓ |
| GET/POST | /admin/settings | Settings (sensitive keys go through maker-checker) | `settings:manage` | ✓ R |
| POST | /admin/staff/{user}/roles | Staff roles (requires a second super-admin approval) | `staff:manage` | ✓ R |

---

## 18. State machines

All transitions are defined once in `packages/shared/state-machines.ts`, which maps each state to its allowed next states, with the actor permission and a guard for each. The API is the only place that applies them. An invalid transition returns `409 INVALID_STATE_TRANSITION` and is logged.

**1. User account**
- `pending_verification → active`: the user clicks the email link.
- `active → locked`: the system, after failed logins. Unlocks on a timer or by password reset.
- `active → suspended`: Compliance, with a reason. Reversible by reinstatement (with a reason).
- `* → closed`: a user request or an admin action. Personal data is then anonymised as the law allows. Not reversible.
- All transitions are audited.

**2. Organization verification**
- `draft → pending_review`: the owner submits, after the required documents are uploaded.
- `pending_review → info_requested`: Compliance, with a note. Then `info_requested → pending_review` when the owner responds.
- `pending_review → verified`: Compliance. The checklist must be complete and portal-check evidence attached.
- `pending_review → rejected`: Compliance, with a reason code. The org can reapply after the cooldown, which gives a new review row.
- `verified → expired`: the system, when a required document expires. It returns to `pending_review` when a new document is uploaded.
- `verified → revoked`: Compliance, with a reason, through maker-checker.

**3. Aggregator application**
- `draft → submitted`: the owner. Requires a certificate, documents, and the cooldown to have passed.
- `submitted → under_review`: a reviewer picks it up.
- `under_review ↔ info_requested`
- `under_review → approval_pending → approved`: the Compliance maker proposes approval, and the checker (a Super Admin) approves. **Approval writes the `org_capability_grant`.**
- `under_review → rejected`: Compliance, with a reason code, and sets `reapply_after`.
- `draft|submitted|info_requested → withdrawn`: the owner.
- Afterwards, the aggregator's capability can move `approved → restricted/suspended → reinstated` (admin, with a reason, through maker-checker).

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> submitted: owner submits (cert + docs)
  submitted --> under_review: reviewer picks
  under_review --> info_requested: request info
  info_requested --> under_review: applicant responds
  under_review --> approval_pending: maker recommends approve
  approval_pending --> approved: checker approves
  approval_pending --> under_review: checker returns
  under_review --> rejected: reason code
  draft --> withdrawn
  submitted --> withdrawn
  info_requested --> withdrawn
  approved --> [*]
  rejected --> [*]
```

**4. Course payment order**
- `created → attempted`: the checkout opens. Then `attempted → paid`, only when the server has verified a captured payment with a matching amount.
- `attempted → failed`: a failed event. The user can retry with a new attempt on the same order, or a new order.
- `created|attempted → expired`: the system, after 24h.
- `paid → refund_pending → refunded | partially_refunded`
- `paid → disputed → paid | refunded`: Finance resolves.
- `* → mismatch_review`: the system, when the amount, currency or order doesn't match. Finance then resolves to `paid` or `refund_pending`.
- None of these transitions can be triggered by the client. All are audited and keep the gateway event ID.

```mermaid
stateDiagram-v2
  [*] --> created
  created --> attempted
  attempted --> paid: verified capture + amount match
  attempted --> failed
  attempted --> mismatch_review: amount/currency/order mismatch
  mismatch_review --> paid: finance resolves
  mismatch_review --> refund_pending
  created --> expired
  attempted --> expired
  paid --> refund_pending: maker+checker approved
  refund_pending --> refunded
  refund_pending --> partially_refunded
  paid --> disputed: chargeback event
  disputed --> paid
  disputed --> refunded
```

**5. Academy enrollment**
- `pending_payment → active`: the system, on a verified payment, or the system directly for a free course.
- `active → completed`: the system, when the rule is met.
- `active|completed → suspended`: the system, on a dispute or refund approval, or an admin with a reason.
- `suspended → active`: an admin, with a reason.
- `* → refunded`: the system, on a full refund. Not reversible.
- `pending_payment → cancelled`: the user, or the system on order expiry.

**6. Lesson progress:** `not_started → in_progress → completed`. Completion is set by the server only when the lesson's rules are met. Not reversible (except on admin reset, which is audited).

**7. Quiz attempt:** `in_progress → submitted → scored(passed|failed)`, or `in_progress → expired` at the deadline (scored as submitted). Immutable once scored.

**8. Certificate:** `issued(valid) → revoked`. Revocation needs a maker and a checker, with a reason. Not reversible; a new certificate would need a new issue under the same rule. Public verification shows the status.

**9. Collection request**
- `requested → accepted`: the aggregator. Or `requested → declined`, after which COSMY dispatch reassigns it, and it returns to `requested` with a new aggregator.
- `accepted → scheduled → assigned`
- `assigned → in_progress`: the agent starts.
- `in_progress → collected`: the record is submitted.
- `collected → confirmed`: the generator confirms. Or `collected → discrepancy` (the generator disputes), which becomes `confirmed` or `voided` when the dispute is resolved.
- `requested|accepted|scheduled|assigned → cancelled`: the party, with a reason.
- `assigned → no_show`: the agent, with a photo or note. The request can then be rescheduled.

**10. Collection assignment:** `active → completed | reassigned | cancelled` (by the aggregator).

**11. Collection execution record:** `submitted → confirmed | disputed`. A record can be `superseded` (aggregator, with a reason, only before confirmation). A dispute resolves to `confirmed` (perhaps with a superseding record) or `voided`. Records are never edited.

**12. Inventory lot**
- `open (receiving) → available → reserved_partial`
- `→ sold_out` when available and reserved are both 0
- `→ closed` when the remaining quantity is zero after adjustment
- `→ quarantined` on a quality issue (Compliance or the aggregator). It returns to `available` after review.
- Quantities move only through movements.

**13. Marketplace offer:** `draft → published → paused ↔ published → expired | closed`. A publish is blocked if the org is restricted or the lot doesn't have enough quantity.

**14. DealPass**

```mermaid
stateDiagram-v2
  [*] --> proposed
  proposed --> countered: counterparty counters (new version)
  countered --> countered: further counters
  proposed --> accepted: both accept same version (reserve stock)
  countered --> accepted
  proposed --> rejected
  countered --> rejected
  proposed --> expired
  countered --> expired
  proposed --> withdrawn
  accepted --> amendment_pending: material change proposed
  amendment_pending --> accepted: both reconfirm (new version in force) / declined (old stays)
  accepted --> cancelled: mutual cancel before dispatch (release stock)
  accepted --> dispatched: seller dispatch + evidence
  dispatched --> delivered: buyer confirms receipt
  delivered --> delivery_confirmed: both confirm final qty → commission accrues
  dispatched --> confirmation_overdue: counterpart silent > 7d
  delivered --> confirmation_overdue
  confirmation_overdue --> delivery_confirmed: admin determination (maker-checker)
  delivery_confirmed --> completed: settlement confirmed by both
  dispatched --> disputed
  delivered --> disputed
  delivery_confirmed --> disputed
  disputed --> delivery_confirmed: resolved
  disputed --> cancelled: resolved as void (reversal entries)
  completed --> [*]
```

DealPass transitions in detail:
- **Who can trigger them:** parties trigger every transition through permissioned endpoints. Admins can trigger only `confirmation_overdue → delivery_confirmed`, and dispute resolutions, through maker-checker.
- **Evidence required:** dispatch kg plus evidence, received kg plus quality acceptance.
- **Not reversible** after `dispatched`, except through a dispute.

**15. Deal confirmation:** an append-only event list, so it has no mutable states. Each type can be recorded once per version per org. A newer version supersedes the confirmations on earlier versions.

**16. Offline settlement record**
- `reported → confirmed`: the counterparty confirms.
- `reported → contested`: the counterparty contests, which opens a dispute.
- `reported → unconfirmed_overdue`: the system, after 7 days.
- `contested → confirmed | voided`: dispute resolution.
- The UI always shows "reported by …".
- The deal's `settlement_status` is derived from these records: `not_reported`, `reported_one_side`, `confirmed`, `contested` or `mismatch`.

**17. Commission (derived per deal and side)**
- `estimated` (on the version) → `accrued` (ledger accrual) → `invoiced` → `due` (on the invoice date) → `partially_paid | paid`
- `due → overdue`: the system, after the due date.
- `* → disputed`: a dispute is opened. It returns to the prior state on resolution, or becomes `reversed` or adjusted.
- `accrued|invoiced|due|overdue → waived`: maker-checker.
- `* → reversed`: maker-checker, or the system when a dispute voids the deal.
- Each step is a new ledger, invoice or payment row. Nothing is edited.

**18. Commission invoice**
- `draft → issued`: Finance.
- `issued → partially_paid → paid`
- `issued → overdue`
- `issued → cancelled`: maker-checker. A cancellation needs a credit note (P1); in the pilot the reference is recorded.

**19. Dispute**
- `open → under_review`: assigned.
- `under_review → awaiting_party`, then back to `under_review` when the party responds.
- `under_review → resolution_pending`: proposed. Then `resolution_pending → resolved(upheld | rejected | adjusted)`. A checker is needed when the outcome has a financial or inventory effect.
- `open → withdrawn`: the raiser.
- There's an SLA (default 7 days) with escalation. Evidence is append-only.

**20. Refund:** `requested → approved` (checker) or `rejected`. Then `approved → pending` (the gateway call is made) `→ processed | failed`. A failure can be retried or escalated. Enrollment is suspended on `approved`.

---

## 19. Admin dashboard plan, plus reports and analytics

**Layout:** `/admin` is in the same web app, with a left navigation that shows only the sections the staff role allows. A role badge and a 2FA session indicator sit at the top. A **maker-checker inbox** sits at the top of the navigation, with a count of items awaiting *my* approval. I can't approve items I raised myself.

| Section | What's in it | Sensitive actions (permission + reason + confirmation + audit, and a checker where marked ✔✔) |
|---|---|---|
| Overview | Queues (verification, applications, disputes, fraud flags, payment mismatches, overdue commission), plus today's collections and deals | — |
| Users | Search, view (PII masked), sessions, lock and unlock | Suspend or reinstate. Reveal PII (reason) |
| Organizations and verification | Queue with documents side by side, a checklist (GSTIN portal check, FSSAI FoSCoS check, name match, phone call), duplicate-identity flags | Verify, reject, request info, restrict, suspend. Change owner ✔✔ |
| Aggregator applications | Application, certificate, documents, flags, history | Approve ✔✔. Reject (reason code). Restrict, suspend, reinstate capability ✔✔ |
| Academy: courses | Course, module and lesson editor, question bank, preview | Publish course. Price change ✔✔ |
| Academy: enrollments | Search, progress, attempts | Suspend or reactivate (reason). Reset an attempt (reason) |
| Payment reconciliation | Orders by status, mismatches, pending > 30 min, gateway IDs, a "Re-fetch from gateway" button | Resolve mismatch ✔✔ |
| Refunds | Requests, approvals | Approve refund ✔✔ |
| Certificates | Search by code or name, status | Revoke ✔✔ |
| Collections monitor | Map or list by status, GPS and hash flags, discrepancy queue | — (read-only, except dispute handling) |
| Inventory monitor | Lots, mass balance, adjustment requests | Approve adjustment above the threshold ✔✔ (if raised by staff) |
| Deals monitor | DealPasses by status, overdue confirmations, version history, contact-reveal log | Admin determination on an overdue confirmation ✔✔ |
| Commission configuration | Rules by side and scope with effective dates | Create or change rule ✔✔ |
| Commission ledger | Ledger per org or deal, balances, ageing | Adjust, waive, reverse ✔✔ |
| Commission invoices and payments | Issue invoice records, record payments, allocate | Cancel invoice ✔✔. Verify payment (second finance user) |
| Overdue commission | Ageing buckets, reminder log | Restrict org (reason) |
| Disputes | Queue, SLA timer, evidence thread | Resolve. Financial or inventory outcomes ✔✔ |
| Fraud alerts | Flags by rule and severity | Dismiss (reason), action |
| Compliance documents | Expiring and expired, document access log | View document (reason) |
| Audit logs | Search by actor, resource, time; export | Read-only. Exports are logged |
| Reports | See below | Export (logged) |
| System settings | Thresholds, document types, tolerance, cooldowns, feature flags | Sensitive keys ✔✔ |
| Staff and roles | COSMY staff, roles, 2FA status | Grant role ✔✔ (a second super admin) |

**Reports (P0 = simple tables plus CSV; charts are P1).** Each report shows its **financial category label** in the header.

| Report | Category | Pri |
|---|---|---|
| Generators registered vs verified (by district) | Operations | P0 |
| Active aggregators, applications by status | Operations | P0 |
| Academy enrolments, completions, pass rate | Academy | P0 |
| **Academy gross revenue / refunds / gateway fees / net settlement** | **A: COSMY revenue** | P0 |
| Payment gateway reconciliation (our records vs gateway) | A | P0 |
| Collections: kg by period, district and aggregator. Discrepancy rate | Operations | P0 |
| UCO quality distribution (FFA, moisture, TPC) | Operations | P1 |
| Inventory by lot (mass balance) | Operations | P0 |
| Buyer demand (requirements) | Marketplace | P1 |
| **Gross deal value facilitated** (*not COSMY revenue*), completed deals | **B: facilitated value** | P0 |
| Disputes by type, status and ageing | Risk | P0 |
| **Buyer commission receivables / seller commission receivables** | **C** | P0 |
| **Commission collected / outstanding / collection rate / overdue ageing** | **C: COSMY revenue (on collection)** | P0 |
| Revenue by region (Academy net + commission collected) | A + C | P1 |
| Fraud flags by rule | Risk | P0 |
| Platform activity (logins, active orgs) | Operations | P1 |

---

## 20. UI/UX page plan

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

**Status labels (examples):** Pending review · Verified · Action needed · Scheduled · Collected · Confirmed · Disputed · Accepted · Dispatched · Delivered · Delivery confirmed · Settlement reported · Settlement confirmed · Commission due · Overdue · Paid.

| Area | Pages | Notes |
|---|---|---|
| **Public website** | Home · How it works · For generators · For aggregators · For buyers · Aggregator Academy (catalogue) · Course details · About COSMY · Contact (with grievance officer) · Terms · Privacy · Refund & cancellation · Academy terms · Certificate verification | Course details show the total price including taxes, syllabus, duration, requirements, the refund policy link, and the "not a government licence" statement. These pages are required for gateway activation |
| **Auth** | Register · Login · Verify email · (OTP, P1) · Forgot / reset password · 2FA (staff) · Organization setup wizard (type, then details, then sites, then documents, then agreement) | Show the wizard's progress |
| **Generator** | Overview (next pickup, last 5 collections, action-needed items) · Collection requests (new, list) · Schedule · Collection history (confirm or dispute) · Deal records (P1, if D7) · Offline settlement records (payouts from the aggregator) · Documents · Profile and sites · Disposal register export | "Confirm 36.8 kg collected?" with the photo shown, and two big buttons: Confirm / Report a problem |
| **Aggregator** | Overview · Academy status · Application status · Generators (linked sites) · Collection requests (accept, decline, schedule) · Assignments (agent view: today's jobs, record collection) · Inventory (lots, movements) · Lots · Offers · Deals (DealPass list and detail with version history) · Commission ledger · Documents · Team · Reports | The agent sees a **very small UI**: today's jobs, navigate, record collection, done |
| **Buyer** | Overview · UCO requirements (P1) · Available offers · Deals and DealPass · Offline settlement records · Commission ledger · Documents · Reports | Offer cards are masked until acceptance |
| **Academy** | Catalogue · Course learning interface (module list, lesson, progress bar) · Quizzes and assessment (timer, one question per screen on mobile) · Certificates · Payment history and receipts · Aggregator application | Lesson pages keep the position. Attempts remaining are shown |
| **Admin** | §19 | Desktop-first, but usable on a tablet |

**Critical confirmation dialogs** (each shows a summary and needs an explicit tick or button text that names the action):
1. **Accept DealPass terms:** shows the version number, quantity, price, value, both commission lines ("estimated"), the offline settlement notice and the agreement link. Button: "I accept these terms on behalf of {Org}".
2. **Confirm delivered quantity:** "This is final and will trigger commission."
3. **Report settlement:** "You're declaring that ₹X was paid outside COSMY. COSMY doesn't verify or hold these funds."
4. **Submit collection record:** shows kg (and litres) and the photo.
5. **Admin actions:** approve aggregator, refund, waive, reverse, change a rule. Each needs a reason field, a 2FA re-prompt, and a note that a checker is required.
6. **Cancel deal**, and **request an inventory adjustment**.

---

## 21. Pilot day-by-day execution plan

### 21.1 Effort and team-size reality
P0 scope is estimated at **35–40 developer-days**, including tests:
- Foundation (auth, 2FA, RBAC, audit, files, CI and environments): 5
- Orgs and verification: 3
- Academy learning: 4
- Course payments: 3
- Aggregator onboarding: 1.5
- Collections: 3.5
- Inventory: 2.5
- Offers and DealPass: 4
- Commission: 2.5
- Disputes and fraud flags: 1.5
- Admin and reports: 2
- Public site: 1
- Hardening and deployment: 3

| Team | Realistic outcome |
|---|---|
| **1 developer** | It isn't safe to deliver the full P0 in 15 days. **Release 1 (operations without Academy) in about 25 working days**, and Academy with payments about 2 weeks later. |
| **2 full-stack developers** | **Release 1 (operations core) in about 13–15 days**, and Academy with live payments by **about day 19–20**. Alternatively, everything by about day 19 in a single launch. |
| **3 people (2 developers + 1 QA/frontend)** | **Full P0, including Academy, in 15 working days**, if the external dependencies are ready (see 21.3). This is the plan below. |
| 4+ | Adds polish and some P1 items (OTP, ClamAV, charts). It doesn't shorten the critical path much below 12 days. |

**The 15-day pilot is not enterprise-ready.** It's a controlled pilot for invited participants.

**Pilot unlock:** if the Academy slips, Release 1 can still go live. COSMY's own aggregator org and up to 2 founding aggregators can be approved through the maker-checker application **without** a certificate, under a documented exception (**decision D13**). Every exception is logged.

### 21.2 Day-by-day (3-person team: Dev A backend-leaning, Dev B frontend-leaning, QA)

| Day | Dev A | Dev B | QA | Acceptance at end of day |
|---|---|---|---|---|
| 1 | Repo, CI, environments (local/staging), Prisma schema v1, migrations | Next.js shell, design tokens, layout, auth pages | Test plan, CI test harness, seed data plan | CI green. Staging URL live |
| 2 | Auth (argon2, sessions, rotation, reset, staff TOTP), policy guard, audit log, idempotency middleware | Registration, login, reset, 2FA UI, org wizard (part 1) | Auth tests, lockout and reset tests | Cross-tenant test scaffold running |
| 3 | Orgs, sites, documents, files (presigned upload, hash), verification and admin_actions framework | Org wizard (documents, agreement), admin verification queue UI | Upload abuse tests | **Org verified end to end on staging** |
| 4 | Collection requests, accept, schedule, assign | Generator request UI, aggregator queue, agent "today's jobs" | Permission tests for collections | |
| 5 | Collection records (idempotent), evidence, confirmations, GPS and hash flags, collection settlements | Record-collection mobile UI (camera input, offline draft), confirm or dispute UI, disposal CSV | Mobile device tests (low-end Android) | **M1: collection E2E** (request, then record, then confirm) |
| 6 | Inventory: lots, movements, receive, adjustments, `inv_apply_movement`, concurrency | Inventory UI, lots, adjustment request | Concurrency test (parallel reserves) | No negative stock possible (test proves it) |
| 7 | Offers, DealPass propose, counter, accept (hash check, atomic reservation, related-party block) | Marketplace browse (masked), DealPass detail and version diff, accept dialog | Deal version conflict tests | |
| 8 | Dispatch, deliver, confirm-delivery, final-quantity rule, amend, cancel, settlement records, commission rules and accrual | Dispatch and delivery UI, settlement report and confirm UI with the offline label | Commission golden-value tests | |
| 9 | Commission ledger, statements, invoice records, payments, waivers and reversals (maker-checker), overdue job | Commission statement pages (participant), finance admin pages | Ledger immutability tests (UPDATE and DELETE fail) | **M2: deal E2E**, from offer to delivery confirmed, commission accrued, settlement confirmed |
| 10 | Academy: courses, modules, lessons, progress rules, quiz engine (server scoring) | Catalogue, course page, learning UI, quiz UI | Quiz leakage tests (no answers in responses) | Course playable in staging (content draft loaded) |
| 11 | Razorpay: checkout, verify, webhook (raw-body HMAC, deduplication, job), reconciliation, refunds (maker-checker), certificate issue, PDF and verify page, aggregator application and capability grant | Checkout flow, receipts, certificate page, application UI, admin reconciliation and refunds UI | Webhook spoof, replay, mismatch and duplicate tests (Razorpay test mode) | **M3: Academy E2E** (pay, learn, pass, certificate, apply, approve) |
| 12 | Disputes, fraud flags, reports (CSV), settings, feature flags, nightly integrity checks | Admin overview, disputes UI, reports, public site, legal pages | Full regression run | **Feature freeze** |
| 13 | Security pass (headers, CSP, rate limits, secret scan, dependency audit), production environment, backup **restore drill** | Bug fixes, empty, error and loading states, accessibility pass | Security test suite, cross-tenant sweep across every endpoint | Zero open P0 bugs |
| 14 | UAT support, fixes, switch to live Razorpay keys (if activation is done), production smoke test with ₹1 test course (then refunded) | UAT fixes | UAT with 3–5 generators, 1–2 aggregators, 1 buyer and COSMY staff on staging, on real phones | UAT sign-off by COSMY |
| 15 | Production deploy, migrations, monitoring alerts verified, go/no-go | Onboarding sessions | Production smoke tests | **M4: pilot live** (invited participants only) |

### 21.3 Dependencies (owned by COSMY; start immediately)
1. **Razorpay merchant account activation** (KYC, website policies live) is on the critical path for Academy. Target: submitted by day 3.
2. **Legal:** participant agreements (generator, aggregator, buyer) with commission and non-circumvention clauses, Academy terms, refund policy, privacy notice, platform terms. Target: drafts by day 8, final by day 12.
3. **CA confirmation:** GST on course fees and commission, TCS/TDS applicability, e-way bill rule, invoice format. Target: day 10.
4. **Course content** (lessons, PDFs, question bank of at least 40 questions). Target: day 10.
5. **Commission rates and rules (D2–D5)**, plus the pass mark and refund policy (D6). Target: day 5.
6. **Pilot participant list** (named generators, aggregators, buyers) for UAT. Target: day 10.
7. **Domain, branded email sender, Cloudflare account.** Target: day 2.

### 21.4 Demo and seed data
- A **staging-only** seed with 10 generators (Aurangabad pincodes), 2 aggregators (including "COSMY Aggregation"), 2 buyers, 1 course with 3 modules and a 20-question bank, sample lots, deals in every state, and disputes.
- Production starts empty except for roles, settings, and COSMY staff accounts.

### 21.5 Pilot success metrics (first 6 weeks; targets for COSMY to confirm)

| Area | Metric | Target |
|---|---|---|
| Adoption | Verified generators / approved aggregators / verified buyers | ≥ 20 / ≥ 2 / ≥ 2 |
| Operations | Confirmed collections. Median request-to-collection time | ≥ 60. ≤ 48h |
| Deals | DealPasses reaching delivery_confirmed | ≥ 5 |
| Integrity | Inventory or ledger integrity check failures. Enrollments active without a captured payment | **0**. **0** |
| Finance | Commission accrued correctly (spot check) / commission collection rate within 30 days | 100% / tracked (baseline) |
| Academy | Paid enrollments / completion rate | ≥ 10 / ≥ 60% |
| Risk | Dispute rate. Unresolved disputes over SLA | ≤ 5%. 0 |
| Security | P0 security incidents | 0 |
| Usability | Generator confirmation on time (within 48h) | ≥ 80% |

---

## 22. Testing and acceptance criteria

**Test layers**
- **Unit:** state machines, commission, money and quantity utilities, quiz scoring.
- **Integration:** API plus a real Postgres in CI.
- **E2E:** Playwright on the 3 core journeys, at mobile viewport.
- **Security suite:** automated cross-tenant and permission sweep.
- **Manual:** exploratory and device testing.
- **Gate:** every P0 test must pass before go-live.

### Functional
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
| F-17 | Delivery 1000 kg dispatched, 998 kg received (tolerance 0.5%) | Final quantity 998. Commission accrues on 998 |
| F-18 | Delivery 1000 dispatched, 900 received | Auto-dispute. No accrual |
| F-19 | Settlement reported by the buyer only | Status "Reported by buyer". Not "confirmed" |
| F-20 | Dispute raised on a deal | History preserved. Commission `disputed`. Balance unchanged |

### Security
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

### Financial
| ID | Case | Expected result |
|---|---|---|
| M-01 | Commission: base ₹1,23,456.78, buyer 150 bps, seller 200 bps | Buyer ₹1,851.85, seller ₹2,469.14 (round half-up to paise). Golden test |
| M-02 | Base in paise with no floating point anywhere (property test over random inputs) | Exact integer results |
| M-03 | Partial refund ₹500 of ₹2,000, then a second refund ₹1,600 | Second refund rejected (exceeds the remainder of ₹1,500) |
| M-04 | Accrual triggered twice (retry) | One accrual (unique constraint) |
| M-05 | Quantity amendment after accrual | A reversal plus a new accrual. The net equals the new value |
| M-06 | Waiver by maker without checker | Not applied. Pending admin_action |
| M-07 | Settlement reported ₹X by the buyer, ₹Y by the seller | Mismatch flag. Status `mismatch` |
| M-08 | Commission payment allocated to two invoices beyond its amount | Rejected |
| M-09 | Nightly reconciliation finds a captured gateway payment with no enrollment activation | Alert, and the enrollment is auto-activated through the normal path. Logged |
| M-10 | Reports: gross deal value is not included in any revenue total | Verified by test |

### Operational
| ID | Case | Expected result |
|---|---|---|
| O-01 | Network drops during collection submit, then retry | Exactly one record (idempotency) |
| O-02 | Two buyers accept deals on the last 500 kg at the same moment | One succeeds. The other gets 409 `INSUFFICIENT_QUANTITY`. Stock never goes negative |
| O-03 | Email provider down | Notification job retries with backoff. Dead-letter after 5 attempts. Admin alert. The business action has still succeeded |
| O-04 | Worker crash during webhook processing | Event reprocessed on restart. Idempotent outcome |
| O-05 | Restore last night's backup into a fresh project | App boots and integrity checks pass. Time recorded (within RTO) |
| O-06 | Deal confirmation overdue for 7 days | `confirmation_overdue`. Compliance notified |
| O-07 | Dispute SLA breached | Escalation notification to the Super Admin |
| O-08 | Nightly integrity check (ledger sums, mass balance, enrollment vs payment) | Report shows 0 violations, otherwise an alert |

---

## 23. Deployment and operations plan
- **Pipeline and environments:** see §14.11. **Release process:**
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
  - Sentry and uptime alerts are routed to the on-call person.
  - Feature flags are set.
  - An incident contact list exists, with counsel's contact for breach reporting.
- **Rollback:**
  - Redeploy the previous build, which is safe because migrations are backward-compatible.
  - Turn off feature flags for Academy checkout, deal creation and new registrations.
  - If data is corrupted: freeze writes (maintenance flag), restore to a new project (PITR if enabled), and reconcile.
- **Daily operations during the pilot**
  - **Finance (09:30):** payment reconciliation queue, mismatches, refunds, overdue commission.
  - **Compliance:** verification and application queues, fraud flags, disputes against SLA.
  - **Ops:** today's collections, no-shows, discrepancies.
  - **Tech:** Sentry review, job failures, integrity report, and a weekly dependency update.
- **Weekly:** a pilot review with participants and the success metrics, plus an audit-log review of admin actions.
- **Monthly:** restore drill, access review (remove unused staff roles), secrets rotation check.

---

## 24. Open decisions requiring COSMY approval

| # | Decision | Recommended default |
|---|---|---|
| D1 | COSMY operates as an aggregator in the pilot? | Yes, as a separate org, with the conflict-of-interest rule |
| D2 | Commission model, base, buyer and seller rates, minimums | % of taxable value before GST. Rates set by COSMY. No minimum in the pilot |
| D3 | Commission on generator-to-aggregator collections? | No (pilot) |
| D4 | Commission accrual event | Both parties confirm the final delivered quantity |
| D5 | Commission credit terms and overdue restriction day | Due 15 days after invoice. Restrict new deals at 30 days overdue |
| D6 | Course price, GST treatment, pass mark, attempts, cooldown, refund window and rules, partial-refund effect on the certificate | Pass 70%. 3 attempts. 24h cooldown. Refund terms set by COSMY and counsel. Full refund revokes the certificate |
| D7 | Can verified generators (for example manufacturers) sell directly to buyers? | Not in the pilot |
| D8 | Practical training mandatory? | Optional (pilot) |
| D9 | Buyer eligibility documents | GSTIN + company registration + MPCB consent + (confirm with counsel) |
| D10 | Gateway | Razorpay |
| D11 | Final quantity source when within tolerance | Buyer's received kg (alternative: the weighbridge slip) |
| D12 | Late-cancellation fee | None (pilot) |
| D13 | Founding aggregators approved without the Academy certificate (logged exception)? | Yes, for COSMY plus at most 2 named partners |
| D14 | Who are the COSMY staff, and who is maker or checker for each area? | At least 3 staff accounts: Compliance, Finance, Super Admin |
| D15 | Generator payout recording: is it mandatory to record? | Optional, but encouraged |
| D16 | Data retention periods | 8 years for financial and deal records (confirm with the CA) |
| D17 | Hosting region for the API (Render Singapore vs AWS Mumbai) | DB and files in Mumbai. API on Render, unless counsel prefers all in India |
| D18 | Contact reveal timing | After DealPass acceptance |

---

## 25. Final recommendation

**Build first, in this order:**
1. **Foundation that can't be retrofitted:**
   - Server-side policy layer, org scoping and cross-tenant tests
   - Audit log, immutability (role grants and triggers) and the maker-checker framework
   - Idempotency
   - Money and quantity types
2. **Collections end to end** (request, record with evidence, generator confirmation). This proves the operational core with real users in Aurangabad.
3. **Inventory plus DealPass plus the commission ledger.** This proves the business model, payment separation and commission enforcement.
4. **Academy with Razorpay**, with server-verified activation, webhooks, reconciliation and refunds, plus certificate and application, then capability grant.
5. **Admin queues and the minimum reports**, with the financial categories kept separate.

**Don't build yet:**
- Online collection of commission
- Any wallet, escrow or deal payment flow (that's permanently out of scope under the current model)
- Bidding or auctions
- Ratings
- Live GPS tracking and route optimisation
- Native apps
- Platform-generated GST e-invoices and e-way bills
- ISCC certification modules
- Automated risk scoring
- Microservices, Redis or Kubernetes
- Data warehouse

**Start now (non-code, critical path):** Razorpay activation, legal agreements and policies, CA tax confirmations, course content, commission rates, and the pilot participant list.

---

## Questions COSMY must answer before development starts
1. Do you approve the default for D1 (COSMY as a separate aggregator org) and D13 (founding aggregators exempt from the certificate requirement)?
2. What are the buyer and seller commission rates, and do you accept the base and accrual defaults (D2–D5)?
3. What is the course price, and is it GST-inclusive? Do you accept the pass mark and attempt defaults? Who drafts the refund policy (D6)?
4. Which team size are we planning for: 1, 2 or 3 people? That decides whether the Academy launches with Release 1 or about a week later.
5. Who are the named COSMY staff for Compliance, Finance and Super Admin (D14)?
6. Has the Razorpay (or Cashfree) merchant account been started, and under which COSMY legal entity?
7. Who are your legal counsel and CA, and can they review the items in §13 by day 10–12?
8. Who are the pilot participants (generators, aggregators, buyers) for testing on days 11–14?
9. Is there a GitHub repository I should use, or should you create one?
10. Any objection to Razorpay as the gateway, and to the stack in §14.1?

*End of plan. Awaiting explicit approval before any code is written.*
