# Hosting architecture and deployment runbook — Mumbai region (B23)

Status, 1 December 2026. **Nothing here is deployed.** Spec v3.2 B23 and CORP-04 require production on **one** approved provider in the
Mumbai region (`ap-south-1` or equivalent). The provider is **not yet chosen** (a COSMY Group decision), so this document and
`infrastructure/environments/mumbai/` are provider-neutral. Render, Vercel and Supabase (the interim synthetic-data staging in
`environment.md`) are **not** the production architecture and must never hold real participant data.

Every step below that changes a shared environment needs its own authorisation: deploying to staging, applying staging migrations,
and anything in production (refused by the API itself until G2: `APP_ENV=production` stops the process).

## 1. Architecture

| Component | What runs | Where (same provider, Mumbai region) | Notes |
|---|---|---|---|
| TLS proxy | Caddy 2.8 (`infrastructure/environments/mumbai/Caddyfile`) | VM or container service | Automatic certificates for the web and API hosts; HSTS; JSON access logs; 2 MB request cap |
| Web | `bharat-uco-web` image (`apps/web/Dockerfile`), Next.js | Same VM / service | `NEXT_PUBLIC_API_URL` is compiled in; the CSP `connect-src` follows it |
| API | `bharat-uco-api` image, `node apps/api/dist/main.js` | Same VM / service | Stateless; horizontal scale possible (rate limits and idempotency are in Postgres). `TRUST_PROXY_HOPS=1` |
| Worker | Same image, `node apps/api/dist/worker.js` | Same VM / service | Exactly **one** instance per environment is enough; pg-boss jobs are safe with more, but schedules are created once |
| Database | Managed PostgreSQL 16 | Provider's managed service | Encryption at rest, automated daily backups, **point-in-time recovery**, private network only, TLS (`sslmode=require`) |
| Object storage | S3-compatible private buckets | Provider's object storage | Server-side encryption, no public access, versioning on, lifecycle per retention policy |
| Secrets | Provider secret manager | — | Written to `/etc/bharat-uco/staging.env` (0600) and `migrate.env` (owner URL only) at deploy time; never in images, Git or logs |
| E-mail / SMS / CAPTCHA / payments | Resend, MSG91 (DLT), Turnstile, Razorpay | External | All OFF or `capture` until each provider is configured **and approved** (§7) |

Connection pooling: Prisma keeps up to `connection_limit` connections per process (template: 10); pg-boss keeps its own pool
(about 10). API + worker ≈ 30 connections; size the managed database for at least 3× that. If the provider puts PgBouncer in front,
use **session** pooling for the worker (pg-boss uses advisory locks and LISTEN) and add `pgbouncer=true` to the API's `DATABASE_URL`
only with transaction pooling.

## 2. Build (CI)

Images are built from a reviewed, tagged commit — never from a developer machine — and referenced by git SHA or digest:

```
docker build -f apps/api/Dockerfile -t <registry>/bharat-uco-api:<git-sha> .
docker build -f apps/web/Dockerfile --build-arg NEXT_PUBLIC_API_URL=https://api.<staging-host> -t <registry>/bharat-uco-web:<git-sha> .
```

`.dockerignore` keeps `.env*`, secret files, planning material and local build output out of the build context. Both images run as
the unprivileged `node` user under `tini`; the compose file adds a read-only root filesystem, `no-new-privileges` and drops all
Linux capabilities. CI builds both images on every push (job `container-images`, no push to a registry).

## 3. First staging deployment (after authorisation)

1. Provision, in one Mumbai-region account: a VM (2 vCPU / 4 GB is enough for synthetic staging), managed Postgres 16, private
   object storage, a secret manager, and DNS for `staging.<domain>` and `api.staging.<domain>`.
2. Database roles: run `infrastructure/environments/local/postgres-init/01-roles.sql` (adapted to the provider) to create the owner
   role and the restricted `ucoex_app` role. The application only ever connects as `ucoex_app`.
3. Buckets: `<S3_BUCKET_PREFIX>-kyc`, `-evidence`, `-academy`, `-certificates`, private, encrypted, with the CORS rule from
   `infrastructure/environments/local/s3-config.json` limited to the staging web origin (browser uploads use pre-signed PUTs).
4. Secrets: generate `FIELD_ENCRYPTION_KEY`, `IDENTIFIER_HASH_PEPPER` (32 random bytes each, base64) and an Ed25519 JWT key pair in the
   secret manager. Record that they exist, never their values. Write `staging.env` from `staging.env.example`, and `migrate.env`.
5. Copy `docker-compose.yml` and `Caddyfile` to `/opt/bharat-uco/` on the VM. Set `API_IMAGE` and `WEB_IMAGE` to the release SHA.
6. Migrations and queues (owner role, one-off): `docker compose --env-file /etc/bharat-uco/staging.env --profile release run --rm migrate`.
   This runs `prisma migrate deploy` (all migrations in `database/prisma/migrations`, in filename order, each once, recorded in
   `_prisma_migrations`) and then `install-pgboss.js` (creates the job queues as the owner).
