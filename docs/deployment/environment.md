# Environments, configuration and deployment

Status, 30 November 2026: this describes the **staging** deployment with **synthetic data only**. Production is refused by the API (`APP_ENV` accepts only `local`, `test` and `staging`) until G2 is signed. Spec v3.2 B23 and CORP-04 require production on one verified provider in the Mumbai region; the current staging hosts (Vercel, Render, Supabase) are not that, and must not hold real participant data. Nothing here authorises real data, a production deployment or a release-gate bypass.

## 1. Environments

| Environment | Purpose | Data | Mail | Where |
|---|---|---|---|---|
| local | Development | Synthetic (seed scripts) | `capture`: nothing sent, links in the API log | Docker Postgres and SeaweedFS (`infrastructure/environments/local`) |
| test | Automated tests | Throwaway database per run | `capture` (one test file uses a local stand-in for the Resend API) | Created and dropped by `apps/api/test/global-setup.ts` |
| staging | Shared testing and demonstrations | **Synthetic only** | `resend` | Web on Vercel, API and worker on Render, Postgres and storage on Supabase |
| production | Not authorised | — | — | Refused by the API config guard |

## 2. Variables

### API and worker (Render). The same variables serve both processes.

| Variable | Secret | Required | Purpose |
|---|---|---|---|
| `APP_ENV` | no | yes | `local`, `test` or `staging`. Anything else (including `production`) stops the process |
| `API_PORT` | no | no (4000) | Listen port. Render routes traffic to its `PORT` (10000 by default), so set `API_PORT` to the same value |
| `WEB_ORIGIN` | no | yes | The web app origin. Used for CORS and for links in e-mails, so it must be the public web URL, e.g. `https://bharatucoex.vercel.app` |
| `DATABASE_URL` | **yes** | yes | Connection string for the restricted application role `ucoex_app` |
| `DATABASE_OWNER_URL` | **yes** | migrations only | Owner role, used only by `migrate:deploy` and `install-pgboss.js`. Do not give it to the running API |
| `FIELD_ENCRYPTION_KEY` | **yes** | yes | 32 random bytes, base64 (AES-256-GCM field encryption, also the notification outbox). Never rotate without a re-encryption plan |
| `IDENTIFIER_HASH_PEPPER` | **yes** | yes | 32 random bytes, base64 (PAN and identifier hashing). Changing it breaks duplicate detection |
| `JWT_PRIVATE_KEY_PEM` / `JWT_PUBLIC_KEY_PEM` | **private key yes** | staging yes | Ed25519 PEM pair for access tokens. Staging refuses to start without them |
| `ENFORCE_COUNSEL_CONFIRMATION` | no | staging must be `true` | Verification requires counsel-confirmed checklists. Staging refuses `false` |
| `MAIL_MODE` | no | yes | `capture` or `resend`. The old value `smtp` is refused: it never had a transport and silently dropped mail |
| `MAIL_FROM` | no | with `resend` | Sender on a domain verified in Resend, e.g. `Bharat UCO Exchange <no-reply@mail.your-domain.in>`. `.local`, `.test` and `.example` are refused |
| `MAIL_REPLY_TO` | no | no | Optional reply-to address |
| `RESEND_API_KEY` | **yes** | with `resend` | Resend API key with "sending access" only. Only on the API and worker; never in the web app |
| `RESEND_API_URL` | no | no | Defaults to `https://api.resend.com`; must be https outside tests |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET_PREFIX`, `S3_FORCE_PATH_STYLE` | no | yes | Private object storage (Supabase S3-compatible endpoint on staging). Buckets must be private |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY` | **yes** | yes | Storage credentials (Supabase S3 access keys) |
| `RATE_LIMIT_AUTH_PER_MIN`, `RATE_LIMIT_USER_PER_MIN` | no | no (10, 300) | Rate limits. Do not raise them to work around a test |

### Web (Vercel)

| Variable | Secret | Purpose |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | no (public by design) | The API base URL including `/api/v1`, e.g. `https://bharat-uco-exchange-api-staging.onrender.com/api/v1`. Inlined at build time, so change it and rebuild. Without it, a deployed page refuses to call any API (it no longer falls back to localhost) |

Only `NEXT_PUBLIC_*` values reach the browser. Never put a database URL, key or secret into a `NEXT_PUBLIC_` variable.

Secrets live in the hosting platforms' secret settings, never in the repository. Local files holding staging secrets (`.staging-secrets.txt`, `.staging-secrets-render.txt`) are listed in `.gitignore` and must never be committed. Check a new file with `git check-ignore -v <file>` before relying on it.

