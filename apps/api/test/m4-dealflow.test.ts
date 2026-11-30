import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DealFulfilmentService } from '../src/modules/dealpass/deal-fulfilment.service';
import { bearer, http, reauth, startApp, TestCtx } from './helpers';
import { as, evidenceFile } from './helpers-m2';
import {
  accept, acceptedDeal, API, B, dispatch, idem, propose, receive, S, stockedOffer, TERMS, TradeWorld, tradeWorld,
} from './helpers-deal';

// M4 Increment 2 — the participant DealPass flows end to end through the API (§4.3, §9.1–§9.7, §11.13, §13.8, §13.9).
// Synthetic organisations, stock and test-only commission rules only (B2/B3 are not approved). Golden figures at the synthetic
// 100 bps test rate: 998 kg × ₹60.00 = 5,988,000 paise base → 59,880 paise per side.
let ctx: TestCtx;
let t: TradeWorld;

const get = (path: string, who = B(t)) => http(ctx).get(`${API}${path}`).set(who);
const post = (path: string, body: object, who = B(t)) => http(ctx).post(`${API}${path}`).set(who).set(idem()).send(body);
const lot = async (id: string) => ctx.owner.inventoryLot.findUniqueOrThrow({ where: { id } });
const ledger = async (dealId: string) => ctx.owner.commissionLedgerEntry.findMany({ where: { dealId }, orderBy: [{ side: 'asc' }, { at: 'asc' }] });

beforeAll(async () => {
  // Test-app configuration only (as sweep.test.ts does): this file drives hundreds of requests per minute as the same seller user,
  // which the per-user limit (300/min) would correctly refuse. The limiter itself is unchanged and is tested in its own file.
  ctx = await startApp({ RATE_LIMIT_AUTH_PER_MIN: '10000', RATE_LIMIT_USER_PER_MIN: '100000' });
  t = await tradeWorld(ctx, 'm4f');
}, 600000);
afterAll(async () => { await ctx.close(); });

