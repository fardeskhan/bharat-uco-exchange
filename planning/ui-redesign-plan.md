# COSMY UI/UX redesign — implementation plan (workstream UX)

**Status:** approved scope (product owner, 28 Nov 2026). Tracked as a dedicated workstream alongside M4 Increment 2. Synthetic data only; no deployment.
**Design references (approved product design):** the 17-screen COSMY showcase and the dedicated aggregator dashboard screenshot supplied on 28 Nov 2026. The desktop app should reproduce them closely; tablet and mobile adapt the same system.
**Non-negotiables:** every screen runs on the real API; no hard-coded demo metrics; permissions (SPEC-50), org context, business rules, audit and financial separation stay as they are. Where the reference shows something the platform does not do, the screen shows the real equivalent or an honest empty state, and the gap is listed in §4 for a COSMY decision; nothing is faked.

## 1. Workstream phases

| Phase | Content | Done when |
|---|---|---|
| UX-1 Design system | Tokens (navy sidebar, COSMY green, greys, radii, shadows, type scale), icon set (inline SVG, no new dependency), buttons, inputs, selects, badges, KPI cards, tables, tabs, progress timeline, stepper, line chart (SVG), empty/loading/error states | Components used by every page; no page-local styling for these |
| UX-2 App shell | Dark navy sidebar with COSMY mark and role-aware navigation; top bar with search, notifications (pending actions), help and organization profile switcher; responsive (sidebar → drawer on tablet/mobile) | All signed-in pages render inside the shell |
| UX-3 Aggregator dashboard | Greeting/date/action header; four KPI cards; indicative price chart with 7D/30D/90D/1Y; listing promo card; price panel; pending actions; active order timeline; marketplace/listings table — all from real data (§3) | Side-by-side comparison with the dedicated reference passes review |
| UX-4 Role dashboards | Buyer/manufacturer dashboard (screen 08); generator and collection-agent home views in the same system | Each role lands on its own dashboard |
| UX-5 Trading screens | Marketplace cards (09), create listing stepper (10), offer / proposals detail (11), order (DealPass) detail with timeline (12), market rates and analytics (13) | Existing DealPass, offer and inventory flows work from the new screens |
| UX-6 Public, auth and onboarding | Landing (01), login (02), registration: account type (03), business details (04), KYC upload (05), verification status (06) | A new user can go from the landing page to a submitted verification using only the new screens |
| UX-7 Documents, billing, admin, settings | Document centre (14), commission and billing (15, see gap G-02), admin console (16), account settings with profile, security/MFA, sessions, team (17) | Existing org, document, MFA and admin functions reachable from the new screens |
| UX-8 Responsive and validation | Desktop ≥1280, tablet 768, mobile 375 for every screen; browser screenshots compared with the references; functional click-through per role | Comparison log and screenshots in `planning/reports/ux-validation.md` |

Backend work needed by the redesign (UX-B):
- **UX-B1** `GET /market/indicative-prices` — aggregate of published offer prices on COSMY by day and state (k ≥ 3 offers per bucket so no single seller is exposed). Feeds the price chart, price panel and market-rates screen. Labelled "Indicative prices from COSMY offers", never "verified market rates" (G-06).
- **UX-B2** Per-offer proposal counts for the seller (`GET /offers` adds `open_proposals`), for the "Bids" column.
- Each new endpoint gets API tests (permissions, cross-org, k-threshold).

Decision implementation carried in the same period (approved 28 Nov): DEC-IMPL-1 (SPEC-44 dispute closure on bilateral agreement), DEC-IMPL-2 (SVC-08 reviewer visibility and notifications).

## 2. Screen → route → functionality map