## 3. E-mail delivery with Resend

1. In Resend, add a sending domain you control (for example `mail.your-domain.in`) and publish the SPF, DKIM and (recommended) DMARC records Resend shows. Wait until the domain shows "Verified". `onboarding@resend.dev` is a sandbox sender, delivers only to the account owner, and is not acceptable for participants.
2. Create an API key with **sending access** for that domain.
3. On Render, for both the API and the worker, set:
   - `MAIL_MODE=resend`
   - `RESEND_API_KEY=<key>`
   - `MAIL_FROM="Bharat UCO Exchange <no-reply@mail.your-domain.in>"`
   - `WEB_ORIGIN=<the public web URL>`
4. Deploy, then register a synthetic account on staging and confirm that the verification e-mail arrives and its link verifies the account.

How it works:
- Every message is written to `notifications` (recipient and payload encrypted) and delivered at once.
- Transient failures are retried by the worker's `send-notification-email` job: after 1 minute, 5 minutes, 15 minutes, 1 hour and 3 hours, then the message is marked `failed`. Transient means network errors, timeouts, 429, 5xx, and 401/403 key problems.
- Permanent rejections (400, 404, 422) fail at once.
- A message is `sent` only when Resend returns its id.
- The notification id is Resend's `Idempotency-Key`, so a retry is never delivered twice.
- **The worker must be running for retries.** The first attempt happens in the API.

Monitoring query (owner role):

```sql
SELECT type, status, count(*) FROM notifications WHERE created_at > now() - interval '1 day' GROUP BY 1, 2 ORDER BY 1, 2;
```

Resend processes e-mail addresses outside India, so it is a sub-processor that needs CORP-04-style verification before any real participant data.

## 4. Database migrations (Supabase staging)

Migrations are additive and run as the owner role. Never run `prisma migrate reset` or `migrate dev` against staging.

```powershell
$env:DATABASE_OWNER_URL = '<owner connection string, from the secret store>'
pnpm --filter @ucoex/database migrate:deploy
node database/scripts/install-pgboss.js
```

`install-pgboss.js` creates any new job queue (this change adds `send-notification-email`). Every migration ends with `SELECT ucoex_apply_grants();`, which re-applies the restricted grants for `ucoex_app`.

Before migrating staging, take a backup (Supabase dashboard → Database → Backups, or `pg_dump` with the owner URL to an encrypted location).

## 5. Deploying staging

1. CI green on the commit (GitHub Actions `build-test` and `secrets-scan`).
2. Back up the database, then run the migrations and the pg-boss install (§4).
3. Render API service:
   - Build: `pnpm install --frozen-lockfile && pnpm --filter @ucoex/database generate && pnpm --filter @ucoex/shared build && pnpm --filter @ucoex/api build`
   - Start: `node apps/api/dist/main.js`
   - Health check path: `/api/v1/health/ready`
4. Render worker (background worker, same build): start command `node apps/api/dist/worker.js`.
5. Vercel: root `apps/web`, with `NEXT_PUBLIC_API_URL` set for the environment; redeploy after changing it.

### Verifying a deployment

| Check | Expected |
|---|---|
| `GET /api/v1/health` | 200 `{"status":"ok"}` |
| `GET /api/v1/health/ready` | 200, `checks.database = ok`, `checks.mail_mode = resend` |
| Register a synthetic account | Verification e-mail arrives; link verifies; sign-in works |
| `notifications` | Rows `sent`, none stuck in `queued` with past `next_attempt_at` while the worker runs |
| Web | No requests to `localhost` in the browser's network panel |

## 6. Rollback

- **Application:** redeploy the previous successful build in Render and Vercel. Configuration is backward compatible except `MAIL_MODE=smtp`, which the new API refuses; use `capture` or `resend`.
- **Database:** migrations are additive. The notifications migration adds a table and re-states the grant function. It can stay in place when the application is rolled back. Do not drop tables on staging without explicit authorisation; restore from the pre-migration backup only if data is damaged.

## 7. Backups and recovery

Supabase takes daily backups on paid plans. Point-in-time recovery is an add-on. Before any pilot, run a **restore drill**: restore the latest backup into a separate project, run `migrate:deploy` and `/health/ready` against it, and record the time taken. Spec §19.5 requires a passed restore drill before the quality and security gate. It has not been run.

## 8. What is not covered here

- Error monitoring service (none integrated). Logs go to the platform's log stream; mail logs are JSON lines with event names (`mail.sent`, `mail.retry_scheduled`, `mail.failed`).
- Malware scanning of uploads (not integrated).
- Production hosting (B23, CORP-04, G2).
