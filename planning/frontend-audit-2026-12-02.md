# Frontend audit and implementation plan — Phase 1 (2 December 2026)

Scope: `apps/web` (Next.js 15, React 19, Tailwind 4) against `apps/api` (NestJS) on branch `feat/m4-increment-2`.
Method: every API route extracted from the 16 controllers (method, path, access decorators, request schema); every web
call site extracted from `apps/web/src`; the unmatched remainder checked by hand. Nothing here is assumed from memory.

## 1. Summary

| Measure | Result |
|---|---|
| API endpoints | **230** in 16 controllers |
| Used by the web app | **205** (189 by call site + 16 confirmed by hand) |
| No UI at all (real gaps) | **20** (section 5) |
| Infrastructure, no UI needed | 5 (`/health`, `/health/ready`, `/auth/health`, `/auth/refresh` used implicitly, payment webhook) |
| Web routes | 27 pages + 9 feature consoles + 15 library modules |
| Web tests | 8 files, 54 tests (logic only: API client, access rules, formatting, mobile, uploads, registration errors) |
| Component / browser tests | none (no testing-library, no Playwright) |

**Conclusion: the frontend is not a blank slate; it is an integrated product that needs completion and a design-system
pass, not a rewrite.** Rebuilding it blindly would throw away 205 working, tested integrations and the access rules built
around them. The recommended approach (section 6) evolves it: shared components and layout first, then the 20 gaps, then
polish and browser tests.

## 2. Existing frontend

| Area | Routes / components | State |
|---|---|---|
| Public | `/` (landing: hero, features, how it works, three audiences, pilot notice) | Good base. No About, How-it-works detail, Academy intro or Contact pages. |
| Auth | `/login` (password + mobile OTP), `/register`, `/verify-email`, `/forgot-password`, `/reset-password`, `/change-password`, `/invite` | Complete flows; registration conflict handling added today (uncommitted). |
| Session & access | `lib/session.tsx`, `lib/api.ts` (refresh, CSRF, idempotency keys), `lib/permissions.ts`, `lib/access` rules, `lib/nav.ts`, `components/shell.tsx` | Role- and permission-based navigation; access tokens in memory, refresh token in an HttpOnly cookie. |
| Organisation | `/onboarding`, `/org` (members, invites, sites), `/documents`, `/settings` (profile, mobile, MFA) | Integrated; site edit/delete missing. |
| Aggregator / buyer | `/dashboard` (role-aware KPIs, tasks), `/collections`, `/inventory`, `/listings`, `/marketplace`, `/market`, `/deals`, `/deals/[id]` | Integrated end to end (deal lifecycle 20 of 22 actions). |
| Finance | `/billing` (participant), `components/finance-console.tsx` (staff) | Integrated except rules, reversals, mismatch resolution. |
| Disputes | `/disputes`, `components/disputes-console.tsx` | Integrated except staff "propose resolution". |
| Academy | `/academy`, `/academy/[slug]`, `/academy/learn/[id]`, `/verify/[code]`, `academy-console.tsx`, `academy-course-editor.tsx` | Integrated except lesson PDF download, certificate list for staff, enrolment support actions. Checkout is fail-closed on staging (gateway off, terms not approved): the UI must show that, not a fake payment. |
| Admin | `/admin` (+ consoles for verification, finance, disputes, Academy, reports) | Integrated except integrity status, mass balance, internal units, verification revocation. |

Design system: tokens in `globals.css` (brand green, sidebar navy, semantic colours, radius, shadows; light only), a small kit
(`KpiCard`, `EmptyState`, `Segmented`, `LineChart`, `Timeline`, `PageHeader`, `IconTile`, alerts). Missing as shared
components: table, form field (label + hint + error), badge/status, modal/dialog, tabs, toast, skeleton loader, pagination,
breadcrumbs. Pages repeat these inline, which is the main source of visual inconsistency.

## 3. Domain constraints the UI must respect (from the code and specifications)

- **No money for oil passes through the platform.** Buyers and sellers settle directly; the platform records confirmations.
  "Purchase" = DealPass proposal → counter → both owners accept the same version and hash → dispatch → receipt → quality →
  final quantity → settlement record. No checkout, cart or card form for oil.
- **Commission** is invoiced by COSMY Group to participants; invoices issue only after the invoicing entity is configured
  (fails closed until B26).
- **Academy checkout** is fail-closed until counsel-approved terms and a live gateway exist; staging runs `ACADEMY_GATEWAY_MODE=off`.
  Free courses enrol; paid checkout must show "not available yet".
- **Email enumeration protection (F-01, SPEC-12)**: a duplicate email gets the same answer as a new one. Duplicate mobile
  gets `409 MOBILE_ALREADY_EXISTS` (implemented today). The new brief's "duplicate email" message conflicts with this
  decision; it stays as decided earlier today unless the owner reverses it.
- **Contacts are revealed only after acceptance** (counterparty contact endpoint is recorded/audited).
- **Staff actions** use maker-checker and MFA step-up; the UI cannot shortcut either.

## 4. API integration inventory

Full table (230 rows: method, endpoint, access, request schema, status) in **Appendix A**. Access legend: `public`,
`signed in`, `org member`, `org: <permission>` (organisation permission), `staff: <permission>` (platform staff permission),
`idempotent` (Idempotency-Key required), `rate-limited`. Response schemas are taken from each service when the area is
implemented (one response type per call site already exists in the pages); they are recorded per phase rather than
transcribed here, so they cannot drift from the code.

## 5. Gaps: backend capabilities with no UI (20)

