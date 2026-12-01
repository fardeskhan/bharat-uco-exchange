// Background job queues (v3.2 §16.9). Queues are created at install time by the owner role
// (database/scripts/install-pgboss.js); the API and worker run as the restricted app role with migrate=false.
export const JOB_QUEUES = [
  'admin-action-escalation', // hourly: escalation, expiry, external review (§11.19, P-07)
  'document-expiry-check', // daily: verified → expired when a required document expires (§11.2)
  'founding-certificate-due', // daily: B13 restriction of founding partners without a certificate (§11.3)
  'collection-confirmation-reminder', // hourly: P-02 overdue flag + reminder; never auto-confirms (C-01)
  'settlement-one-sided-flag', // daily: TM-D7 one-sided settlement claims older than 7 days → fraud flag
  'offer-expiry', // hourly: published offers past valid_until → expired (§11.12)
  'inventory-mass-balance', // nightly: lot quantities vs the movement ledger (§10.3 mass balance, O-08 inventory part)
  'deal-version-expiry', // hourly: negotiating deals whose latest version passed expires_at → expired (P-01)
  'deal-non-response', // daily: dispatch with no receipt after P-03 days → flag + non_response dispute; no status change, no accrual
  'deal-reservation-alert', // daily: accepted and not dispatched after P-09 days → flag only; never releases
  'claim-window-close', // hourly: completion check of quantity_final deals (§9.7); deadlines never accrue anything
  'send-notification-email', // every minute: retries due e-mails and recovers stale claims (§16.9); first attempt is on the event
  'commission-reconciliation', // nightly: R1–R5 (§9.8 (d), §9.12); any difference raises a high flag, nothing is auto-corrected
  'commission-overdue-ladder', // daily: B8 ladder — reminders D+0/D+7/D+15 once each; restriction at the B8 day only if enabled (seeded off)
  'dispute-deadlines', // hourly: SLA breach, evidence overdue (P-05), missed party response (P-04) — flags only, never a decision (AUD-03)
  'dispute-close', // hourly: resolved disputes past the B10 appeal window close; holds are released
  'integrity-nightly', // nightly: R1–R5, D1–D3 and mass balance together (§16.9, §19.6 criterion 5); flags only, nothing auto-corrected
  'academy-payment-reconcile', // every 15 min: unpaid orders older than 30 min are fetched from the gateway; 24 h → expired (§8.4)
  'academy-refund-dispatch', // every 5 min: approved refunds go to the gateway with the refund id as idempotency key (§11.17)
  'academy-attempt-expiry', // every 5 min: in-progress quiz attempts past their deadline are scored and expired (§11.8)
] as const;

export type JobQueue = (typeof JOB_QUEUES)[number];

export const JOB_SCHEDULES: Record<JobQueue, string> = {
  'admin-action-escalation': '5 * * * *', // hourly, Asia/Kolkata
  'document-expiry-check': '30 1 * * *', // 01:30 IST
  'founding-certificate-due': '45 1 * * *', // 01:45 IST
  'collection-confirmation-reminder': '15 * * * *', // hourly
  'settlement-one-sided-flag': '0 2 * * *', // 02:00 IST
  'offer-expiry': '20 * * * *', // hourly
  'inventory-mass-balance': '0 3 * * *', // 03:00 IST, with the nightly integrity window (§16.9)
  'deal-version-expiry': '25 * * * *', // hourly
  'deal-non-response': '10 2 * * *', // 02:10 IST
  'send-notification-email': '* * * * *', // every minute
  'commission-reconciliation': '15 3 * * *', // 03:15 IST, in the nightly integrity window
  'commission-overdue-ladder': '0 9 * * *', // 09:00 IST, business hours for the reminder e-mails
  'dispute-deadlines': '40 * * * *', // hourly
  'dispute-close': '45 * * * *', // hourly
  'integrity-nightly': '30 3 * * *', // 03:30 IST, after the reconciliation and mass-balance runs
  'academy-payment-reconcile': '*/15 * * * *',
  'academy-refund-dispatch': '*/5 * * * *',
  'academy-attempt-expiry': '*/5 * * * *',
  'deal-reservation-alert': '20 2 * * *', // 02:20 IST
  'claim-window-close': '35 * * * *', // hourly
};
