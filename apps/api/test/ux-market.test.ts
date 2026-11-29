import * as crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrg, http, newUser, Session, startApp, TestCtx } from './helpers';
import { API, B, propose, S, stockedOffer, tradeWorld, TradeWorld } from './helpers-deal';
import { as, ROLE } from './helpers-m2';

// UX-B1 (GET /marketplace/indicative-prices) and UX-B2 (open_proposals on GET /offers), added for the COSMY UI redesign.
// Prices are an aggregate of offers published on COSMY with at least 3 distinct sellers per bucket, never one seller's price.
// Fixture shortcut (owner client): the extra sellers' storage, lots and published offers are inserted directly; the
// aggregation reads only marketplace_offers and organizations, so the offer lifecycle is not under test here.

let ctx: TestCtx;
let t: TradeWorld;
const STATE = `Synthetic State ${crypto.randomBytes(4).toString('hex')}`;

async function sellerWithOffer(prefix: string, pricePaise: bigint, state = STATE) {
  const owner = await newUser(ctx, prefix);
  const org = await createOrg(ctx, owner, 'aggregator', { state });
  const loc = await ctx.owner.storageLocation.create({ data: { orgId: org.id, name: 'Synthetic Depot', address: '1 Synthetic Road', pincode: '431001', ownership: 'own' } });
  const lot = await ctx.owner.inventoryLot.create({ data: { orgId: org.id, lotCode: `LOT-UX-${crypto.randomBytes(3).toString('hex')}`,
    storageLocationId: loc.id, createdBy: owner.userId } });
  await ctx.owner.marketplaceOffer.create({ data: { sellerOrgId: org.id, lotId: lot.id, qtyOffered: '100.000', indicativePricePaisePerKg: pricePaise,
    validUntil: new Date(Date.now() + 7 * 86400_000), status: 'published', createdBy: owner.userId, publishedAt: new Date() } });
  return { owner, org };
}

beforeAll(async () => {
  ctx = await startApp();
  t = await tradeWorld(ctx, 'uxm');
});
afterAll(async () => { await ctx.close(); });

describe('UX-B1: indicative prices from COSMY offers', () => {
  it('never shows a state bucket with fewer than 3 distinct sellers; shows the exact average once there are 3', async () => {
    await sellerWithOffer('uxs1', 7000n);
    const one = await http(ctx).get(`${API}/marketplace/indicative-prices?days=30`).set(B(t));
    expect(one.status).toBe(200);
    expect(one.body.basis).toBe('indicative_offer_prices');
    expect(one.body.min_sellers_per_bucket).toBe(3);
    expect(one.body.by_state.find((s: { state: string }) => s.state === STATE)).toBeUndefined();

    await sellerWithOffer('uxs2', 7200n);
    const two = await http(ctx).get(`${API}/marketplace/indicative-prices?days=30`).set(B(t));
    expect(two.body.by_state.find((s: { state: string }) => s.state === STATE)).toBeUndefined();

    await sellerWithOffer('uxs3', 7400n);
    const three = await http(ctx).get(`${API}/marketplace/indicative-prices?days=30`).set(B(t));
    expect(three.body.by_state.find((s: { state: string }) => s.state === STATE)).toEqual({ state: STATE, avg_paise_per_kg: '7200', change_pct: null });
    for (const p of three.body.series) expect(Number(p.avg_paise_per_kg)).toBeGreaterThan(0);
    expect(JSON.stringify(three.body)).not.toMatch(/seller_org_id|legal_name|lot_code/);
  });

  it('two offers from the same seller still count as one seller', async () => {
    const lone = `Synthetic Lone ${crypto.randomBytes(4).toString('hex')}`;
    const s = await sellerWithOffer('uxlone', 9000n, lone);
    const loc = await ctx.owner.storageLocation.findFirstOrThrow({ where: { orgId: s.org.id } });
    for (let i = 0; i < 3; i++) {
      const lot = await ctx.owner.inventoryLot.create({ data: { orgId: s.org.id, lotCode: `LOT-UXL-${crypto.randomBytes(3).toString('hex')}`,
        storageLocationId: loc.id, createdBy: s.owner.userId } });
      await ctx.owner.marketplaceOffer.create({ data: { sellerOrgId: s.org.id, lotId: lot.id, qtyOffered: '50.000', indicativePricePaisePerKg: 9100n,
        validUntil: new Date(Date.now() + 86400_000), status: 'published', createdBy: s.owner.userId, publishedAt: new Date() } });
    }
    const r = await http(ctx).get(`${API}/marketplace/indicative-prices?days=7`).set(B(t));
    expect(r.status).toBe(200);
    expect(r.body.by_state.find((x: { state: string }) => x.state === lone)).toBeUndefined();
  });

  it('only 7, 30, 90 and 365 days are accepted', async () => {
    for (const d of ['1', '31', 'abc', '-7']) {
      expect((await http(ctx).get(`${API}/marketplace/indicative-prices?days=${d}`).set(B(t))).status).toBe(400);
    }
    expect((await http(ctx).get(`${API}/marketplace/indicative-prices`).set(B(t))).status).toBe(200); // default 30
  });

  it('same audience as browsing: generators 422, collection agents 403, unverified orgs 422, other orgs 404, no token 401', async () => {
    const gen = await http(ctx).get(`${API}/marketplace/indicative-prices`).set(as(t.genOwner, t.gen.id));
    expect([gen.status, gen.body.error.code]).toEqual([422, 'ORG_TYPE_MISMATCH']);
    const agent = await http(ctx).get(`${API}/marketplace/indicative-prices`).set(as(t.agent, t.agg.id));
    expect(agent.status).toBe(403);
    const draftOwner: Session = await newUser(ctx, 'uxdraft');
    const draft = await createOrg(ctx, draftOwner, 'buyer');
    const un = await http(ctx).get(`${API}/marketplace/indicative-prices`).set(as(draftOwner, draft.id));
    expect([un.status, un.body.error.code]).toEqual([422, 'ORG_NOT_VERIFIED']);
    expect((await http(ctx).get(`${API}/marketplace/indicative-prices`).set(as(draftOwner, t.buyer.id))).status).toBe(404);
    expect((await http(ctx).get(`${API}/marketplace/indicative-prices`).set('X-Org-Id', t.buyer.id)).status).toBe(401);
  });
});

