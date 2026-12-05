# M4 Increment 2 — browser UAT of the DealPass pages (19 Nov 2026)

**Scope:** the participant deal pages changed in PR #2 (`/marketplace` propose form, `/deals`, `/deals/[id]`) and the API behind them. **Synthetic data only.** Local only: API on `localhost:4000` (`APP_ENV=local`, Node 22.23.5, built from `feat/m4-increment-2`), web on `localhost:3000` (`next start`), PostgreSQL 16 in Docker, dev database `ucoex` (migrations deployed, including `20261118100000_m4_inc2_integrity`). Built-in browser of the Claude desktop app, 800×600 and 1024×768 viewports.

This is a UAT record, not an acceptance, release or production-readiness statement. **M4 Increment 1 remains not accepted. PR #2 stays a draft.**

## Setup (reproducible)

1. `prisma migrate deploy` and `install-pgboss.js` against the local dev database (owner role).
2. Seed through the real API, in-process: `apps/api/uat/seed-uat.test.ts` (run with `vitest run --config uat/vitest.uat.config.ts`, `UAT_OUT` set; refuses anything but `APP_ENV=local` on the localhost `ucoex` database). It creates, through production endpoints:
   - a verified buyer (owner and a staff member), a verified approved aggregator (owner and a collection agent), and a second verified buyer (the "competing buyer"), each verified through the real verification flow;
   - Compliance, Finance and Super Admin staff with TOTP;
   - org-scoped, test-only commission rules (100 bps) activated by maker-checker;
   - four lots stocked from confirmed collection records received through the lot API, and four published offers: "journey" 1000 kg, "contention" 500 kg, "amendment" 1000 kg, "require" 1000 kg.
   Inherited fixture shortcuts (helpers-m2): aggregator capability approval, agent membership, site assignment.
3. Synthetic logins written outside the repository (session scratchpad). Every account uses the synthetic test password; no real data.

**Test-harness interventions, recorded:** native `confirm()` dialogs were stubbed to return `true` (the automated browser cannot click them); evidence files were attached to the file inputs with a `DataTransfer` containing a synthetic 128-byte PNG (the built-in browser cannot pick files from disk); one form value was set by script (the amendment quantity field). Staff maker-checker steps for the e-way setting were done through the API with a local script (the deal pages are the subject of this UAT).

## Results

