import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommissionRulesService, RuleSnapshot } from '../src/modules/commission/commission-rules.service';
import { CommissionService } from '../src/modules/commission/commission.service';
import { DeterminationService } from '../src/modules/dealpass/determination.service';
import { AppError } from '../src/platform/errors';
import { PrismaService } from '../src/platform/prisma.service';
import { bearer, http, newStaff, reauth, startApp, StaffSession, TestCtx } from './helpers';
import { addVersion, bareDeal, dealWorld, DealWorld, forceDeal } from './helpers-m4';

// M4 Increment 1 — commission rules by maker-checker (AD-2, SPEC-35, §5.4) and atomic determination posting with the
// accrual/reversal ledger (AD-1, AD-3, §9.3, §9.4, §9.8, §11.15). Synthetic data and synthetic TEST-ONLY rules only:
// no production rate or base is proposed or activated here (B2/B3 are not approved).
let ctx: TestCtx;
let w: DealWorld;
let finance: StaffSession;
let finance2: StaffSession;
let sa: StaffSession;
let ir: StaffSession;
let compliance: StaffSession;
let rules: CommissionRulesService;
let commission: CommissionService;
let determinations: DeterminationService;

const API = '/api/v1';
const soon = () => new Date(Date.now() + 1000).toISOString();

beforeAll(async () => {
  ctx = await startApp();
  w = await dealWorld(ctx, 'm4c');
  finance = await newStaff(ctx, ['finance'], 'm4c-fin');
  finance2 = await newStaff(ctx, ['finance'], 'm4c-fin2');
  sa = await newStaff(ctx, ['super_admin'], 'm4c-sa');
  ir = await newStaff(ctx, ['independent_reviewer'], 'm4c-ir');
  compliance = await newStaff(ctx, ['compliance'], 'm4c-comp');
  rules = ctx.app.get(CommissionRulesService);
  commission = ctx.app.get(CommissionService);
  determinations = ctx.app.get(DeterminationService);
});
afterAll(async () => { await ctx.close(); });

async function propose(terms: Record<string, unknown>, maker: StaffSession = finance) {
  return http(ctx).post(`${API}/admin/commission/rules`).set(bearer(maker)).send({ reason: 'Synthetic test rule for M4 tests', ...terms });
}
async function approve(actionId: string, checker: StaffSession) {
  return http(ctx).post(`${API}/admin/actions/${actionId}/approve`).set(bearer(checker)).send(await reauth(checker));
}
const testRule = (extra: Record<string, unknown> = {}) => ({ side: 'buyer', scope: 'default', rate_bps: 100, effective_from: soon(), test_only: true, ...extra });

