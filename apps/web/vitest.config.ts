import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Unit tests run in Node; component tests opt into a DOM with `// @vitest-environment jsdom` at the top of the file.
// JSX is compiled with the automatic runtime (tsconfig keeps "preserve" for Next.js).
export default defineConfig({
  esbuild: { jsx: 'automatic' },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: { include: ['test/**/*.test.{ts,tsx}'] },
});
