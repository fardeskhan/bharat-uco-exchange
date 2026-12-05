# Backup and restore runbook

Bharat UCO Exchange, operated by COSMY Group. Spec: v3.2 §19.6 (day 13 "backup restore drill", quality gate "Restore drill passed"), §21.
Status: **drilled locally on 1 December 2026** (`planning/reports/restore-drill-2026-12-01.md`). There is no production. Staging backups depend on the hosting provider; production must use the single approved Mumbai-region provider (B23 / AUD-02), which is not yet chosen.

## 1. What must be recoverable

| Data | Where | How it is protected |
|---|---|---|
| PostgreSQL database (every business record, ledgers, audit log, settings versions) | Managed PostgreSQL 16 | Provider point-in-time recovery (PITR) plus a daily logical dump (`pg_dump -Fc`) kept outside the provider |
| Uploaded files (KYC, evidence) | S3-compatible object storage | Bucket versioning plus a replicated copy; files are referenced by id and SHA-256 in the database |
| pg-boss job schema | Same database (`pgboss` schema) | Recreated by `database/scripts/install-pgboss.js` after a restore if missing |
| Secrets (JWT keys, Resend, MSG91, Turnstile) | Hosting secret store | Never in backups; re-entered from the secret manager |

Targets (RECOMMENDED, pending COSMY Group approval): RPO ≤ 24 h from the logical dump (≤ 5 min with PITR), RTO ≤ 4 h.

## 2. Backup

1. Use PITR on the managed database (retention ≥ 7 days).
2. Run the daily logical dump as the **owner** role: `pg_dump -Fc -d <db> -f ucoex-<date>.dump`. Record its SHA-256. Copy it to a separate, access-controlled bucket in the same approved region. Encrypt it at rest. Keep it for 35 days.
3. Run a weekly restore drill (§3) and keep its JSON summary as evidence.

## 3. Restore drill (repeatable)

`ops/restore-drill.ps1` runs it end to end against the local Docker Postgres (or any non-production database reachable through `docker exec`):

1. `pg_dump -Fc` of the source, with a SHA-256.
2. `pg_restore --exit-on-error` into a NEW database `ucoex_restore_drill_<timestamp>`.
3. Verification on the restored copy:
   - the same applied Prisma migrations;
   - the same row count in every public table;
   - R1 obligation balance equals the ledger;
   - D1 one determination chain per deal;
   - D2 the deal's current determination is the tip, and its cached quantity matches;
   - D3 every live accrual is on the current determination;
   - inventory mass balance;
   - append-only and guard triggers present;
   - grants to `ucoex_app` present.
4. The throwaway database and the dump inside the container are removed. A JSON summary is written to `planning/reports/drills/`.

It refuses a database whose name contains `prod`, and it never prints credentials.

## 4. Real restore (incident)

1. Declare the incident and freeze writes: scale the API and the worker to zero.
2. Restore to a NEW database: PITR to the chosen time, or `pg_restore` of the latest verified dump. Never overwrite the damaged database; keep it for investigation.
3. Run the §3 verification queries against the new database. Then run the integrity job once (`integrity-nightly`, or `IntegrityService.run()`). Every check must be zero.
4. If missing, run `node database/scripts/install-pgboss.js <owner-url>`. Confirm `prisma migrate status` shows no pending migration.
5. Point `DATABASE_URL` (app role) and `DATABASE_OWNER_URL` at the new database. Start the API, then the worker. Check `/health/ready`.
6. Reconcile the gap between the restore point and the incident. External facts (bank receipts, e-mails sent) are re-entered from their sources through the normal maker-checker flows, never by editing tables.
7. Write the incident report with times, data loss window and evidence.

## 5. Never

- Never run `prisma migrate reset` against any shared database.
- Never restore over the live database.
- Never edit append-only tables to "fix" data after a restore: corrections are new entries through the application.