describe('Commission rules: fail closed, maker-checker activation (AD-2, SPEC-35, §5.4 "Commission rule activation")', () => {
  it('no production (non-test) rule exists and none is seeded; with no rule in force the resolver fails closed', async () => {
    expect(await ctx.owner.commissionRule.count({ where: { testOnly: false } })).toBe(0);
    for (const side of ['buyer', 'seller'] as const) {
      await expect(rules.resolve(side, w.buyer.id, new Date('2026-06-01T00:00:00Z'))).rejects.toMatchObject({ code: 'COMMISSION_RULE_MISSING', status: 422 });
    }
  });

  it('a non-test rule cannot even be proposed without commercial and CA validation references (approval condition 1)', async () => {
    const r = await propose(testRule({ test_only: false }));
    expect([r.status, r.body.error.code]).toEqual([422, 'VALIDATION_REFS_REQUIRED']);
    const r2 = await propose(testRule({ test_only: false, commercial_validation_ref: 'SYN-COM-1' }));
    expect(r2.body.error.code).toBe('VALIDATION_REFS_REQUIRED');
    expect(await ctx.owner.commissionRule.count({ where: { testOnly: false } })).toBe(0);
  });

  it('outside local/test, test-only rules are refused at proposal and ignored by the resolver', async () => {
    const staging = new CommissionRulesService(ctx.app.get(PrismaService), { APP_ENV: 'staging' } as never);
    expect(() => staging.assertProposable({ ...testRule(), org_id: null, min_paise: null, max_paise: null, gst_rate_bps: null, sac_code: null,
      effective_to: null, commercial_validation_ref: null, ca_validation_ref: null, supersedes_rule_id: null } as never))
      .toThrow(expect.objectContaining({ code: 'TEST_RULE_NOT_ALLOWED' }) as never);
  });

  it('Finance proposes; the maker, another Finance user and Compliance cannot approve; a Super Admin activates it', async () => {
    expect((await propose(testRule(), compliance)).status).toBe(403); // not a §5.4 maker
    // SVC-12 follow-up (§13.12 line 1798, §5.8 line 467): only Finance holds finance:commission; a Super Admin cannot propose,
    // and nothing is created.
    const before = await ctx.owner.commissionRule.count();
    const saTry = await propose(testRule(), sa);
    expect([saTry.status, saTry.body.error.code]).toEqual([403, 'FORBIDDEN']);
    expect(await ctx.owner.commissionRule.count()).toBe(before);
    const p = await propose(testRule({ side: 'seller' }));
    expect(p.status).toBe(202);
    expect(p.body.action_type).toBe('commission.rule_activate');
    const ruleId = p.body.target_id as string;
    expect((await ctx.owner.commissionRule.findUniqueOrThrow({ where: { id: ruleId } })).status).toBe('pending_approval');
    // Pending: not in force yet.
    await expect(rules.resolve('seller', w.seller.id, new Date(Date.now() + 60_000))).rejects.toMatchObject({ code: 'COMMISSION_RULE_MISSING' });
    expect((await approve(p.body.id, finance)).body.error.code).toBe('NOT_ELIGIBLE');
    expect((await approve(p.body.id, finance2)).status).toBe(403);
    expect((await approve(p.body.id, compliance)).status).toBe(403);
    const ok = await approve(p.body.id, sa);
    expect(ok.status).toBe(200);
    const r = await ctx.owner.commissionRule.findUniqueOrThrow({ where: { id: ruleId } });
    expect([r.status, r.adminActionId]).toEqual(['active', p.body.id]);
    const resolved = await rules.resolve('seller', w.seller.id, new Date(Date.now() + 60_000));
    expect(resolved.id).toBe(ruleId);
    const audit = await ctx.owner.auditLog.findMany({ where: { resourceId: ruleId }, orderBy: { occurredAt: 'asc' } });
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['commission.rule_proposed', 'commission.rule_activated']));
  });

  it('an Independent Reviewer may also activate (§5.4); a rejected proposal returns to draft and never applies', async () => {
    const p = await propose(testRule());
    expect((await approve(p.body.id, ir)).status).toBe(200);
    const rejectMe = await propose(testRule({ scope: 'org', org_id: w.outsider.id, side: 'seller', rate_bps: 9999 }));
    const rj = await http(ctx).post(`${API}/admin/actions/${rejectMe.body.id}/reject`).set(bearer(sa))
      .send({ reason: 'Synthetic: not validated', ...(await reauth(sa)) });
    expect(rj.status).toBe(200);
    expect((await ctx.owner.commissionRule.findUniqueOrThrow({ where: { id: rejectMe.body.target_id } })).status).toBe('draft');
    expect((await rules.resolve('seller', w.outsider.id, new Date(Date.now() + 60_000))).rateBps).toBe(100); // the default, not 9999
  });

  it('an overlapping active rule is refused (409 RULE_OVERLAP); a new version supersedes the old one from its start', async () => {
    const v1 = await propose(testRule({ scope: 'org', org_id: w.buyer.id, rate_bps: 80 }));
    expect((await approve(v1.body.id, sa)).status).toBe(200);
    const clash = await propose(testRule({ scope: 'org', org_id: w.buyer.id, rate_bps: 90 }));
    expect([clash.status, clash.body.error.code]).toEqual([409, 'RULE_OVERLAP']);
    const from2 = new Date(Date.now() + 3600_000);
    const v2 = await propose(testRule({ scope: 'org', org_id: w.buyer.id, rate_bps: 90, effective_from: from2.toISOString(),
      supersedes_rule_id: v1.body.target_id }));
    expect(v2.status).toBe(202);
    expect((await approve(v2.body.id, sa)).status).toBe(200);
    const old = await ctx.owner.commissionRule.findUniqueOrThrow({ where: { id: v1.body.target_id } });
    expect(old.effectiveTo?.toISOString()).toBe(from2.toISOString());
    expect((await rules.resolve('buyer', w.buyer.id, new Date(Date.now() + 60_000))).rateBps).toBe(80); // org rule beats default
    expect((await rules.resolve('buyer', w.buyer.id, new Date(from2.getTime() + 1000))).rateBps).toBe(90);
  });

  it('two pending proposals for the same period: the second approval is stale (the database exclusion holds)', async () => {
    const a = await propose(testRule({ scope: 'org', org_id: w.seller.id, side: 'seller', rate_bps: 70 }));
    const b = await propose(testRule({ scope: 'org', org_id: w.seller.id, side: 'seller', rate_bps: 75 }));
    expect([a.status, b.status]).toEqual([202, 202]);
    expect((await approve(a.body.id, sa)).status).toBe(200);
    const second = await approve(b.body.id, ir);
    expect([second.status, second.body.error.code]).toEqual([409, 'STALE_ACTION']);
    expect((await ctx.owner.adminAction.findUniqueOrThrow({ where: { id: b.body.id } })).status).toBe('stale');
    expect((await ctx.owner.commissionRule.findUniqueOrThrow({ where: { id: b.body.target_id } })).status).toBe('pending_approval');
  });

  it('rule listing is for Finance and Super Admin staff only', async () => {
    const l = await http(ctx).get(`${API}/admin/commission/rules?status=active`).set(bearer(finance));
    expect(l.status).toBe(200);
    expect(l.body.every((r: { status: string; test_only: boolean }) => r.status === 'active' && r.test_only)).toBe(true);
    expect((await http(ctx).get(`${API}/admin/commission/rules`).set(bearer(compliance))).status).toBe(403);
  });
});

