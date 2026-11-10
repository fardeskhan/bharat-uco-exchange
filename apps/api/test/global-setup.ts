import { execSync } from 'node:child_process';
import * as path from 'node:path';
import { testDbUrls } from './env';

// Bring the test database up to the latest migration before every run. Non-destructive (migrate deploy):
// tests use unique synthetic emails, PANs and client IPs, so they don't depend on an empty database.
// CI starts from a fresh database service each run.
export default function setup(): void {
  const { ownerUrl } = testDbUrls();
  execSync('pnpm exec prisma migrate deploy --schema prisma/schema.prisma', {
    cwd: path.resolve(__dirname, '../../../database'),
    env: { ...process.env, DATABASE_URL: ownerUrl, PRISMA_HIDE_UPDATE_MESSAGE: '1' },
    stdio: 'pipe',
  });
}
