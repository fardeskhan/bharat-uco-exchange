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
};
