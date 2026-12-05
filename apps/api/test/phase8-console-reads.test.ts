import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../src/platform/prisma.service';
import { FinanceService } from '../src/modules/commission/finance.service';
import { http, newStaff, reauth, startApp, StaffSession, TestCtx } from './helpers';
import { acceptedDeal, API, B, dispatch, receive, tradeWorld, TradeWorld } from './helpers-deal';

// Frontend Phase 8 (integration): the staff-console reads and the two additive read fields the Phase 7 consoles depend on, exercised over
// HTTP with the real guards. Synthetic data only.

let ctx: TestCtx;
let t: TradeWorld;
let finance2: StaffSession;
let academy: StaffSession;
const auth = (s: { token: string }) => ({ Authorization: `Bearer ${s.token}` });
const get = (s: { token: string }, path: string) => http(ctx).get(`${API}${path}`).set(auth(s));
const post = (s: { token: string }, path: string, body: object = {}) => http(ctx).post(`${API}${path}`).set(auth(s)).send(body);

beforeAll(async () => {
  ctx = await startApp();
  t = await tradeWorld(ctx, 'p8', { gst_rate_bps: 1800, sac_code: '998599' });
  finance2 = await newStaff(ctx, ['finance'], 'p8fin2');
  academy = await newStaff(ctx, ['academy_admin'], 'p8acad');
});
afterAll(async () => { await ctx.close(); });

describe('Gap 6: applied payments can be found and reversed from the staff invoice view', () => {
  it('the staff view lists each line\'s allocations with ids; a reversal proposal marks it reversed; participants never see the field', async () => {
    const d = await acceptedDeal(ctx, t);
    expect((await dispatch(ctx, t, d.dealId, '1000')).status).toBe(200);
    expect((await receive(ctx, t, d.dealId, '1000')).status).toBe(200);
    const ob = (await ctx.owner.commissionObligation.findMany({ where: { dealId: d.dealId } })).find((o) => o.side === 'buyer')!;
    const cur = await ctx.owner.systemSetting.findUniqueOrThrow({ where: { key: 'commission_invoicing_entity' } });
    if (!cur.value || (cur.value as Record<string, unknown>).legal_name === undefined) {
      const version = cur.currentVersion + 1;
      const value = { legal_name: 'Synthetic COSMY Invoicing Entity', gstin: '27AAAAA0000A1Z5', pan: 'AAAAA0000A', state: 'Maharashtra', address: '1 Synthetic Road, Mumbai' };
      await ctx.owner.systemSettingVersion.create({ data: { key: cur.key, version, value, effectiveFrom: new Date(Date.now() - 1000), reason: 'synthetic test value' } });
      await ctx.owner.systemSetting.update({ where: { key: cur.key }, data: { value, currentVersion: version } });
    }
    const draft = await post(t.finance, '/admin/commission/invoices', { org_id: t.buyer.id, obligation_ids: [ob.id] });
    expect(draft.status).toBe(201);
    expect(draft.body.lines[0]).toMatchObject({ allocations: [], writeoffs: [] });
    const inv = await post(t.finance, `/admin/commission/invoices/${draft.body.id}/issue`, { external_ref: `SYN-P8-${draft.body.id.slice(0, 8)}` });
    expect(inv.status).toBe(200);
    const pay = await post(t.finance, '/admin/commission/payments', { payer_org_id: t.buyer.id, amount_paise: '10000', received_on: '2026-12-01', method: 'neft',
      bank_reference: `SYNP8${Date.now()}` });
    expect(pay.status).toBe(201);
    expect((await post(finance2, `/admin/commission/payments/${pay.body.id}/verify`)).status).toBe(200);
    const lineId = inv.body.lines[0].id;
    expect((await post(t.finance, `/admin/commission/payments/${pay.body.id}/allocate`, { line_id: lineId, amount_paise: '10000' })).status).toBe(200);

    const staffView = await get(t.finance, `/admin/commission/invoices/${inv.body.id}`);
    const alloc = staffView.body.lines[0].allocations;
    expect(alloc).toHaveLength(1);
    expect(alloc[0]).toMatchObject({ kind: 'apply', payment_id: pay.body.id, amount_paise: '10000', reversed: false });
    const mine = await http(ctx).get(`${API}/commission/invoices/${inv.body.id}`).set(B(t));
    expect(mine.status).toBe(200);
    expect(mine.body.lines[0]).not.toHaveProperty('allocations'); // staff only
    expect(mine.body.lines[0]).not.toHaveProperty('writeoffs');

    const rev = await post(t.finance, `/admin/commission/allocations/${alloc[0].id}/reverse`, { reason: 'Synthetic: applied to the wrong line' });
    expect(rev.status).toBe(202);
    expect((await post(t.sa, `/admin/actions/${rev.body.id}/approve`, await reauth(t.sa))).status).toBe(200);
    const after = (await get(t.finance, `/admin/commission/invoices/${inv.body.id}`)).body.lines[0].allocations;
    expect(after.find((a: { id: string }) => a.id === alloc[0].id).reversed).toBe(true);
    expect(after.filter((a: { kind: string }) => a.kind === 'reverse')).toHaveLength(1);
    // The service keeps the participant view free of the field even when called directly.
    const svc = ctx.app.get(FinanceService);
    expect((await svc.invoiceView(ctx.app.get(PrismaService), inv.body.id, false)).lines[0]).not.toHaveProperty('allocations');
  });
});

