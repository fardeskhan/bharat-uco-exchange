import { DISPUTE_LIFECYCLE, statusChanges } from '@ucoex/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DisputesService } from '../src/modules/disputes/disputes.service';
import { MailService } from '../src/platform/mail.service';
import { PrismaService } from '../src/platform/prisma.service';
import { http, newStaff, reauth, StaffSession, startApp, TestCtx } from './helpers';
import { acceptedDeal, API, B, dispatch, receive, S, tradeWorld, TradeWorld } from './helpers-deal';
import { as, confirmedRecord, evidenceFile } from './helpers-m2';

// M6 disputes and appeals (v3.2 §11.18, §10.4, §10.5, §13.10, §13.12, B10, P-04/P-05/P-06). Synthetic data, real deals and
// collections through the API. Each resolution is proposed by Compliance and executes only when a different checker approves it.

let ctx: TestCtx;
let t: TradeWorld;
let comp2: StaffSession;
let ir: StaffSession;
let sa2: StaffSession;

const auth = (s: StaffSession) => ({ Authorization: `Bearer ${s.token}` });
const staff = (s: StaffSession, path: string, body: object = {}) => http(ctx).post(`${API}${path}`).set(auth(s)).send(body);
async function approve(id: string, who: StaffSession = t.sa) {
  return http(ctx).post(`${API}/admin/actions/${id}/approve`).set(auth(who)).send(await reauth(who));
}
async function reject(id: string, who: StaffSession = t.sa) {
  return http(ctx).post(`${API}/admin/actions/${id}/reject`).set(auth(who)).send({ reason: 'Returned for more evidence', ...(await reauth(who)) });
}
/** A deal received outside tolerance: the system opens a quantity dispute and a provisional determination accrues on 900 kg (B6). */
async function quantityDispute() {
  const d = await acceptedDeal(ctx, t);
  expect((await dispatch(ctx, t, d.dealId, '1000')).status).toBe(200);
  const r = await receive(ctx, t, d.dealId, '900');
  expect([r.status, r.body.outcome]).toEqual([200, 'quantity_dispute']);
  return { dealId: d.dealId, disputeId: r.body.dispute_id as string };
}
async function claimed(disputeId: string) {
  const c = await staff(t.compliance, `/admin/disputes/${disputeId}/claim`);
  expect([c.status, c.body.status]).toEqual([200, 'under_review']);
}
async function sellerEvidence(disputeId: string) {
  const f = await evidenceFile(ctx, t.aggOwner, t.agg.id);
  const e = await http(ctx).post(`${API}/disputes/${disputeId}/evidence`).set(S(t)).send({ comment: 'Weighbridge slip (synthetic)', evidence_file_ids: [f] });
  expect(e.status).toBe(200);
  return f;
}
const dispute = (id: string) => ctx.owner.dispute.findUniqueOrThrow({ where: { id } });
const deal = (id: string) => ctx.owner.dealPass.findUniqueOrThrow({ where: { id } });

beforeAll(async () => {
  ctx = await startApp();
  t = await tradeWorld(ctx, 'm6');
  comp2 = await newStaff(ctx, ['compliance'], 'm6comp2');
  ir = await newStaff(ctx, ['independent_reviewer'], 'm6ir');
  sa2 = await newStaff(ctx, ['super_admin'], 'm6sa2');
});
afterAll(async () => { await ctx.close(); });

