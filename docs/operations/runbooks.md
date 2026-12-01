# Operations runbooks

For staging (synthetic data) now, and for production once B23 hosting and the gates are signed. Each runbook gives the signal, the checks, and the action. Every manual correction goes through the application, with maker-checker where §5.4 requires it. **Never edit tables directly.**

## 1. Integrity flag: `ledger_reconciliation` or `determination_integrity` (high)

- **Signal:** the nightly `commission-reconciliation` or `integrity-nightly` job raised a fraud flag. Admin Console → Finance → Reconciliation shows failures; `GET /admin/reports/integrity/status`.
- **Check:**
  1. Open the flag's resource (obligation, payment, allocation or deal).
  2. Compare `GET /admin/reports/commission-reconciliation` before and after the latest deploy.
  3. Search the audit log for the resource id.
- **Act:**
  - Never "fix" balances in SQL.
  - If a correction is needed, propose the correcting entry (commission correction, allocation reversal) through Finance maker-checker.
  - If the cause is a code defect, stop the worker, fix, deploy, and re-run the job.
  - Dismiss the flag with a reason only after the next run is clean.

## 2. Academy payment mismatch (`academy_payment_mismatch`)

- **Signal:** order in `mismatch_review`; the student has no access.
- **Check:**
  1. Gateway dashboard (Academy account): the payment amount, currency, order id and `notes.purpose`.
  2. `POST /admin/academy/payments/{id}/reconcile` to re-fetch.
- **Act:**
  - If the amount was in fact right (for example gateway rounding): `resolve-mismatch` (Finance maker, Super Admin or second Finance checker).
  - Otherwise: refund through `POST /admin/academy/refunds` (maker-checker).

## 3. Academy refund stuck in `processing` for more than 7 days

- **Signal:** `academy-refund-dispatch` reports `processing_over_7_days`.
- **Check:** the gateway refund status (`gateway_refund_id`).
- **Act:**
  - If the gateway failed, the webhook moves the refund to `failed`. Then either retry (`POST /admin/academy/refunds/{id}/retry`, same idempotency key) or cancel by maker-checker, which restores access.

## 4. Webhook signature failures or `ignored` events

- **Signal:** `gateway_webhook_events.process_status = failed` with "signature invalid", or a `gateway_event_unknown_purpose` flag.
- **Act:**
  1. Confirm the webhook secret and URL on the Academy account only.
  2. Never relax the signature check.
  3. Reconciliation (every 15 min) applies missed captures by fetching from the gateway.

## 5. Dispute SLA breached (`dispute_sla_breached`)

- **Signal:** flag plus `sla_breached_at` on the dispute.
- **Act:**
  1. A Super Admin reassigns or claims it.
  2. Nothing is decided for lateness (AUD-03, P-05).
  3. If the party asked missed its response window, its obligation hold is already lifted; the resolution still needs evidence and maker-checker.

## 6. E-mail or SMS not delivered

- **Signal:** `mail.failed` or `sms.failed` in the logs; notifications with `attempts_exhausted`.
- **Act:**
  1. Check the provider dashboards (Resend, MSG91), the domain or DLT status, and the API keys in the secret store.
  2. The outbox retries automatically.
  3. Never paste codes or tokens into tickets.

## 7. Database restore

Follow `docs/operations/backup-restore.md`. Restore to a new database, verify with the drill queries, then point the services at it; never restore over the live database. Afterwards run `integrity-nightly` once.

## 8. Deploying a release (staging)

1. CI green on the commit.
2. Apply migrations as the owner: `pnpm db:migrate`, then `node database/scripts/install-pgboss.js <owner-url>`.
3. Deploy the API, the worker, then the web.
4. Check `/api/v1/health/ready`.
5. Smoke test: sign-in, a report, the Academy catalogue.

Production is refused by the API configuration until G2 / G3 and B23. A deployment needs its own authorization.

## 9. Security incident

1. Revoke sessions: rotate the JWT keys (all sessions end), and rotate provider keys in their dashboards.
2. Freeze affected org or capability states with a reason.
3. Export the relevant audit log (`GET /admin/audit-logs/export.csv`; the export is itself logged).
4. Preserve the database by snapshot, not by edits.
5. Notify COSMY Group's DPO and counsel. Report to CERT-In within the legal timeline if applicable (counsel to confirm).