describe('Staff console reads (Phase 7 screens)', () => {
  it('Finance reads obligations, credit refunds, invoice corrections and Academy payments/settlements', async () => {
    for (const p of ['/admin/commission/obligations', '/admin/commission/credit-refunds', '/admin/commission/invoice-corrections', '/admin/commission/rules',
      '/admin/academy/payments', '/admin/academy/refunds', '/admin/academy/settlements']) {
      const r = await get(t.finance, p);
      expect(r.status, `${p}: ${JSON.stringify(r.body)}`).toBe(200);
      expect(Array.isArray(r.body), p).toBe(true);
    }
    const obs = (await get(t.finance, '/admin/commission/obligations')).body as { obligor_org_id: string }[];
    expect(obs.some((o) => o.obligor_org_id === t.buyer.id)).toBe(true);
  });

  it('Compliance reads organisations (any verification status), one organisation, disputes and the collection queue', async () => {
    const verified = await get(t.compliance, '/admin/orgs?verification_status=verified');
    expect(verified.status).toBe(200);
    const row = (verified.body as { id: string; is_cosmy_internal_unit: boolean }[]).find((o) => o.id === t.buyer.id)!;
    expect(row.is_cosmy_internal_unit).toBe(false); // the console shows the internal-unit badge from this field
    const one = await get(t.compliance, `/admin/orgs/${t.buyer.id}`);
    expect([one.status, one.body.org.id, Array.isArray(one.body.documents)]).toEqual([200, t.buyer.id, true]);
    for (const p of ['/admin/disputes', '/admin/collections?status=requested', '/admin/inventory/mass-balance', '/admin/reports/integrity/status']) {
      expect((await get(t.compliance, p)).status, p).toBe(200);
    }
  });

  it('the Academy Admin reads enrollments (each with its course id) and certificates', async () => {
    const e = await get(academy, '/admin/academy/enrollments');
    expect(e.status).toBe(200);
    for (const row of e.body as { course_id?: string }[]) expect(row.course_id).toEqual(expect.any(String));
    expect((await get(academy, '/admin/academy/certificates')).status).toBe(200);
    expect((await get(academy, '/admin/academy/certificates?code=NOSUCHCODE')).body).toEqual([]);
  });

  it('/admin/me gives the console its roles and permissions', async () => {
    const r = await get(t.finance, '/admin/me');
    expect(r.status).toBe(200);
    expect(r.body.roles).toEqual(['finance']);
    expect(r.body.permissions).toContain('finance:commission');
    expect([...r.body.permissions].sort()).toEqual(r.body.permissions);
  });

  it('participants and the wrong staff role are refused every console read', async () => {
    for (const p of ['/admin/me', '/admin/orgs', `/admin/orgs/${t.buyer.id}`, '/admin/disputes', '/admin/collections', '/admin/commission/obligations',
      '/admin/commission/credit-refunds', '/admin/commission/invoice-corrections', '/admin/academy/enrollments', '/admin/academy/certificates',
      '/admin/academy/payments', '/admin/academy/settlements']) {
      expect([401, 403], p).toContain((await http(ctx).get(`${API}${p}`).set(B(t))).status);
    }
    expect((await get(academy, '/admin/commission/obligations')).status).toBe(403);
    expect((await get(t.finance, '/admin/academy/enrollments')).status).toBe(403);
  });
});

describe('Participant commission reads (billing page)', () => {
  it('the obligor reads its invoices, payments and statement; another organisation sees none of them', async () => {
    for (const p of ['/commission/invoices', '/commission/payments', '/commission/statement']) {
      const mine = await http(ctx).get(`${API}${p}`).set(B(t));
      expect(mine.status, p).toBe(200);
    }
    expect((await http(ctx).get(`${API}/commission/invoices`).set(B(t))).body.length).toBeGreaterThanOrEqual(1);
    const other = await http(ctx).get(`${API}/commission/invoices`).set({ Authorization: `Bearer ${t.outsiderOwner.token}`, 'X-Org-Id': t.outsider.id });
    expect([other.status, other.body]).toEqual([200, []]);
  });
});