| # | Area | Endpoint(s) | Phase |
|---|---|---|---|
| 1 | Profile/security | `POST /auth/mfa/recovery-codes` (regenerate) — **done (Phase 3)** | 3 |
| 2 | Organisation | `PATCH`, `DELETE /orgs/:orgId/sites/:siteId` — **done (Phase 4)**: edit and archive dialogs on Organisation → Sites | 4 |
| 3 | Collections | `POST /collections/:id/schedule`, `POST /collections/:id/reassign` — **not a gap**: already wired in `collections/page.tsx`; the matcher missed the path built inside a template literal | 4 |
| 4 | Academy learner | `GET /academy/lessons/:id/pdf` (download) — **not a gap**: the lesson response carries `pdf_download` (this path) and `academy/learn/[id]` downloads it; the matcher missed the server-supplied path | 6 |
| 5 | Finance staff | `GET`/`POST /admin/commission/rules` (propose; activation stays maker-checker) — **done**: Finance → Rules lists rules and proposes a rule or a new version (live needs both validation references; test-only refused outside local/test by the API) | 7 |
| 6 | Finance staff | `POST /admin/commission/allocations/:id/reverse`, `POST /admin/commission/write-offs/:id/reverse` — **done**: Finance → Invoices "Applied payments and write-offs" proposes either reversal; the ids come from a new staff-only, read-only `allocations`/`writeoffs` list on each line of the staff invoice view (additive API field, no schema change). Component-tested; not browser-tested because no invoice can be issued locally until the B26 invoicing entity is configured | 7 |
| 7 | Finance staff | `POST /admin/academy/payments/:id/resolve-mismatch` — **done**: Academy → Payments "Resolve mismatch…" on an order in mismatch review (transaction, evidence, reason; a proposal). No mismatched order exists locally, so not browser-tested | 7 |
| 8 | Disputes staff | `POST /admin/disputes/:id/propose` (propose resolution) — **not a gap**: the disputes console posts to `/admin/disputes/${id}/propose` (or `appeal-decision`) through a template path the matcher missed | 7 |
| 9 | Verification staff | `POST /admin/orgs/:id/revoke-verification`, `POST /admin/orgs/:id/internal-unit` — **done**: KYC & Verification now lists any verification status; an organisation opens with "Revoke verification…" (verified, `verify:org`) and "Mark as / remove internal unit…" (CORP-01 reference). Browser-tested: internal-unit proposed by one staff user, rejected by another | 7 |
| 10 | Academy staff | `GET /admin/academy/certificates`, `POST /admin/academy/enrollments/:id/extra-attempt`, `/reset-progress` — **done**: Academy → Certificates (code search, suspend, reinstate, propose revocation) and enrolment "Extra attempt…" / "Reset lesson…" (assessments and lessons from the course; admin enrolments now return `course_id`, additive). Browser-tested: suspend → public verify page "Suspended – under review" → reinstate | 7 |
| 11 | Operations | `GET /admin/inventory/mass-balance`, `GET /admin/reports/integrity/status` — **done**: Lots shows the mass-balance result (and any lot/ledger differences); Reports shows the D1–D3 integrity checks with "Check again". Browser-tested on local data (balanced, all pass) | 7 |
| 12 | Staff identity | `GET /admin/me` (staff roles; the shell currently derives roles from `/me`) — **done**: the console takes roles and permissions from `/admin/me`; buttons follow the permissions (the API still decides) | 7 |

Features in the brief with **no backend** (documented, not built as fake workflows): public contact form (no endpoint; a
static contact block needs real COSMY contact details), notifications inbox (mail outbox only; no read API for in-app
notifications), "statements" as a separate document (commission invoices and the reconciliation report exist; a statement
endpoint does not), buyer-side "cart"/payment (out of model, section 3).

## 6. Implementation plan (dependency order)

| Phase | Deliverable | Done means |
|---|---|---|
| 2 Architecture & design system | Shared components: `DataTable`, `Field` (label/hint/error/aria), `StatusBadge` (one status→colour map for deal, collection, invoice, dispute, verification, enrolment), `Dialog`, `Tabs`, `Toast`, `Skeleton`, `Pagination`, `Breadcrumbs`; typography scale; spacing rules; dark-mode tokens; one page layout. Component tests with `@testing-library/react` + `jsdom` (dev dependencies). | Components tested; two existing pages migrated as proof; typecheck, lint, tests, build green |
| 3 Public site & auth | About, How it works, Aggregators, Buyers, Generators, Academy intro, Contact (static, real details only), legal notices; auth pages on the new components; MFA recovery-code regeneration (gap 1) | Each page responsive; auth flows tested in the browser against staging |
| 4 Participant dashboards | Dashboard, organisation, sites edit/delete (gap 2), onboarding, documents, collections incl. schedule/reassign (gap 3), inventory/lots, listings | Every action wired or explicitly unavailable; browser-tested with synthetic accounts |
| 5 Marketplace & trading | Marketplace discovery/filters, listing detail, DealPass negotiation and the full order lifecycle, amendments, cancellation | Full DealPass lifecycle exercised between two synthetic organisations — **done (4 Dec 2026, local)**: DP-F7F9DACB40 listing → proposal → both owners accept the same hash → dispatch with evidence → receipt with evidence → both confirm 99.8 kg → quality accepted → settlement reported and confirmed → both waive the claim window → Completed. Amendments and cancellation are wired with the new dialogs but were not run end to end in this pass |
| 6 Finance, disputes, Academy (participant) | Billing (invoices, payments, credit, status), disputes with evidence/appeals, Academy catalogue → lesson → quiz → certificate, lesson PDF (gap 4), checkout "unavailable" state | Each flow browser-tested; paid checkout shows the fail-closed state — **done (4 Dec 2026, local)**: Academy enrol (free) → text and PDF lessons (server minimum time enforced) → final assessment passed → certificate issued, downloaded and publicly verified; quality dispute raised on DP-D7073DC6DB → comment added → withdrawn with a reason; billing obligations checked. Paid checkout's fail-closed state is covered by a component test (no paid course exists locally); staff-side dispute steps (information requests, resolution, appeal) need Phase 7 |
| 7 Administration | Consoles on the new components; gaps 5–12 | Requires synthetic staff accounts — see decision D3 — **done (4 Dec 2026, local)**: no `window.prompt`/`confirm` remains in the staff consoles (admin, finance, disputes, Academy, course editor): every reason, reference and amount is a labelled dialog form (`askForm`) that validates before sending; statuses use badges; approvals show readable payloads instead of JSON. Gaps 5–7 and 9–12 wired, 8 not a gap. Tested with two fresh local synthetic staff users (registered, email verified, roles via `bootstrap-staff.js`, authenticator enrolled): password + 2FA sign-in, verification queue, internal-unit proposal → rejected by the second user with password + code, lots mass balance, integrity checks, commission rules list, certificate suspend/reinstate, lesson-reset dialog. Web tests 102/102; API finance 15/15 and Academy 14/14 on Node 24 diagnostic mode (Node 22 not installed locally) |
| 8 Integration & functional testing | Inventory updated to "integrated + tested" per row; regression run | Every row tested or explicitly marked — **done (4 Dec 2026, local)**: all 230 rows in Appendix A now say "integrated + tested" (225) or "infrastructure" (5), each naming its evidence (API integration test file, web component test, browser smoke). Regression: API 32 files / 395 tests pass (Node 24 diagnostic mode; Node 22 not installed locally, so not CI-equivalent; three files hit the known Node 24 native crash 0xC0000409 or a transient start-up failure and passed on rerun), web 14 files / 105 tests, web and API typecheck clean. New tests: `phase8-console-reads` (staff console reads, gap 6 allocation reversal end to end, staff-only allocation fields absent from the participant view), Academy staff actions (enrolment suspend/reinstate/reset/revoke, certificate suspend/reinstate, order reconcile, refund retry/cancel), credit-refund cancel, sign out one other device and `/auth/health`, staff dispute detail, and web tests for permission-based admin tabs. Browser smoke with four local synthetic accounts (super admin, Compliance/Finance/Academy staff, buyer, aggregator): every console tab and sub-view and every participant page loaded with 2xx responses and no on-page error. **Bug found and fixed**: the admin console showed tabs the API refuses for the role (a Super Admin saw Aggregator applications, Fraud flags and Disputes, each a 403); tabs now follow the permissions from `GET /admin/me`, and a user without `ops:read` opens on Approvals. Noted for Phase 9: a full page reload makes one `GET /me` that returns 401 before the silent token refresh (the access token is held in memory by design), costing one extra round trip |
| 9 Responsive, accessibility, performance | 375/768/1280 widths, keyboard and screen-reader pass, Lighthouse, bundle size | Report with measured results — **done (5 Dec 2026, local)**: measured results and fixes in section 8. Every public, participant and staff page checked at 375/768/1280; overflow, tap-target, contrast and landmark problems fixed; skip link added; admin consoles load on demand (`/admin` first load 146 → 127 kB); Academy layout shift 0.13 → 0.008. Two auth bugs found and fixed in the client (cross-tab refresh race; a rate-limited refresh signing the user out). Lighthouse and axe were not run: they need new downloads (decision D7). Web 15 files / 109 tests, typecheck and build clean |