describe('M6 deal quantity dispute: review, maker-checker resolution, appeal (§11.18, B10)', () => {
  it('claim, information request and response, a returned proposal, then an approved resolution posts a dispute_resolution determination', async () => {
    const { dealId, disputeId } = await quantityDispute();
    expect((await deal(dealId)).disputeHold).toBe(true);
    await claimed(disputeId);
    const info = await staff(t.compliance, `/admin/disputes/${disputeId}/request-info`, { org_id: t.agg.id, message: 'Send the dispatch weighbridge slip.' });
    expect(info.body.status).toBe('awaiting_party');
    const file = await sellerEvidence(disputeId);
    expect((await dispute(disputeId)).status).toBe('under_review');
    await staff(t.compliance, `/admin/disputes/${disputeId}/notes`, { note: 'Internal: slips disagree by 50 kg.' });
    const partyView = await http(ctx).get(`${API}/disputes/${disputeId}`).set(B(t));
    expect(partyView.status).toBe(200);
    expect(partyView.body.evidence.some((e: { kind: string }) => e.kind === 'internal_note')).toBe(false);
    const outsider = await http(ctx).get(`${API}/disputes/${disputeId}`).set({ Authorization: `Bearer ${t.outsiderOwner.token}`, 'X-Org-Id': t.outsider.id });
    expect(outsider.status).toBe(404);

    const noRef = await staff(t.compliance, `/admin/disputes/${disputeId}/propose`, { outcome: 'adjusted', rationale: 'Weighbridge evidence supports 950 kg.',
      evidence_refs: [], effects: { determination: { final_qty_kg: '950' } }, reason: 'Resolve the quantity dispute' });
    expect(noRef.body.error.code).toBe('EVIDENCE_REFERENCE_REQUIRED');
    const p1 = await staff(t.compliance, `/admin/disputes/${disputeId}/propose`, { outcome: 'adjusted', rationale: 'Weighbridge evidence supports 950 kg.',
      evidence_refs: [file], effects: { determination: { final_qty_kg: '950' } }, reason: 'Resolve the quantity dispute' });
    expect(p1.status).toBe(202);
    expect((await dispute(disputeId)).status).toBe('determination_pending');
    expect((await approve(p1.body.id, t.compliance)).status).not.toBe(200); // the maker never approves
    expect((await reject(p1.body.id)).status).toBe(200);
    expect((await dispute(disputeId)).status).toBe('under_review');

    const p2 = await staff(t.compliance, `/admin/disputes/${disputeId}/propose`, { outcome: 'adjusted', rationale: 'Weighbridge evidence supports 950 kg.',
      evidence_refs: [file], effects: { determination: { final_qty_kg: '950' } }, reason: 'Resolve the quantity dispute' });
    const ok = await approve(p2.body.id, comp2); // a second Compliance user may check (§5.4)
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const d = await dispute(disputeId);
    expect([d.status, d.outcome, d.appealDeadline !== null]).toEqual(['resolved', 'adjusted', true]);
    const dl = await deal(dealId);
    expect([dl.status, dl.finalQtyKg?.toFixed(3), dl.disputeHold]).toEqual(['quantity_final', '950.000', true]); // held through the appeal window
    const det = await ctx.owner.dealQuantityDetermination.findUniqueOrThrow({ where: { id: dl.currentDeterminationId! } });
    expect([det.method, det.adminActionId, det.isProvisional]).toEqual(['dispute_resolution', p2.body.id, false]);
    const buyerOb = await ctx.owner.commissionObligation.findFirstOrThrow({ where: { dealId, side: 'buyer' } });
    expect(buyerOb.accruedPaise).toBe(57000n); // 950 kg × ₹60 × 1%
  });

  it('a party appeals once within B10; the decision is by an uninvolved reviewer; a changed outcome posts appeal_outcome and closes', async () => {
    const { dealId, disputeId } = await quantityDispute();
    await claimed(disputeId);
    const file = await sellerEvidence(disputeId);
    const p = await staff(t.compliance, `/admin/disputes/${disputeId}/propose`, { outcome: 'adjusted', rationale: 'Split the difference at 950 kg.',
      evidence_refs: [file], effects: { determination: { final_qty_kg: '950' } }, reason: 'Resolve' });
    expect((await approve(p.body.id)).status).toBe(200);
    const ap = await http(ctx).post(`${API}/disputes/${disputeId}/appeal`).set(S(t)).set('Idempotency-Key', crypto.randomUUID())
      .send({ grounds: 'The dispatch slip shows 1,000 kg was loaded (synthetic).', evidence_file_ids: [] });
    expect([ap.status, ap.body.status]).toEqual([200, 'appealed']);
    const again = await http(ctx).post(`${API}/disputes/${disputeId}/appeal`).set(S(t)).set('Idempotency-Key', crypto.randomUUID())
      .send({ grounds: 'Second appeal from the same party (synthetic).', evidence_file_ids: [] });
    expect(again.body.error.code).toBe('ALREADY_APPEALED');
    // A determination from any M4 source is refused while the appeal is pending.
    expect((await dispute(disputeId)).status).toBe('appealed');

    // The original checker (t.sa) may not decide; an uninvolved Super Admin proposes, an Independent Reviewer confirms (DEC-M6-1).
    expect((await staff(t.sa, `/admin/disputes/${disputeId}/appeal-decision`, { decision: 'upheld_original', rationale: 'Original stands on the evidence.', reason: 'Appeal' })).status).toBe(403);
    const dec = await staff(sa2, `/admin/disputes/${disputeId}/appeal-decision`, { decision: 'changed', outcome: 'upheld', rationale: 'The dispatch slip is reliable: 1000 kg.',
      evidence_refs: [file], effects: { determination: { final_qty_kg: '1000' } }, reason: 'Appeal decision' });
    expect(dec.status, JSON.stringify(dec.body)).toBe(202);
    expect((await approve(dec.body.id, t.sa)).status).not.toBe(200); // excluded: checker of the decision under appeal
    const ok = await approve(dec.body.id, ir);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const d = await dispute(disputeId);
    expect([d.status, d.outcome]).toEqual(['closed', 'upheld']);
    const dl = await deal(dealId);
    expect([dl.finalQtyKg?.toFixed(3), dl.disputeHold]).toEqual(['1000.000', false]);
    const det = await ctx.owner.dealQuantityDetermination.findUniqueOrThrow({ where: { id: dl.currentDeterminationId! } });
    expect(det.method).toBe('appeal_outcome');
    const appeal = await ctx.owner.disputeAppeal.findFirstOrThrow({ where: { disputeId } });
    expect([appeal.decision, appeal.decidedBy]).toEqual(['changed', sa2.userId]);
    await expect(ctx.appDb.disputeAppeal.update({ where: { id: appeal.id }, data: { decision: 'upheld_original' } })).rejects.toThrow(/APPEAL_GUARD/);
  });

  it('§9.4 step 3 / §11.18: a mutual agreement during the appeal posts, closes the dispute and records the appeal as withdrawn, in one transaction', async () => {
    const { dealId, disputeId } = await quantityDispute();
    await claimed(disputeId);
    const file = await sellerEvidence(disputeId);
    const p = await staff(t.compliance, `/admin/disputes/${disputeId}/propose`, { outcome: 'adjusted', rationale: 'Split the difference at 950 kg.',
      evidence_refs: [file], effects: { determination: { final_qty_kg: '950' } }, reason: 'Resolve' });
    expect((await approve(p.body.id)).status).toBe(200);
    const ap = await http(ctx).post(`${API}/disputes/${disputeId}/appeal`).set(S(t)).set('Idempotency-Key', crypto.randomUUID())
      .send({ grounds: 'The dispatch slip shows 1,000 kg was loaded (synthetic).', evidence_file_ids: [] });
    expect(ap.body.status).toBe('appealed');
    // An appeal decision is proposed but not yet approved when the parties settle between themselves.
    const dec = await staff(sa2, `/admin/disputes/${disputeId}/appeal-decision`, { decision: 'upheld_original', rationale: 'Original stands on the evidence.', reason: 'Appeal' });
    expect(dec.status).toBe(202);
    const current = (await deal(dealId)).currentDeterminationId;
    const confirm = (who: Record<string, string>) => http(ctx).post(`${API}/deals/${dealId}/quantity/confirm`).set(who).set('Idempotency-Key', crypto.randomUUID())
      .send({ qty_kg: '980', expected_determination_id: current });
    expect((await confirm(B(t))).body.agreed).toBe(false);
    const both = await confirm(S(t));
    expect([both.status, both.body.agreed, both.body.appeals_withdrawn], JSON.stringify(both.body)).toEqual([200, true, [disputeId]]);
    const d = await dispute(disputeId);
    expect([d.status, d.outcome]).toEqual(['closed', 'adjusted']); // the merits outcome stands; the agreed quantity is the new determination
    const appeal = await ctx.owner.disputeAppeal.findFirstOrThrow({ where: { disputeId } });
    expect([appeal.decision, appeal.decidedAt !== null, appeal.newAdminActionId]).toEqual(['withdrawn', true, null]);
    const dl = await deal(dealId);
    const det = await ctx.owner.dealQuantityDetermination.findUniqueOrThrow({ where: { id: dl.currentDeterminationId! } });
    expect([det.method, det.finalQtyKg.toFixed(3), dl.disputeHold]).toEqual(['mutual_agreement', '980.000', false]);
    expect(await ctx.owner.auditLog.count({ where: { action: 'dispute.appeal_withdrawn', resourceId: disputeId } })).toBe(1);
    // The pending appeal decision can no longer execute.
    expect((await approve(dec.body.id, ir)).status).not.toBe(200);
    expect((await dispute(disputeId)).status).toBe('closed');
  });

  it('a voided outcome voids the deal and reverses the commission; the appeal window then closes it and releases the hold', async () => {
    const { dealId, disputeId } = await quantityDispute();
    await claimed(disputeId);
    const file = await sellerEvidence(disputeId);
    const p = await staff(t.compliance, `/admin/disputes/${disputeId}/propose`, { outcome: 'voided', rationale: 'Oil was contaminated and returned (synthetic).',
      evidence_refs: [file], effects: {}, reason: 'Void the deal' });
    expect(p.status, JSON.stringify(p.body)).toBe(202);
    const ok = await approve(p.body.id);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await deal(dealId)).status).toBe('voided');
    const obs = await ctx.owner.commissionObligation.findMany({ where: { dealId } });
    expect(obs.map((o) => [o.status, o.balancePaise])).toEqual([['reversed', 0n], ['reversed', 0n]]);
    await ctx.owner.dispute.update({ where: { id: disputeId }, data: { appealDeadline: new Date(Date.now() - 1000) } }); // simulate time
    const r = await ctx.app.get(DisputesService).runClose(new Date());
    expect(r.closed).toBeGreaterThanOrEqual(1);
    expect((await dispute(disputeId)).status).toBe('closed');
    expect((await deal(dealId)).disputeHold).toBe(false);
  });
});

