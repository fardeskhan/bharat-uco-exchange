# Bharat UCO Exchange

B2B operating platform for used cooking oil (UCO) collection, aggregation, trading, and related operations.

**Legal entity:** COSMY Group  
**Product:** Bharat UCO Exchange  
**Legacy name:** COSMY UCO Exchange (UCOEX). Branding rules and the legacy identifiers that keep the old name: `docs/branding.md`.

## Repository status

This repository is the home for Bharat UCO Exchange. It was created separately from `cosmy-bos`; that is a distinct COSMY ERP/BOS codebase and is not copied here.

The UCOEX application source was imported **with its full Git history** on 18 November 2026, by merging the UCOEX history (which contains the reviewed M4 commits `cddd262`, `9406588`, `ff5f5eb` and `7447e5f`) with this repository's initial history. Nothing was rewritten. The provenance record, including the verification performed, is [docs/governance/source-import.md](docs/governance/source-import.md).

**Local development only.** No cloud environment exists until a hosting provider passes CORP-04. No real participant data may be used anywhere until G1 is signed. `APP_ENV=production` refuses to start.

## Canonical specification

- [cosmy-master-plan-v3.2.md](cosmy-master-plan-v3.2.md) (repository root) is the exact committed v3.2 source (`48c43bc`, blob `70d796a`, 3,063 lines). Code comments, planning documents and review references cite it.
- [docs/spec/cosmy-master-plan-v3.2.md](docs/spec/cosmy-master-plan-v3.2.md) is the copy added when this repository was initialised. Its content is identical except that it lacks the final empty line (see the import record). Nothing in the code may contradict the specification without a recorded, approved amendment.

## Architecture constraints

- Modular monolith: Next.js frontend, NestJS API, PostgreSQL 16, `pg-boss` for durable background jobs, private object storage.
- Mumbai cloud region target; provider selection/verification remains an open decision.
- Organisation-level authorization; cross-organisation resource access must not disclose existence.
- Financial ledgers are append-only; corrections use reversals or superseding entries.
- Quantities use `NUMERIC(14,3)` kilograms; monetary amounts use integer paise.
- COSMY Group does not hold, route, escrow, or wallet buyer-seller UCO settlement funds.
- Separate financial flows: Academy gateway receipts, buyer-seller direct settlement, and COSMY Group commission.
- DealPass contact reveal requires both organisation owners to accept the same current version/hash.
- No automatic collection confirmation, reservation release, dispute decision, or rejection of late evidence.
- Versioned/effective-dated settings require maker-checker.
- G0–G3 release gates must not be bypassed.

## Current delivery governance

- M4 Increment 1: reviewed, but not accepted. Open findings stay visible.
- M4 Increment 2: development authorised by the product owner on 18 November 2026; target 24 November 2026.
- Acceptance findings and stability gates remain visible; deadline pressure does not waive security, financial integrity, or release gates.
- Planning and governance: [planning/](planning/README.md), including the [authorisation record](planning/authorisation-record.md), [gate register](planning/gate-register.md), [task board](planning/task-board.md) and [daily reports](planning/reports/).

## Layout

```
apps/api        NestJS modular monolith (REST, /api/v1)
apps/web        Next.js App Router web app
packages/shared money (paise) and kg utilities, commission calculation, permission codes
database        Prisma schema, migrations (including raw-SQL controls), generated client
infrastructure  local Docker Compose (Postgres 16; SeaweedFS and MailHog behind profiles)
planning        specification review, gates, decisions, task board, reports
docs            specification copy and governance records
```

## Local setup (Windows, macOS or Linux)

Requirements: **Node 22 LTS** (see `.nvmrc`; `engines` allows `>=22.12 <23`), pnpm via corepack, Docker.

Install Node 22 LTS with your usual tool (the official installer from nodejs.org, `nvm-windows`, `fnm`, `nvm` or `volta`), then
check `node --version` prints `v22.x`. **Do not use Node 24 for this project yet:** in controlled testing on Windows, Node 24.15.0
had native process aborts (0xC0000409) in 5 of 12 full API test runs, against 0 of 12 on Node 22.23.5 under otherwise
identical conditions (IMPL-17, `planning/reports/impl-17-remediation.md`). Node 22 is therefore the supported runtime. The API test setup refuses any other major version; set
`UCOEX_ALLOW_UNSUPPORTED_NODE=1` only to reproduce that problem, never for real verification. CI uses Node 22.

```bash
corepack enable
pnpm install
cp .env.example .env
```

Then fill `FIELD_ENCRYPTION_KEY` and `IDENTIFIER_HASH_PEPPER` in `.env` with 32 random bytes each, base64-encoded (for example `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`).

```bash
pnpm db:up
docker compose -f infrastructure/environments/local/docker-compose.yml --profile files up -d s3
pnpm --filter @ucoex/database generate
pnpm db:migrate
pnpm --filter @ucoex/shared build
pnpm --filter @ucoex/database jobs:install          # pg-boss schema + queues, as the owner role
pnpm --filter @ucoex/api build && pnpm --filter @ucoex/api start
node apps/api/dist/worker.js                        # background jobs (separate process)
pnpm --filter @ucoex/web build && pnpm --filter @ucoex/web start
```

The first COSMY Group staff role must be bootstrapped locally (every later grant goes through maker-checker):

```bash
node database/scripts/bootstrap-staff.js <verified-user-email> super_admin
```

Local object storage is SeaweedFS (S3 API), because MinIO no longer publishes public images. Production uses the hosting provider's in-region object storage (B23, CORP-04).

The API listens on http://localhost:4000/api/v1 and the web app on http://localhost:3000. In `local` mode, emails aren't sent: the API logs them (look for `[capture]`), including the email-verification token.

## Tests

```bash
pnpm --filter @ucoex/shared test   # unit: money, commission golden tests (M-01, M-11), property test (M-02)
pnpm --filter @ucoex/api test      # integration against real PostgreSQL 16 (ucoex_test)
```

Integration tests connect as the restricted `ucoex_app` role, so database-level controls (append-only tables, write-once fields, CHECK constraints) are tested for real. Each run creates its own throwaway database (`ucoex_run_*`), migrates it, installs pg-boss, and drops it at the end. The S3 container must be running for the file tests.

## Database roles

| Role | Used by | Rights |
|---|---|---|
| `ucoex_owner` | migrations | owns the schema |
| `ucoex_app` | the API | no UPDATE/DELETE on append-only tables; read-only catalogues; no access to migration metadata |

## Rules that bind every change

See v3.2 §19.9 (implementation guardrails). In short: three money categories never mix; integer paise and `NUMERIC(14,3)` kg; append-only ledgers; server-side org authorization on every endpoint; maker-checker for sensitive actions; no automatic decisions because a deadline passed; synthetic data only in development and CI.

## Security

Do not commit secrets, production credentials, customer data, private keys, database dumps, or real participant evidence. Use synthetic fixtures and environment-variable templates.
