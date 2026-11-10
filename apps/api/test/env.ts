import * as crypto from 'node:crypto';

// Test database: ucoex_test on the local Docker Postgres (override with TEST_DATABASE_*_URL in CI).
export function testDbUrls(): { ownerUrl: string; appUrl: string } {
  return {
    ownerUrl: process.env.TEST_DATABASE_OWNER_URL ?? 'postgresql://ucoex_owner:owner_local_only@localhost:55432/ucoex_test',
    appUrl: process.env.TEST_DATABASE_URL ?? 'postgresql://ucoex_app:app_local_only@localhost:55432/ucoex_test',
  };
}

export function testEnv(): Record<string, string> {
  return {
    APP_ENV: 'test',
    DATABASE_URL: testDbUrls().appUrl,
    FIELD_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'),
    IDENTIFIER_HASH_PEPPER: crypto.randomBytes(32).toString('base64'),
    JWT_PRIVATE_KEY_PEM: '',
    JWT_PUBLIC_KEY_PEM: '',
    RATE_LIMIT_AUTH_PER_MIN: '10',
    RATE_LIMIT_USER_PER_MIN: '300',
    MAIL_MODE: 'capture',
  };
}
