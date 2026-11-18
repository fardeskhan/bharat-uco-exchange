# UCOEX Architecture Overview

Source: `cosmy-master-plan-v3.2.md` §1, §5.1, §7, §16, §21. This summarises the approved-in-principle design. It adds no new architecture. Provider-specific parts stay open until CORP-04.

## 1. Shape

- **Modular monolith** in one repository (TypeScript, pnpm workspaces). Three runtime processes from two codebases: Next.js web, NestJS API, and a worker (the API code with a separate entry point running pg-boss jobs).
- **PostgreSQL 16** is the system of record, including the job queue (pg-boss), audit, ledgers and settings history.
- **Private S3-compatible object storage** (MinIO locally) for KYC, evidence, Academy content and certificates. Access is only through 5-minute signed GETs and 10-minute presigned PUTs.
- **Production (B23):** one cloud provider, Mumbai region, for web, API, worker, database, files, backups and DR copies. Managed containers in private subnets behind the provider's load balancer and WAF. The provider is **not chosen**, so no provider SDK or IaC module is written until CORP-04 is verified.
- **Razorpay** is used only for Academy (Category A), and only `academy-payments` may import its SDK.

```
Browser ──TLS──> LB+WAF (Mumbai) ──> Next.js web ──/api/v1──> NestJS API ──> PostgreSQL 16 (PITR, India-only backups)
   │                                                            │   └──> object storage (private buckets)
   └── presigned PUT/GET ──────────────────────────────────────>│
                                         Worker (pg-boss) ──────┘──> email (CORP-04-checked)
Razorpay ──signed webhook──> /api/v1/webhooks/razorpay (Release B only)
```

## 2. Repository structure (proposed; created only after G0)

This reconciles the master prompt's sample layout with v3.2 §16.1 (SPEC-11).

```
cosmy-uco-exchange/
├── apps/
│   ├── web/                 Next.js App Router, Tailwind, shadcn/ui, TanStack Query, RHF + Zod
│   ├── api/                 NestJS modular monolith
│   │   └── src/
│   │       ├── platform/    config + env guard, db, audit, idempotency, policy guard (§5.1),
│   │       │                lifecycle engine, settings (versioned), files, errors, rate limits
│   │       └── modules/     identity, organizations, aggregator-onboarding, collections, inventory,
│   │                        marketplace, dealpass, settlements, commission, disputes, compliance,
│   │                        notifications, admin, audit, reporting, academy*, academy-payments*  (*Release B)
│   └── worker/              thin entry (main.ts) that boots the API's modules with pg-boss handlers only
├── packages/
│   ├── shared/              enums, money (paise) and kg utilities, calcCommission, lifecycles/*.ts (§11)
│   ├── validation/          Zod schemas shared by web and api (DTO whitelists)
│   ├── contracts/           OpenAPI-generated participant API types (admin routes excluded, §13.1)
│   └── config/              tsconfig, ESLint (eslint-plugin-boundaries for §16.3), Prettier
├── database/
│   ├── prisma/schema.prisma
│   ├── migrations/          Prisma migrations + raw SQL (CHECKs, partial uniques, triggers,
│   │                        inv_apply_movement, commission_post_entry, post_determination)
│   ├── seeds/               synthetic only (invalid-range PAN/GSTIN), staging demo seed (§19.8)
│   └── documentation/
├── infrastructure/
│   ├── environments/local/  docker-compose: Postgres 16, MinIO, MailHog
│   ├── environments/cloud/  provider-neutral placeholder until CORP-04
│   ├── deployment/ monitoring/ backup/
├── tests/  unit/ integration/ e2e/ security/ regression/ generated/ (lifecycle transition tests)
├── docs/   architecture/ requirements/ api/ database/ security/ decisions/ testing/ release/ operations/
│           project-status.md, risk-register.md, gate-register.md
├── scripts/  .env.example  README.md  package.json
```

The `planning/` documents in `D:\UCOEX\planning` move into `docs/` when the repository is created.