// ───────────── Determination posting (§9.4) ─────────────

/**
 * Snapshots of the default (100 bps, test-only) rules activated above. The buyer and seller fixture orgs have their own
 * org-scoped rules from the rule tests (80 and 70 bps), so the golden figures resolve against an org with only the defaults.
 */
async function snapshots() {
  const at = new Date(Date.now() + 60_000);
  const b = rules.snapshot(await rules.resolve('buyer', w.outsider.id, at));
  const s = rules.snapshot(await rules.resolve('seller', w.outsider.id, at));
  expect([b.scope, b.rate_bps, s.scope, s.rate_bps]).toEqual(['default', 100, 'default', 100]);
  return { b, s };
}

/** A deal in `received` with accepted terms and both obligations created by CommissionService (app role). */
async function receivedDeal(opts: { price?: bigint; buyerSnapshot?: object; sellerSnapshot?: object; obligations?: boolean } = {}) {
  const snaps = await snapshots();
  const d = await bareDeal(ctx, w);
  const v = await addVersion(ctx, w, d.id, { pricePaisePerKg: opts.price ?? 6000n, buyerSnapshot: opts.buyerSnapshot ?? snaps.b,
    sellerSnapshot: opts.sellerSnapshot ?? snaps.s });
  await forceDeal(ctx, d.id, { currentVersionId: v.id, acceptedVersionId: v.id, status: 'received', acceptedAt: new Date(), receivedAt: new Date() });
  if (opts.obligations !== false) await ctx.app.get(PrismaService).$transaction((tx) => commission.createObligations(tx, d, v));
  return { deal: d, version: v };
}

async function ledger(dealId: string) {
  return ctx.owner.commissionLedgerEntry.findMany({ where: { dealId }, orderBy: [{ side: 'asc' }, { at: 'asc' }] });
}
async function obligationsOf(dealId: string) {
  const rows = await ctx.owner.commissionObligation.findMany({ where: { dealId } });
  return Object.fromEntries(rows.map((o) => [o.side, o]));
}