describe('M6 participant disputes (§13.10)', () => {
  it('a party raises an `other` dispute in the claim window (hold), cannot duplicate it, and withdraws it (hold released)', async () => {
    const d = await acceptedDeal(ctx, t);
    await dispatch(ctx, t, d.dealId, '1000');
    await receive(ctx, t, d.dealId, '1000'); // within tolerance → quantity_final
    const o = await http(ctx).post(`${API}/disputes`).set(B(t)).set('Idempotency-Key', crypto.randomUUID())
      .send({ subject_type: 'deal', subject_id: d.dealId, category: 'other', description: 'Drums were mislabelled (synthetic).', evidence_file_ids: [] });
    expect([o.status, o.body.status, o.body.raised_by]).toEqual([201, 'open', 'party']);
    expect((await deal(d.dealId)).disputeHold).toBe(true);
    const dup = await http(ctx).post(`${API}/disputes`).set(B(t)).set('Idempotency-Key', crypto.randomUUID())
      .send({ subject_type: 'deal', subject_id: d.dealId, category: 'other', description: 'Same again (synthetic).', evidence_file_ids: [] });
    expect(dup.body.error.code).toBe('DISPUTE_EXISTS');
    const q = await http(ctx).post(`${API}/disputes`).set(B(t)).set('Idempotency-Key', crypto.randomUUID())
      .send({ subject_type: 'deal', subject_id: d.dealId, category: 'quality', description: 'Quality (synthetic).', evidence_file_ids: [] });
    expect(q.body.error.code).toBe('CATEGORY_NOT_AVAILABLE');
    const w = await http(ctx).post(`${API}/disputes/${o.body.id}/withdraw`).set(B(t)).send({ reason: 'Resolved between us' });
    expect([w.status, w.body.status]).toEqual([200, 'withdrawn']);
    expect((await deal(d.dealId)).disputeHold).toBe(false);
    expect((await http(ctx).get(`${API}/disputes`).set(B(t))).body.some((x: { id: string }) => x.id === o.body.id)).toBe(true);
  });

  it('outside the B24 claim window a party dispute is refused (CLAIM_WINDOW_CLOSED); commission disputes stay possible', async () => {
    const d = await acceptedDeal(ctx, t);
    await dispatch(ctx, t, d.dealId, '1000');
    await receive(ctx, t, d.dealId, '1000');
    await ctx.owner.$executeRawUnsafe(`UPDATE deal_passes SET claim_window_ends_at = now() - interval '1 minute' WHERE id = '${d.dealId}'`);
    const o = await http(ctx).post(`${API}/disputes`).set(B(t)).set('Idempotency-Key', crypto.randomUUID())
      .send({ subject_type: 'deal', subject_id: d.dealId, category: 'quantity', description: 'Late quantity claim (synthetic).', evidence_file_ids: [] });
    expect(o.body.error.code).toBe('CLAIM_WINDOW_CLOSED');
    const ob = await ctx.owner.commissionObligation.findFirstOrThrow({ where: { dealId: d.dealId, side: 'buyer' } });
    const c = await http(ctx).post(`${API}/disputes`).set(B(t)).set('Idempotency-Key', crypto.randomUUID())
      .send({ subject_type: 'commission', subject_id: ob.id, category: 'commission_rate', description: 'The rate is not the agreed one (synthetic).', evidence_file_ids: [] });
    expect([c.status, c.body.affected_sides]).toEqual([201, ['buyer']]);
    const obs = await ctx.owner.commissionObligation.findMany({ where: { dealId: d.dealId } });
    expect(Object.fromEntries(obs.map((x) => [x.side, x.disputeHold]))).toEqual({ buyer: true, seller: false });
  });
});