## 7. Decisions needed from the owner

| # | Decision | Recommendation |
|---|---|---|
| D1 | Evolve the existing frontend (this plan) or rebuild from scratch | **Evolve**: keeps 205 tested integrations |
| D2 | Duplicate-email message: keep F-01/SPEC-12 (generic answer) or reveal | **Keep** (decided earlier today) |
| D3 | Staff interfaces can be built, but not *tested* against staging without synthetic staff accounts, which the brief forbids creating | Test staff screens locally (the local dev database already has UAT staff) and leave staging staff-free |
| D4 | Add dev dependencies `@testing-library/react`, `@testing-library/user-event`, `jsdom` for component tests | **Yes**; browser flows are verified in the in-app browser rather than adding Playwright (its browser download needs separate approval) |
| D5 | Real public contact details (email, phone, address) and company facts for About/Contact | Provide them; until then those blocks show nothing rather than invented text |
| D6 | Session renewal rate limit. `POST /auth/refresh` shared the per-IP sign-in limit (10/min) with login, registration, password reset and MFA, so an office behind one IP, or one person reloading several tabs, hit 429 within a minute (seen in Phase 9) | **Decided 5 Dec 2026 (owner): own policy.** Sign-in, registration, password reset and 2FA keep 10/min per IP; renewal 30/min per IP plus 10/min per session family; 429 with `Retry-After`; configurable (`RATE_LIMIT_REFRESH_PER_MIN`, `RATE_LIMIT_REFRESH_PER_SESSION_PER_MIN`). Rotation, single use, reuse detection, expiry and session checks unchanged. **Implemented (local, uncommitted)**: `IpRateLimitGuard` `refresh` bucket, per-family check in `AuthService.refresh`, `Retry-After` from the limiter; tests `apps/api/test/d6-refresh-rate-limit.test.ts` (5) |
| D7 | Add `@axe-core/cli` (or `axe-core`) and `lighthouse` as dev dependencies for repeatable accessibility and performance scores | **Yes, if downloads are approved**; Phase 9 used equivalent in-browser checks instead (section 8), which are not a substitute for a Lighthouse score |

## 8. Phase 9 report: responsive, accessibility, performance (5 Dec 2026)

Environment: local production build (`next build` + `next start`), local API and dev database, in-app Chromium, no network or CPU throttling, Node 24 (Node 22 not installed). Synthetic accounts only: buyer, aggregator, and local ops staff (password + authenticator). Numbers from localhost are best cases; they are not field data and not a Lighthouse score.

**Bundle size** (first-load JS from `next build`; 102 kB shared by all routes)

| Route | Before | After |
|---|---|---|
| `/admin` | 146 kB (page 28.8 kB) | **127 kB** (page 9.0 kB): Finance, Disputes, Reports, Audit and Academy consoles load with `next/dynamic` when their tab opens |
| `/` | 112 kB | 112 kB |
| `/login` | 124 kB | 124 kB |
| `/settings`, `/deals/[id]` | 129 kB | 129 kB |
| `/academy` | 120 kB | 120 kB |
| Other participant pages | 105–129 kB | unchanged |

**Page timings** (desktop 1280 px, tab in front; TBT = total blocking time)

| Page | TTFB | FCP | LCP | CLS | TBT / long tasks | JS transferred | API calls |
|---|---|---|---|---|---|---|---|
| `/` (signed out) | 20 ms | 80 ms | 80 ms | 0 | 0 / 0 | 137 KB | 0 |
| `/login` | 8 ms | 44 ms | 44 ms | 0 | 0 / 0 | 139 KB | 0 |
| `/dashboard` (buyer) | 8 ms | 48 ms | 124 ms | 0.062 | 0 / 0 | 189 KB | 6 |
| `/marketplace` | — | 56 ms | 104 ms | 0.035 | 0 / 0 | — | — |
| `/deals/:id` | — | 56 ms | 180 ms | 0.009 | 0 / 0 | — | 8 |
| `/billing` | — | 44 ms | 104 ms | 0.069 | 0 / 0 | — | — |
| `/settings` | 8 ms | 52 ms | 136 ms | 0.011 | 0 / 0 | 149 KB | 2 |
| `/academy` | 22 ms | 52 ms | 72 ms | 0.13 → **0.008** | 0 / 0 | 140 KB | 4 |
| `/admin` (ops staff) | 6 ms | 48 ms | 132 ms | 0.006 | 0 / 0 | 146 KB | 9 |

All pages are inside the "good" thresholds (LCP < 2.5 s, CLS < 0.1, TBT < 200 ms). The deal page measured 0.12 once, during the run where refreshes were being rate-limited (below); on two deals after the fix it measured 0.009 and did not reproduce. The remaining small shift on signed-in pages (≈0.008) is the header filling in the account name after `GET /me`.

**Responsive** (every public, buyer, aggregator and staff page and admin sub-view at 375, 768 and 1280 px; checks: horizontal overflow, text under 12 px, tap targets under 24 px)

| Finding | Fix |
|---|---|
| `/settings` overflowed at 375 px (long email address) | Email wraps (`break-all`, `min-w-0`) in the profile header and field |
| Admin Finance and Academy view switchers were 466 / 425 px wide at 375 px | `.seg` scrolls horizontally inside its own box; buttons don't wrap |
| Admin Reports buttons were 743 px wide | Buttons wrap their text (`.btn-wrap`) |
| Menu button 20×20 px; "Back to home" 19 px tall | Both 44 px |
| Left as is | Inline text links on the landing nav (exempt as inline links); table-row action buttons (meet the spacing exception); 10.5–11 px "UCO EXCHANGE" wordmark and chart axis labels (decorative / supplementary) |

All three admin views re-checked at 375 px after the fix: page width 375, no overflow.

**Accessibility** (in-browser scripted checks for accessible names, duplicate ids, heading order, landmarks, `lang`, and text contrast against WCAG AA; manual keyboard pass)

| Finding | Fix |
|---|---|
| Muted text #64748b was 4.39:1 on the page background; danger #dc2626 4.23:1; warning #d97706 2.91:1 | Tokens changed to #5f6f86, #c81e1e, #9a5a05 (all ≥ 4.5:1); chart axis text uses the muted token |
| Sidebar "How it works" link rendered dark on navy (1.23:1): an unlayered `a { color: inherit }` beat the Tailwind `text-white` utility | Rule moved to `@layer base`; link is white again |
| Landing page had no `<main>` landmark | Content wrapped in `<main>` (web test added) |
| No way to skip the header and sidebar by keyboard | "Skip to main content" link appears on the first Tab and moves focus to `<main>` (checked with the keyboard) |
| Already correct | Logical tab order and visible focus rings; dialogs trap focus, close on Escape and return focus; tabs use `role=tab`; form fields are labelled |

