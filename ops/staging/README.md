# Staging operator runbook (authorised D1-D6, existing Vercel + Render + Supabase staging)

Authority: the decision owner's authorisation of D1-D6 (synthetic data only; no production, real participant data, live payments,
real SMS/e-mail or administrator-role changes). Request: `planning/reports/staging-deployment-request-2026-12-01.md`.

**Rules:** run each step in order; paste each step's output back and wait for the go-ahead before the next. Never paste a connection
string, key or password into the chat. Stop at the first `VERDICT: STOP`, failed check or error.

## How the scripts protect the target and the credential

- **One accepted target.** `ops/staging/staging-target.psd1` names the only database the scripts will use (Supabase host, port 5432,
  user, database, project ref, approved release commit). Every script refuses to run until it is filled in, and refuses any connection
  string whose host, port, user or database differs. Local, IP-address, single-label, non-Supabase and production-labelled hosts, port
  6543 (transaction pooler) and `sslmode` other than `require`/`verify-ca`/`verify-full` are always refused. There is no bypass.
- **Server identity.** After connecting, each script checks `current_database()`, `current_user`, that `_prisma_migrations` exists,
  that both release go-live gates are `false`, that the session is SSL-encrypted, and (scripts 01-03) that read-only mode was set at
  connection start (`default_transaction_read_only=on`, source `client`).
- **Credential.** Each script asks for the connection string itself at a hidden prompt (`Read-Host -AsSecureString`). Nothing is put in
  your shell, history, files or logs. The string is parsed in memory. Throwaway `postgres` client containers get the non-secret settings
  as variables passed **by name** (`-e PGHOST`) and the password as the first line of their stdin, read by a fixed wrapper inside the
  container, so `docker inspect` never shows it. Migrations are applied with psql the same way (Prisma's engine is not used because it
  puts the URL in its process arguments). Only the pg-boss queue install (script 04) receives the URL, in its process environment.
  Nothing is passed as a command-line argument, and the variables are removed when the script ends.

## Before step 1 - fill in the target (no secret involved)

From Supabase Dashboard of the **staging** project > Project Settings > Database > Connection string (session pooler, port 5432,
recommended; or direct), copy into `ops/staging/staging-target.psd1`: `ProjectRef`, `Host`, `UrlUser` (the user exactly as in the
string), `DbUser` (the role name the server reports; for the session pooler, `UrlUser` without the `.<ProjectRef>` suffix), keep
`Database = 'postgres'` unless your string differs, and set `Configured = $true`. Paste the file (it holds no password) for review.

Needs Docker Desktop running, git, and (step 4 only) `pnpm install` done. Run from `D:\UCOEX` on the approved release commit.

## Step 1 - backup (D3)

1. Supabase Dashboard > Database > Backups: start an on-demand backup (or record the latest daily backup and PITR status). This covers
   the Supabase-managed schemas (`auth`, `storage`, ...), which the script deliberately does not dump.
2. `powershell -ExecutionPolicy Bypass -File ops\staging\01-backup.ps1 -OutDir 'D:\staging-backups'` (a folder outside the repository,
   on an encrypted disk). Enter the owner connection string at the hidden prompt.
3. Paste: the script output (identity line, file name, size, SHA-256, table count, `VERDICT: BACKUP OK`) and the Supabase backup time/id.

The script dumps the application-owned schemas `public` (all application tables and `_prisma_migrations`) and `pgboss`, checks the
`pg_dump` and `pg_restore --list` exit codes, and verifies that the archive contains the migration history and core tables with data.
It then **restores** the archive into a throwaway local container (`pg_restore --exit-on-error`; data on tmpfs, port on 127.0.0.1 only,
removed afterwards), checks that the restored migration history equals the live one and compares core row counts, and **rehearses** the
nine migrations and the pg-boss install on that restored copy with the same applier as step 4. A failed restore or rehearsal is a STOP.

## Step 2 - read-only migration check

`powershell -ExecutionPolicy Bypass -File ops\staging\02-migration-check.ps1` - paste the output. Continue only on `VERDICT: MATCH`.
It also refuses if HEAD does not contain the approved release commit or if any migration file differs from it, is modified or untracked.

## Step 3 - database security checks (S3, S4, S5)

`powershell -ExecutionPolicy Bypass -File ops\staging\03-db-security-checks.ps1` - paste the output. For S5 "MANUAL": confirm in
Dashboard > Storage that every bucket is private. Also confirm S6: Render API and worker environments contain no `DATABASE_OWNER_URL`.

## Step 4 - apply the migrations (D2), only after the go-ahead in chat

`powershell -ExecutionPolicy Bypass -File ops\staging\04-apply-migrations.ps1 -BackupFile 'D:\staging-backups\<dump file>' -BackupSha256 <sha256 from step 1>`
- paste the output (`VERDICT: MIGRATED`, 26 applied, 20 queues). It re-runs every check of steps 1-2 (target, identity, backup file
hash, repository, `MATCH`) before the first write. Each migration is applied as one transaction together with its Prisma bookkeeping
row; the first error rolls that migration back completely and stops (earlier ones stay applied and recorded). A second run is refused.
Make sure the Render build and start commands do **not** run `prisma migrate deploy` themselves.

## Step 5 - deploy (D1) and set TRUST_PROXY_HOPS (D4), only after the go-ahead in chat

Render (API web service and the background worker), Settings > Environment:
- add `TRUST_PROXY_HOPS` = `1` on both (adjusted after smoke test T6);
- confirm `MAIL_MODE=capture`, `SMS_MODE=capture`, `ACADEMY_GATEWAY_MODE=off` (or absent), `ENFORCE_COUNSEL_CONFIRMATION=true`,
  `APP_ENV=staging`; no `DATABASE_OWNER_URL`;
- confirm the Node version is 22 (>= 22.13): `NODE_VERSION=22.23.5` if Render needs it;
- worker `DATABASE_URL`: direct or session-pooler connection (not port 6543).
Then Manual Deploy > the commit named in chat (API first, then worker). Vercel: redeploy the same commit (no variable changes).
Paste: the deployed commit on each service and "Live" status.

## Step 6 - smoke tests (D6)

Run by Claude against the public URLs (T1-T4, T7, T9-T11) plus T5/T6/T8 with you (synthetic sign-ups from two networks; the
verification token from the Render API log in capture mode).

## Rollback

Render: redeploy the previous deploy of the API and the worker. Vercel: promote the previous deployment. The migrations stay (additive).
Data damage only: restore the step 1 backup into a new database first (separately authorised).

## Self-test (developers only; never touches staging)

`powershell -ExecutionPolicy Bypass -File ops\staging\tests\selftest.ps1` creates a disposable database on the local development
PostgreSQL, exercises the library functions against it directly (the staging gate is tested separately and never configured for a
local host), and drops the database afterwards.