## 3. Domain boundaries
§16.3 is enforced by `eslint-plugin-boundaries`. The key "must not" rules:
- `settlements` and `commission` never import the gateway SDK.
- `dealpass` never writes the ledger directly. It goes through `commission_post_entry()` inside `post_determination`.
- `collections` never writes lot quantities. It goes through the inventory interface.
- `disputes` never changes deal or obligation status directly. It goes through `post_determination`, inventory and commission interfaces.
- `admin` calls only module service interfaces and never relaxes eligibility.
- `reporting` is read-only.

## 4. Key data flows (§16.4)
1. Collection: record → aggregator review → generator confirm → `receipt` movement (once per supersede chain).
2. Deal acceptance: one transaction with confirmations, ordered lot locks, `reserve` movements, two `pending` obligations, status `accepted`, contact reveal, audit and outbox.
3. Dispatch → receive → tolerance evaluation → `post_determination` (deal lock → stale check → appeal guard → insert → lock obligations buyer then seller → reversal + accrual with coverage → pointers and status → audit and outbox).
4. Commission receipt: record → verify by a different user → allocation (one ledger entry each, R3).
5. Collection correction: an approved dispute resolution writes R′, correction movements with provenance or a collection loss, and audit, in one transaction.
6. Academy payment (B): checkout (server price) → verify (signature + fetch) or webhook (raw-body HMAC → dedupe → job → fetch) → conditional activation.

## 5. Authentication (§16.5)
- argon2id, minimum 10 characters, optional HIBP k-anonymity check. Email verification before any write except profile.
- Access JWT (EdDSA, 10 min, `sub`, `sid`, role version). The org is **never** trusted from the token; it's checked against membership on every request.
- Opaque refresh token, stored hashed, in a `Secure; HttpOnly; SameSite=Strict` cookie, rotated on every use. Reuse revokes the family. CSRF token on refresh.
- Lockout after 5 failures with exponential backoff and an email alert.
- Staff: mandatory TOTP, hashed recovery codes, 8h admin sessions, re-auth (password + TOTP) for approvals, refunds, waivers and role changes.

## 6. Authorization (§5, §16.6)
- RBAC + ownership + state: a permission guard, then a policy service (`authorize(user, action, resource)`), then the lifecycle guard.
- Repositories require an `OrgScope`; there's no unscoped fetch of org-owned rows (lint + API design).
- Admin routes at `/api/v1/admin/*` need a platform role and a 2FA-verified session, and aren't in public OpenAPI.
- Every financial, capability or inventory admin effect creates an `admin_actions` row (202). The effect runs only on an eligible checker's approval (§5.4), with conflict checks (§5.5), in the same transaction.
- Independent Reviewer and Director hold no permission strings. They see only the records attached to actions assigned to them.
- Cross-org access returns 404 (SPEC-03, proposed).
- Postgres RLS is P1 defence in depth.

## 7. Infrastructure assumptions (pending CORP-04)
- Environments: local (Docker Compose, synthetic data, Razorpay test mode), staging (same provider, separate account, Mumbai, test keys, synthetic data until G1), production (separate account, 2 named DB users with MFA).
- `APP_ENV ∈ {local, test, staging}` until an approved change adds `production`. The app refuses to start otherwise.
- IaC defines region, network, DB, buckets, secrets and alarms so "India only" is reviewable.
- Backups: managed PITR in Mumbai, a weekly encrypted `pg_dump` to a separate India-only account, and a DR copy in India. RPO ≤ 24h (≤ 5 min with PITR), RTO ≤ 4h. Restore drill before launch, then monthly.
- Logs and metrics are in-region. Any external tracker (e.g. Sentry) or email provider is a sub-processor to check under CORP-04.
- A global CDN for static assets is used only after counsel confirms in writing.

## 8. Deployment strategy (§16.11, §21)
- CI on every PR: typecheck, lint (incl. boundaries), unit, integration (Postgres service), `npm audit` (high gate), gitleaks, build.
- CD: `main` → staging (after CORP-04) with `prisma migrate deploy` before the API starts. Production only from a release tag with manual approval, after G2.
- Migrations are forward-only and expand/contract, so code can roll back without a DB rollback.
- Feature flags (versioned settings) can switch off Academy checkout, deal creation and registrations.
- Trunk-based: protected `main`, short-lived `feat/`, `fix/`, `chore/` branches, PR + green CI, squash merge, release tags `a-x.y.z` / `b-x.y.z`.