After the fixes every admin tab, and the participant pages, pass the scripted checks. The landing hero's white text over the photo is reported as low contrast by a script that can't see the image behind it; it was checked by eye. A real screen-reader run (NVDA, VoiceOver) was not done and is recommended before go-live, along with Lighthouse/axe (D7).

**Auth findings** (found while measuring; both fixed in `apps/web/src/lib/api.ts` with tests in `apps/web/test/phase9.test.tsx`)

1. *Cross-tab refresh race.* Two tabs loading at once both refreshed with the same cookie; the API rotated it for one and answered `401 SESSION_REVOKED` to the other, which was sent to sign in although the session was fine. Refreshes now run one at a time across tabs under a Web Lock (`ucoex-auth-refresh`), and each reads the current CSRF cookie inside the lock.
2. *A rate-limited refresh signed the user out.* `POST /auth/refresh` answered 429 (shared per-IP auth limit) and the client treated any failed refresh as signed out. A 429 now reaches the page as the API's own "too many requests" error and the user stays on the page; a refused refresh (401) still goes to sign-in. The server side was then changed by decision D6: renewal has its own limits (30/min per IP, 10/min per session) with `Retry-After`.

The Phase 8 note stands: a full page reload makes one `GET /me` that returns 401 before the silent refresh, because the access token is kept in memory only by design.

**Design-system debt noted, not changed:** `globals.css` component classes (`.btn` and others) are unlayered, so they override Tailwind utilities on the same element (for example `h-10`, `px-5`, `justify-start` on a `.btn` do nothing). Moving them into `@layer components` would fix this, but it changes the look of many pages at once and needs its own visual pass.
## Appendix A — API integration inventory

### Academy (`academy.controller.ts`)

| Method | Endpoint | Access | Request schema | Web status |
|---|---|---|---|---|
| GET | `/academy/certificates/:id/pdf` | signed in | - | integrated + tested (API: academy; browser (Phase 6-7)) |
| GET | `/academy/courses` | public | - | integrated + tested (API: academy; browser) |
| POST | `/academy/courses/:id/checkout` | idempotent | `CheckoutBody` | integrated + tested (API: academy) |
| GET | `/academy/courses/:slug` | public | - | integrated + tested (API: academy) |
| GET | `/academy/enrollments` | signed in | - | integrated + tested (API: auth; browser) |
| GET | `/academy/enrollments/:id` | signed in | - | integrated + tested (API: academy) |
| GET | `/academy/lessons/:id` | signed in | - | integrated + tested (API: academy) |
| GET | `/academy/lessons/:id/pdf` | signed in | - | integrated + tested (API: academy) |
| POST | `/academy/lessons/:id/progress` | signed in | `ProgressBody` | integrated + tested (API: academy; browser (Phase 6-7)) |
| POST | `/academy/quizzes/:id/attempts` | idempotent | - | integrated + tested (API: academy) |
| GET | `/admin/academy/certificates` | staff: academy:certificate | - | integrated + tested (API: phase8-console-reads; browser) |
| POST | `/admin/academy/certificates/:enrollmentId/revoke` | staff: academy:certificate | `ReasonBody` | integrated + tested (API: academy; browser (Phase 6-7)) |
| POST | `/admin/academy/certificates/:id/reinstate` | staff: academy:certificate | `ReasonBody` | integrated + tested (API: academy; browser) |
| POST | `/admin/academy/certificates/:id/suspend` | staff: academy:certificate | `ReasonBody` | integrated + tested (API: academy; browser) |
| POST | `/admin/academy/content/:fileId/complete` | staff: academy:manage | - | integrated + tested (API: academy; browser (Phase 6-7)) |
| POST | `/admin/academy/content/upload-url` | staff: academy:manage | `UploadBody` | integrated + tested (API: academy; browser (Phase 6-7)) |
| GET | `/admin/academy/courses` | staff: academy:manage | - | integrated + tested (API: academy; browser) |
| POST | `/admin/academy/courses` | staff: academy:manage | `CourseBody` | integrated + tested (API: academy) |
| GET | `/admin/academy/courses/:id` | staff: academy:manage | - | integrated + tested (API: academy; browser) |
| PATCH | `/admin/academy/courses/:id` | staff: academy:manage | `CourseEdit` | integrated + tested (API: academy; browser (Phase 6-7)) |
| POST | `/admin/academy/courses/:id/archive` | staff: academy:manage | - | integrated + tested (API: academy; browser (Phase 6-7)) |
| POST | `/admin/academy/courses/:id/modules` | staff: academy:manage | `ModuleBody` | integrated + tested (API: academy) |
| POST | `/admin/academy/courses/:id/price` | staff: academy:manage | `PriceBody` | integrated + tested (API: academy) |
| POST | `/admin/academy/courses/:id/publish` | staff: academy:manage | - | integrated + tested (API: academy) |
| POST | `/admin/academy/courses/:id/quizzes` | staff: academy:manage | `QuizBody` | integrated + tested (API: academy) |
| POST | `/admin/academy/courses/:id/unpublish` | staff: academy:manage | - | integrated + tested (API: academy; browser (Phase 6-7)) |
| GET | `/admin/academy/enrollments` | staff: academy:enrollment | - | integrated + tested (API: phase8-console-reads; browser) |
| POST | `/admin/academy/enrollments/:id/extra-attempt` | staff: academy:enrollment | `GrantBody` | integrated + tested (API: academy) |
| POST | `/admin/academy/enrollments/:id/reinstate` | staff: academy:enrollment | `ReasonBody` | integrated + tested (API: academy) |
| POST | `/admin/academy/enrollments/:id/reset-progress` | staff: academy:enrollment | `ResetBody` | integrated + tested (API: academy) |
| POST | `/admin/academy/enrollments/:id/revoke` | staff: academy:enrollment | `ReasonBody` | integrated + tested (API: academy) |
| POST | `/admin/academy/enrollments/:id/suspend` | staff: academy:enrollment | `ReasonBody` | integrated + tested (API: academy) |
| PATCH | `/admin/academy/lessons/:id` | staff: academy:manage | `LessonEdit` | integrated + tested (API: academy; browser (Phase 6-7)) |
| POST | `/admin/academy/lessons/:id/move` | staff: academy:manage | `MoveBody` | integrated + tested (API: academy; browser (Phase 6-7)) |
| PATCH | `/admin/academy/modules/:id` | staff: academy:manage | `ModuleBody` | integrated + tested (API: academy; browser (Phase 6-7)) |
| POST | `/admin/academy/modules/:id/lessons` | staff: academy:manage | `LessonBody` | integrated + tested (API: academy; browser (Phase 6-7)) |
| POST | `/admin/academy/modules/:id/move` | staff: academy:manage | `MoveBody` | integrated + tested (API: academy; browser (Phase 6-7)) |
| PATCH | `/admin/academy/questions/:id` | staff: academy:manage | `QuestionBody` | integrated + tested (API: academy; browser (Phase 6-7)) |
| POST | `/admin/academy/questions/:id/deactivate` | staff: academy:manage | - | integrated + tested (API: academy; browser (Phase 6-7)) |
| POST | `/admin/academy/questions/:id/reactivate` | staff: academy:manage | - | integrated + tested (API: academy; browser (Phase 6-7)) |
| POST | `/admin/academy/questions/:id/replace` | staff: academy:manage | `QuestionBody` | integrated + tested (API: academy; browser (Phase 6-7)) |
| PATCH | `/admin/academy/quizzes/:id` | staff: academy:manage | `QuizEdit` | integrated + tested (API: academy; browser (Phase 6-7)) |
| POST | `/admin/academy/quizzes/:id/questions` | staff: academy:manage | `QuestionBody` | integrated + tested (API: academy; browser (Phase 6-7)) |
| POST | `/admin/academy/terms-versions` | staff: academy:manage | `TermsBody` | integrated + tested (API: academy) |
| GET | `/public/certificates/verify/:code` | public | - | integrated + tested (API: academy; browser (Phase 6-7)) |

