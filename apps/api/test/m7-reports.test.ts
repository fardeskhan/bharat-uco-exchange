import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IntegrityService } from '../src/modules/reporting/integrity.service';
import { REPORTS } from '../src/modules/reporting/reports.service';
import { http, StaffSession, startApp, TestCtx } from './helpers';
import { acceptedDeal, API, dispatch, receive, tradeWorld, TradeWorld } from './helpers-deal';

// M7 reports, audit-log viewer and integrity (v3.2 §17, §13.12, §16.9, §19.6 criterion 5, M-10). Synthetic data only.

let ctx: TestCtx;
let t: TradeWorld;
let auditor: StaffSession; // compliance: reports:read + audit:read, no finance
let dealId: string;

const get = (s: StaffSession, path: string) => http(ctx).get(`${API}${path}`).set({ Authorization: `Bearer ${s.token}` });

beforeAll(async () => {
  ctx = await startApp();
  t = await tradeWorld(ctx, 'm7');
  auditor = t.compliance;
  const d = await acceptedDeal(ctx, t);
  await dispatch(ctx, t, d.dealId, '1000');
  await receive(ctx, t, d.dealId, '1000'); // quantity_final at 1,000 kg × ₹60
  dealId = d.dealId;
});
afterAll(async () => { await ctx.close(); });

describe('M7 reports (§17)', () => {
  it('every P0 report runs for a Super Admin and states its financial category', async () => {
    for (const [name, def] of Object.entries(REPORTS)) {
      const r = await get(t.sa, `/admin/reports/${name}`);
      expect(r.status, `${name}: ${JSON.stringify(r.body)}`).toBe(200);
      expect([r.body.name, r.body.category, r.body.financial]).toEqual([name, def.category, def.financial]);
    }
  });

  it('gross deal value is category B, never COSMY revenue (M-10), and counts the quantity_final deal at 1,000 kg × ₹60', async () => {
    const r = await get(t.sa, '/admin/reports/gross-deal-value');
    expect(r.body.category).toMatch(/^B: .*not COSMY revenue/);
    expect(r.body.notes.join(' ')).toMatch(/not COSMY Group revenue/);
    const row = r.body.rows.find((x: { status: string }) => x.status === 'quantity_final');
    expect(BigInt(row.gross_value_paise)).toBeGreaterThanOrEqual(6000000n);
  });

  it('financial reports need Finance or Super Admin; Compliance reads operational reports only', async () => {
    expect((await get(auditor, '/admin/reports/commission-collection')).status).toBe(403);
    expect((await get(auditor, '/admin/reports/disputes')).status).toBe(200);
    expect((await get(t.finance, '/admin/reports/commission-receivables')).status).toBe(200);
    const list = await get(auditor, '/admin/reports');
    expect(list.body.find((x: { name: string }) => x.name === 'commission-collection').available).toBe(false);
    expect((await get(auditor, '/admin/reports/no-such-report')).status).toBe(404);
    expect((await get(auditor, '/admin/reports/disputes?from=yesterday')).status).toBe(400);
  });

  it('a CSV export carries the category in its header, guards against formula injection, and is audited', async () => {
    const r = await get(t.sa, '/admin/reports/verification.csv');
    expect([r.status, r.headers['content-type']]).toEqual([200, 'text/csv; charset=utf-8']);
    const lines = String(r.text).split('\n');
    expect(lines[1]).toBe('# Category: Operations');
    expect(await ctx.owner.auditLog.count({ where: { action: 'report.exported', resourceId: 'verification', actorUserId: t.sa.userId } })).toBe(1);
    const { toCsv } = await import('../src/modules/reporting/reports.service');
    const csv = toCsv({ title: 'x', category: 'Operations', generated_at: 'now', notes: [], columns: ['a'], rows: [{ a: '=HYPERLINK("http://x")' }] });
    expect(csv.split('\n')[4]).toBe(`"'=HYPERLINK(""http://x"")"`);
  });
});

