# COSMY UCO Exchange (UCOEX)

A controlled B2B operating platform for used cooking oil in Maharashtra: collections, inventory, DealPass, commission and compliance.

- **Canonical specification:** [cosmy-master-plan-v3.2.md](cosmy-master-plan-v3.2.md). Nothing in the code may contradict it without a recorded, approved amendment.
- **Planning and governance:** [planning/](planning/README.md), including the [authorisation record](planning/authorisation-record.md), [gate register](planning/gate-register.md), [task board](planning/task-board.md) and [daily reports](planning/reports/).

## Status

Release A, Milestone 0 (foundation) in progress. **Local development only.** No cloud environment exists until a hosting provider passes CORP-04. No real participant data may be used anywhere until G1 is signed. `APP_ENV=production` refuses to start.

## Layout

```
apps/api        NestJS modular monolith (REST, /api/v1)
apps/web        Next.js App Router web app
packages/shared money (paise) and kg utilities, commission calculation, permission codes
database        Prisma schema, migrations (including raw-SQL controls), generated client
infrastructure  local Docker Compose (Postgres 16; MinIO and MailHog behind profiles)
planning        specification review, gates, decisions, task board, reports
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

The first COSMY staff role must be bootstrapped locally (every later grant goes through maker-checker):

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