### Academy payments (`academy-payments.controller.ts`)

| Method | Endpoint | Access | Request schema | Web status |
|---|---|---|---|---|
| POST | `/academy/payments/verify` | idempotent | `VerifyBody` | integrated + tested (API: academy) |
| POST | `/academy-payments/webhook` | public | - | infrastructure (no UI needed); tested (API: academy) |
| GET | `/admin/academy/payments` | staff: finance:payments | - | integrated + tested (API: phase8-console-reads; browser) |
| POST | `/admin/academy/payments/:id/reconcile` | staff: finance:payments | - | integrated + tested (API: academy) |
| POST | `/admin/academy/payments/:id/resolve-mismatch` | staff: finance:payments | `MismatchBody` | integrated + tested (API: academy) |
| GET | `/admin/academy/refunds` | staff: finance:refund | - | integrated + tested (API: academy, phase8-console-reads; browser) |
| POST | `/admin/academy/refunds` | staff: finance:refund | `RefundBody` | integrated + tested (API: academy, phase8-console-reads) |
| POST | `/admin/academy/refunds/:id/cancel` | staff: finance:refund | `ReasonBody` | integrated + tested (API: academy) |
| POST | `/admin/academy/refunds/:id/retry` | staff: finance:refund | - | integrated + tested (API: academy) |
| GET | `/admin/academy/settlements` | staff: finance:payments | - | integrated + tested (API: phase8-console-reads; browser) |
| GET | `/admin/academy/settlements/:id/exceptions` | staff: finance:payments | - | integrated + tested (API: academy) |
| POST | `/admin/academy/settlements/import` | staff: finance:payments | `SettlementImportBody` | integrated + tested (API: academy) |

### Admin (`admin.controller.ts`)

| Method | Endpoint | Access | Request schema | Web status |
|---|---|---|---|---|
| GET | `/admin/me` | staff (any) | - | integrated + tested (API: mfa-hardening, phase8-console-reads, security; web: phase7, phase8; browser) |

### Authentication (`auth.controller.ts`)

| Method | Endpoint | Access | Request schema | Web status |
|---|---|---|---|---|
| GET | `/auth/health` | public | - | infrastructure (no UI needed); tested (API: auth) |
| POST | `/auth/login` | public rate-limited | `LoginBody` | integrated + tested (API: auth, mail-delivery, otp, proxy-trust, security, shared test helpers; web: api; browser) |
| POST | `/auth/logout` | unverified allowed | - | integrated + tested (API: auth; browser) |
| POST | `/auth/mfa/enable` | unverified allowed | `MfaEnableBody` | integrated + tested (API: shared test helpers) |
| POST | `/auth/mfa/recovery-codes` | signed in | `StepUpBody` | integrated + tested (API: mfa-hardening) |
| POST | `/auth/mfa/setup` | unverified allowed | - | integrated + tested (API: shared test helpers) |
| POST | `/auth/mfa/verify` | public rate-limited | `MfaVerifyBody` | integrated + tested (API: security, shared test helpers; browser) |
| POST | `/auth/otp/request` | public rate-limited | `OtpRequestBody` | integrated + tested (API: otp) |
| POST | `/auth/otp/verify` | public rate-limited | `OtpVerifyBody` | integrated + tested (API: otp) |
| POST | `/auth/password/change` | unverified allowed rate-limited | `ChangeBody` | integrated + tested (API: auth) |
| POST | `/auth/password/forgot` | public rate-limited | `ForgotBody` | integrated + tested (API: auth, mail-delivery) |
| POST | `/auth/password/reset` | public rate-limited | `ResetBody` | integrated + tested (API: auth, mail-delivery) |
| POST | `/auth/refresh` | public rate-limited | - | infrastructure (no UI needed); tested (API: auth; web: api; browser) |
| POST | `/auth/register` | public rate-limited | `RegisterBody` | integrated + tested (API: auth, mail-delivery, register-conflicts, shared test helpers; web: register-errors) |
| POST | `/auth/verify-email` | public rate-limited | `TokenBody` | integrated + tested (API: auth, mail-capture-links, mail-delivery, shared test helpers) |

### Collections (`collections.controller.ts`)

| Method | Endpoint | Access | Request schema | Web status |
|---|---|---|---|---|
| GET | `/admin/collections` | staff: ops:read | - | integrated + tested (API: phase8-console-reads; browser) |
| POST | `/admin/collections/:id/route` | staff: collection:route | `RouteBody` | integrated + tested (API: collections) |
| GET | `/collections` | org member | - | integrated + tested (API: collections; browser) |
| POST | `/collections` | org: collection:request idempotent | `CreateBody` | integrated + tested (API: collections, shared test helpers, spec50-51) |
| GET | `/collections/:id` | org member | - | integrated + tested (API: collections) |
| POST | `/collections/:id/accept` | org: collection:manage | - | integrated + tested (API: collections, shared test helpers, spec50-51) |
| POST | `/collections/:id/cancel` | org member | `ReasonBody` | integrated + tested (API: collections) |
| POST | `/collections/:id/decline` | org: collection:manage | `ReasonBody` | integrated + tested (API: collections) |
| POST | `/collections/:id/no-show` | org: collection:execute | `NoteBody` | integrated + tested (API: collections) |
| POST | `/collections/:id/reassign` | org: collection:manage | `ScheduleBody` | integrated + tested (API: collections) |
| POST | `/collections/:id/records` | org: collection:execute idempotent | `RecordBody` | integrated + tested (API: collections, shared test helpers) |
| POST | `/collections/:id/records/:rid/aggregator-confirm` | org: collection:manage | - | integrated + tested (API: collections, inventory, shared test helpers) |
| POST | `/collections/:id/records/:rid/confirm` | org: collection:confirm | - | integrated + tested (API: collections, inventory, shared test helpers) |
| POST | `/collections/:id/records/:rid/dispute` | org: collection:confirm | `DisputeBody` | integrated + tested (API: collections, inventory, m6-disputes) |
| POST | `/collections/:id/records/:rid/supersede` | org: collection:manage idempotent | `SupersedeBody` | integrated + tested (API: collections, inventory) |
| POST | `/collections/:id/schedule` | org: collection:manage | `ScheduleBody` | integrated + tested (API: collections, shared test helpers, spec50-51) |
| POST | `/collections/:id/start` | org: collection:execute | - | integrated + tested (API: collections, shared test helpers) |
| GET | `/orgs/:orgId/exports/uco-disposal.csv` | org: org:manage | - | integrated + tested (API: collections) |

