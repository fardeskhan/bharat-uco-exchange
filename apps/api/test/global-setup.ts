import { execSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { Client } from 'pg';
import { adminUrl, withDatabase } from './env';

/**
 * Each test run gets its OWN throwaway database (created here, migrated, pg-boss installed, dropped at teardown).
 * This keeps gate/escalation tests independent of earlier runs and never touches `ucoex` or `ucoex_test`.
 * Synthetic data only.
 */
export default async function setup(): Promise<() => Promise<void>> {
  // IMPL-17: in controlled testing on Windows, Node 24.15.0 had native process aborts (0xC0000409) in 5 of 12 full runs and
  // Node 22.23.5 in 0 of 12 under otherwise identical conditions, so Node 22 LTS is the supported runtime
  // (planning/reports/impl-17-remediation.md). Refuse to produce runs on an unsupported runtime.
  const major = Number(process.versions.node.split('.')[0]);
  if (major !== 22 && !process.env.UCOEX_ALLOW_UNSUPPORTED_NODE) {
    throw new Error(`UCOEX tests need Node 22 LTS (found ${process.version}); see .nvmrc and IMPL-17. ` +
      'Set UCOEX_ALLOW_UNSUPPORTED_NODE=1 only for diagnostics.');
  }
  const dbName = `ucoex_run_${Date.now()}_${process.pid}`;
  const owner = new Client({ connectionString: adminUrl() });
  await owner.connect();
  await owner.query(`CREATE DATABASE ${dbName}`);
  await owner.end();

  const ownerUrl = withDatabase(adminUrl(), dbName);
  const schemaSetup = new Client({ connectionString: ownerUrl });
  await schemaSetup.connect();
  await schemaSetup.query('REVOKE ALL ON SCHEMA public FROM PUBLIC; GRANT USAGE ON SCHEMA public TO ucoex_app;');
  await schemaSetup.end();

  const dbDir = path.resolve(__dirname, '../../../database');
  execSync('pnpm exec prisma migrate deploy --schema prisma/schema.prisma', {
    cwd: dbDir, env: { ...process.env, DATABASE_URL: ownerUrl, PRISMA_HIDE_UPDATE_MESSAGE: '1' }, stdio: 'pipe' });
  execSync(`node scripts/install-pgboss.js ${ownerUrl}`, { cwd: dbDir, stdio: 'pipe' });

  process.env.TEST_RUN_DB = dbName; // inherited by the test worker processes
  // One field-encryption key and identifier pepper per run, shared by every app instance (every test file), because all files share
  // this run's database: one deployment has one key. Random per run, never written anywhere. See test/test-run-keys.test.ts.
  process.env.TEST_RUN_FIELD_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
  process.env.TEST_RUN_IDENTIFIER_HASH_PEPPER = crypto.randomBytes(32).toString('base64');

  return async () => {
    // Local diagnostics only: keep this run's database for inspection (e.g. a browser check against a scenario a test built).
    // Never set in CI. The kept database holds synthetic data only and is dropped by hand.
    if (process.env.UCOEX_KEEP_TEST_DB === '1' && !process.env.CI) {
      console.log(`UCOEX_KEEP_TEST_DB: kept database ${dbName}`);
      return;
    }
    const c = new Client({ connectionString: adminUrl() });
    await c.connect();
    // Only the database this run created. Connections held by the app role can outlive the test worker for a moment
    // (e.g. an out-of-process query engine still shutting down, IMPL-17); the owner role may not terminate another
    // role's sessions, so wait for them to close instead of escalating privileges.
    for (let attempt = 1; ; attempt++) {
      try {
        await c.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
        break;
      } catch (e) {
        if (attempt >= 30 || !/terminate|being accessed/i.test((e as Error).message)) throw e;
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    await c.end();
  };
}
