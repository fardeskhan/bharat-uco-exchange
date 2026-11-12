# Browser UAT — Release A interfaces after M3

Date: 12 Nov 2026 · Branch: `feat/m0-foundation` (M3 commit `e9f3e5c` preserved; UAT fixes committed separately) · Local environment only. Synthetic data only. No cloud, production or real participant data touched.

**Final status: PASS WITH CONDITIONS.**

- All six scenario groups pass in the browser.
- Two time-based sub-scenarios are BLOCKED in the browser and covered only by automated tests.
- One P1 is open pending a COSMY decision (UAT-08). It is not a frontend defect, and its frontend impact is mitigated.
- The Windows test-runner instability (IMPL-17) got worse during this session.

See §7.

## 1. Environment and browser

| Item | Value |
|---|---|
| Browser | Claude desktop app built-in browser pane (Chromium-based), viewport 1024×768 |
| Web | Next.js 15.5 production build (`next start`, port 3000) |
| API | NestJS production build (`node apps/api/dist/main.js`, port 4000), `APP_ENV=local`, mail in capture mode (tokens read from the API log) |
| Data | Docker Desktop 4.84: PostgreSQL 16 (`ucoex` database, migrations up to date) and SeaweedFS S3 (private buckets, presigned uploads) |
| Node | v24.15.0 |
| Background worker | Not running during UAT (time-based jobs were not exercised in the browser) |

**How the browser was driven.** The browser pane was not on screen, so it could not take real mouse clicks or screenshots. Navigation was real browser navigation. Form fields, buttons and file inputs were driven by in-page scripts that set React-controlled values, click the same buttons and call `requestSubmit()`. Synthetic files were built in the page and attached via `DataTransfer`. Every request therefore went through the real UI code, CORS, cookies, presigned S3 uploads and the API. Evidence is the captured page text, raw network responses and API request ids (§5), not screenshots.

Authenticator codes for synthetic staff came from a local helper standing in for an authenticator app. Platform roles were granted with the local-only `bootstrap-staff.js` (IMPL-13). Nothing else was set directly in the database.

## 2. Synthetic accounts and roles

Created through the UI (or the same public API) during UAT. All emails are `@ucoex-dev.test`, all PANs use the reserved `ZZ…` pattern, and the shared dev password is the one recorded in `database/scripts/seed-dev-m2.js`.

| Account | Role | Organisation |
|---|---|---|
| uat.generator | Generator owner | UAT Synthetic Kitchen Pvt Ltd (generator) |
| uat.aggregator | Aggregator owner | UAT Synthetic Collectors LLP (aggregator) |
| uat.agent | Collection agent (joined by invitation) | UAT Synthetic Collectors LLP |
| uat.buyer | Buyer owner | UAT Synthetic Biofuels Pvt Ltd (buyer) |
| uat.compliance | COSMY Compliance (TOTP) | — |
| uat.superadmin | COSMY Super Admin (TOTP) | — |

`database/scripts/seed-dev-m2.js` was reviewed. It refuses anything other than `APP_ENV=local` against a localhost database. Its earlier partial run left one fixture org ("Synthetic Dev Collectors"), which appeared in staff lists. The UAT itself did **not** use the seed; every UAT account and organisation was created through the UI.

## 3. Scenarios