### Commission (participant) (`commission.controller.ts`)

| Method | Endpoint | Access | Request schema | Web status |
|---|---|---|---|---|
| GET | `/admin/commission/rules` | staff (any) | - | integrated + tested (API: m4-access, m4-commission; web: phase7; browser) |
| POST | `/admin/commission/rules` | staff: finance:commission | `ProposeBody` | integrated + tested (API: m4-access, m4-commission, m4-dealflow, shared test helpers; web: phase7) |
| GET | `/commission/obligations` | org: commission:read | - | integrated + tested (API: m4-access; browser) |

### Deals and trading (`deals.controller.ts`)

| Method | Endpoint | Access | Request schema | Web status |
|---|---|---|---|---|
| GET | `/deals` | org: deal:propose | - | integrated + tested (API: ux-market; web: api, dashboard-nav; browser) |
| POST | `/deals` | org: deal:propose idempotent | `ProposeBody` | integrated + tested (API: m4-dealflow, m6-disputes, shared test helpers; web: api) |
| GET | `/deals/:id` | org: deal:propose | - | integrated + tested (API: m4-access, m4-dealflow; browser) |
| POST | `/deals/:id/accept` | org: deal:accept idempotent | `AcceptBody` | integrated + tested (API: m6-disputes, shared test helpers) |
| POST | `/deals/:id/amendments` | org: deal:propose idempotent | `AmendBody` | integrated + tested (API: m4-dealflow) |
| POST | `/deals/:id/amendments/:vid/accept` | org: deal:accept idempotent | `HashBody` | integrated + tested (API: m4-dealflow; browser (Phase 6-7)) |
| POST | `/deals/:id/amendments/:vid/decline` | org: deal:accept idempotent | `ReasonBody` | integrated + tested (browser (Phase 6-7)) |
| POST | `/deals/:id/cancel-agree` | org: deal:accept idempotent | - | integrated + tested (API: m4-dealflow) |
| POST | `/deals/:id/cancel-request` | org: deal:accept idempotent | `CancelRequestBody` | integrated + tested (API: m4-dealflow) |
| POST | `/deals/:id/claim-waiver` | org: deal:accept idempotent | `WaiverBody` | integrated + tested (API: m4-dealflow) |
| GET | `/deals/:id/confirmations` | org: deal:propose | - | integrated + tested (API: m4-dealflow; browser) |
| POST | `/deals/:id/counter` | org: deal:propose idempotent | `CounterBody` | integrated + tested (API: m4-dealflow) |
| GET | `/deals/:id/counterparty-contact` | org member | - | integrated + tested (API: m4-dealflow) |
| GET | `/deals/:id/determinations` | org: deal:propose | - | integrated + tested (API: m4-access; browser) |
| POST | `/deals/:id/dispatch` | org: deal:propose idempotent | `DispatchBody` | integrated + tested (API: m4-dealflow, shared test helpers) |
| POST | `/deals/:id/quality/accept` | org: deal:accept idempotent | - | integrated + tested (API: m4-dealflow) |
| POST | `/deals/:id/quality/dispute` | org: deal:propose idempotent | `QualityDisputeBody` | integrated + tested (API: m4-dealflow; browser) |
| POST | `/deals/:id/quantity/confirm` | org: deal:accept idempotent | `QuantityBody` | integrated + tested (API: m4-dealflow, m6-disputes) |
| POST | `/deals/:id/receive` | org: deal:propose idempotent | `ReceiveBody` | integrated + tested (API: m4-dealflow, shared test helpers) |
| POST | `/deals/:id/reject` | org: deal:propose | `ReasonBody` | integrated + tested (API: m4-dealflow) |
| GET | `/deals/:id/versions` | org: deal:propose | - | integrated + tested (API: m4-access, m4-dealflow; browser) |
| POST | `/deals/:id/withdraw` | org: deal:propose | - | integrated + tested (API: m4-dealflow) |

### Disputes (`disputes.controller.ts`)

| Method | Endpoint | Access | Request schema | Web status |
|---|---|---|---|---|
| GET | `/admin/disputes` | staff: dispute:resolve | - | integrated + tested (API: phase8-console-reads; browser) |
| GET | `/admin/disputes/:id` | staff: dispute:resolve | - | integrated + tested (API: m6-disputes) |
| POST | `/admin/disputes/:id/aggregator-notice` | staff: dispute:resolve | `NoticeBody` | integrated + tested (API: m6-disputes) |
| POST | `/admin/disputes/:id/appeal-decision` | staff: dispute:appeal:decide | `ProposeBody` | integrated + tested (API: m6-disputes; browser (Phase 6-7)) |
| POST | `/admin/disputes/:id/claim` | staff: dispute:resolve | - | integrated + tested (API: m6-disputes) |
| POST | `/admin/disputes/:id/notes` | staff: dispute:resolve | `NoteBody` | integrated + tested (API: m6-disputes) |
| POST | `/admin/disputes/:id/propose` | staff: dispute:resolve | `ProposeBody` | integrated + tested (API: m6-disputes) |
| POST | `/admin/disputes/:id/request-info` | staff: dispute:resolve | `InfoBody` | integrated + tested (API: m6-disputes) |
| GET | `/disputes` | org member | - | integrated + tested (API: m6-disputes; browser) |
| POST | `/disputes` | org member idempotent | `OpenBody` | integrated + tested (API: m6-disputes) |
| GET | `/disputes/:id` | org member | - | integrated + tested (API: m6-disputes) |
| POST | `/disputes/:id/appeal` | org member idempotent | `AppealBody` | integrated + tested (API: m6-disputes; browser (Phase 6-7)) |
| POST | `/disputes/:id/evidence` | org member | `EvidenceBody` | integrated + tested (API: m6-disputes; browser) |
| POST | `/disputes/:id/withdraw` | org member | `ReasonBody` | integrated + tested (API: m6-disputes; browser) |

### Files and documents (`files.controller.ts`)

