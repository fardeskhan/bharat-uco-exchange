// Installs (or upgrades) the pg-boss schema and creates every queue, as the OWNER role, then grants the
// restricted app role DML-only access. The API and worker never run DDL (they start pg-boss with migrate=false).
// Usage: node scripts/install-pgboss.js   (DATABASE_OWNER_URL from env or .env; or pass a URL as argv[2])
const path = require('node:path');
const fs = require('node:fs');
const PgBoss = require('pg-boss');
const { JOB_QUEUES } = require('@ucoex/shared');

function loadEnv() {
  const envFile = path.resolve(__dirname, '../../.env');
  if (!fs.existsSync(envFile)) return;
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

async function main() {
  loadEnv();
  const url = process.argv[2] || process.env.DATABASE_OWNER_URL;
  if (!url) throw new Error('DATABASE_OWNER_URL is not set');
  const boss = new PgBoss({ connectionString: url, schema: 'pgboss', supervise: false, schedule: false });
  boss.on('error', (e) => console.error(e));
  await boss.start();
  for (const q of JOB_QUEUES) {
    if (!(await boss.getQueue(q))) await boss.createQueue(q, { name: q, policy: 'standard', retryLimit: 5, retryBackoff: true });
  }
  // pg-boss's internal scheduling queue. The worker (app role, no DDL rights) would otherwise try to create it at start-up,
  // fail with "permission denied for schema pgboss", and no scheduled (cron) job would ever be sent.
  const SEND_IT = '__pgboss__send-it';
  if (!(await boss.getQueue(SEND_IT))) await boss.createQueue(SEND_IT);
  const db = boss.getDb();
  await db.executeSql(`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ucoex_app') THEN
        GRANT USAGE ON SCHEMA pgboss TO ucoex_app;
        GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA pgboss TO ucoex_app;
        GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA pgboss TO ucoex_app;
        GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pgboss TO ucoex_app;
      END IF;
    END $$;`);
  await boss.stop({ graceful: false, wait: true });
  console.log(`pg-boss installed; queues: ${JOB_QUEUES.join(', ')}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
