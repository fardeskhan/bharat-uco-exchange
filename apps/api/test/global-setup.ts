import { execSync } from 'node:child_process';
import * as path from 'node:path';
import { Client } from 'pg';
import { adminUrl, withDatabase } from './env';

/**
 * Each test run gets its OWN throwaway database (created here, migrated, pg-boss installed, dropped at teardown).
 * This keeps gate/escalation tests independent of earlier runs and never touches `ucoex` or `ucoex_test`.
 * Synthetic data only.
 */
export default async function setup(): Promise<() => Promise<void>> {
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

  return async () => {
    const c = new Client({ connectionString: adminUrl() });
    await c.connect();
    await c.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`); // only the database this run created
    await c.end();
  };
}
