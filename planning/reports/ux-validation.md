# COSMY UI/UX redesign — validation log

Workstream UX (see `planning/ui-redesign-plan.md`). References: `ux-validation/reference/cosmy-17-screens.webp` (the 17-screen showcase) and `ux-validation/reference/cosmy-aggregator-dashboard.webp` (the dedicated aggregator dashboard). App screenshots: `ux-validation/app/`, taken from the running local build (API + web, synthetic data only, local dev database) on 28 Nov 2026. Desktop captures are 1440×900 or 1672×941 viewports downscaled by the browser pane; mobile captures are 375×812.

Every screen below runs against the real API. Where the reference shows something the platform does not do, the screen shows the real equivalent (design gaps G-01…G-10 in the plan).

## Phase 1 — public experience (screens 01–06)

| # | Reference | App screenshot | Functional check (browser, real API) | Differences from the reference |
|---|---|---|---|---|
| 01 | Landing page | `01-landing-desktop.jpg`, `01-landing-mobile.jpg` | "Join as Aggregator / Buyer" open registration with the role preselected; Login and Get Started work; no horizontal scroll at 375 px | Hero picture is an inline SVG illustration (no photo asset supplied). Trust strip reworded to what COSMY does: "Negotiated DealPasses" (not competitive bidding, G-04), "Order Tracking", "Settlement Records" (COSMY never holds settlement money, G-03). Extra sections: how it works, per-role cards |
| 02 | Login (OTP / Password) | `02-login.jpg` | Password sign-in → dashboard; authenticator step and recovery code unchanged | Mobile (OTP) tab is shown disabled with a note (G-01). No social sign-in buttons (not in v3.2) |
| 03 | Register — choose account type | `03-register-role.jpg`, `03-register-role-mobile.jpg`, `03-register-account.jpg`, `03-check-email.jpg` | New synthetic user registered (`POST /auth/register`), verification token from the captured mail log, `/verify-email` → sign in | The reference has no account-details step (it assumes OTP sign-in); ours adds "Your Account" (name, email, optional +91 mobile, password, terms) and an email-verification step, both required by §11.1/§13.2 |
| 04 | Business details | `04-business-details.jpg` | `POST /orgs` created the organization; the user lands on KYC | Adds PAN, district, pincode and the "not registered for GST" path (exemption reason), which the API requires instead of a GSTIN |
| 05 | KYC document upload | `05-kyc-empty.jpg`, `05-kyc-uploaded.jpg` | Four documents from the real aggregator checklist uploaded (presigned upload, verified, `POST /orgs/:id/documents`); missing-agreement error shown; agreement + `submit-verification` | Document list comes from the COSMY checklist for the org type (aggregator: PAN, registration, storage evidence, scale details), not the reference's fixed three. Checklist marked provisional (pending legal review) |
| 06 | Verification in progress | `06-verification-status.jpg`, `06-verification-status-mobile.jpg` | Status follows `verification_status` (pending review → Under Review); returning users resume at the right step | No "6–24 hours" promise (no service level is defined); notification by email only (no SMS provider) |

## Phases already delivered (28 Nov)

| # | Reference | App screenshot | Status |
|---|---|---|---|
| 07 | Aggregator dashboard (dedicated reference) | `07-aggregator-dashboard.jpg`, `07-aggregator-dashboard-mobile.jpg` | Layout matches: navy sidebar, top bar, greeting/date/List UCO, four KPI cards, price chart with 7D/30D/90D/1Y, listing card, prices by state, pending actions, active order timeline, listings table. "Total Earnings" → "Delivered UCO" (G-03); prices are indicative from COSMY offers (G-06); "Bids" = DealPass proposals (G-04) |
| 10 | Create UCO listing | `10-create-listing.jpg` | Four-step flow (details, quality, pricing, review) → `POST /offers` (+ publish) |
| 12 | Order tracking | `12-orders-list.jpg` | Orders list done; the order detail page with the timeline layout is Phase 3 |
| 13 | Market rates & analytics | `13-market-rates.jpg` | Chart and state table from indicative prices; India map not built |

## Phase 2 — role dashboards (browser, 29 Nov 2026)

| Role | App screenshot | What the role sees (real API) |
|---|---|---|
| Aggregator owner | `07-aggregator-dashboard.jpg` | Full trading set; see screen 07 above |
| Buyer owner / buyer staff | `08-buyer-dashboard.jpg`, `08-buyer-staff-dashboard.jpg` | Procurement KPIs (open proposals, active orders, in transit, received), indicative prices, pending actions (delivery to record), active order timeline. Staff navigation shows "Organization" (no team management); the API refuses owner actions independently |
| Generator owner | `07b-generator-home.jpg` | Collections only: pickup KPIs and recent pickups; no trading navigation |
| Collection agent | `07c-collection-agent-home.jpg` | "My Pickups" only; Inventory refused with an explanation |
| COSMY staff | `16-admin-console.jpg` | Lands on the Admin Console (no organization); "COSMY staff" in the header |
| Finance staff | — | No finance-staff account in the local data; its navigation (Commission & Billing only) is covered by `apps/web/test/dashboard-nav.test.ts` |

## Phase 3 — platform screens

| # | Reference | App screenshot | Functional check | Differences from the reference |
|---|---|---|---|---|
| 09 | Marketplace | `09-marketplace.jpg` | Live masked offers; grade, district, quantity and sort filters; "Propose" opens the DealPass proposal (POST /deals) | "Place Bid" is "Propose" (DealPass, G-04); seller shown as "Verified aggregator" until acceptance (B20). Local synthetic offers have no grade/quality, so those lines are empty here |
| 11 | Bid & offer details | `11-listing-offers-received.jpg` | Listing detail with "Offers received" from the real negotiating DealPass on that offer (UX-B3 `current_terms`), best price marked; Review & accept / Negotiate open the DealPass | Acceptance happens on the DealPass page with the version hash (§9.1), not in one click |
| 12 | Order tracking & timeline | `12-order-detail.jpg` | Dated timeline from the DealPass status dates; order details from the version in force; shortcuts to documents, contact and settlement | No transit percentage (G-07); the three fixed badges of §9.2 rule 6 are kept below |
| 13 | Market rates | `13-market-rates.jpg` | See above | Indicative, not verified (G-06); no India map |
| 14 | Document centre | `14-document-centre.jpg` | The org's KYC documents with signed, logged downloads; exports tab (UCO disposal register for generators) | Deal and collection evidence stays on each DealPass / pickup |
| 15 | Membership & billing | `15-commission-billing.jpg` | Commission obligations (commission:read) with accrued and balance totals | No membership plan (G-02); invoices and payments arrive with M5 |
| 16 | Admin console | `16-admin-console.jpg`, `16-admin-kyc-review.jpg` | KPI row from staff APIs ("—" where the role may not read), KYC queue showing the business submitted through `/onboarding`, review with logged document views and the checklist decision | Same staff functions as before (approvals, dispatch queue, lots, fraud flags) |
| 17 | Account settings | — | Profile, two-factor, sessions, businesses (built 28 Nov) | Name/email changes not available in the pilot |

Defects found and fixed in this round: list separators rendered dark (Tailwind v4 default border colour); COSMY staff were sent to business onboarding by the no-organization redirect (they now land on the console).

## Still to do

Full restyles of the Inventory, Collections and Organization pages (they use the new tokens but keep their earlier layouts); tablet captures for every screen; a finance-staff browser check once such an account exists.