| Method | Endpoint | Access | Request schema | Web status |
|---|---|---|---|---|
| POST | `/admin/commission/payment-evidence/:id/complete` | staff: finance:payments | - | integrated + tested (API: m5-finance) |
| POST | `/admin/commission/payment-evidence/upload-url` | staff: finance:payments | `StaffUploadBody` | integrated + tested (API: m5-finance) |
| POST | `/admin/files/:id/complete` | staff: verify:org | - | integrated + tested (API: shared test helpers) |
| POST | `/admin/files/:id/view` | staff: ops:read | `ViewBody` | integrated + tested (API: verification) |
| POST | `/admin/orgs/:id/evidence/upload-url` | staff: verify:org | `StaffUploadBody` | integrated + tested (API: shared test helpers; browser (Phase 6-7)) |
| POST | `/files/:id/complete` | org member | - | integrated + tested (API: collections, files, shared test helpers) |
| GET | `/files/:id/download-url` | org member | - | integrated + tested (API: files) |
| POST | `/files/upload-url` | org member | `UploadBody` | integrated + tested (API: collections, files, shared test helpers, verification; web: upload; browser) |

### Finance (staff) (`finance.controller.ts`)

| Method | Endpoint | Access | Request schema | Web status |
|---|---|---|---|---|
| POST | `/admin/commission/allocations/:id/reverse` | staff: finance:commission | `ReasonBody` | integrated + tested (API: phase8-console-reads) |
| GET | `/admin/commission/credit-refunds` | staff (any) | - | integrated + tested (API: phase8-console-reads; browser) |
| POST | `/admin/commission/credit-refunds/:id/cancel` | staff: finance:commission | `ReasonBody` | integrated + tested (API: m5-finance) |
| POST | `/admin/commission/credit-refunds/:id/mark-failed` | staff: finance:commission | `ReasonBody` | integrated + tested (API: m5-finance) |
| POST | `/admin/commission/credit-refunds/:id/mark-paid` | staff: finance:commission | `MarkPaidBody` | integrated + tested (API: m5-finance) |
| GET | `/admin/commission/invoice-corrections` | staff (any) | - | integrated + tested (API: phase8-console-reads; browser) |
| GET | `/admin/commission/invoices` | staff (any) | - | integrated + tested (API: m5-finance; web: phase7; browser) |
| POST | `/admin/commission/invoices` | staff: finance:commission | `DraftBody` | integrated + tested (API: m5-finance, phase8-console-reads; web: phase7) |
| GET | `/admin/commission/invoices/:id` | staff (any) | - | integrated + tested (API: m5-finance, phase8-console-reads; browser (Phase 6-7)) |
| POST | `/admin/commission/invoices/:id/add-lines` | staff: finance:commission | `LinesBody` | integrated + tested (browser (Phase 6-7)) |
| POST | `/admin/commission/invoices/:id/cancel` | staff: finance:commission | `CancelBody` | integrated + tested (API: m5-finance) |
| POST | `/admin/commission/invoices/:id/credit-notes` | staff: finance:commission | `DocumentBody` | integrated + tested (browser (Phase 6-7)) |
| POST | `/admin/commission/invoices/:id/discard` | staff: finance:commission | - | integrated + tested (API: m5-finance) |
| POST | `/admin/commission/invoices/:id/issue` | staff: finance:commission | `IssueBody` | integrated + tested (API: m5-finance, phase8-console-reads) |
| POST | `/admin/commission/invoices/:id/remove-line` | staff: finance:commission | `RemoveLineBody` | integrated + tested (API: m5-finance; browser (Phase 6-7)) |
| POST | `/admin/commission/invoices/:id/supplementary-lines` | staff: finance:commission | `DocumentBody` | integrated + tested (browser (Phase 6-7)) |
| GET | `/admin/commission/obligations` | staff (any) | - | integrated + tested (API: phase8-console-reads; browser) |
| POST | `/admin/commission/obligations/:id/correct` | staff: finance:commission | `CorrectBody` | integrated + tested (API: m5-finance) |
| POST | `/admin/commission/obligations/:id/credit-refund` | staff: finance:commission | `CreditRefundBody` | integrated + tested (API: m5-finance) |
| POST | `/admin/commission/obligations/:id/reverse` | staff: finance:commission | `ReverseObligationBody` | integrated + tested (API: m5-finance) |
| POST | `/admin/commission/obligations/:id/waive` | staff: finance:commission | `WaiveBody` | integrated + tested (API: m5-finance) |
| POST | `/admin/commission/obligations/:id/write-off` | staff: finance:commission | `WriteOffBody` | integrated + tested (API: m5-finance) |
| GET | `/admin/commission/payments` | staff (any) | - | integrated + tested (API: m5-finance, phase8-console-reads; web: phase7; browser) |
| POST | `/admin/commission/payments` | staff: finance:commission | `PaymentBody` | integrated + tested (API: m5-finance, phase8-console-reads; web: phase7) |
| POST | `/admin/commission/payments/:id/allocate` | staff: finance:commission | `AllocateBody` | integrated + tested (API: m5-finance, phase8-console-reads) |
| POST | `/admin/commission/payments/:id/reject` | staff: finance:payment:verify | `ReasonBody` | integrated + tested (API: m5-finance) |
| POST | `/admin/commission/payments/:id/reverse` | staff: finance:commission | `ReasonBody` | integrated + tested (API: m5-finance) |
| POST | `/admin/commission/payments/:id/verify` | staff: finance:payment:verify | - | integrated + tested (API: m5-finance) |
| GET | `/admin/commission/reconciliation` | staff (any) | - | integrated + tested (API: m5-finance; web: phase7; browser) |
| POST | `/admin/commission/write-offs/:id/reverse` | staff: finance:commission | `ReasonBody` | integrated + tested (API: m5-finance) |
| GET | `/commission/invoices` | org: commission:read | - | integrated + tested (API: phase8-console-reads; browser) |
| GET | `/commission/invoices/:id` | org: commission:read | - | integrated + tested (API: m5-finance, phase8-console-reads; browser (Phase 6-7)) |
| GET | `/commission/invoices/:id/pdf` | org: commission:read | - | integrated + tested (API: m5-finance) |
| GET | `/commission/payments` | org: commission:read | - | integrated + tested (API: phase8-console-reads) |
| GET | `/commission/payments/:id/receipt.pdf` | org: commission:read | - | integrated + tested (API: m5-finance) |
| GET | `/commission/statement` | org: commission:read | - | integrated + tested (API: phase8-console-reads) |

### Health (`health.controller.ts`)

| Method | Endpoint | Access | Request schema | Web status |
|---|---|---|---|---|
| GET | `/health` | public | - | infrastructure (no UI needed); tested (API: m7-reports, mail-delivery) |
| GET | `/health/ready` | public | - | infrastructure (no UI needed); tested (API: mail-delivery) |

### Inventory and lots (`inventory.controller.ts`)