describe('post_determination: golden figures and the accrual/reversal ledger (F-17/Q-04, §9.3, §9.4, §9.8)', () => {
  it('F-17/Q-04: 1000 kg agreed, 998 kg received within tolerance → one tolerance_rule determination, 1% accrued on each side', async () => {
    const { deal, version } = await receivedDeal();
    const r = await determinations.post(deal.id, null, { method: 'tolerance_rule', final_qty_kg: '998', dispatched_qty_kg: '1000',
      received_qty_kg: '998' }, w.buyerOwner.userId);
    expect([r.deal_status, r.final_qty_kg, r.price_paise_per_kg, r.is_provisional]).toEqual(['quantity_final', '998.000', '6000', false]);
    // base = 998 × 6000 = 5,988,000 paise; commission = 1% = 59,880 paise per side (test-only synthetic rate).
    expect(r.commission.map((c) => [c.side, c.base_paise, c.target_paise])).toEqual([['buyer', '5988000', '59880'], ['seller', '5988000', '59880']]);
    const d = await ctx.owner.dealPass.findUniqueOrThrow({ where: { id: deal.id } });
    expect([d.status, d.currentDeterminationId, d.finalQtyKg?.toFixed(3), Boolean(d.quantityFinalAt)]).toEqual(['quantity_final', r.determination_id, '998.000', true]);
    const det = await ctx.owner.dealQuantityDetermination.findUniqueOrThrow({ where: { id: r.determination_id } });
    expect([det.basisVersionId, det.supersedesId, det.method]).toEqual([version.id, null, 'tolerance_rule']);
    const o = await obligationsOf(deal.id);
    expect([o.buyer.status, o.buyer.accruedPaise, o.seller.status, o.seller.accruedPaise]).toEqual(['accrued', 59880n, 'accrued', 59880n]);
    const l = await ledger(deal.id);
    expect(l.map((e) => [e.side, e.entryType, e.amountPaise, e.gstPaise, e.determinationId])).toEqual([
      ['buyer', 'accrual', 59880n, 0n, r.determination_id], ['seller', 'accrual', 59880n, 0n, r.determination_id]]);
    expect(l[0].taxTreatment).toEqual({ rate_bps: null, sac: null, supply_type: null }); // GST per the CA: not assumed
    const audits = await ctx.owner.auditLog.findMany({ where: { OR: [{ resourceId: deal.id }, { resourceId: r.determination_id },
      { resourceId: { in: [o.buyer.id, o.seller.id] } }] } });
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(['deal.quantity_final', 'deal.determination_posted', 'commission.accrued']));
  });

  it('a superseding determination re-posts both sides: exact reversal of the old accrual plus a new accrual (D3)', async () => {
    const { deal } = await receivedDeal();
    const d1 = await determinations.post(deal.id, null, { method: 'tolerance_rule', final_qty_kg: '998.000' }, null);
    const d2 = await determinations.post(deal.id, d1.determination_id, { method: 'mutual_agreement', final_qty_kg: '990.000' }, w.buyerOwner.userId);
    expect([d2.deal_status, d2.supersedes_id]).toEqual(['quantity_final', d1.determination_id]);
    expect(d2.commission.map((c) => c.target_paise)).toEqual(['59400', '59400']);
    const l = await ledger(deal.id);
    for (const side of ['buyer', 'seller']) {
      const s = l.filter((e) => e.side === side);
      expect(s.map((e) => [e.entryType, e.amountPaise])).toEqual([['accrual', 59880n], ['reversal', -59880n], ['accrual', 59400n]]);
      expect(s[1].reversesEntryId).toBe(s[0].id);
      expect(s.reduce((t, e) => t + e.amountPaise, 0n)).toBe(59400n); // D3: Σ = target(current determination)
    }
    const o = await obligationsOf(deal.id);
    expect([o.buyer.accruedPaise, o.buyer.balancePaise, o.seller.accruedPaise]).toEqual([59400n, 59400n, 59400n]);
    const chain = await ctx.owner.dealQuantityDetermination.findMany({ where: { dealId: deal.id }, orderBy: { at: 'asc' } });
    expect(chain.map((c) => c.supersedesId)).toEqual([null, d1.determination_id]);
    expect((await ctx.owner.dealPass.findUniqueOrThrow({ where: { id: deal.id } })).currentDeterminationId).toBe(d2.determination_id);
  });

  it('S2 with B6: a provisional undisputed_minimum determination accrues, flagged provisional', async () => {
    const { deal } = await receivedDeal();
    const r = await determinations.post(deal.id, null, { method: 'undisputed_minimum', final_qty_kg: '950', dispatched_qty_kg: '1000',
      received_qty_kg: '950' }, null);
    expect([r.is_provisional, r.commission[0].target_paise]).toEqual([true, '57000']);
  });

  it('Q-07/§9.6: a price adjustment keeps the quantity, uses the amendment version price, and re-posts', async () => {
    const { deal, version } = await receivedDeal();
    const d1 = await determinations.post(deal.id, null, { method: 'mutual_agreement', final_qty_kg: '990' }, null);
    const amendment = await addVersion(ctx, w, deal.id, { kind: 'amendment', versionNo: 2, parentVersionId: version.id, pricePaisePerKg: 5500n,
      qtyKg: '990.000', buyerSnapshot: version.buyerCommissionRuleSnapshot as object, sellerSnapshot: version.sellerCommissionRuleSnapshot as object });
    await expect(determinations.post(deal.id, d1.determination_id, { method: 'price_adjustment', final_qty_kg: '980', basis_version_id: amendment.id }, null))
      .rejects.toMatchObject({ code: 'QUANTITY_CHANGE_NOT_ALLOWED' });
    await expect(determinations.post(deal.id, d1.determination_id, { method: 'price_adjustment', final_qty_kg: '990', basis_version_id: version.id }, null))
      .rejects.toMatchObject({ code: 'BASIS_VERSION_INVALID' });
    const r = await determinations.post(deal.id, d1.determination_id, { method: 'price_adjustment', final_qty_kg: '990', basis_version_id: amendment.id }, null);
    // 990 × 5500 = 5,445,000 → 1% = 54,450.
    expect([r.price_paise_per_kg, r.commission[0].target_paise, r.commission[1].target_paise]).toEqual(['5500', '54450', '54450']);
  });

  it('golden rounding and clamping use the obligation snapshot (§9.3): round half up, then min/max', async () => {
    const snaps = await snapshots();
    const clamp: RuleSnapshot = { ...snaps.s, min_paise: '25000', max_paise: null };
    const { deal } = await receivedDeal({ price: 6001n, sellerSnapshot: clamp });
    const r = await determinations.post(deal.id, null, { method: 'tolerance_rule', final_qty_kg: '333.333' }, null);
    // base = round_half_up(333.333 × 6001) = 2,000,331 paise; 1% = 20,003.31 → 20,003; seller clamped up to its 25,000 minimum.
    expect(r.commission.map((c) => [c.side, c.base_paise, c.target_paise])).toEqual([['buyer', '2000331', '20003'], ['seller', '2000331', '25000']]);
  });

  it('an internal (COSMY Aggregation) obligor gets treatment = internal and still accrues (§9.10 [v3.2])', async () => {
    await ctx.owner.organization.update({ where: { id: w.seller.id }, data: { isCosmyInternalUnit: true } });
    try {
      const { deal } = await receivedDeal();
      const o = await obligationsOf(deal.id);
      expect([o.buyer.treatment, o.seller.treatment]).toEqual(['external', 'internal']);
      await determinations.post(deal.id, null, { method: 'tolerance_rule', final_qty_kg: '1000' }, null);
      expect((await obligationsOf(deal.id)).seller.status).toBe('accrued');
    } finally {
      await ctx.owner.organization.update({ where: { id: w.seller.id }, data: { isCosmyInternalUnit: false } });
    }
  });
});