describe('M6 collection dispute: §10.4 correction and §10.5 inventory', () => {
  async function receivedRecord(qty = '100.000') {
    const c = await confirmedRecord(ctx, t, qty);
    const l = await http(ctx).post(`${API}/lots`).set(S(t)).set('Idempotency-Key', crypto.randomUUID()).send({ storage_location_id: t.storageId, uco_grade: 'A' });
    const r = await http(ctx).post(`${API}/lots/${l.body.id}/receive`).set(S(t)).set('Idempotency-Key', crypto.randomUUID()).send({ record_ids: [c.rid] });
    expect(r.status).toBe(201);
    const f = await evidenceFile(ctx, t.genOwner, t.gen.id);
    const dp = await http(ctx).post(`${API}/collections/${c.id}/records/${c.rid}/dispute`).set(as(t.genOwner, t.gen.id))
      .send({ description: 'The scale was not zeroed (synthetic).', evidence_file_ids: [f] });
    expect(dp.status).toBe(201);
    return { requestId: c.id, rid: c.rid, lotId: l.body.id as string, disputeId: dp.body.dispute_id as string, file: f };
  }

  it('a downward correction re-issues the record (no generator confirmation) and adjusts the same lot', async () => {
    const c = await receivedRecord('100.000');
    await claimed(c.disputeId);
    const p = await staff(t.compliance, `/admin/disputes/${c.disputeId}/propose`, { outcome: 'adjusted', rationale: 'Re-weighed: 90 kg.',
      evidence_refs: [c.file], effects: { corrected_qty_kg: '90' }, reason: 'Collection correction' });
    expect(p.status, JSON.stringify(p.body)).toBe(202);
    const ok = await approve(p.body.id);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const req = await ctx.owner.collectionRequest.findUniqueOrThrow({ where: { id: c.requestId } });
    expect(req.status).toBe('confirmed');
    const corr = await ctx.owner.collectionRecord.findFirstOrThrow({ where: { supersedesId: c.rid } });
    expect([corr.correctionKind, corr.qtyKg.toFixed(3), corr.createdByDisputeId]).toEqual(['dispute_resolution', '90.000', c.disputeId]);
    const lot = await ctx.owner.inventoryLot.findUniqueOrThrow({ where: { id: c.lotId } });
    expect(lot.qtyAvailable.toFixed(3)).toBe('90.000');
    const m = await ctx.owner.inventoryMovement.findFirstOrThrow({ where: { lotId: c.lotId, type: 'adjust_loss' } });
    expect([m.correctionKind, m.disputeId, m.adminActionId, m.collectionRecordId, m.correctionRecordId]).toEqual(['same_lot', c.disputeId, p.body.id, c.rid, corr.id]);
    // The corrected record can never be received again (receipt uniqueness across the chain).
    const again = await http(ctx).post(`${API}/lots/${c.lotId}/receive`).set(S(t)).set('Idempotency-Key', crypto.randomUUID()).send({ record_ids: [corr.id] });
    expect(again.status).not.toBe(201);
  });

  it('when the lot is short, a collection loss needs the aggregator treatment notice first; then it is recorded with a high flag', async () => {
    const c = await receivedRecord('100.000');
    // Sell most of the lot: an offer and an accepted deal reserve 95 kg of it.
    const o = await http(ctx).post(`${API}/offers`).set(S(t)).send({ lot_id: c.lotId, qty_offered: '95', indicative_price_paise_per_kg: '6000',
      quality: { ffa_max_pct: '5.0' }, delivery_terms: 'Ex works', valid_until: new Date(Date.now() + 7 * 86400_000).toISOString() });
    await http(ctx).post(`${API}/offers/${o.body.id}/publish`).set(S(t));
    const dp = await http(ctx).post(`${API}/deals`).set(B(t)).set('Idempotency-Key', crypto.randomUUID()).send({ offer_id: o.body.id, qty_kg: '95',
      price_paise_per_kg: '6000', terms: { quality: { ffa_max_pct: '5.0' }, delivery: { incoterm: 'ex_works' } } });
    for (const who of [B(t), S(t)]) {
      await http(ctx).post(`${API}/deals/${dp.body.deal_id}/accept`).set(who).set('Idempotency-Key', crypto.randomUUID())
        .send({ version_id: dp.body.version_id, content_hash: dp.body.content_hash });
    }
    expect((await ctx.owner.inventoryLot.findUniqueOrThrow({ where: { id: c.lotId } })).qtyAvailable.toFixed(3)).toBe('5.000');
    await claimed(c.disputeId);
    const body = { outcome: 'adjusted', rationale: 'Only 60 kg was collected.', evidence_refs: [c.file], effects: { corrected_qty_kg: '60' }, reason: 'Collection loss' };
    const noNotice = await staff(t.compliance, `/admin/disputes/${c.disputeId}/propose`, body);
    expect(noNotice.body.error.code).toBe('AGGREGATOR_NOTICE_REQUIRED');
    const n = await staff(t.compliance, `/admin/disputes/${c.disputeId}/aggregator-notice`, { proposed_treatment: 'collection_loss',
      notice: 'The lot is short by 35 kg; we intend to record a collection loss.' });
    expect(n.body.status).toBe('awaiting_party');
    await http(ctx).post(`${API}/disputes/${c.disputeId}/evidence`).set(S(t)).send({ comment: 'Accepted (synthetic).', evidence_file_ids: [] });
    const p = await staff(t.compliance, `/admin/disputes/${c.disputeId}/propose`, body);
    expect(p.status, JSON.stringify(p.body)).toBe(202);
    expect((await approve(p.body.id)).status).toBe(200);
    const loss = await ctx.owner.collectionLoss.findFirstOrThrow({ where: { disputeId: c.disputeId } });
    expect([loss.qtyKg.toFixed(3), loss.fraudFlagId !== null]).toEqual(['35.000', true]);
    const lot = await ctx.owner.inventoryLot.findUniqueOrThrow({ where: { id: c.lotId } });
    expect(lot.qtyAvailable.toFixed(3)).toBe('0.000'); // never negative
    expect(await ctx.owner.disputeNotice.count({ where: { disputeId: c.disputeId, proposedTreatment: 'collection_loss' } })).toBe(1);
    expect(await ctx.owner.fraudFlag.count({ where: { ruleCode: 'collection_overstatement', resourceId: c.requestId } })).toBe(1);
  });

  it('cross-lot (§10.5): the short remainder comes from another lot of the same aggregator, after a cross-lot notice, with inspection evidence across locations', async () => {
    const c = await receivedRecord('100.000');
    // Reserve 95 kg of L1 so it is short.
    const o = await http(ctx).post(`${API}/offers`).set(S(t)).send({ lot_id: c.lotId, qty_offered: '95', indicative_price_paise_per_kg: '6000',
      quality: { ffa_max_pct: '5.0' }, delivery_terms: 'Ex works', valid_until: new Date(Date.now() + 7 * 86400_000).toISOString() });
    await http(ctx).post(`${API}/offers/${o.body.id}/publish`).set(S(t));
    const dp = await http(ctx).post(`${API}/deals`).set(B(t)).set('Idempotency-Key', crypto.randomUUID()).send({ offer_id: o.body.id, qty_kg: '95',
      price_paise_per_kg: '6000', terms: { quality: { ffa_max_pct: '5.0' }, delivery: { incoterm: 'ex_works' } } });
    for (const who of [B(t), S(t)]) {
      await http(ctx).post(`${API}/deals/${dp.body.deal_id}/accept`).set(who).set('Idempotency-Key', crypto.randomUUID())
        .send({ version_id: dp.body.version_id, content_hash: dp.body.content_hash });
    }
    // L2 at another storage location of the same aggregator, holding 50 kg.
    const st = await http(ctx).post(`${API}/storage-locations`).set(S(t)).send({ name: 'Synthetic Depot Two', address: '2 Synthetic Road', pincode: '431001',
      capacity_kg: '5000', ownership: 'own' });
    const l2 = await http(ctx).post(`${API}/lots`).set(S(t)).set('Idempotency-Key', crypto.randomUUID()).send({ storage_location_id: st.body.id, uco_grade: 'A' });
    const r2 = await confirmedRecord(ctx, t, '50.000');
    expect((await http(ctx).post(`${API}/lots/${l2.body.id}/receive`).set(S(t)).set('Idempotency-Key', crypto.randomUUID()).send({ record_ids: [r2.rid] })).status).toBe(201);
    await claimed(c.disputeId);
    const body = (extra: object = {}) => ({ outcome: 'adjusted', rationale: 'Only 60 kg was collected.', evidence_refs: [c.file],
      effects: { corrected_qty_kg: '60', cross_lot: { lot_id: l2.body.id, reason: 'Same aggregator, nearest depot with stock', ...extra } }, reason: 'Cross-lot correction' });
    expect((await staff(t.compliance, `/admin/disputes/${c.disputeId}/propose`, body())).body.error.code).toBe('AGGREGATOR_NOTICE_REQUIRED');
    await staff(t.compliance, `/admin/disputes/${c.disputeId}/aggregator-notice`, { proposed_treatment: 'cross_lot', notice: 'We intend to take 35 kg from lot L2.' });
    const count = await evidenceFile(ctx, t.aggOwner, t.agg.id);
    await http(ctx).post(`${API}/disputes/${c.disputeId}/evidence`).set(S(t)).send({ comment: 'Stock count at depot two (synthetic).', evidence_file_ids: [count] });
    expect((await staff(t.compliance, `/admin/disputes/${c.disputeId}/propose`, body())).body.error.code).toBe('INSPECTION_EVIDENCE_REQUIRED');
    const p = await staff(t.compliance, `/admin/disputes/${c.disputeId}/propose`, body({ inspection_evidence_ref: count }));
    expect(p.status, JSON.stringify(p.body)).toBe(202);
    const ok = await approve(p.body.id);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const corr = await ctx.owner.collectionRecord.findFirstOrThrow({ where: { supersedesId: c.rid } });
    const same = await ctx.owner.inventoryMovement.findFirstOrThrow({ where: { lotId: c.lotId, type: 'adjust_loss' } });
    const cross = await ctx.owner.inventoryMovement.findFirstOrThrow({ where: { lotId: l2.body.id, type: 'adjust_loss' } });
    expect([same.correctionKind, same.qtyKg.toFixed(3)]).toEqual(['same_lot', '5.000']);
    expect([cross.correctionKind, cross.qtyKg.toFixed(3), cross.correctionOriginLotId, cross.collectionRecordId, cross.correctionRecordId, cross.disputeId,
      cross.adminActionId, cross.evidenceRefs.includes(count)]).toEqual(['cross_lot', '35.000', c.lotId, c.rid, corr.id, c.disputeId, p.body.id, true]);
    expect((await ctx.owner.inventoryLot.findUniqueOrThrow({ where: { id: l2.body.id } })).qtyAvailable.toFixed(3)).toBe('15.000');
    expect(await ctx.owner.collectionLoss.count({ where: { disputeId: c.disputeId } })).toBe(0);
    // It appears in the collection-corrections report as its own line (never netted).
    const rep = await http(ctx).get(`${API}/admin/reports/collection-corrections`).set({ Authorization: `Bearer ${t.sa.token}` });
    expect(rep.body.rows.some((x: { correction_kind: string; dispute_id: string }) => x.correction_kind === 'cross_lot' && x.dispute_id === c.disputeId)).toBe(true);
  });
});

