# UCOEX: Development Setup and Release A Plan

Prepared for: Ikram, COSMY Group · Date: 10 Nov 2026 · Source of truth: `cosmy-master-plan-v3.2.md` (v3.2)
Status: **Plan for review. No code has been written.** The repository setup (Milestone 0) starts only once you answer the G0 question in §1.

---

## 1. Before anything is built: one conflict to settle

v3.2 contradicts itself on when code may start:
- **§19.9, guardrail 12 and §0:** "No code, migrations or scaffolding until the v3.2 baseline approval and the G0 checklist are recorded."
- **§19.3 and §19.5:** repository, CI and foundation work are scheduled for days 1–2, with "G0 decisions and approval received" on day 3.

Your message of 05:24 today also says implementation starts only after the authorised signatures and G0, including CORP-04.

**My recommendation.** Treat Milestone 0 below as a documented, approved deviation, recorded in `docs/deviations.md` as DEV-001. Milestone 0 means the repository, tooling, CI, local environment and the foundation framework.
- **Why this is low-risk:** it contains no business rule that a G0 decision could change, uses synthetic data only, and touches no hosting provider.
- **What still waits:** Milestone 1 onwards (the business modules) waits for the signatures and G0.

The alternative is to wait for the signatures and G0 before any repository work.

---

## 2. Repository and branches

- **Name:** `ucoex`. A **private** GitHub repository under your account (for example `iikram42/ucoex`). I can't create GitHub repositories from here, so please create it empty and tell me. I'll attach it and push.
  - Until then, the repository lives in my working environment.
  - A copy (a git bundle) is saved to `/mnt/project-files/ucoex/` at each milestone, so nothing is lost if the session ends.
- **Branch strategy: trunk-based, as v3.2 §16.11 assumes.**
  - `main` is protected and always releasable. Merging to `main` would deploy to staging once a staging environment exists (after CORP-04).
  - Work happens on short-lived branches named `feat/<module>-<short-topic>`, `fix/…` or `chore/…`.
  - Every change goes through a pull request with green CI. Squash merge.
  - Releases are tags (`a-0.1.0`, …). There's no `develop` branch, because v3.2 deploys staging from `main`.
- **Commits:** Conventional Commits. Each one references a v3.2 section or a test ID where relevant, for example `feat(inventory): receive confirmed records only (§10.3, C-02)`.

## 3. Folder structure

```
ucoex/
├── apps/
│   ├── web/                    Next.js (App Router), TypeScript, Tailwind, shadcn/ui
│   └── api/                    NestJS modular monolith; worker = same code, separate entry (main.worker.ts)
│       └── src/
│           ├── platform/       config, settings (versioned, §3.3), db, audit, idempotency,
│           │                   policy guard (§5.1), lifecycle engine (§11), files, errors
│           ├── modules/        one folder per §16.3 module:
│           │   identity/  organizations/  aggregator-onboarding/  collections/
│           │   inventory/  marketplace/  dealpass/  settlements/  commission/
│           │   disputes/  compliance/  notifications/  admin/  audit/  reporting/
│           │   academy/  academy-payments/          (Release B; empty stubs in A)
│           └── main.ts, main.worker.ts
├── packages/
│   ├── shared/                 Zod schemas, enums, state machines from §11, money (paise) and kg utilities
│   └── config/                 shared tsconfig, ESLint (incl. module boundary rules), Prettier
├── prisma/                     schema.prisma (from §12), migrations, SQL for triggers, CHECKs and functions
├── infra/
│   ├── local/                  docker-compose: Postgres 16, MinIO, MailHog
│   └── cloud/                  provider-neutral IaC placeholder; nothing provider-specific until CORP-04
├── tests/
│   ├── e2e/                    Playwright
│   └── generated/              transition tests generated from the §11 tables
├── docs/
│   ├── traceability.md         requirement (v3.2 §) → code → test ID
│   ├── decisions/              ADRs (technical decisions inside v3.2's freedom)
│   ├── deviations.md           anything that departs from v3.2, with approval status
│   ├── progress.md             done, in progress, blocked
│   └── v3.2-baseline.md        copy of the canonical baseline (read-only)
├── .github/workflows/ci.yml
├── .env.example
└── README.md
```

## 4. Technology and tooling (all from v3.2 §16)

| Area | Choice | v3.2 source |
|---|---|---|
| Language | TypeScript strict, Node 20 LTS, pnpm workspaces | §16.1 |
| Web | Next.js App Router, Tailwind, shadcn/ui, TanStack Query, React Hook Form + Zod | §16.1 |
| API | NestJS, Prisma, Zod-validated DTOs | §16.1 |
| Database | PostgreSQL 16; append-only tables via triggers and grants; CHECKs from §12 | §0.2, §12 |
| Jobs | pg-boss in Postgres; worker entry point | §16.9 |
| Files | S3-compatible API (MinIO locally); provider bucket later | §16.1 |
| Auth | Own auth: sessions, refresh rotation, staff TOTP | §16.5 |
| Lint and format | ESLint with `eslint-plugin-boundaries` (the §16.3 "must not" rules), Prettier | §16.3 |
| Tests | Vitest (unit), Supertest + real Postgres (integration), Playwright (e2e), generated lifecycle tests | §20.1 |
| CI | GitHub Actions: typecheck, lint, unit, integration (Postgres service), `npm audit`, gitleaks, build | §16.11 |