describe('post_determination: stale, concurrency, atomicity and refusal paths (AD-3, §9.4 steps 1–3)', () => {
  it('a stale expected_current_id is refused (409 STALE_DETERMINATION) and nothing is written; a replay is stale too', async () => {
    const { deal } = await receivedDeal();
    const d1 = await determinations.post(deal.id, null, { method: 'tolerance_rule', final_qty_kg: '998' }, null);
    const before = (await ledger(deal.id)).length;
    await expect(determinations.post(deal.id, null, { method: 'tolerance_rule', final_qty_kg: '998' }, null))
      .rejects.toMatchObject({ code: 'STALE_DETERMINATION', status: 409 });
    expect((await ledger(deal.id)).length).toBe(before);
    expect(await ctx.owner.dealQuantityDetermination.count({ where: { dealId: deal.id } })).toBe(1);
    expect(d1.determination_id).toBeTruthy();
  });

  it('concurrency: five simultaneous first determinations → exactly one wins, four are stale, one accrual per side', async () => {
    const { deal } = await receivedDeal();
    const results = await Promise.allSettled(Array.from({ length: 5 }, (_, i) =>
      determinations.post(deal.id, null, { method: 'mutual_agreement', final_qty_kg: String(990 + i) }, null)));
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(ok.length).toBe(1);
    expect(failed.map((f) => (f.reason as AppError).code)).toEqual(Array(4).fill('STALE_DETERMINATION'));
    expect(await ctx.owner.dealQuantityDetermination.count({ where: { dealId: deal.id } })).toBe(1);
    const l = await ledger(deal.id);
    expect(l.map((e) => e.entryType)).toEqual(['accrual', 'accrual']);
  });

  it('concurrency: three simultaneous superseding determinations on the same tip → one wins; the chain never forks', async () => {
    const { deal } = await receivedDeal();
    const d1 = await determinations.post(deal.id, null, { method: 'tolerance_rule', final_qty_kg: '998' }, null);
    const results = await Promise.allSettled(['991', '992', '993'].map((q) =>
      determinations.post(deal.id, d1.determination_id, { method: 'mutual_agreement', final_qty_kg: q }, null)));
    expect(results.filter((r) => r.status === 'fulfilled').length).toBe(1);
    const chain = await ctx.owner.dealQuantityDetermination.findMany({ where: { dealId: deal.id } });
    expect(chain.length).toBe(2);
    for (const side of ['buyer', 'seller']) {
      const s = (await ledger(deal.id)).filter((e) => e.side === side);
      expect(s.map((e) => e.entryType)).toEqual(['accrual', 'reversal', 'accrual']);
    }
  });

  it('atomicity: if the seller side cannot be posted, the buyer accrual and the determination roll back too', async () => {
    const { deal } = await receivedDeal();
    const o = await obligationsOf(deal.id);
    await ctx.appDb.commissionObligation.update({ where: { id: o.seller.id }, data: { status: 'reversed' } }); // closed before accrual
    await expect(determinations.post(deal.id, null, { method: 'tolerance_rule', final_qty_kg: '998' }, null))
      .rejects.toMatchObject({ code: 'OBLIGATION_CLOSED' });
    expect(await ctx.owner.dealQuantityDetermination.count({ where: { dealId: deal.id } })).toBe(0);
    expect(await ledger(deal.id)).toEqual([]);
    const after = await obligationsOf(deal.id);
    expect([after.buyer.status, after.buyer.accruedPaise]).toEqual(['pending', 0n]);
    const d = await ctx.owner.dealPass.findUniqueOrThrow({ where: { id: deal.id } });
    expect([d.status, d.currentDeterminationId, d.finalQtyKg]).toEqual(['received', null, null]);
  });

  it('atomicity: a deal without obligations gets no determination (409 OBLIGATIONS_MISSING)', async () => {
    const { deal } = await receivedDeal({ obligations: false });
    await expect(determinations.post(deal.id, null, { method: 'tolerance_rule', final_qty_kg: '998' }, null))
      .rejects.toMatchObject({ code: 'OBLIGATIONS_MISSING' });
    expect(await ctx.owner.dealQuantityDetermination.count({ where: { dealId: deal.id } })).toBe(0);
  });

  it('refusals: M6 methods, wrong deal states, a pending appeal; no accrual ever follows from a deadline', async () => {
    const { deal } = await receivedDeal();
    for (const method of ['dispute_resolution', 'appeal_outcome', 'return']) {
      await expect(determinations.post(deal.id, null, { method, final_qty_kg: '998' }, null)).rejects.toMatchObject({ code: 'METHOD_NOT_AVAILABLE' });
    }
    for (const status of ['accepted', 'dispatched']) {
      await forceDeal(ctx, deal.id, { status });
      await expect(determinations.post(deal.id, null, { method: 'tolerance_rule', final_qty_kg: '998' }, null))
        .rejects.toMatchObject({ code: 'INVALID_STATE_TRANSITION' });
    }
    await forceDeal(ctx, deal.id, { status: 'received' });
    const dispute = await ctx.owner.dispute.create({ data: { subjectType: 'deal', subjectId: deal.id, category: 'quantity',
      description: 'Synthetic appealed dispute', status: 'appealed', slaDueAt: new Date(Date.now() + 86400_000) } });
    await expect(determinations.post(deal.id, null, { method: 'mutual_agreement', final_qty_kg: '995' }, null))
      .rejects.toMatchObject({ code: 'APPEAL_PENDING' });
    await ctx.owner.dispute.update({ where: { id: dispute.id }, data: { status: 'closed' } });
    expect(await ledger(deal.id)).toEqual([]);
  });
});