describe('M7 audit-log viewer (§13.12, `audit:read`)', () => {
  it('Compliance searches the audit log; the search itself is logged; Finance has no access', async () => {
    const r = await get(auditor, `/admin/audit-logs?resource_type=deal&resource_id=${dealId}`);
    expect(r.status).toBe(200);
    expect(r.body.some((x: { action: string }) => x.action === 'deal.accepted')).toBe(true);
    expect(await ctx.owner.auditLog.count({ where: { action: 'audit.searched', actorUserId: auditor.userId } })).toBeGreaterThanOrEqual(1);
    expect((await get(t.finance, '/admin/audit-logs')).status).toBe(403);
    const csv = await get(auditor, `/admin/audit-logs/export.csv?resource_type=deal&resource_id=${dealId}`);
    expect([csv.status, String(csv.text).includes('deal.accepted')]).toEqual([200, true]);
    expect(await ctx.owner.auditLog.count({ where: { action: 'audit.exported', actorUserId: auditor.userId } })).toBe(1);
  });

  it('participants cannot reach reports or the audit log', async () => {
    const r = await http(ctx).get(`${API}/admin/audit-logs`).set({ Authorization: `Bearer ${t.buyerOwner.token}` });
    expect([401, 403]).toContain(r.status);
  });
});

describe('M7 security pass: response headers', () => {
  it('every API response refuses framing, scripts and sniffing, and is never cached', async () => {
    const r = await http(ctx).get(`${API}/health`);
    expect(r.headers['x-frame-options']).toBe('DENY');
    expect(r.headers['content-security-policy']).toContain("default-src 'none'");
    expect(r.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['permissions-policy']).toContain('camera=()');
    expect(r.headers['x-powered-by']).toBeUndefined();
  });
});

describe('M7 integrity (R1–R5, D1–D3, mass balance)', () => {
  it('D1–D3 hold on real deals; a corrupted cache (D2) is detected and flagged, nothing is corrected', async () => {
    // The checks are database-wide; other test files deliberately leave forced, inconsistent fixture deals, so this test looks at
    // its own deal (created through the API) only.
    const svc = ctx.app.get(IntegrityService);
    const obligationIds = (await ctx.owner.commissionObligation.findMany({ where: { dealId }, select: { id: true } })).map((o) => o.id);
    const mine = (c: Awaited<ReturnType<IntegrityService['determinationChecks']>>) => [c.d1.filter((x) => x.deal_id === dealId).length,
      c.d2.filter((x) => x.deal_id === dealId).length, c.d3.filter((x) => obligationIds.includes(x.obligation_id)).length];
    expect(mine(await svc.determinationChecks())).toEqual([0, 0, 0]);
    const status = await get(auditor, '/admin/reports/integrity/status');
    expect([status.status, status.body.d2_failures.some((x: { deal_id: string }) => x.deal_id === dealId)]).toEqual([200, false]);
    await ctx.owner.$executeRawUnsafe(`ALTER TABLE deal_passes DISABLE TRIGGER USER`);
    try {
      await ctx.owner.$executeRawUnsafe(`UPDATE deal_passes SET final_qty_kg = 999 WHERE id = '${dealId}'`);
      const r = await svc.run();
      expect([r.ok, r.d2 >= 1]).toEqual([false, true]);
      expect(mine(await svc.determinationChecks())).toEqual([0, 1, 0]);
      expect(await ctx.owner.fraudFlag.count({ where: { ruleCode: 'determination_integrity', resourceId: dealId } })).toBe(1);
      expect((await ctx.owner.dealPass.findUniqueOrThrow({ where: { id: dealId } })).finalQtyKg?.toFixed(3)).toBe('999.000'); // not auto-corrected
    } finally {
      await ctx.owner.$executeRawUnsafe(`UPDATE deal_passes SET final_qty_kg = 1000 WHERE id = '${dealId}'`);
      await ctx.owner.$executeRawUnsafe(`ALTER TABLE deal_passes ENABLE TRIGGER USER`);
    }
    expect(mine(await svc.determinationChecks())).toEqual([0, 0, 0]);
  });
});