| # | Reference screen | Route | Existing functionality / API | Redesign notes |
|---|---|---|---|---|
| 01 | Landing page | `/` | Static | Hero, "Join as Aggregator / Join as Buyer" → registration with the type preselected; trust strip reworded to what COSMY does (G-03) |
| 02 | Login (OTP / Password) | `/login` | `POST /auth/login`, `/auth/mfa/verify`, recovery codes | Password tab + TOTP step; OTP tab not available (G-01) |
| 03 | Register — account type | `/register` → `/onboarding` | `POST /auth/register`, `/auth/verify-email`; org type chosen at `POST /orgs` | Stepper 1/4: aggregator, buyer/manufacturer, generator |
| 04 | Business details | `/onboarding` step 2 | `POST /orgs` | Legal name, GSTIN/exemption, PAN, type, state, district, pincode |
| 05 | KYC upload | `/onboarding` step 3 | verification checklist, `POST /files/upload-url`, `/orgs/:id/documents`, agreement | Checklist-driven upload cards with status ticks |
| 06 | Verification pending | `/onboarding` step 4 | `verification_status`, `submit-verification` | Status timeline: submitted → under review → verified → active |
| 07 | Aggregator dashboard | `/dashboard` (aggregator) | lots, offers, deals, collections, receivables, commission | See §3 |
| 08 | Buyer / manufacturer dashboard | `/dashboard` (buyer) | deals, settlements, commission, marketplace | KPIs: open negotiations, active orders, in transit, this-month value (from accepted deals); "Create procurement request" card → G-05 |
| 09 | Marketplace | `/marketplace` | `GET /marketplace/offers`, `POST /deals` | Filters (grade, district, quantity, sort); "Place Bid" = propose a DealPass (G-04) |
| 10 | Create UCO listing | `/listings/new` | `POST /offers` (+ publish), lots | Stepper: details (lot, grade, qty) → quality → pricing → review |
| 11 | Bid & offer details | `/listings/[id]` | `GET /offers/:id`, deals on the offer | Offers received = DealPass proposals; accept/counter go to the deal page |
| 12 | Order tracking | `/deals/[id]` (Orders) | DealPass endpoints | Timeline from deal status: accepted → dispatched → received → quantity final → completed; no live transit tracking (G-07) |
| 13 | Market rates & analytics | `/market` | UX-B1 | Chart, state table; India map later; labelled indicative |
| 14 | Document centre | `/documents` | org documents, deal/collection evidence downloads | Tabs: KYC (org documents), orders (deal evidence); upload KYC |
| 15 | Membership & billing | `/billing` | `GET /commission/obligations` | Shows COSMY commission obligations (the actual billing model); membership plan is G-02 |
| 16 | Admin console | `/admin` | admin orgs, verification queue, actions, flags, gates | KPI row and KYC queue from staff APIs; staff MFA rules unchanged |
| 17 | Account settings | `/settings` | `/me`, sessions, MFA, org profile (`PATCH /orgs/:id`), members | Tabs: profile, business details, team members, security, notifications (G-09) |
| — | Inventory, collections, organization | `/inventory`, `/collections`, `/org` | as today | Restyled in the shell (not in the reference set; same design language) |

## 3. Aggregator dashboard data sources (no demo metrics)

| Reference element | Real source |
|---|---|
| Available UCO (tonnes) and change | Sum of `qty_available` over active lots; change vs 7 days ago from lot movements |
| Active listings (count, tonnes) | Published offers (`GET /offers?status=published`) |
| Active bids (count, new today) | Negotiating DealPasses where the org is the seller |
| Total earnings | **Replaced** by "Settlements reported" (sum of confirmed offline deal settlements, labelled as reported by the parties) — COSMY does not hold or route money (G-03) |
| UCO market rate chart, 7D/30D/90D/1Y | UX-B1 indicative prices |
| Get better prices card | Link to create listing (real action) |
| Today's verified market rates panel | UX-B1 by state, labelled indicative (G-06) |
| Pending actions | Deals awaiting your acceptance, collections awaiting review/scheduling, receivable records, verification due (expiry) |
| Active order | Most recent deal in accepted/dispatched/received with its status timeline |
| Marketplace / My listings / RFQs / Recent orders table | Marketplace offers, own offers, (RFQs: G-05), recent deals |

## 4. Reference elements that need a COSMY decision (not built, not faked)

| ID | Reference shows | Why not built as shown | Shown instead |
|---|---|---|---|
| G-01 | Mobile OTP login | v3.2 §13.2 specifies password + TOTP; no SMS provider or OTP endpoint | Password login with authenticator step |
| G-02 | Membership plan ₹10,000/year and invoices | COSMY revenue is commission (B2/B3); no membership product in v3.2; invoicing is M5 | Commission obligations; invoices after M5 |
| G-03 | "Secure Settlements", "Total Earnings" | COSMY never holds or routes settlement money (§2, §9) | Offline settlements reported by the parties |
| G-04 | Auction bidding with countdown ("Place Bid", "Ends in") | The platform negotiates DealPass versions; no auction | "Propose" / proposals; countdown = offer validity |
| G-05 | Buyer RFQs / procurement requests | Not in v3.2 | Hidden until specified |
| G-06 | "Verified" market rates and India heat map | No verified price source | Indicative aggregate of COSMY offers (UX-B1) |
| G-07 | Live logistics progress ("In transit 50%") | No logistics tracking in v3.2 | Deal-status timeline with dispatch/receipt evidence |
| G-08 | Global search (⌘K) | No search API | Command palette over pages and the user's own deals, listings and lots (client-side) |
| G-09 | Notification centre | Notifications are email only | Bell lists the computed pending actions |
| G-10 | Help & support / Get support | No support system | Link to COSMY support email (to be supplied by COSMY) |

## 5. Validation

For every screen: desktop screenshot next to the reference with differences fixed (spacing, sizes, colours, type); tablet and mobile screenshots; a click-through of its real actions per role (owner, staff, finance staff, collection agent, buyer, COSMY staff); web unit tests for new shared components and data mappers; API tests for UX-B endpoints; full CI green.