| # | Scenario | Result | Notes |
|---|---|---|---|
| A1 | Register, verify email, sign in (generator) | PASS | |
| A2 | Create organisation | PASS | Draft |
| A3 | Upload verification documents | PASS | after UAT-01; private kyc bucket, presigned PUT, server-side check |
| A4 | Submit; incomplete submission refused | PASS | after UAT-06 the missing items are listed |
| A5 | Participant status display | PASS | "Submitted — COSMY is reviewing" |
| A6 | Compliance review: queue, logged document view, portal-check evidence, checklist decision | PASS | after UAT-02, UAT-07, UAT-09, UAT-10 |
| B1 | Aggregator registers, verifies, invites agent | PASS | |
| B2 | Application refused without founding exception | PASS | correct API rule; UI path added (UAT-13) |
| B3 | Founding exception: Compliance proposes; maker cannot see own action; Super Admin approves with password + TOTP; wrong code refused | PASS | |
| B4 | Submit → claim → send back → respond → recommend → approve | PASS | after UAT-11 |
| B5 | Capability restriction before approval | PASS | `CAPABILITY_NOT_APPROVED` on inventory |
| B6 | Unauthorised users | PASS | see F |
| C1 | Generator requests pickup | PASS | after UAT-04 (site UI) |
| C2 | Dispatch queue routing by Compliance | PASS | site has no assigned aggregator (IMPL-21); after UAT-15 |
| C3 | Aggregator accepts and schedules | PASS | after UAT-05 (agent picker) |
| C4 | Agent: only assigned job, minimal details; start; scale photo; submit | PASS | GPS denied, so no location sent |
| C5 | Ordinary correction before confirmation; original kept "Superseded"; fresh review needed | PASS | after UAT-16 |
| C6 | Aggregator review then explicit generator confirmation; no confirm on the superseded record | PASS | |
| C7 | Seven-day dispute window | PASS | confirmed 12/11 10:52:13; window to 19/11 10:52:13 |
| C8 | Correction after confirmation not offered | PASS | API 409 proven by COL-01 |
| C9 | Overdue reminder | **BLOCKED (browser)** | needs 48 h and the worker; PASS in automated C-01 |
| C10 | Disposal register CSV | PASS | corrected 38.250 kg row (§5) |
| D1 | Storage location and lot | PASS | |
| D2 | Receive confirmed collection; exact quantity | PASS | 38.250 kg |
| D3 | Provenance to generator and site | PASS | |
| D4 | Adjustment ≤ P-08 applies and is flagged; above P-08 goes to approval; approved by Compliance, then by Super Admin | PASS | 0.500 direct; 5.000 and 32.750 approved, marked "COSMY-approved" |
| D5 | Quarantine and release; quarantined lot not offered | PASS | |
| D6 | Movement history | PASS | receipt + three losses |
| D7 | Depleted lot closes its offers; depleted lot closed | PASS | published offer auto-closed |
| E1 | Publish offer | PASS | |
| E2 | Verified buyer sees it; unverified buyer refused | PASS | buyer onboarded through the UI |
| E3 | Seller anonymity (page and raw API response) | PASS | no name, org id or lot code (§5) |
| E4 | Pause hides, resume shows, close | PASS | |
| E5 | Expired offers not available | **BLOCKED (browser)** | needs `valid_until` to pass and the worker; PASS in automated test |
| F1 | Role views: generator, aggregator, agent, buyer, Compliance, Super Admin | PASS | |
| F2 | Staff console refuses a password-only staff session | PASS | after UAT-09 |
| F3 | Participant → admin API (orgs, approve, document view) | PASS | 403 |
| F4 | Cross-organisation reads (documents, sites, CSV, collections, workspace) | PASS | 404 |
| F5 | Agent cannot browse marketplace | PASS after fix | was FAIL (UAT-17) |
| F6 | Super Admin refused fraud-flag queue; Compliance sees flags | PASS | role separation per the seeded §5.8 matrix |

## 4. Defects

