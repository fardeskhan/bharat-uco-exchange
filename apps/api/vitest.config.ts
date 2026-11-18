import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// SWC is needed so NestJS decorator metadata is emitted in tests.
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    globals: false,
    environment: 'node',
    include: ['test/**/*.test.ts', 'src/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    setupFiles: ['test/setup-shared-clients.ts'],
    fileParallelism: false,
    // One worker thread for the whole run: tests share one per-run database, and forked workers lose their IPC
    // channel on Windows as the suite grows ("Channel closed", even with singleFork) — see planning/reports/m0.md, m1.md.
    pool: 'threads',
    poolOptions: { threads: { singleThread: true } },
    testTimeout: 30000,
    hookTimeout: 60000,
  },
});