| Method | Endpoint | Access | Request schema | Web status |
|---|---|---|---|---|
| GET | `/admin/inventory/mass-balance` | staff: ops:read | - | integrated + tested (API: inventory; browser) |
| GET | `/admin/lots` | staff: ops:read | - | integrated + tested (API: inventory; browser) |
| POST | `/admin/lots/:id/close` | staff: inventory:quarantine | `ReasonBody` | integrated + tested (API: inventory) |
| POST | `/admin/lots/:id/quarantine` | staff: inventory:quarantine | `ReasonBody` | integrated + tested (API: inventory) |
| POST | `/admin/lots/:id/release` | staff: inventory:quarantine | `ReasonBody` | integrated + tested (API: inventory) |
| GET | `/lots` | org: inventory:manage | - | integrated + tested (API: inventory, spec50-51; browser) |
| POST | `/lots` | org: inventory:manage idempotent | `LotBody` | integrated + tested (API: inventory, m6-disputes, shared test helpers) |
| GET | `/lots/:id` | org: inventory:manage | - | integrated + tested (API: inventory) |
| POST | `/lots/:id/adjustments` | org: inventory:manage idempotent | `AdjustBody` | integrated + tested (API: inventory) |
| POST | `/lots/:id/close` | org: inventory:manage | `ReasonBody` | integrated + tested (API: inventory) |
| GET | `/lots/:id/movements` | org: inventory:manage | - | integrated + tested (API: inventory) |
| GET | `/lots/:id/provenance` | org: inventory:manage | - | integrated + tested (API: inventory) |
| POST | `/lots/:id/quarantine` | org: inventory:manage | `ReasonBody` | integrated + tested (API: inventory) |
| POST | `/lots/:id/receive` | org: inventory:manage idempotent | `ReceiveBody` | integrated + tested (API: inventory, m6-disputes, shared test helpers) |
| POST | `/lots/:id/release` | org: inventory:manage | `ReasonBody` | integrated + tested (API: inventory) |
| GET | `/lots/receivable-records` | org: inventory:manage | - | integrated + tested (API: inventory; browser) |
| GET | `/storage-locations` | org: inventory:manage | - | integrated + tested (API: inventory, m6-disputes, shared test helpers, sweep; browser) |
| POST | `/storage-locations` | org: inventory:manage | `StorageBody` | integrated + tested (API: inventory, m6-disputes, shared test helpers) |
| POST | `/storage-locations/:id/archive` | org: inventory:manage | - | integrated + tested (API: inventory) |

### Organisations (`orgs.controller.ts`)

| Method | Endpoint | Access | Request schema | Web status |
|---|---|---|---|---|
| POST | `/orgs` | idempotent | `CreateOrgBody` | integrated + tested (API: auth, orgs, shared test helpers, verification) |
| GET | `/orgs/:orgId` | org member | - | integrated + tested (API: orgs, spec50-51, verification; browser) |
| PATCH | `/orgs/:orgId` | org: org:manage | `UpdateOrgBody` | integrated + tested (API: orgs, spec50-51) |
| GET | `/orgs/:orgId/collection-agents` | org: collection:manage | - | integrated + tested (API: spec50-51; browser) |
| GET | `/orgs/:orgId/members` | org: org:manage | - | integrated + tested (API: orgs, spec50-51, uat-regressions; browser) |
| POST | `/orgs/:orgId/members` | org: org:manage | `InviteBody` | integrated + tested (API: files, orgs, spec50-51, verification) |
| DELETE | `/orgs/:orgId/members/:memberId` | org: org:manage | - | integrated + tested (API: orgs) |
| GET | `/orgs/:orgId/sites` | org member | - | integrated + tested (API: orgs) |
| POST | `/orgs/:orgId/sites` | org: org:manage | `SiteBody` | integrated + tested (API: collections, orgs, shared test helpers) |
| DELETE | `/orgs/:orgId/sites/:siteId` | org: org:manage | - | integrated + tested (API: orgs) |
| PATCH | `/orgs/:orgId/sites/:siteId` | org: org:manage | `SiteBody` | integrated + tested (API: orgs) |
| POST | `/orgs/invitations/accept` | signed in | `AcceptBody` | integrated + tested (API: files, orgs, verification) |

### Profile (`me.controller.ts`)

| Method | Endpoint | Access | Request schema | Web status |
|---|---|---|---|---|
| GET | `/me` | unverified allowed | - | integrated + tested (API: auth, mfa-hardening, orgs, otp, security, shared test helpers, spec50-51; web: api, phase7, phase8; browser) |
| POST | `/me/mobile/request` | unverified allowed | `OtpRequestBody` | integrated + tested (API: otp) |
| POST | `/me/mobile/verify` | unverified allowed | `OtpVerifyBody` | integrated + tested (API: otp) |
| GET | `/me/sessions` | unverified allowed | - | integrated + tested (API: auth) |
| DELETE | `/me/sessions/:familyId` | unverified allowed | - | integrated + tested (API: auth) |

### Reports (`reports.controller.ts`)

| Method | Endpoint | Access | Request schema | Web status |
|---|---|---|---|---|
| GET | `/admin/audit-logs` | staff: audit:read | - | integrated + tested (API: m7-reports; browser) |
| GET | `/admin/audit-logs/export.csv` | staff: audit:read | - | integrated + tested (API: m7-reports) |
| GET | `/admin/reports` | staff: reports:read | - | integrated + tested (API: m7-reports; browser) |
| GET | `/admin/reports/:name` | staff: reports:read | - | integrated + tested (API: m7-reports; browser (Phase 6-7)) |
| GET | `/admin/reports/:name.csv` | staff: reports:read | - | integrated + tested (API: m7-reports; browser (Phase 6-7)) |
| GET | `/admin/reports/integrity/status` | staff: reports:read | - | integrated + tested (API: m7-reports; browser) |

### Verification (`verification.controller.ts`)

| Method | Endpoint | Access | Request schema | Web status |
|---|---|---|---|---|
| GET | `/admin/orgs` | staff: ops:read | - | integrated + tested (API: phase8-console-reads; web: phase8; browser) |
| GET | `/admin/orgs/:id` | staff: ops:read | - | integrated + tested (API: phase8-console-reads) |
| POST | `/admin/orgs/:id/internal-unit` | staff (any) | `InternalBody` | integrated + tested (API: verification; browser) |
| POST | `/admin/orgs/:id/revoke-verification` | staff: verify:org | `z` | integrated + tested (API: verification) |
| POST | `/admin/orgs/:id/verification` | staff: verify:org | `DecisionBody` | integrated + tested (API: shared test helpers, verification; browser (Phase 6-7)) |
| GET | `/admin/settings/verification-checklists` | staff: ops:read | - | integrated + tested (API: settings-gates-jobs, verification) |
| POST | `/admin/settings/verification-checklists` | staff: compliance:manage | `ChecklistBody` | integrated + tested (API: settings-gates-jobs, verification) |
| POST | `/orgs/:orgId/agreement` | org: org:manage | `AgreementBody` | integrated + tested (API: shared test helpers, uat-regressions, verification) |
| GET | `/orgs/:orgId/documents` | org: org:manage | - | integrated + tested (API: shared test helpers, verification; browser) |
| POST | `/orgs/:orgId/documents` | org: org:manage idempotent | `DocBody` | integrated + tested (API: shared test helpers, verification) |
| POST | `/orgs/:orgId/submit-verification` | org: org:manage | - | integrated + tested (API: shared test helpers, verification) |
| GET | `/orgs/:orgId/verification-checklist` | org member | - | integrated + tested (API: uat-regressions; browser) |


