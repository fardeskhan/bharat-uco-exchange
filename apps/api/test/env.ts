import * as crypto from 'node:crypto';

// Owner (schema-owning) connection used to create/drop the per-run test database. Override in CI.
export function adminUrl(): string {
  return process.env.TEST_DATABASE_OWNER_URL ?? 'postgresql://ucoex_owner:owner_local_only@localhost:55432/ucoex_test';
}

export function withDatabase(url: string, db: string): string {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}

export function testDbUrls(): { ownerUrl: string; appUrl: string } {
  const db = process.env.TEST_RUN_DB;
  if (!db) throw new Error('TEST_RUN_DB not set (global setup did not run)');
  const appBase = process.env.TEST_DATABASE_URL ?? 'postgresql://ucoex_app:app_local_only@localhost:55432/ucoex_test';
  return { ownerUrl: withDatabase(adminUrl(), db), appUrl: withDatabase(appBase, db) };
}

/**
 * The run's encryption key and pepper: the same for every app instance, since all test files share the run's database (one deployment has
 * one key). global-setup creates them for `test/`; a run without it (the UAT config, which then overrides both) gets one per process.
 * Random, kept in memory only. Regression: test/test-run-keys.test.ts.
 */
function runSecret(name: 'TEST_RUN_FIELD_ENCRYPTION_KEY' | 'TEST_RUN_IDENTIFIER_HASH_PEPPER'): string {
  return (process.env[name] ??= crypto.randomBytes(32).toString('base64'));
}

export function testEnv(): Record<string, string> {
  return {
    APP_ENV: 'test',
    DATABASE_URL: testDbUrls().appUrl,
    FIELD_ENCRYPTION_KEY: runSecret('TEST_RUN_FIELD_ENCRYPTION_KEY'),
    IDENTIFIER_HASH_PEPPER: runSecret('TEST_RUN_IDENTIFIER_HASH_PEPPER'),
    JWT_PRIVATE_KEY_PEM: '',
    JWT_PUBLIC_KEY_PEM: '',
    RATE_LIMIT_AUTH_PER_MIN: '10',
    RATE_LIMIT_USER_PER_MIN: '300',
    MAIL_MODE: 'capture',
    ENFORCE_COUNSEL_CONFIRMATION: 'false', // reset explicitly: tests share one process (single fork)
    S3_ENDPOINT: process.env.TEST_S3_ENDPOINT ?? 'http://localhost:58333',
    S3_REGION: 'ap-south-1',
    S3_ACCESS_KEY: process.env.TEST_S3_ACCESS_KEY ?? 'ucoex_local',
    S3_SECRET_KEY: process.env.TEST_S3_SECRET_KEY ?? 'ucoex_local_only_secret',
    S3_BUCKET_PREFIX: 'ucoex-test',
    S3_FORCE_PATH_STYLE: 'true',
  };
}