describe('M6 dispute e-mail notifications (transactional outbox)', () => {
  it('claim, information request, resolution and appeal queue e-mails to the right owners in the same transaction; capture mode never delivers', async () => {
    const mail = ctx.app.get(MailService);
    const { disputeId } = await quantityDispute();
    await claimed(disputeId);
    const rows = await ctx.owner.notification.findMany({ where: { type: 'dispute_under_review' } });
    expect(rows.length).toBeGreaterThanOrEqual(2); // buyer and seller owners
    expect(rows.every((r) => ['queued', 'captured'].includes(r.status))).toBe(true);
    await staff(t.compliance, `/admin/disputes/${disputeId}/request-info`, { org_id: t.agg.id, message: 'Send the dispatch slip.' });
    const run = await mail.runDelivery(new Date());
    expect(run.attempted).toBeGreaterThanOrEqual(3);
    const seller = mail.lastTo(t.aggOwner.email.toLowerCase(), 'dispute_info_requested');
    expect([seller?.data.ref, Boolean(seller?.data.due)]).toEqual([disputeId.slice(0, 8), true]);
    expect(mail.lastTo(t.buyerOwner.email.toLowerCase(), 'dispute_info_requested')).toBeUndefined(); // only the party asked
    const done = await ctx.owner.notification.findMany({ where: { type: { in: ['dispute_under_review', 'dispute_info_requested'] }, status: 'captured' } });
    expect(done.length).toBeGreaterThanOrEqual(3);
    expect(done.every((n) => n.payloadEnc === null && n.providerMessageId === null)).toBe(true); // nothing delivered, nothing kept
    expect(await ctx.owner.auditLog.count({ where: { action: 'dispute.notified', resourceId: disputeId } })).toBeGreaterThanOrEqual(2);

    const file = await sellerEvidence(disputeId);
    const p = await staff(t.compliance, `/admin/disputes/${disputeId}/propose`, { outcome: 'adjusted', rationale: 'Weighbridge evidence supports 950 kg.',
      evidence_refs: [file], effects: { determination: { final_qty_kg: '950' } }, reason: 'Resolve' });
    expect((await approve(p.body.id)).status).toBe(200);
    await mail.runDelivery(new Date());
    const resolved = mail.lastTo(t.buyerOwner.email.toLowerCase(), 'dispute_resolved');
    expect([resolved?.data.outcome, Boolean(resolved?.data.appeal_deadline)]).toEqual(['adjusted', true]);
  });

  it('an e-mail queued in a transaction that rolls back never exists; an unrenderable message fails without keeping its payload', async () => {
    const mail = ctx.app.get(MailService);
    const before = await ctx.owner.notification.count();
    await expect(ctx.app.get(PrismaService).$transaction(async (tx) => {
      await mail.enqueue(tx, { to: 'rollback@example.test', template: 'dispute_opened', data: { ref: 'abc', category: 'quantity', subject: 'deal' } });
      throw new Error('business change failed');
    })).rejects.toThrow('business change failed');
    expect(await ctx.owner.notification.count()).toBe(before);
    await expect(ctx.app.get(PrismaService).$transaction((tx) => mail.enqueue(tx, { to: 'x@example.test', template: 'dispute_opened', data: {} })))
      .rejects.toThrow(); // a missing field fails loudly before anything is queued
    // A stored message that cannot be rendered any more ends as failed, with the error logged and the payload cleared.
    const id = await ctx.app.get(PrismaService).$transaction((tx) => mail.enqueue(tx, { to: 'bad@example.test', template: 'dispute_opened',
      data: { ref: 'abc', category: 'quantity', subject: 'deal' } }));
    await ctx.owner.notification.update({ where: { id }, data: { type: 'no_such_template' } });
    await mail.runDelivery(new Date());
    const n = await ctx.owner.notification.findUniqueOrThrow({ where: { id } });
    expect([n.status, n.lastError, n.payloadEnc]).toEqual(['failed', 'render_failed', null]);
  });

  it('an SLA breach alerts the Super Admins by e-mail (flag only, nothing decided)', async () => {
    const { disputeId } = await quantityDispute();
    await ctx.owner.dispute.update({ where: { id: disputeId }, data: { slaDueAt: new Date(Date.now() - 1000) } });
    await ctx.app.get(DisputesService).runDeadlines(new Date());
    await ctx.app.get(MailService).runDelivery(new Date());
    expect(ctx.app.get(MailService).lastTo(t.sa.email.toLowerCase(), 'dispute_sla_breached')?.data.ref).toBe(disputeId.slice(0, 8));
  });
});

