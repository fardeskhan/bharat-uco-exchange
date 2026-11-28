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

## Still to do

Phase 2: buyer, generator and collection-agent dashboards checked per role in the browser. Phase 3: marketplace cards (09), offer/proposal detail (11), order detail (12), document centre (14), billing (15, commission obligations), admin console (16), settings polish (17), and inventory, collections and organization pages in full. Tablet captures for every screen.
