import { ESLint } from 'eslint';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

// Proves the §16.3 boundary rules are active: deliberately violating fixtures must fail lint.
const cwd = path.resolve(__dirname, '..');

async function lint(code: string, file: string) {
  const eslint = new ESLint({ cwd });
  const [res] = await eslint.lintText(code, { filePath: path.join(cwd, file) });
  return res.messages.map((m) => m.ruleId);
}

describe('Module boundaries (v3.2 §16.3, §7.1)', () => {
  it('the gateway SDK cannot be imported outside academy-payments (e.g. settlements, commission)', async () => {
    for (const f of ['src/modules/settlements/fixture.ts', 'src/modules/commission/fixture.ts', 'src/platform/fixture.ts']) {
      expect(await lint("import Razorpay from 'razorpay';\nexport const x = Razorpay;\n", f)).toContain('no-restricted-imports');
    }
    expect(await lint("import Razorpay from 'razorpay';\nexport const x = Razorpay;\n", 'src/modules/academy-payments/fixture.ts'))
      .not.toContain('no-restricted-imports');
  });

  it('a module cannot import a module §16.3 does not allow it to call', async () => {
    const msgs = await lint("import { AdminActionsService } from '../admin/actions/admin-actions.service';\nexport const x = AdminActionsService;\n",
      'src/modules/files/fixture.ts');
    expect(msgs).toContain('boundaries/element-types');
  });

  it('platform code cannot import a module', async () => {
    const msgs = await lint("import { SettingsService } from '../modules/settings/settings.service';\nexport const x = SettingsService;\n",
      'src/platform/fixture.ts');
    expect(msgs).toContain('boundaries/element-types');
  });

  it('the current source tree passes the boundary rules', async () => {
    const eslint = new ESLint({ cwd });
    const results = await eslint.lintFiles(['src/**/*.ts']);
    const errors = results.flatMap((r) => r.messages.filter((m) => m.severity === 2).map((m) => `${path.relative(cwd, r.filePath)}:${m.line} ${m.ruleId} ${m.message}`));
    expect(errors).toEqual([]);
  });
});