describe('UX-B2: open proposals per own offer', () => {
  it('counts negotiating DealPasses against each of the seller\'s offers; other sellers and buyers cannot read it', async () => {
    const { offerId } = await stockedOffer(ctx, t, '500.000');
    const before = await http(ctx).get(`${API}/offers`).set(S(t));
    expect(before.body.find((o: { id: string }) => o.id === offerId).open_proposals).toBe(0);
    const p = await propose(ctx, t, offerId, '200', '6000');
    expect(p.status).toBe(201);
    const after = await http(ctx).get(`${API}/offers`).set(S(t));
    expect(after.body.find((o: { id: string }) => o.id === offerId).open_proposals).toBe(1);
    // UX-B3: the deals list carries the current version's terms, from each side's point of view.
    const sellerRow = (await http(ctx).get(`${API}/deals`).set(S(t))).body.find((d: { id: string }) => d.id === p.body.deal_id);
    expect(sellerRow.offer_id).toBe(offerId);
    expect(sellerRow.current_terms).toMatchObject({ version_no: 1, qty_kg: '200.000', price_paise_per_kg: '6000', proposed_by: 'counterparty' });
    const buyerRow = (await http(ctx).get(`${API}/deals`).set(B(t))).body.find((d: { id: string }) => d.id === p.body.deal_id);
    expect(buyerRow.current_terms.proposed_by).toBe('you');
    // The buyer's owner holds offer:manage on the buyer org, but GET /offers lists only the caller org's own offers.
    const asBuyer = await http(ctx).get(`${API}/offers`).set(B(t));
    expect(asBuyer.status).toBe(200);
    expect(asBuyer.body.find((o: { id: string }) => o.id === offerId)).toBeUndefined();
  });

  it('org staff can read it; finance staff cannot', async () => {
    const staff = await newUser(ctx, 'uxstaff');
    const fin = await newUser(ctx, 'uxfin');
    await ctx.owner.organizationMember.createMany({ data: [
      { orgId: t.agg.id, userId: staff.userId, roleId: ROLE.staff, status: 'active', joinedAt: new Date() },
      { orgId: t.agg.id, userId: fin.userId, roleId: '0195f000-0000-7000-8000-000000000103', status: 'active', joinedAt: new Date() },
    ] });
    expect((await http(ctx).get(`${API}/offers`).set(as(staff, t.agg.id))).status).toBe(200);
    expect((await http(ctx).get(`${API}/offers`).set(as(fin, t.agg.id))).status).toBe(403);
  });
});
