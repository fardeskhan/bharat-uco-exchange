import * as crypto from 'node:crypto';
import { http, newStaff, newUser, reauth, Session, StaffSession, TestCtx } from './helpers';
import { verifiedOrg } from './helpers-m1';
import { as, collectionWorld, CollectionWorld, confirmedRecord, evidenceFile, ROLE } from './helpers-m2';

// M4 Increment 2 fixtures. Synthetic data only. Unlike helpers-m4 (database-control tests), the trade world is built through the
// production API wherever an endpoint exists: organisations are verified through the real verification flow (helpers-m1),
// stock comes from a confirmed collection record received into a lot, the offer is created and published through §13.7, and
// commission rules are activated by maker-checker (Finance proposes, Super Admin approves with 2FA re-authentication).
// Remaining fixture shortcuts, all inherited from helpers-m2 and recorded in the M4 Increment 2 report: the aggregator capability
// approval, the collection agent's membership and the site assignment (owner client).

export const API = '/api/v1';
export const idem = () => ({ 'Idempotency-Key': crypto.randomUUID() });

export interface TradeWorld extends CollectionWorld {
  finance: StaffSession;
  sa: StaffSession;
  buyerOwner: Session;
  buyerStaff: Session;
  buyer: { id: string };
  outsiderOwner: Session;
  outsider: { id: string };
  storageId: string;
}

export const B = (t: TradeWorld) => as(t.buyerOwner, t.buyer.id);
export const S = (t: TradeWorld) => as(t.aggOwner, t.agg.id);

/** An org-scoped, test-only rule for one side, activated through maker-checker. Org scope keeps files from colliding (§12 exclusion). */
export async function activeRule(ctx: TestCtx, t: { finance: StaffSession; sa: StaffSession }, side: 'buyer' | 'seller', orgId: string,
  extra: Record<string, unknown> = {}) {
  const p = await http(ctx).post(`${API}/admin/commission/rules`).set({ Authorization: `Bearer ${t.finance.token}` })
    .send({ reason: 'Synthetic test-only rule (M4 Increment 2)', side, scope: 'org', org_id: orgId, rate_bps: 100,
      effective_from: new Date(Date.now() + 1000).toISOString(), test_only: true, ...extra });
  if (p.status !== 202) throw new Error(`rule propose ${p.status} ${JSON.stringify(p.body)}`);
  const a = await http(ctx).post(`${API}/admin/actions/${p.body.id}/approve`).set({ Authorization: `Bearer ${t.sa.token}` }).send(await reauth(t.sa));
  if (a.status !== 200) throw new Error(`rule approve ${a.status} ${JSON.stringify(a.body)}`);
  return p.body.target_id as string;
}

/** `ruleTerms` adds terms to the three org rules (M5 tests set a synthetic GST rate and SAC; the real ones await the CA). */
export async function tradeWorld(ctx: TestCtx, prefix: string, ruleTerms: Record<string, unknown> = {}): Promise<TradeWorld> {
  const w = await collectionWorld(ctx, prefix);
  const finance = await newStaff(ctx, ['finance'], `${prefix}fin`);
  const sa = await newStaff(ctx, ['super_admin'], `${prefix}sa`);
  const buyerOwner = await newUser(ctx, `${prefix}buy`);
  const buyer = await verifiedOrg(ctx, buyerOwner, w.compliance, 'buyer');
  const buyerStaff = await newUser(ctx, `${prefix}buystaff`);
  await ctx.owner.organizationMember.create({ data: { orgId: buyer.id, userId: buyerStaff.userId, roleId: ROLE.staff, status: 'active', joinedAt: new Date() } });
  const outsiderOwner = await newUser(ctx, `${prefix}out`);
  const outsider = await verifiedOrg(ctx, outsiderOwner, w.compliance, 'buyer');
  const s = await http(ctx).post(`${API}/storage-locations`).set(as(w.aggOwner, w.agg.id))
    .send({ name: 'Synthetic Depot M4', address: '9 Synthetic Industrial Area', pincode: '431001', capacity_kg: '50000', ownership: 'own' });
  if (s.status !== 201) throw new Error(`storage ${s.status} ${JSON.stringify(s.body)}`);
  const t: TradeWorld = { ...w, finance, sa, buyerOwner, buyerStaff, buyer, outsiderOwner, outsider, storageId: s.body.id };
  await activeRule(ctx, t, 'buyer', buyer.id, ruleTerms);
  await activeRule(ctx, t, 'seller', w.agg.id, ruleTerms);
  await activeRule(ctx, t, 'buyer', outsider.id, ruleTerms);
  await new Promise((r) => setTimeout(r, 1200)); // the rules take effect one second after proposal
  return t;
}