| ID | Severity | Module | Steps to reproduce | Expected | Actual | Fix | Status |
|---|---|---|---|---|---|---|---|
| UAT-01 | P0 | web / organizations | Create an org, look for a way to upload documents or submit | Verification wizard (§18) | No UI; verification impossible from the browser | `/org` workspace: checklist documents, agreement, submit, status | Fixed, re-tested (A3–A5) |
| UAT-02 | P0 | web / admin | Sign in as Compliance, look for the review queue | Staff console (§18, §13.12) | No UI | `/admin`: verification queue, applications, approvals inbox, dispatch queue, lots, flags | Fixed, re-tested |
| UAT-03 | P1 | API / organizations | GET verification checklist as owner | Current agreement version shown | Not discoverable; acceptance needs the exact version | `agreement` block added to the checklist response | Fixed + `uat-regressions.test.ts` |
| UAT-04 | P1 | web / organizations | Generator opens Collections | Can add a site and request | "Add a site first" with no site UI | Sites section in `/org` | Fixed, re-tested (C1) |
| UAT-05 | P1 | API + web / collections | Aggregator schedules a pickup | Pick an agent | Raw user-id box; member list had no `user_id` | `user_id` in the owner-only member list; agent picker | Fixed + regression test |
| UAT-06 | P2 | web | Submit verification early | Missing items listed | Generic message | API `details` (missing/problems) shown | Fixed, re-tested |
| UAT-07 | P1 | web / identity | Staff tries to use the console | Enrol TOTP (§16.5) | No 2FA enrolment UI | Dashboard 2FA section | Fixed, re-tested |
| UAT-08 | P1 | API rate limit / web | Load ~10 pages in a minute (or register several accounts) | Stay signed in | `/auth/refresh` 429 → signed out | Mitigated: client-side navigation from the dashboard. Limit unchanged | **Open: SPEC-32 (COSMY decision)** |
| UAT-09 | P2 | web / admin | Open console with a password-only staff session | Clear refusal | "Nothing waiting" (403 swallowed) | Refusals shown; 2FA requirement explained | Fixed, re-tested (F2) |
| UAT-10 | P3 | web / admin | Review an org without GSTIN | Evidence only for applicable items | Upload offered for the N/A GSTIN row | Applicability check | Fixed |
| UAT-11 | P1 | web / onboarding | Aggregator looks for the application | Application UI | None | Application section in `/org` (submit, respond, withdraw) | Fixed, re-tested (B4) |
| UAT-12 | P1 | web / organizations | Invited agent opens the link | Accept page | None | `/invite` | Fixed, re-tested (B1) |
| UAT-13 | P1 | web / admin | Approve a first aggregator | Path to the founding exception | Only offered on an existing application, which can't exist without it | "Verified aggregators" list with "Propose founding exception" | Fixed, re-tested (B3) |
| UAT-14 | P3 | API / identity | Enrol TOTP, then sign in within 30 s with the same code | Code single-use | Accepted | — | **Open (IMPL-27, hardening)** |
| UAT-15 | P2 | web / admin | Route a queued pickup | Choose an aggregator | Raw org-id box | Picker of verified aggregators | Fixed, re-tested (C2) |
| UAT-16 | P2 | web / collections | Aggregator owner corrects a pending record | Correction form (§10.4) | None | Correction form (owner, pending only) | Fixed, re-tested (C5) |
| UAT-17 | P1 | API / marketplace (security) | Agent opens Marketplace | Refused (§5.2) | 200 with offers list | 403 for `collection_agent`; link hidden | Fixed + regression test, re-tested (F5) |
| UAT-18 | P2 | API / identity | Look for staff recovery codes | Hashed recovery codes (§16.5) | Not implemented | — | **Open (IMPL-28)** |
| UAT-19 | P3 | web | Agent dashboard | "collection agent" | "collection_agent" | Label formatting | Fixed |
| ENV-1 | — | tooling | `pnpm build` while the UAT API server is running | Build | `prisma generate` EPERM (engine DLL locked) | Stop servers before building | Environmental |

## 5. Evidence

Screenshots could not be captured because the pane was not displayed. The evidence kept instead:

- **Disposal register download:** `planning/reports/browser-uat-m3-evidence/uco-disposal-uat.csv`. One confirmed row, 38.250 kg, collected by "UAT Synthetic Collectors LLP".
- **Masked marketplace response (raw network body):**
  `{"id":"01a1ce36-…","seller":"Verified aggregator","qty_offered":"30.000","min_order_kg":"10.000","indicative_price_paise_per_kg":"4650","uco_grade":"A","delivery_terms":"Ex-depot, buyer collects (UAT)","district":"Chhatrapati Sambhajinagar","valid_until":"2026-11-30T18:29:00.000Z"}`
  No seller name, org id or lot code.
