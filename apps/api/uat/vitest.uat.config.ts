import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Local browser-UAT seed only (uat/seed-uat.test.ts). No global setup: it writes to the local dev database on purpose.
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    environment: 'node',
    include: ['uat/**/*.test.ts'],
    pool: 'threads',
    poolOptions: { threads: { singleThread: true } },
    testTimeout: 600000,
    hookTimeout: 600000,
  },
});