**Hosting-dependent work stays configurable (CORP-04).** The code only talks to Postgres, an S3-compatible store, SMTP and environment variables. Nothing is bound to a cloud provider until CORP-04 is verified.

## 5. Safety boundaries built into the code

These follow your instructions and v3.2 guardrails 9–12.
- **Environment guard.** `APP_ENV` must be `local`, `test` or `staging`. The app refuses to start with `production` until a later, approved change adds it.
- **No real data.** Seed and fixture data is synthetic, with fake PAN and GSTIN values in an invalid range. CI never holds real data.
- **No payments.** Razorpay isn't in Release A. The Release B module stays an empty stub, so no gateway keys exist anywhere.
- **No deploys.** There's no production pipeline. There will be no staging deploy either until a provider passes CORP-04.
- **Go-live flags.** These check `release_gate_signoffs` (GATE-01 to GATE-03) from the first version of the settings service.

## 6. Traceability and tracking

- **`docs/traceability.md`** has one row per requirement: v3.2 section → module or file → test IDs (§20) → status. It's updated in the same pull request as the code.
- **Before each module**, a short "requirements map" is added to the same file. It lists:
  - the v3.2 sections it implements
  - its tables (§12)
  - its endpoints (§13)
  - its permissions (§5.8)
  - its lifecycles (§11)
  - its tests (§20)
  - its dependencies on other modules
- **Deviations.** Anything that departs from v3.2, including an ambiguity I have to resolve, goes into `docs/deviations.md` as **proposed**. It's implemented only after your approval.
- **Progress reports.** At each milestone you get:
  - what works, demonstrated with a test run
  - test results by ID
  - open blockers
  - deviations awaiting your decision

## 7. Release A milestones

The milestones follow the v3.2 §19.3 sequence and its exit criteria. The day figures are targets for 3 developers + QA (§19.2). Here, one developer (me) works through the sequence in order, so elapsed time will be longer, and the milestones mark progress, not dates.

| Milestone | Scope (v3.2 §19.3) | Exit criterion | Gate before it starts |
|---|---|---|---|
| **M0 Foundation** | Repo, CI, local env, Prisma schema for the foundation tables, lifecycle engine skeleton, auth with staff TOTP, sessions, policy guard, audit (append-only), idempotency, versioned settings, admin_actions lifecycle (§11.19), eligibility service, staff_conflicts, escalation job, gate sign-offs | CI green; foundation tests (auth, lockout, cross-tenant scaffold, MC-01 to MC-07, ADM-01 to ADM-03, SET-01, SET-02) pass | **Your answer to §1** |
| **M1 Organizations** | Orgs, checklists, documents, files, verification, PAN/GSTIN rules, founding exceptions | Org verified end to end; ORG-01, ORG-02 | v3.2 signed + G0 |
| **M2 Collections → A-M1** | Collection requests through records, confirmations, disputes, corrections, B25 window, disposal CSV | **A-M1: collection end to end** | M1 |
| **M3 Inventory** | Lots, movements, receive, adjustments, quarantine, correction movements, collection losses, notices | No negative stock (proven by test); XLOT tests | M2 |
| **M4 DealPass → A-M2** | Offers, deals, determinations (D1–D4), claim windows, waivers, completion (B27), commission ledger, accrual, invoices, credit notes | **A-M2: deal end to end** to `quantity_final` with accrual | M3 |
| **M5 Commission finance** | Payments, verification, allocations, reversals, credit refunds, internal obligations, B9 cumulative check with the audit fields | FIN-01 to FIN-26, MC-08, INT-01 | M4 |
| **M6 Disputes → A-M3** | Disputes with appeal, resolution execution, SLA and evidence-overdue jobs | **A-M3: dispute → determination → ledger** | M5 |
| **M7 Freeze** | Reports, settings UI, integrity job complete, security pass | Feature freeze; zero open P0; R1–R5 and D2 green | M6 |

Staging deploy, UAT with real participants (G1) and production (G2) aren't in this plan. They wait for CORP-04, G1 and G2.

### M0 breakdown (first milestone)

1. Monorepo skeleton, pnpm workspaces, shared tsconfig, ESLint (with module boundaries), Prettier, Husky pre-commit.
2. Docker Compose (Postgres 16, MinIO, MailHog); `.env.example`; README with setup steps.
3. CI workflow (typecheck, lint, unit, integration with Postgres, audit, gitleaks, build).
4. Prisma baseline:
   - the foundation tables: users, sessions, roles, permissions, audit_logs, idempotency keys, system_settings and versions, admin_actions, staff_conflicts, release_gate_signoffs
   - the append-only triggers
5. Platform services:
   - config and the environment guard
   - the error format
   - the audit writer
   - idempotency middleware
   - the policy guard (§5.1 order of checks)
   - the lifecycle engine, which reads the §11 tables from `packages/shared`
   - the transition-test generator
6. Identity: register, verify email, login, refresh rotation, logout, staff TOTP, lockout, rate limits.
7. Admin framework:
   - admin_actions create, approve and reject, with eligibility (§5.4), conflicts (§5.5) and 2FA re-authentication
   - the escalation and expiry job (§11.19)
   - gate sign-offs, plus go-live flag checks
8. Versioned settings service with effective dates and stamping helpers (§3.3).
9. `docs/traceability.md` seeded for M0. Progress report with test results.