- **Lot UAT-LOT-001 history (page text):** receipt 38.250, adjust loss 0.500 (leakage), adjust loss 5.000 (COSMY-approved), adjust loss 32.750 (COSMY-approved). Lot depleted and then closed; offers closed.
- **Collection record table:** 38.750 kg "Superseded" → 38.250 kg (correction) "Confirmed". "Problems can be reported until 19/11/2026, 10:52:13 am."
- **Refusals with request ids (traceable in the audit log):**
  - wrong TOTP on approval → "Re-authentication failed" (`6d03bc02…`);
  - applicant aggregator storage → `CAPABILITY_NOT_APPROVED` (`af588b38…`);
  - buyer opening the aggregator workspace → 404 (`758c6bb5…`);
  - unverified buyer browse → `ORG_NOT_VERIFIED`;
  - agent browse after fix → "Collection agents cannot browse offers."
- **Direct API probes as the aggregator:**
  - 403 on `/admin/orgs`, `/admin/actions/{id}/approve` and `/admin/files/{id}/view`;
  - 404 on the generator's documents (both header choices), sites, disposal CSV and collections;
  - 200 on its own lots.

## 6. Fixes and regression tests

- **API changes (each with an automated regression test):**
  - UAT-03: `test/uat-regressions.test.ts`;
  - UAT-05: `test/uat-regressions.test.ts`;
  - UAT-17: `test/inventory.test.ts`.
- **Web changes:** new `/org`, `/admin` and `/invite` pages, `lib/files.ts`, and updates to the dashboard, collections and `lib/api.ts`.
  - Each web fix was re-tested by repeating the affected browser scenario.
  - There is **no automated browser (E2E) suite yet**; v3.2 schedules Playwright for M7. These fixes are therefore protected by manual re-test only.
- **Verification after the fixes:**
  - typecheck and lint pass;
  - production builds pass once the UAT servers are stopped;
  - shared 378/378, API **155/155** (13 files) in every run that started;
  - `pnpm audit --prod` 0;
  - migrations up to date (none added).
- **Test-runner crashes:** 4 of 7 local API runs aborted at start-up (0xC0000409, IMPL-17, see §7). None failed an assertion.

## 7. Remaining blockers and conditions

1. **UAT-08 / SPEC-32 (P1, COSMY decision):** a refresh-limit policy for real users behind shared IPs. Mitigated in the frontend; not resolved.
2. **IMPL-17 (test infrastructure):** Windows native aborts are now frequent (4 of 7 runs). This needs the Linux CI run (no remote yet) and a root-cause fix, so that M4 regressions can be trusted.
3. **IMPL-28 (staff recovery codes)** and **IMPL-27 (TOTP reuse):** to do before staff accounts go live.
4. **C9 / E5:** time-based behaviour is verified by automated tests only. A worker-enabled run with a controlled clock is needed for browser evidence.
5. **No automated E2E coverage** of the participant UI until M7.
6. **Outside UAT, still open:** SPEC-17, SPEC-25 and IMPL-21 (sites still can't be assigned to an aggregator from any UI, so every pickup goes through the dispatch queue).

## 8. Final UAT status

**PASS WITH CONDITIONS.**

- **Met:**
  - Every critical workflow (A–F) passes end to end in the browser.
  - Authentication, 2FA, maker-checker and cross-tenant controls hold, in the UI and by direct API probes.
  - Collection confirmation and inventory provenance work end to end.
  - Marketplace anonymity is verified in the raw response.
  - Every P0 and every P1 frontend defect found was fixed and re-tested.
- **Not met without conditions:**
  - One P1 (UAT-08) depends on a COSMY policy decision.
  - The automated suites are green whenever they run, but the Windows runner aborts intermittently (IMPL-17).

I recommend M4 starts only after COSMY acknowledges UAT-08/SPEC-32 and the IMPL-17 runner issue is addressed or confirmed Windows-only on CI.