describe('Negotiation and atomic acceptance (§9.1 rules 1–3, §11.13, AD-4, AD-5, B20)', () => {
  it('propose → both owners accept the same version and hash → reservation, obligations, accepted, contacts — all in one step', async () => {
    const { offerId, lotId } = await stockedOffer(ctx, t, '1000.000');
    const p = await propose(ctx, t, offerId, '1000', '6000');
    expect(p.status).toBe(201);
    expect(p.body.content_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(p.body.est_commission).toEqual({ buyer: '60000', seller: '60000' });
    // The stored version recomputes to its hash (AD-5): the server built it from stored values.
    const versions = (await get(`/deals/${p.body.deal_id}/versions`)).body;
    expect([versions.length, versions[0].content_hash, versions[0].hash_version]).toEqual([1, p.body.content_hash, 'dealpass-hash-v1']);

    // Buyer staff hold deal:propose, not deal:accept (§9.1 rule 1): 403.
    expect((await accept(ctx, as(t.buyerStaff, t.buyer.id), p.body.deal_id, p.body.version_id, p.body.content_hash)).status).toBe(403);
    // A wrong hash is refused and audited; nothing is recorded.
    const wrong = await accept(ctx, B(t), p.body.deal_id, p.body.version_id, '0'.repeat(64));
    expect([wrong.status, wrong.body.error.code]).toEqual([409, 'HASH_MISMATCH']);

    const a1 = await accept(ctx, B(t), p.body.deal_id, p.body.version_id, p.body.content_hash);
    expect([a1.status, a1.body.status, a1.body.waiting_for]).toEqual([200, 'negotiating', 'seller']);
    expect((await accept(ctx, B(t), p.body.deal_id, p.body.version_id, p.body.content_hash)).body.error.code).toBe('ALREADY_CONFIRMED');
    // B20: no contact before both owners accept.
    const early = await get(`/deals/${p.body.deal_id}/counterparty-contact`);
    expect([early.status, early.body.error.code]).toEqual([403, 'CONTACT_NOT_REVEALED']);
    expect((await lot(lotId)).qtyReserved.toFixed(3)).toBe('0.000');

    const a2 = await accept(ctx, S(t), p.body.deal_id, p.body.version_id, p.body.content_hash);
    expect([a2.status, a2.body.status, a2.body.contacts_revealed]).toEqual([200, 'accepted', true]);
    const l = await lot(lotId);
    expect([l.qtyReserved.toFixed(3), l.qtyAvailable.toFixed(3)]).toEqual(['1000.000', '0.000']);
    const items = await ctx.owner.dealItem.findMany({ where: { dealId: p.body.deal_id } });
    expect(items.map((i) => [i.lotId, i.qtyKg.toFixed(3), i.dealVersionId, Boolean(i.reserveMovementId)])).toEqual([[lotId, '1000.000', p.body.version_id, true]]);
    const mv = await ctx.owner.inventoryMovement.findUniqueOrThrow({ where: { id: items[0].reserveMovementId! } });
    expect([mv.type, mv.dealItemId, mv.qtyKg.toFixed(3)]).toEqual(['reserve', items[0].id, '1000.000']);
    const obl = await ctx.owner.commissionObligation.findMany({ where: { dealId: p.body.deal_id }, orderBy: { side: 'asc' } });
    expect(obl.map((o) => [o.side, o.status, o.accruedPaise])).toEqual([['buyer', 'pending', 0n], ['seller', 'pending', 0n]]);
    const confirmations = await ctx.owner.dealConfirmation.findMany({ where: { dealId: p.body.deal_id, type: 'terms_accept' } });
    expect(confirmations.map((c) => c.contentHashSeen)).toEqual([p.body.content_hash, p.body.content_hash]);

    // Contacts are visible to both parties now; every view is audited; contacts never appear in other deal responses.
    const c = await get(`/deals/${p.body.deal_id}/counterparty-contact`);
    expect(c.status).toBe(200);
    expect(c.body.contacts.map((x: { email: string }) => x.email)).toContain(t.aggOwner.email);
    expect(await ctx.owner.auditLog.count({ where: { action: 'deal.contact_viewed', resourceId: p.body.deal_id } })).toBe(1);
    for (const r of ['', '/versions', '/determinations', '/confirmations']) {
      expect(JSON.stringify((await get(`/deals/${p.body.deal_id}${r}`)).body)).not.toContain(t.aggOwner.email);
    }
  });

  it('a counter supersedes the latest version: accepting the older one is 409 VERSION_CONFLICT; only the counterparty counters', async () => {
    const { offerId } = await stockedOffer(ctx, t, '1000.000');
    const p = await propose(ctx, t, offerId, '800', '6000');
    // The proposer cannot counter its own version.
    expect((await post(`/deals/${p.body.deal_id}/counter`, { version_id: p.body.version_id, qty_kg: '800', price_paise_per_kg: '6100', terms: TERMS })).body.error.code)
      .toBe('NOT_COUNTERPARTY');
    const c = await post(`/deals/${p.body.deal_id}/counter`, { version_id: p.body.version_id, qty_kg: '800', price_paise_per_kg: '6200', terms: TERMS }, S(t));
    expect([c.status, c.body.kind, c.body.version_no]).toEqual([201, 'counter', 2]);
    expect(c.body.content_hash).not.toBe(p.body.content_hash);
    const stale = await accept(ctx, B(t), p.body.deal_id, p.body.version_id, p.body.content_hash);
    expect([stale.status, stale.body.error.code]).toEqual([409, 'VERSION_CONFLICT']);
    // Counter on a stale version: 409.
    expect((await post(`/deals/${p.body.deal_id}/counter`, { version_id: p.body.version_id, qty_kg: '800', price_paise_per_kg: '6100', terms: TERMS })).body.error.code)
      .toBe('VERSION_CONFLICT');
    // The buyer accepts v2; the seller (proposer of v2) also has to accept it explicitly.
    expect((await accept(ctx, B(t), p.body.deal_id, c.body.version_id, c.body.content_hash)).body.waiting_for).toBe('seller');
    expect((await accept(ctx, S(t), p.body.deal_id, c.body.version_id, c.body.content_hash)).body.status).toBe('accepted');
  });

  it('reject and withdraw end a negotiation; an expired version (P-01) ends it through the job, never by accepting', async () => {
    const { offerId } = await stockedOffer(ctx, t, '1000.000');
    const r = await propose(ctx, t, offerId, '100');
    expect((await post(`/deals/${r.body.deal_id}/reject`, {}, B(t))).body.error.code).toBe('NOT_COUNTERPARTY');
    expect((await post(`/deals/${r.body.deal_id}/reject`, { reason: 'Price too low (synthetic)' }, S(t))).body.status).toBe('rejected');
    const w = await propose(ctx, t, offerId, '100');
    expect((await post(`/deals/${w.body.deal_id}/withdraw`, {}, S(t))).body.error.code).toBe('NOT_PROPOSER');
    expect((await post(`/deals/${w.body.deal_id}/withdraw`, {})).body.status).toBe('withdrawn');
    const e = await propose(ctx, t, offerId, '100');
    expect(await ctx.app.get(DealFulfilmentService).runVersionExpiry(new Date(Date.now() + 73 * 3600_000))).toBeGreaterThanOrEqual(1);
    expect((await get(`/deals/${e.body.deal_id}`)).body.status).toBe('expired');
    expect((await accept(ctx, B(t), e.body.deal_id, e.body.version_id, e.body.content_hash)).body.error.code).toBe('INVALID_STATE_TRANSITION');
  });

  it('O-02: two deals accepted at once on the last 500 kg — one succeeds, the other is 409 INSUFFICIENT_QUANTITY; stock never negative', async () => {
    // Repeated: a lock-order defect (deal item inserted before the lot lock) deadlocked here once in five Linux CI runs.
    for (let round = 0; round < 5; round++) {
      const { offerId, lotId } = await stockedOffer(ctx, t, '500.000');
      const d1 = await propose(ctx, t, offerId, '500');
      const d2 = await propose(ctx, t, offerId, '500');
      for (const d of [d1, d2]) expect((await accept(ctx, B(t), d.body.deal_id, d.body.version_id, d.body.content_hash)).status).toBe(200);
      const results = await Promise.all([d1, d2].map((d) => accept(ctx, S(t), d.body.deal_id, d.body.version_id, d.body.content_hash)));
      expect(results.map((r) => r.status).sort(), `round ${round}`).toEqual([200, 409]);
      expect(results.find((r) => r.status === 409)!.body.error.code).toBe('INSUFFICIENT_QUANTITY');
      const l = await lot(lotId);
      expect([l.qtyReserved.toFixed(3), l.qtyAvailable.toFixed(3)]).toEqual(['500.000', '0.000']);
      // The losing deal stays negotiating with no reservation, no obligations and no seller acceptance.
      const loser = results[0].status === 409 ? d1 : d2;
      expect((await get(`/deals/${loser.body.deal_id}`)).body.status).toBe('negotiating');
      expect(await ctx.owner.commissionObligation.count({ where: { dealId: loser.body.deal_id } })).toBe(0);
      expect(await ctx.owner.dealItem.count({ where: { dealId: loser.body.deal_id } })).toBe(0);
    }
  });

  it('related-party candidate check (SPEC-37): a shared member blocks POST /deals with 422 RELATED_PARTY and raises a flag', async () => {
    const { offerId } = await stockedOffer(ctx, t, '100.000');
    await ctx.owner.organizationMember.create({ data: { orgId: t.outsider.id, userId: t.aggOwner.userId, roleId: '0195f000-0000-7000-8000-000000000102',
      status: 'active', joinedAt: new Date() } });
    const r = await http(ctx).post(`${API}/deals`).set(as(t.outsiderOwner, t.outsider.id)).set(idem())
      .send({ offer_id: offerId, qty_kg: '50', price_paise_per_kg: '6000', terms: TERMS });
    expect([r.status, r.body.error.code, r.body.error.details.reason_codes]).toEqual([422, 'RELATED_PARTY', ['RELATED_PARTY_SHARED_MEMBER']]);
    expect(await ctx.owner.fraudFlag.count({ where: { ruleCode: 'deal_related_party', resourceId: offerId } })).toBe(1);
    expect(await ctx.owner.dealPass.count({ where: { buyerOrgId: t.outsider.id, offerId } })).toBe(0);
  });

  it('an aggregator never buys its own offer (SPEC-40), and quantities are bounded by the offer', async () => {
    const { offerId } = await stockedOffer(ctx, t, '100.000');
    const own = await http(ctx).post(`${API}/deals`).set(S(t)).set(idem()).send({ offer_id: offerId, qty_kg: '10', price_paise_per_kg: '6000', terms: TERMS });
    expect(own.body.error.code).toBe('OWN_OFFER');
    expect((await propose(ctx, t, offerId, '100.001')).body.error.code).toBe('INVALID_QUANTITY');
  });
});

describe('Fulfilment: dispatch, receipt, tolerance, quality, waiver, completion (§9.4–§9.7)', () => {
  it('dispatch and receipt need evidence; a file of another organisation is not found', async () => {
    const d = await acceptedDeal(ctx, t);
    expect((await post(`/deals/${d.dealId}/dispatch`, { qty_kg: '1000', evidence_file_ids: [] }, S(t))).status).toBe(400);
    const foreign = await evidenceFile(ctx, t.buyerOwner, t.buyer.id);
    expect((await post(`/deals/${d.dealId}/dispatch`, { qty_kg: '1000', evidence_file_ids: [foreign] }, S(t))).status).toBe(404);
    expect((await get(`/deals/${d.dealId}`)).body.status).toBe('accepted');
  });

  it('the full happy path posts exactly one accrual per side and completes only when every §9.7 condition holds', async () => {
    const d = await acceptedDeal(ctx, t);
    const byBuyer = await post(`/deals/${d.dealId}/dispatch`, { qty_kg: '1000', evidence_file_ids: [await evidenceFile(ctx, t.buyerOwner, t.buyer.id)] });
    expect(byBuyer.status).toBe(403);
    const ds = await dispatch(ctx, t, d.dealId, '1000');
    expect([ds.status, ds.body.status, ds.body.eway_bill_missing]).toEqual([200, 'dispatched', false]);
    const l = await lot(d.lotId);
    expect([l.qtyReserved.toFixed(3), l.qtySold.toFixed(3)]).toEqual(['0.000', '1000.000']);
    expect((await post(`/deals/${d.dealId}/receive`, { qty_kg: '998', evidence_file_ids: [await evidenceFile(ctx, t.aggOwner, t.agg.id)] }, S(t))).status).toBe(403);

    const rc = await receive(ctx, t, d.dealId, '998');
    expect([rc.status, rc.body.status, rc.body.outcome, rc.body.determination.final_qty_kg]).toEqual([200, 'quantity_final', 'tolerance_rule', '998.000']);
    expect(rc.body.determination.commission.map((c: { target_paise: string }) => c.target_paise)).toEqual(['59880', '59880']);
    const deal = (await get(`/deals/${d.dealId}`)).body;
    expect([deal.status, deal.quality_status, Boolean(deal.claim_window_ends_at)]).toEqual(['quantity_final', 'pending', true]);
    expect((await ledger(d.dealId)).map((e) => [e.side, e.entryType, e.amountPaise])).toEqual([['buyer', 'accrual', 59880n], ['seller', 'accrual', 59880n]]);

    // A waiver before quality is resolved is refused; quality accept alone does not complete (claim window still open).
    const det = rc.body.determination.determination_id;
    expect((await post(`/deals/${d.dealId}/claim-waiver`, { determination_id: det, content_hash: d.hash })).body.error.code).toBe('QUALITY_NOT_RESOLVED');
    const qa = await post(`/deals/${d.dealId}/quality/accept`, {});
    expect([qa.status, qa.body.quality_status, qa.body.status]).toEqual([200, 'accepted', 'quantity_final']);
    // Each owner waives for its own org; the first waiver does not close the window.
    const w1 = await post(`/deals/${d.dealId}/claim-waiver`, { determination_id: det, content_hash: d.hash });
    expect([w1.status, w1.body.status, w1.body.claim_window_closed]).toEqual([200, 'quantity_final', false]);
    const w2 = await post(`/deals/${d.dealId}/claim-waiver`, { determination_id: det, content_hash: d.hash }, S(t));
    expect([w2.status, w2.body.status, w2.body.claim_window_closed]).toEqual([200, 'completed', true]);
    // Completion never touches commission (§9.2): still one accrual per side; obligations accrued.
    expect((await ledger(d.dealId)).length).toBe(2);
    const actions = (await ctx.owner.auditLog.findMany({ where: { resourceId: d.dealId } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['deal.proposed', 'deal.terms_accepted', 'deal.accepted', 'deal.dispatched', 'deal.received',
      'deal.quantity_final', 'deal.quality_accepted', 'deal.claim_waived', 'deal.claim_window_closed', 'deal.completed']));
    // Completed is final: a quality dispute is refused.
    expect((await post(`/deals/${d.dealId}/quality/dispute`, { reason: 'Too late (synthetic)', evidence_file_ids: [await evidenceFile(ctx, t.buyerOwner, t.buyer.id)] })).status)
      .toBe(409);
  });

  it('S2 outside tolerance: a quantity dispute opens, the hold is set, B6 posts a provisional minimum; a mutual figure supersedes it; nothing is decided', async () => {
    const d = await acceptedDeal(ctx, t);
    await dispatch(ctx, t, d.dealId, '1000');
    const rc = await receive(ctx, t, d.dealId, '950');
    expect([rc.body.outcome, rc.body.determination.method, rc.body.determination.is_provisional, rc.body.determination.final_qty_kg])
      .toEqual(['quantity_dispute', 'undisputed_minimum', true, '950.000']);
    const dispute = await ctx.owner.dispute.findUniqueOrThrow({ where: { id: rc.body.dispute_id } });
    expect([dispute.category, dispute.status, dispute.raisedByOrgId, dispute.affectsCommission]).toEqual(['quantity', 'open', null, true]);
    const deal = await ctx.owner.dealPass.findUniqueOrThrow({ where: { id: d.dealId } });
    expect(deal.disputeHold).toBe(true);
    expect((await ctx.owner.commissionObligation.findMany({ where: { dealId: d.dealId } })).every((o) => o.disputeHold)).toBe(true);

    // Different figures: no determination yet.
    const q1 = await post(`/deals/${d.dealId}/quantity/confirm`, { qty_kg: '960' });
    expect(q1.body.agreed).toBe(false);
    const q2 = await post(`/deals/${d.dealId}/quantity/confirm`, { qty_kg: '970' }, S(t));
    expect(q2.body.agreed).toBe(false);
    // A one-sided confirmation closes nothing (SPEC-44).
    expect((await ctx.owner.dispute.findUniqueOrThrow({ where: { id: rc.body.dispute_id } })).status).toBe('open');
    // The buyer moves to the seller's figure: both confirmed 970 on the same current determination → mutual_agreement.
    const q3 = await post(`/deals/${d.dealId}/quantity/confirm`, { qty_kg: '970' });
    expect([q3.body.agreed, q3.body.determination.method, q3.body.determination.is_provisional, q3.body.determination.final_qty_kg])
      .toEqual([true, 'mutual_agreement', false, '970.000']);
    expect((await ledger(d.dealId)).filter((e) => e.side === 'buyer').map((e) => [e.entryType, e.amountPaise]))
      .toEqual([['accrual', 57000n], ['reversal', -57000n], ['accrual', 58200n]]);
    // SPEC-44 (approved): the system-opened quantity dispute closes by recorded bilateral agreement in the same transaction, with its
    // own disposition and audit event, and the holds are released because no other deal-affecting dispute is open.
    expect(q3.body.closed_dispute_ids).toEqual([rc.body.dispute_id]);
    const closed = await ctx.owner.dispute.findUniqueOrThrow({ where: { id: rc.body.dispute_id } });
    expect([closed.status, closed.outcome, closed.resolvedAt !== null]).toEqual(['closed', 'mutual_agreement', true]);
    expect(closed.outcomeRationale).toContain(q3.body.determination.determination_id);
    expect(await ctx.owner.auditLog.count({ where: { action: 'dispute.closed_by_agreement', resourceId: rc.body.dispute_id } })).toBe(1);
    expect((await ctx.owner.dealPass.findUniqueOrThrow({ where: { id: d.dealId } })).disputeHold).toBe(false);
    expect((await ctx.owner.commissionObligation.findMany({ where: { dealId: d.dealId } })).every((o) => !o.disputeHold)).toBe(true);
    expect(await ctx.owner.auditLog.count({ where: { action: 'deal.hold_released', resourceId: d.dealId } })).toBe(1);
    // A stale expected determination is refused.
    expect((await post(`/deals/${d.dealId}/quantity/confirm`, { qty_kg: '970', expected_determination_id: rc.body.determination.determination_id })).body.error.code)
      .toBe('STALE_DETERMINATION');
    // Idempotent: a repeated confirmation after the agreement neither posts another determination nor closes anything again.
    const dets = await ctx.owner.dealQuantityDetermination.count({ where: { dealId: d.dealId } });
    const q4 = await post(`/deals/${d.dealId}/quantity/confirm`, { qty_kg: '970' });
    expect([q4.status, q4.body.agreed]).toEqual([200, false]);
    expect(await ctx.owner.dealQuantityDetermination.count({ where: { dealId: d.dealId } })).toBe(dets);
    expect(await ctx.owner.auditLog.count({ where: { action: 'dispute.closed_by_agreement', resourceId: rc.body.dispute_id } })).toBe(1);
    expect(await ctx.owner.auditLog.count({ where: { action: 'deal.hold_released', resourceId: d.dealId } })).toBe(1);
  });

  it('SPEC-44: a system-opened quantity dispute already claimed by staff (under_review) also closes by agreement (§11.18)', async () => {
    const d = await acceptedDeal(ctx, t);
    await dispatch(ctx, t, d.dealId, '1000');
    const rc = await receive(ctx, t, d.dealId, '950');
    await ctx.owner.dispute.update({ where: { id: rc.body.dispute_id }, data: { status: 'under_review' } }); // fixture: M6 claim step
    await post(`/deals/${d.dealId}/quantity/confirm`, { qty_kg: '955' }, S(t));
    const q = await post(`/deals/${d.dealId}/quantity/confirm`, { qty_kg: '955' });
    expect([q.body.agreed, q.body.closed_dispute_ids]).toEqual([true, [rc.body.dispute_id]]);
    const closed = await ctx.owner.dispute.findUniqueOrThrow({ where: { id: rc.body.dispute_id } });
    expect([closed.status, closed.outcome]).toEqual(['closed', 'mutual_agreement']);
    const audit = await ctx.owner.auditLog.findFirstOrThrow({ where: { action: 'dispute.closed_by_agreement', resourceId: rc.body.dispute_id } });
    expect(audit.before).toMatchObject({ status: 'under_review' });
    expect((await ctx.owner.dealPass.findUniqueOrThrow({ where: { id: d.dealId } })).disputeHold).toBe(false);
  });

  it('SPEC-44: closing the quantity dispute by agreement keeps the hold while another deal-affecting dispute is open', async () => {
    const d = await acceptedDeal(ctx, t);
    await dispatch(ctx, t, d.dealId, '1000');
    const rc = await receive(ctx, t, d.dealId, '950');
    const f = await evidenceFile(ctx, t.buyerOwner, t.buyer.id);
    const qd = await post(`/deals/${d.dealId}/quality/dispute`, { reason: 'FFA above the agreed limit (synthetic)', evidence_file_ids: [f] });
    expect(qd.status).toBe(200);
    await post(`/deals/${d.dealId}/quantity/confirm`, { qty_kg: '960' }, S(t));
    const q = await post(`/deals/${d.dealId}/quantity/confirm`, { qty_kg: '960' });
    expect([q.body.agreed, q.body.closed_dispute_ids]).toEqual([true, [rc.body.dispute_id]]);
    const quality = await ctx.owner.dispute.findFirstOrThrow({ where: { subjectId: d.dealId, category: 'quality' } });
    expect(quality.status).toBe('open'); // a party-raised dispute is never closed by agreement on quantity
    expect((await ctx.owner.dealPass.findUniqueOrThrow({ where: { id: d.dealId } })).disputeHold).toBe(true);
    expect(await ctx.owner.auditLog.count({ where: { action: 'deal.hold_released', resourceId: d.dealId } })).toBe(0);
  });

  it('SPEC-44: a quantity dispute already pending a staff determination is left to the dispute workflow', async () => {
    const d = await acceptedDeal(ctx, t);
    await dispatch(ctx, t, d.dealId, '1000');
    const rc = await receive(ctx, t, d.dealId, '940');
    await ctx.owner.dispute.update({ where: { id: rc.body.dispute_id }, data: { status: 'determination_pending' } }); // fixture: M6 staff step
    await post(`/deals/${d.dealId}/quantity/confirm`, { qty_kg: '945' }, S(t));
    const q = await post(`/deals/${d.dealId}/quantity/confirm`, { qty_kg: '945' });
    expect([q.body.agreed, q.body.closed_dispute_ids]).toEqual([true, []]);
    const dispute = await ctx.owner.dispute.findUniqueOrThrow({ where: { id: rc.body.dispute_id } });
    expect([dispute.status, dispute.outcome]).toEqual(['determination_pending', null]);
    expect((await ctx.owner.dealPass.findUniqueOrThrow({ where: { id: d.dealId } })).disputeHold).toBe(true);
  });

  it('quality dispute inside the claim window opens a quality dispute and the hold; after the window it is 422 CLAIM_WINDOW_CLOSED', async () => {
    const d = await acceptedDeal(ctx, t);
    await dispatch(ctx, t, d.dealId);
    await receive(ctx, t, d.dealId, '1000');
    const f = await evidenceFile(ctx, t.buyerOwner, t.buyer.id);
    const qd = await post(`/deals/${d.dealId}/quality/dispute`, { reason: 'FFA above the agreed 5.0% (synthetic)', evidence_file_ids: [f] });
    expect([qd.status, qd.body.quality_status]).toEqual([200, 'disputed']);
    const dispute = await ctx.owner.dispute.findUniqueOrThrow({ where: { id: qd.body.dispute_id } });
    expect([dispute.category, dispute.affectsCommission, dispute.raisedByOrgId]).toEqual(['quality', true, t.buyer.id]);

    const late = await acceptedDeal(ctx, t);
    await dispatch(ctx, t, late.dealId);
    await receive(ctx, t, late.dealId, '1000');
    // Simulated time (owner client, test setup only): the claim window has ended.
    await ctx.owner.dealPass.update({ where: { id: late.dealId }, data: { claimWindowEndsAt: new Date(Date.now() - 1000) } });
    const r = await post(`/deals/${late.dealId}/quality/dispute`, { reason: 'Raised too late (synthetic)', evidence_file_ids: [await evidenceFile(ctx, t.buyerOwner, t.buyer.id)] });
    expect([r.status, r.body.error.code]).toEqual([422, 'CLAIM_WINDOW_CLOSED']);
    // With the window closed and quality pending, the hourly job does not complete it; once quality is accepted it does.
    const job = ctx.app.get(DealFulfilmentService);
    await job.runCompletion();
    expect((await get(`/deals/${late.dealId}`)).body.status).toBe('quantity_final');
    expect((await post(`/deals/${late.dealId}/quality/accept`, {})).body.status).toBe('completed');
  });

  it('Q-07 by amendment in quantity_final: price only; both accept with the hash → price_adjustment re-post; quality adjusted', async () => {
    const d = await acceptedDeal(ctx, t);
    await dispatch(ctx, t, d.dealId);
    await receive(ctx, t, d.dealId, '998');
    expect((await post(`/deals/${d.dealId}/amendments`, { qty_kg: '990' }, S(t))).body.error.code).toBe('AMENDMENT_FIELD_NOT_ALLOWED');
    const am = await post(`/deals/${d.dealId}/amendments`, { price_paise_per_kg: '5500' }, S(t));
    expect([am.status, am.body.kind]).toEqual([201, 'amendment']);
    expect((await get(`/deals/${d.dealId}`)).body.amendment_pending).toBe(true);
    const a1 = await post(`/deals/${d.dealId}/amendments/${am.body.version_id}/accept`, { content_hash: am.body.content_hash }, S(t));
    expect(a1.body.waiting_for).toBe('buyer');
    const a2 = await post(`/deals/${d.dealId}/amendments/${am.body.version_id}/accept`, { content_hash: am.body.content_hash });
    expect([a2.status, a2.body.determination.method, a2.body.determination.price_paise_per_kg]).toEqual([200, 'price_adjustment', '5500']);
    // 998 × 5500 = 5,489,000 → 1% = 54,890 per side.
    expect(a2.body.determination.commission.map((c: { target_paise: string }) => c.target_paise)).toEqual(['54890', '54890']);
    const deal = (await get(`/deals/${d.dealId}`)).body;
    expect([deal.accepted_version_id, deal.amendment_pending, deal.quality_status]).toEqual([am.body.version_id, false, 'adjusted']);
  });

  it('P-10 alert mode: no e-way bill above the threshold stamps the deal and flags it for Compliance; dispatch still succeeds', async () => {
    const d = await acceptedDeal(ctx, t); // 1000 kg × ₹60 = ₹60,000 > ₹50,000 threshold
    const ds = await dispatch(ctx, t, d.dealId, '1000', {});
    expect([ds.status, ds.body.eway_bill_missing]).toEqual([200, true]);
    const deal = await ctx.owner.dealPass.findUniqueOrThrow({ where: { id: d.dealId } });
    expect([Boolean(deal.ewayBillMissingAt), deal.ewayBillModeAtDispatch]).toEqual([true, 'alert']);
    expect(await ctx.owner.fraudFlag.count({ where: { ruleCode: 'eway_bill_missing', resourceId: d.dealId } })).toBe(1);
  });

  it('P-10 require mode (set through maker-checker): no e-way bill above the threshold is 422 and nothing moves; with one it dispatches', async () => {
    const setMode = async (value: string) => {
      const p = await http(ctx).post(`${API}/admin/settings`).set(bearer(t.compliance))
        .send({ key: 'eway_bill_mode', value, reason: `Synthetic test: e-way bill mode ${value} (M4 Increment 2)` });
      expect(p.status).toBe(202);
      const a = await http(ctx).post(`${API}/admin/actions/${p.body.id}/approve`).set(bearer(t.sa)).send(await reauth(t.sa));
      expect(a.status).toBe(200);
    };
    await setMode('require');
    try {
      const d = await acceptedDeal(ctx, t);
      const refused = await dispatch(ctx, t, d.dealId, '1000', {});
      expect([refused.status, refused.body.error.code]).toEqual([422, 'EWAY_BILL_REQUIRED']);
      expect([(await get(`/deals/${d.dealId}`)).body.status, (await lot(d.lotId)).qtyReserved.toFixed(3)]).toEqual(['accepted', '1000.000']);
      const ok = await dispatch(ctx, t, d.dealId, '1000', { eway_bill_no: '123456789012' });
      expect([ok.status, ok.body.eway_bill_missing]).toEqual([200, false]);
      expect((await ctx.owner.dealPass.findUniqueOrThrow({ where: { id: d.dealId } })).ewayBillModeAtDispatch).toBe('require');
    } finally {
      await setMode('alert'); // the run database is shared by later test files
    }
  });

  it('a quantity amendment accepted before dispatch moves the reservation; the old item keeps its history', async () => {
    const d = await acceptedDeal(ctx, t);
    const am = await post(`/deals/${d.dealId}/amendments`, { qty_kg: '800' });
    expect(am.status).toBe(201);
    // Nothing moves until both accept: the accepted version stays in force.
    expect((await lot(d.lotId)).qtyReserved.toFixed(3)).toBe('1000.000');
    await post(`/deals/${d.dealId}/amendments/${am.body.version_id}/accept`, { content_hash: am.body.content_hash });
    const both = await post(`/deals/${d.dealId}/amendments/${am.body.version_id}/accept`, { content_hash: am.body.content_hash }, S(t));
    expect([both.status, both.body.accepted_version_id]).toEqual([200, am.body.version_id]);
    const l = await lot(d.lotId);
    expect([l.qtyReserved.toFixed(3), l.qtyAvailable.toFixed(3)]).toEqual(['800.000', '200.000']);
    const items = await ctx.owner.dealItem.findMany({ where: { dealId: d.dealId }, orderBy: { createdAt: 'asc' } });
    expect(items.map((i) => [i.dealVersionId, i.qtyKg.toFixed(3), Boolean(i.reserveMovementId)])).toEqual([[d.versionId, '1000.000', true],
      [am.body.version_id, '800.000', true]]);
    // Dispatch now draws on the amended reservation only.
    expect((await dispatch(ctx, t, d.dealId, '800.001')).body.error.code).toBe('DISPATCH_QUANTITY_INVALID');
    expect((await dispatch(ctx, t, d.dealId, '800')).status).toBe(200);
  });

  it('P-03 reminders go to the buyer\'s owners on days 2 and 5, once each, and change nothing', async () => {
    const job = ctx.app.get(DealFulfilmentService);
    const d = await acceptedDeal(ctx, t);
    await dispatch(ctx, t, d.dealId);
    const day = 86400_000;
    const count = async () => ctx.owner.auditLog.count({ where: { action: 'deal.receipt_reminder_sent', resourceId: d.dealId } });
    await job.runReceiptReminders(new Date(Date.now() + 1.5 * day));
    expect(await count()).toBe(0);
    await job.runReceiptReminders(new Date(Date.now() + 2.1 * day));
    await job.runReceiptReminders(new Date(Date.now() + 2.2 * day)); // no duplicate
    expect(await count()).toBe(1);
    await job.runReceiptReminders(new Date(Date.now() + 5.1 * day));
    expect(await count()).toBe(2);
    expect(ctx.mail.lastTo(t.buyerOwner.email, 'deal_receipt_reminder')?.data.day).toBe('5');
    const deal = await ctx.owner.dealPass.findUniqueOrThrow({ where: { id: d.dealId } });
    expect([deal.status, deal.confirmationOverdueAt, deal.disputeHold]).toEqual(['dispatched', null, false]);
  });

  it('a partial dispatch releases the undispatched remainder; more than reserved is refused', async () => {
    const d = await acceptedDeal(ctx, t);
    expect((await dispatch(ctx, t, d.dealId, '1000.001')).body.error.code).toBe('DISPATCH_QUANTITY_INVALID');
    await dispatch(ctx, t, d.dealId, '900');
    const l = await lot(d.lotId);
    expect([l.qtyReserved.toFixed(3), l.qtySold.toFixed(3), l.qtyAvailable.toFixed(3)]).toEqual(['0.000', '900.000', '100.000']);
  });
});

describe('Cancellation, jobs and settlement separation (§9.1 rule 6, §9.2, P-03, P-09, B19, SPEC-38)', () => {
  it('a one-sided cancel request is a flag only; the counterparty agreeing cancels, releases stock and reverses obligations with no entries', async () => {
    const d = await acceptedDeal(ctx, t);
    expect((await post(`/deals/${d.dealId}/cancel-request`, { reason_code: 'logistics' }, S(t))).status).toBe(400); // B19: reason required
    const r = await post(`/deals/${d.dealId}/cancel-request`, { reason_code: 'logistics', reason: 'Truck unavailable this week (synthetic)' }, S(t));
    expect([r.status, r.body.status]).toEqual([200, 'accepted']);
    expect(await ctx.owner.fraudFlag.count({ where: { ruleCode: 'deal_cancel_requested', resourceId: d.dealId } })).toBe(1);
    expect((await post(`/deals/${d.dealId}/cancel-agree`, {}, S(t))).body.error.code).toBe('NO_COUNTERPARTY_REQUEST');
    const a = await post(`/deals/${d.dealId}/cancel-agree`, {});
    expect([a.status, a.body.status]).toEqual([200, 'cancelled']);
    expect((await lot(d.lotId)).qtyAvailable.toFixed(3)).toBe('1000.000');
    const obl = await ctx.owner.commissionObligation.findMany({ where: { dealId: d.dealId } });
    expect(obl.map((o) => o.status)).toEqual(['reversed', 'reversed']);
    expect(await ledger(d.dealId)).toEqual([]);
  });

  it('after dispatch there is no cancellation (409)', async () => {
    const d = await acceptedDeal(ctx, t);
    await dispatch(ctx, t, d.dealId);
    expect((await post(`/deals/${d.dealId}/cancel-request`, { reason_code: 'other', reason: 'Changed our mind (synthetic)' })).body.error.code).toBe('CANCEL_NOT_ALLOWED');
  });

  it('P-09 and P-03 jobs only alert and open cases: no release, no status change, no accrual', async () => {
    const job = ctx.app.get(DealFulfilmentService);
    const a = await acceptedDeal(ctx, t);
    await job.runReservationAlert(new Date(Date.now() + 15 * 86400_000));
    expect(await ctx.owner.fraudFlag.count({ where: { ruleCode: 'reservation_not_dispatched', resourceId: a.dealId } })).toBe(1);
    expect([(await get(`/deals/${a.dealId}`)).body.status, (await lot(a.lotId)).qtyReserved.toFixed(3)]).toEqual(['accepted', '1000.000']);

    const s1 = await acceptedDeal(ctx, t);
    await dispatch(ctx, t, s1.dealId);
    await job.runNonResponse(new Date(Date.now() + 8 * 86400_000));
    const deal = await ctx.owner.dealPass.findUniqueOrThrow({ where: { id: s1.dealId } });
    expect([deal.status, Boolean(deal.confirmationOverdueAt), deal.disputeHold]).toEqual(['dispatched', true, true]);
    expect(await ctx.owner.dispute.count({ where: { subjectId: s1.dealId, category: 'non_response', status: 'open' } })).toBe(1);
    expect(await ledger(s1.dealId)).toEqual([]);
    // The hold blocks receipt now (§9.1 rule 7) until the dispute workflow resolves it (M6).
    expect((await receive(ctx, t, s1.dealId, '1000')).body.error.code).toBe('ON_HOLD');
  });

  it('settlement (Category B) is reported and confirmed between the parties and never touches commission or the deal status', async () => {
    const d = await acceptedDeal(ctx, t);
    await dispatch(ctx, t, d.dealId);
    await receive(ctx, t, d.dealId, '1000');
    const before = await ledger(d.dealId);
    const rep = await post(`/deals/${d.dealId}/settlements`, { amount_paise: '6000000', method: 'NEFT', settled_on: '2026-11-18', reference_no: 'SYN-NEFT-1' });
    expect([rep.status, rep.body.context, rep.body.notice]).toEqual([201, 'deal', 'Reported by the parties. COSMY Group does not process, hold or verify these funds.']);
    expect((await get(`/deals/${d.dealId}`)).body.settlement_status).toBe('reported');
    expect((await http(ctx).post(`${API}/settlements/${rep.body.id}/confirm`).set(B(t)).set(idem())).status).toBe(403); // the reporter cannot confirm
    expect((await http(ctx).post(`${API}/settlements/${rep.body.id}/confirm`).set(S(t)).set(idem())).status).toBe(200);
    const deal = (await get(`/deals/${d.dealId}`)).body;
    expect([deal.settlement_status, deal.status]).toEqual(['confirmed', 'quantity_final']); // B27 = decouple
    expect(await ledger(d.dealId)).toEqual(before);
    const obl = await ctx.owner.commissionObligation.findMany({ where: { dealId: d.dealId } });
    expect(obl.every((o) => o.status === 'accrued')).toBe(true); // settlement never marks commission paid (§9.2 rule 2)
  });
});

describe('Cross-organisation authorization on every write route (S-01, SPEC-03)', () => {
  it('an outsider gets 404 on every deal write route, with its own org or the victim org in the header', async () => {
    const d = await acceptedDeal(ctx, t);
    const routes = ['accept', 'counter', 'reject', 'withdraw', 'cancel-request', 'cancel-agree', 'dispatch', 'receive', 'quantity/confirm',
      'quality/accept', 'quality/dispute', 'amendments', 'claim-waiver', 'settlements'];
    for (const r of routes) {
      for (const org of [t.outsider.id, t.buyer.id]) {
        const res = await http(ctx).post(`${API}/deals/${d.dealId}/${r}`).set(bearer(t.outsiderOwner)).set('X-Org-Id', org).set(idem()).send({});
        expect(res.status, `${r} with ${org === t.buyer.id ? 'victim' : 'own'} org`).toBe(404);
      }
    }
    expect((await http(ctx).get(`${API}/deals/${d.dealId}/counterparty-contact`).set(as(t.outsiderOwner, t.outsider.id))).status).toBe(404);
  });

  it('staff with deal:propose cannot take binding actions (deal:accept): accept, quantity confirm, waiver, cancel', async () => {
    const d = await acceptedDeal(ctx, t);
    const staff = as(t.buyerStaff, t.buyer.id);
    for (const r of ['cancel-request', 'quantity/confirm', 'claim-waiver', 'quality/accept']) {
      expect((await http(ctx).post(`${API}/deals/${d.dealId}/${r}`).set(staff).set(idem()).send({})).status, r).toBe(403);
    }
    // Staff may read the deal and see the contact after acceptance (deal:propose).
    expect((await http(ctx).get(`${API}/deals/${d.dealId}/counterparty-contact`).set(staff)).status).toBe(200);
  });
});

describe('SVC-09 regression through the deal flow: rule activation rejection needs 2FA', () => {
  it('a Super Admin rejecting a pending rule without re-authentication is refused', async () => {
    const p = await http(ctx).post(`${API}/admin/commission/rules`).set(bearer(t.finance)).send({ reason: 'Synthetic rule to reject', side: 'seller',
      scope: 'org', org_id: t.outsider.id, rate_bps: 50, effective_from: new Date(Date.now() + 86400_000).toISOString(), test_only: true });
    expect(p.status).toBe(202);
    expect((await http(ctx).post(`${API}/admin/actions/${p.body.id}/reject`).set(bearer(t.sa)).send({ reason: 'No step-up (synthetic)' })).status).toBe(400);
    const ok = await http(ctx).post(`${API}/admin/actions/${p.body.id}/reject`).set(bearer(t.sa)).send({ reason: 'Not validated (synthetic)', ...(await reauth(t.sa)) });
    expect(ok.status).toBe(200);
  });
});
