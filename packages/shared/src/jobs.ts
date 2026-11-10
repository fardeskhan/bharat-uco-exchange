// Background job queues (v3.2 §16.9). Queues are created at install time by the owner role
// (database/scripts/install-pgboss.js); the API and worker run as the restricted app role with migrate=false.
export const JOB_QUEUES = [
  'admin-action-escalation', // hourly: escalation, expiry, external review (§11.19, P-07)
] as const;

export type JobQueue = (typeof JOB_QUEUES)[number];

export const JOB_SCHEDULES: Record<JobQueue, string> = {
  'admin-action-escalation': '5 * * * *', // hourly, Asia/Kolkata
};
