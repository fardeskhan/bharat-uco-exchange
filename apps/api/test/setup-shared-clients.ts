import { afterAll } from 'vitest';
import type { PrismaClient } from '@ucoex/database';

// The owner and app-role Prisma clients are shared by every test file in the worker (helpers.ts). Disconnect them at the
// end of each file (Prisma reconnects lazily on the next query) so no database session outlives the run: the global
// teardown drops the per-run database as the owner role, which may not terminate the app role's sessions (IMPL-17).
afterAll(async () => {
  const g = globalThis as unknown as { __ucoexClients?: { owner: PrismaClient; appDb: PrismaClient } };
  await Promise.all([g.__ucoexClients?.owner.$disconnect(), g.__ucoexClients?.appDb.$disconnect()]);
});