| # | Area | Result | Steps | Evidence |
|---|---|---|---|---|
| 1 | Buyer and seller deal creation and visibility | **PASS** (after fix UAT-D1) | Buyer: Marketplace → "Propose a deal" on the 1000 kg card → Send. Seller: `/deals`, then the deal | Buyer lands on `DP-D3DC6A8CC4`: v1 1000 kg × ₹60.00, ₹60,000.00 excl. GST, tolerance 0.5%, estimated commission ₹600.00, content hash `774b8990…`, badges "Deal: Negotiating" / "Settlement (offline, between parties): Not reported" / "COSMY commission, your side: None yet". No contact section. Seller list: "DP-D3DC6A8CC4 · you are the seller". Marketplace cards stay masked ("Verified aggregator") |
| 2 | Bilateral acceptance of the same version | **PASS** | Buyer "Accept these terms" → seller sees "Accepted by: not you yet · the other party", same hash → seller accepts | Deal "Accepted"; commission "Pending (nothing accrued yet)"; contact section appears for both; seller's contact view shows the buyer's synthetic owner. DB: lot reserved 1000.000 / available 0.000; one deal item with its reserve movement; both obligations `pending`; audit `deal.proposed`, `deal.terms_accepted` ×2, `deal.accepted`, `deal.contacts_revealed`, `deal.contact_viewed` ×1 |
| 3 | Competing buyers reserving the final stock | **PASS** | Buyer proposes and accepts 500 kg on the 500 kg offer (deal A); competing buyer does the same (deal B, `DP-87A268EB21`); seller accepts A, then B | A: "Deal: Accepted". B: the page shows "Not enough available quantity in the lot."; B stays "Negotiating". DB: lot reserved 500.000 / available 0.000; deal B has 0 items, 0 obligations, 1 terms acceptance (the seller's was rolled back). Sequential in the browser; the true simultaneous race is the automated O-02 test (5 rounds; Linux CI green after the deadlock fix) |
| 4 | Pre-dispatch quantity amendment and reservation adjustment | **PASS** | On an accepted 1000 kg deal (`DP-CA8B7E5B31`), seller proposes "New quantity 800" → both owners "Accept amendment" | Before the second acceptance: v1 still in force, lot reserved 1000.000. After: "Terms in force (version 2, amendment)"; lot reserved 800.000 / available 200.000; movements receipt 1000 → reserve 1000 → release 1000 → reserve 800; deal items v1 1000.000 and v2 800.000, both with reserve movements (history kept) |
| 5 | Dispatch, receipt and quantity determination | **PASS** | Seller dispatches 1000 kg with an evidence file → buyer records 998 kg with an evidence file → buyer accepts quality → both owners waive the claim window | "Deal: Dispatched", lot reserved 0 / sold 1000. After receipt: "Quantity final", "Current determination: 998.000 kg (tolerance rule)", claim window ends 26/11/2026, buyer commission "Accrued · ₹598.80" (998 × ₹60 × 1%). After quality accept and both waivers: "Deal: Completed · Settlement (offline, between parties): Not reported · COSMY commission, your side: Accrued · ₹598.80 · Quality: accepted" |
| 6a | E-way bill `alert` mode | **PASS** (UX gap UAT-D3 fixed) | Dispatch of 1000 kg (₹60,000 > ₹50,000 threshold) with no e-way bill number | Dispatch succeeds. DB: `eway_bill_mode_at_dispatch = alert`, `eway_bill_missing_at` set, fraud flag `eway_bill_missing` (medium, open). After the fix the deal page shows "E-way bill missing at dispatch: flagged for COSMY Compliance (P-10)" |
| 6b | E-way bill `require` mode | **PASS** | Setting changed to `require` by maker-checker (Compliance proposes, Super Admin approves with step-up); seller dispatches without a number, then with `123456789012`; setting restored to `alert` by maker-checker | Without: alert "An e-way bill number is required for this consignment value (P-10)." and the deal stays "Accepted". With: "Dispatch recorded.", mode `require` stamped, no missing flag, the number stored in the dispatch confirmation. Setting history: v1 alert, v2 require, v3 alert |
| 7 | Receipt reminders on days 2 and 5 (P-03) | **PASS** (job, not UI) | `apps/api/uat/jobs-uat.test.ts` runs the reminder job code against the dev database for the dispatched deal `DP-57A4DDFCCA` at simulated 1.5, 2.1, 2.2 and 5.1 days after dispatch | Reminders recorded 0 → 1 → 1 (no duplicate) → 2; emails to the buyer owner with day "2" and day "5"; the deal stays `dispatched`, no overdue flag, no hold. Reminders are emails: there is nothing to see on the deal pages |
| 8 | Cross-organisation access, contact disclosure, roles | **PASS** | Browser: competing buyer opens the journey deal URL with its own org and with the victim org. API (local script): see evidence | Browser: "Not found." both ways; its deal list shows only its own deal. API: contact on its own unaccepted deal → `403 CONTACT_NOT_REVEALED`; contact on someone else's deal → `404`; accept and dispatch on someone else's deal, with own or victim org header → `404`; buyer staff (`deal:propose`) read and contact on an accepted deal → `200`; buyer staff cancel-request and quantity confirm → `403 FORBIDDEN`; collection agent list and read → `403 FORBIDDEN` |

## Defects found by this UAT

| ID | Severity | Defect | Fix | Re-test |
|---|---|---|---|---|
| UAT-D1 | High (blocks pages after a full reload) | After a full page load the access token is gone; the deal pages fire several API calls at once, each 401 triggered its own refresh, and the second refresh presented the already-rotated refresh token and failed: "Authentication is required." on `/deals` (the deal page does 5 parallel calls). No session family revocation was recorded (all revocations during the UAT have reason `rotated`) | `apps/web/src/lib/api.ts`: one shared in-flight refresh | PASS: hard loads of `/deals` and `/deals/[id]` for every role afterwards |
| UAT-D2 | Low (UX) | The deal page did not say who had accepted the current version and still offered "Accept" after you had | Shows "Accepted by: you / the other party"; hides Accept once you have accepted and Withdraw once the other party has | PASS (UAT 2–4) |
| UAT-D3 | Low (UX) | A missing e-way bill (alert mode) was flagged but not shown on the deal page | New chip on the deal page | PASS (6a) |

## Observations, not fixed here

- The site header shows "Sign in / Register" while signed in (pre-existing layout, not session-aware).
- An offer whose lot is fully reserved stays listed in the marketplace until the lot is depleted (pre-existing M3 rule: offers close on depletion); proposals on it fail only at acceptance.
- Staff without `deal:accept` see binding buttons and get "not allowed" when they press them (correct refusal; the buttons could be hidden).
- An evidence file uploaded for a dispatch that is then refused (require mode) stays as an unused verified file.

## CI (for the same code state as the UAT's starting point)

GitHub Actions run 44486730331 on `9a0f95e` (PR #2): **success** — typecheck, lint, shared and API tests, the 5-run Linux stability loop, build, dependency audit and the gitleaks secrets scan. The UAT fixes (UAT-D1 to D3) and the UAT scripts are a later commit; CI on that commit is pending when this was written.
