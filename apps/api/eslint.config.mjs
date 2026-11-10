// Module boundaries (v3.2 §16.3): enforced with eslint-plugin-boundaries.
// - platform code may import only platform code;
// - a module may import platform code, its own files, and only the modules §16.3 lets it call;
// - the payment-gateway SDK may be imported only by academy-payments (§7.1 hard rules, TM-N10).
import boundaries from 'eslint-plugin-boundaries';
import tseslint from 'typescript-eslint';

const mod = (name) => ['module', { name }];

// "May call" (§16.3), plus the platform-level admin/settings/gates/files modules used by every domain.
const MAY_CALL = {
  identity: [],
  organizations: ['identity', 'admin', 'settings', 'files', 'compliance'],
  'aggregator-onboarding': ['organizations', 'admin', 'settings', 'gates', 'compliance', 'academy'],
  admin: ['identity', 'settings', 'gates', 'organizations', 'aggregator-onboarding', 'compliance'],
  gates: ['admin'],
  settings: [],
  files: ['compliance'],
  compliance: [],
  collections: ['organizations', 'inventory', 'admin', 'settings', 'files', 'compliance'],
  inventory: ['admin', 'settings'],
  marketplace: ['inventory', 'organizations'],
  dealpass: ['inventory', 'commission', 'organizations', 'admin', 'settings', 'files'],
  settlements: ['dealpass', 'collections'],
  commission: ['admin', 'settings'],
  disputes: ['dealpass', 'collections', 'inventory', 'commission', 'admin', 'settings', 'files'],
  notifications: [],
  reporting: ['*'],
  academy: ['academy-payments', 'admin', 'settings', 'files'],
  'academy-payments': ['academy', 'admin', 'settings'],
};

const elementRules = [
  { from: ['platform'], allow: ['platform'] },
  { from: ['app'], allow: ['app', 'platform', 'module'] },
  ...Object.entries(MAY_CALL).map(([name, calls]) => ({
    from: [mod(name)],
    allow: ['platform', mod(name), ...(calls.includes('*') ? ['module'] : calls.map(mod))],
  })),
];

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'test/**', 'vitest.config.ts', 'eslint.config.mjs'] },
  {
    files: ['src/**/*.ts'],
    languageOptions: { parser: tseslint.parser, parserOptions: { project: false, sourceType: 'module' } },
    plugins: { boundaries },
    settings: {
      'import/resolver': { typescript: { project: './tsconfig.json' } },
      'boundaries/include': ['src/**/*.ts'],
      'boundaries/elements': [
        { type: 'platform', pattern: 'src/platform/**' },
        { type: 'module', pattern: 'src/modules/*', capture: ['name'] },
        { type: 'app', pattern: 'src/*.ts', mode: 'file' },
      ],
    },
    rules: {
      'boundaries/element-types': ['error', { default: 'disallow', rules: elementRules }],
      'no-restricted-imports': ['error', {
        paths: [{ name: 'razorpay', message: 'Only the academy-payments module may use the gateway SDK (v3.2 §7.1).' }],
        patterns: [{ group: ['razorpay/*'], message: 'Only the academy-payments module may use the gateway SDK (v3.2 §7.1).' }],
      }],
    },
  },
  {
    files: ['src/modules/academy-payments/**/*.ts'],
    rules: { 'no-restricted-imports': 'off' },
  },
);