7. Start: `docker compose --env-file /etc/bharat-uco/staging.env up -d api worker web proxy`.
8. Verify: `GET https://api.<host>/api/v1/health` → 200; `GET /api/v1/health/ready` → 200 with `database: ok`; the web loads over
   HTTPS; the worker log shows `worker started` and the scheduled queues; sign in with a synthetic account; check the response
   headers (HSTS, `X-Frame-Options`, CSP) and that `X-Request-Id` appears in the API log for the same request.

## 4. Each release

1. CI green on the release commit (build-test, secrets-scan, container-images).
2. **Backup first:** trigger an on-demand provider snapshot (in addition to PITR) and note its id in the change record.
3. Migrations (step 6 above). All migrations in this repository are **additive** (new tables, columns with defaults, new
   constraints on new data, re-stated functions), so the previous release keeps working against the new schema.
4. Roll the services: `API_IMAGE`/`WEB_IMAGE` = new SHA, `docker compose … up -d api worker web`. Health checks gate traffic.
5. Smoke test (step 8 above) and watch the error log for 15 minutes.

## 5. Rollback

- **Application rollback** (the common case): set `API_IMAGE`/`WEB_IMAGE` back to the previous SHA and `up -d`. Safe because
  migrations are additive and the previous code ignores new columns and tables.
- **Schema rollback**: Prisma has no down migrations, and dropping columns or tables loses data, so a schema change is never
  reverted by hand. If a migration itself is wrong: (a) forward-fix with a new migration, or (b) for data damage, restore the
  pre-release snapshot or a point in time **into a new database**, verify it with the restore-drill checks, and switch
  `DATABASE_URL` (a COSMY decision, recorded; writes since the snapshot are lost and must be reconciled from the audit log).
- A failed `migrate deploy` stops at the failing migration (each runs in its own transaction where PostgreSQL allows); fix forward,
  never edit an applied migration file, never run `prisma migrate reset` against a shared database.

## 6. Backup, restore and disaster recovery

| Item | Target (proposal, pending COSMY approval) | Mechanism |
|---|---|---|
| RPO (data loss) | ≤ 15 minutes | Provider point-in-time recovery (WAL archiving) |
| RTO (time to restore) | ≤ 4 hours | Restore to a new instance + config switch (`docs/operations/backup-restore.md` §4) |
| Daily backups | 35-day retention | Provider automated backups |
| Pre-release snapshot | Kept 30 days | On-demand snapshot before each migration |
| Restore drill | Monthly and after major releases | `ops/restore-drill.ps1` (row counts, migrations, R1, D1–D3, mass balance, triggers, grants) — last local run PASSED |
| Object storage | Versioning on, same-region replication if offered | Provider |

A full-region outage is out of scope for the pilot (single region by B23); the documented recovery is a restore into a new
instance in the same region once it is available. Secrets must be recoverable from the secret manager (the field-encryption key
cannot be regenerated without losing encrypted fields).

## 7. External providers (all off until approved)

| Provider | Setting to turn on | Preconditions |
|---|---|---|
| Resend (e-mail) | `MAIL_MODE=resend` + key + `MAIL_FROM` on the verified domain | Domain ownership, SPF/DKIM/DMARC verified, sending approved by COSMY Group |
| MSG91 (SMS OTP) | `SMS_MODE=msg91` + key + DLT template id | TRAI DLT entity, sender id and OTP template registered |
| Cloudflare Turnstile | `TURNSTILE_SECRET_KEY` (API), `NEXT_PUBLIC_TURNSTILE_SITE_KEY` (web build) | Site created for the staging hostname |
| Razorpay (Academy) | `ACADEMY_GATEWAY_MODE=razorpay` + keys + webhook secret | B21 merchant activation (dedicated Academy account), counsel-approved terms and refund policy (G3-L1), G3. **Live keys are refused by the config** |

## 8. Monitoring

- Liveness `GET /api/v1/health`, readiness `GET /api/v1/health/ready` (database within 2 s) — wire both to the provider's uptime
  checks and the container restart policy.
- Logs are JSON lines on stdout with a request id; they never contain addresses, tokens, payloads or keys (`mail.*`, `sms.*`,
  `overdue_ladder.run`, job results). Ship them to the provider's log service with 90-day retention.
- Alert on: readiness failing, any `ERROR` log, `integrity-nightly` reporting failures, open high-severity fraud flags
  (`ledger_reconciliation`, `academy_settlement_mismatch`, `commission_overdue_auto_restricted`), and certificate expiry (Caddy).
- Audit history is in the database (`audit_logs`, append-only) and readable in the Admin Console audit viewer.