/** A lot with `qty` kg received from one confirmed collection record, and a published offer for `offerQty` of it. */
export async function stockedOffer(ctx: TestCtx, t: TradeWorld, qty = '1000.000', offerQty = qty, price = '6000') {
  const l = await http(ctx).post(`${API}/lots`).set(S(t)).set(idem()).send({ storage_location_id: t.storageId, uco_grade: 'A' });
  if (l.status !== 201) throw new Error(`lot ${l.status} ${JSON.stringify(l.body)}`);
  const c = await confirmedRecord(ctx, t, qty);
  const r = await http(ctx).post(`${API}/lots/${l.body.id}/receive`).set(S(t)).set(idem()).send({ record_ids: [c.rid] });
  if (r.status !== 201) throw new Error(`receive ${r.status} ${JSON.stringify(r.body)}`);
  const o = await http(ctx).post(`${API}/offers`).set(S(t)).send({ lot_id: l.body.id, qty_offered: offerQty, indicative_price_paise_per_kg: price,
    quality: { ffa_max_pct: '5.0' }, delivery_terms: 'Ex works', valid_until: new Date(Date.now() + 7 * 86400_000).toISOString() });
  if (o.status !== 201) throw new Error(`offer ${o.status} ${JSON.stringify(o.body)}`);
  const p = await http(ctx).post(`${API}/offers/${o.body.id}/publish`).set(S(t));
  if (p.status !== 200) throw new Error(`publish ${p.status} ${JSON.stringify(p.body)}`);
  return { lotId: l.body.id as string, offerId: o.body.id as string };
}

export const TERMS = { quality: { ffa_max_pct: '5.0', moisture_max_pct: '1.0' }, delivery: { incoterm: 'ex_works', by: '2026-12-15' } };

export async function propose(ctx: TestCtx, t: TradeWorld, offerId: string, qty = '1000', price = '6000', terms: object = TERMS) {
  return http(ctx).post(`${API}/deals`).set(B(t)).set(idem()).send({ offer_id: offerId, qty_kg: qty, price_paise_per_kg: price, terms });
}

export async function accept(ctx: TestCtx, who: Record<string, string>, dealId: string, versionId: string, hash: string) {
  return http(ctx).post(`${API}/deals/${dealId}/accept`).set(who).set(idem()).send({ version_id: versionId, content_hash: hash });
}

/** Proposes and has both owners accept: returns the accepted deal. */
export async function acceptedDeal(ctx: TestCtx, t: TradeWorld, qty = '1000', price = '6000') {
  const { offerId, lotId } = await stockedOffer(ctx, t, '1000.000');
  const p = await propose(ctx, t, offerId, qty, price);
  if (p.status !== 201) throw new Error(`propose ${p.status} ${JSON.stringify(p.body)}`);
  const a1 = await accept(ctx, B(t), p.body.deal_id, p.body.version_id, p.body.content_hash);
  const a2 = await accept(ctx, S(t), p.body.deal_id, p.body.version_id, p.body.content_hash);
  if (a1.status !== 200 || a2.status !== 200) throw new Error(`accept ${a1.status}/${a2.status} ${JSON.stringify(a2.body)}`);
  return { dealId: p.body.deal_id as string, versionId: p.body.version_id as string, hash: p.body.content_hash as string, lotId, offerId };
}

/** Dispatch by the seller with one evidence file. */
export async function dispatch(ctx: TestCtx, t: TradeWorld, dealId: string, qty = '1000', extra: Record<string, unknown> = { eway_bill_no: '123456789012' }) {
  const f = await evidenceFile(ctx, t.aggOwner, t.agg.id);
  return http(ctx).post(`${API}/deals/${dealId}/dispatch`).set(S(t)).set(idem()).send({ qty_kg: qty, evidence_file_ids: [f], ...extra });
}

export async function receive(ctx: TestCtx, t: TradeWorld, dealId: string, qty: string) {
  const f = await evidenceFile(ctx, t.buyerOwner, t.buyer.id);
  return http(ctx).post(`${API}/deals/${dealId}/receive`).set(B(t)).set(idem()).send({ qty_kg: qty, evidence_file_ids: [f] });
}