describe('M6 deadlines and database controls', () => {
  it('SLA breach and evidence overdue set flags only; nothing is decided (AUD-03)', async () => {
    const { disputeId } = await quantityDispute();
    await ctx.owner.dispute.update({ where: { id: disputeId }, data: { slaDueAt: new Date(Date.now() - 1000), evidenceDueAt: new Date(Date.now() - 1000) } }); // simulate time
    const r = await ctx.app.get(DisputesService).runDeadlines(new Date());
    expect(r.sla_breached).toBeGreaterThanOrEqual(1);
    const d = await dispute(disputeId);
    expect([d.status, d.slaBreachedAt !== null, d.evidenceOverdueAt !== null, d.outcome]).toEqual(['open', true, true, null]);
    expect(await ctx.owner.fraudFlag.count({ where: { ruleCode: 'dispute_sla_breached', resourceId: disputeId } })).toBe(1);
  });

  it('the app role cannot skip a state, set an outcome directly, change the subject or delete a dispute', async () => {
    const { disputeId } = await quantityDispute();
    await expect(ctx.appDb.dispute.update({ where: { id: disputeId }, data: { status: 'resolved' } })).rejects.toThrow(/DISPUTE_TRANSITION_INVALID/);
    await expect(ctx.appDb.dispute.update({ where: { id: disputeId }, data: { outcome: 'upheld' } })).rejects.toThrow(/DISPUTE_GUARD/);
    await expect(ctx.appDb.dispute.update({ where: { id: disputeId }, data: { category: 'other' } })).rejects.toThrow(/DISPUTE_GUARD/);
    await expect(ctx.appDb.$executeRawUnsafe(`DELETE FROM disputes WHERE id = '${disputeId}'`)).rejects.toThrow();
    await expect(ctx.appDb.$executeRawUnsafe(`DELETE FROM dispute_evidence`)).rejects.toThrow();
  });

  it('DISPUTE_LIFECYCLE status changes equal the disputes guard whitelist (L-02)', async () => {
    const [{ def }] = await ctx.owner.$queryRawUnsafe<{ def: string }[]>(`SELECT pg_get_functiondef('ucoex_disputes_guard()'::regprocedure) AS def`);
    const db = new Set([...def.matchAll(/\('([a-z_]+)', '([a-z_]+)'\)/g)].map((m) => `${m[1]}>${m[2]}`));
    expect([...db].sort()).toEqual([...statusChanges(DISPUTE_LIFECYCLE)].sort());
  });
});

describe('Phase 8: the staff dispute detail the console opens', () => {
  it('GET /admin/disputes/:id gives Compliance the staff view with both parties; participants are refused', async () => {
    const { disputeId } = await quantityDispute();
    await claimed(disputeId);
    const r = await http(ctx).get(`${API}/admin/disputes/${disputeId}`).set(auth(t.compliance));
    expect([r.status, r.body.id, r.body.status]).toEqual([200, disputeId, 'under_review']);
    expect([...r.body.parties].sort()).toEqual([t.agg.id, t.buyer.id].sort());
    expect((await http(ctx).get(`${API}/admin/disputes/${disputeId}`).set(B(t))).status).toBeGreaterThanOrEqual(401);
    expect((await http(ctx).get(`${API}/admin/disputes/${crypto.randomUUID()}`).set(auth(t.compliance))).status).toBe(404);
  });
});
