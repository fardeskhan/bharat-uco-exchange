import * as crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommissionService } from '../src/modules/commission/commission.service';
import { DeterminationService } from '../src/modules/dealpass/determination.service';
import { RelatedPartyService } from '../src/modules/dealpass/related-party.service';
import { VersionHashService } from '../src/modules/dealpass/version-hash.service';
import { PrismaService } from '../src/platform/prisma.service';
import { bearer, http, newUser, startApp, TestCtx } from './helpers';
import { ROLE } from './helpers-m2';
import { addVersion, bareDeal, dealWorld, DealWorld, forceDeal, NO_RULE_SNAPSHOT } from './helpers-m4';

// M4 Increment 1 — cross-organisation authorization on the new party routes (S-01, SPEC-03 404, §5.8 permissions), contact
// non-disclosure (B20), the dealpass-hash-v1 server-side verifier (AD-5) and the SPEC-37 candidate checks. Synthetic data only.
let ctx: TestCtx;
let w: DealWorld;
let dealId: string;
let versionId: string;
const API = '/api/v1';
const as = (s: { token: string }, orgId: string) => ({ ...bearer(s as never), 'X-Org-Id': orgId });
const snap = { ...NO_RULE_SNAPSHOT, rule_id: 'synthetic', rate_bps: 100 };

beforeAll(async () => {
  ctx = await startApp();
  w = await dealWorld(ctx, 'm4a');
  const d = await bareDeal(ctx, w);
  const v = await addVersion(ctx, w, d.id, { buyerSnapshot: snap, sellerSnapshot: snap });
  await forceDeal(ctx, d.id, { currentVersionId: v.id, acceptedVersionId: v.id, status: 'received', acceptedAt: new Date(), receivedAt: new Date() });
  await ctx.app.get(PrismaService).$transaction((tx) => ctx.app.get(CommissionService).createObligations(tx, d, v));
  await ctx.app.get(DeterminationService).post(d.id, null, { method: 'tolerance_rule', final_qty_kg: '998' }, null);
  dealId = d.id;
  versionId = v.id;
});
afterAll(async () => { await ctx.close(); });

describe('Party routes: cross-organisation authorization (S-01, SPEC-03)', () => {
  const routes = () => [`/deals/${dealId}`, `/deals/${dealId}/versions`, `/deals/${dealId}/determinations`];

  it('both parties (owner, and buyer staff with deal:propose) can read the deal, its versions and determinations', async () => {
    for (const [s, org] of [[w.buyerOwner, w.buyer.id], [w.sellerOwner, w.seller.id], [w.buyerStaff, w.buyer.id]] as const) {
      for (const r of routes()) expect((await http(ctx).get(API + r).set(as(s, org))).status, `${r}`).toBe(200);
    }
    const det = await http(ctx).get(`${API}/deals/${dealId}/determinations`).set(as(w.sellerOwner, w.seller.id));
    expect(det.body.determinations.map((d: { method: string; final_qty_kg: string }) => [d.method, d.final_qty_kg])).toEqual([['tolerance_rule', '998.000']]);
    const ver = await http(ctx).get(`${API}/deals/${dealId}/versions`).set(as(w.buyerOwner, w.buyer.id));
    expect([ver.body[0].id, ver.body[0].hash_version]).toEqual([versionId, 'dealpass-hash-v1']);
  });

  it('a member of another organisation gets 404 whether it sends its own org or the victim org; no header is 404', async () => {
    for (const r of routes()) {
      expect((await http(ctx).get(API + r).set(as(w.outsiderOwner, w.outsider.id))).status).toBe(404);
      expect((await http(ctx).get(API + r).set(as(w.outsiderOwner, w.buyer.id))).status).toBe(404);
      expect((await http(ctx).get(API + r).set(bearer(w.buyerOwner))).status).toBe(404);
    }
    expect((await http(ctx).get(`${API}/deals/${crypto.randomUUID()}`).set(as(w.buyerOwner, w.buyer.id))).status).toBe(404);
    expect((await http(ctx).get(`${API}/deals/not-a-uuid`).set(as(w.buyerOwner, w.buyer.id))).status).toBe(404);
  });

  it('a member without deal:propose (a collection agent) is refused (403)', async () => {
    const agent = await newUser(ctx, 'm4a-agent');
    await ctx.owner.organizationMember.create({ data: { orgId: w.seller.id, userId: agent.userId, roleId: ROLE.agent, status: 'active', joinedAt: new Date() } });
    expect((await http(ctx).get(`${API}/deals/${dealId}`).set(as(agent, w.seller.id))).status).toBe(403);
  });

  it('B20: no counterparty contact details appear in any deal response', async () => {
    for (const r of routes()) {
      const body = JSON.stringify((await http(ctx).get(API + r).set(as(w.buyerOwner, w.buyer.id))).body);
      for (const s of [w.sellerOwner.email, 'mobile', 'phone', 'email', 'contact_name']) expect(body).not.toContain(s);
    }
  });
});

describe('GET /commission/obligations: the obligor organisation only (§13.11, §5.8 commission:read)', () => {
  it('each side sees only its own obligation; the outsider sees none of them; staff without commission:read get 403', async () => {
    const b = await http(ctx).get(`${API}/commission/obligations`).set(as(w.buyerOwner, w.buyer.id));
    const s = await http(ctx).get(`${API}/commission/obligations`).set(as(w.sellerOwner, w.seller.id));
    const o = await http(ctx).get(`${API}/commission/obligations`).set(as(w.outsiderOwner, w.outsider.id));
    expect([b.status, s.status, o.status]).toEqual([200, 200, 200]);
    const mine = (r: typeof b) => r.body.filter((x: { deal_id: string }) => x.deal_id === dealId);
    expect(mine(b).map((x: { side: string; status: string; accrued_paise: string }) => [x.side, x.status, x.accrued_paise])).toEqual([['buyer', 'accrued', '59880']]);
    expect(mine(s).map((x: { side: string }) => x.side)).toEqual(['seller']);
    expect(mine(o)).toEqual([]);
    expect((await http(ctx).get(`${API}/commission/obligations`).set(as(w.buyerStaff, w.buyer.id))).status).toBe(403);
    expect((await http(ctx).get(`${API}/commission/obligations?status=bogus`).set(as(w.buyerOwner, w.buyer.id))).status).toBe(400);
  });

  it('participants cannot reach the staff commission-rule routes (403)', async () => {
    expect((await http(ctx).get(`${API}/admin/commission/rules`).set(bearer(w.buyerOwner))).status).toBe(403);
    expect((await http(ctx).post(`${API}/admin/commission/rules`).set(bearer(w.buyerOwner)).send({})).status).toBe(403);
  });
});

describe('AD-5: dealpass-hash-v1 computed and verified by the server', () => {
  async function hashedVersion() {
    const hasher = ctx.app.get(VersionHashService);
    const d = await bareDeal(ctx, w);
    const id = crypto.randomUUID();
    const draft = { id, dealId: d.id, versionNo: 1, kind: 'proposal', parentVersionId: null, qtyKg: { toFixed: () => '1000.000' },
      toleranceBps: 50, pricePaisePerKg: 6000n, taxableValuePaise: 6000000n, terms: { quality: { ffa_max_pct: '5.0' } }, gstFields: { rate_bps: null },
      buyerCommissionRuleSnapshot: snap, sellerCommissionRuleSnapshot: snap, estBuyerCommissionPaise: 60000n, estSellerCommissionPaise: 60000n,
      expiresAt: new Date(Date.now() + 72 * 3600_000) };
    const h = hasher.hash(draft as never, d);
    const v = await ctx.owner.dealVersion.create({ data: { ...draft, qtyKg: '1000.000', proposedByOrgId: w.buyer.id, proposedByUserId: w.buyerOwner.userId,
      contentHash: h, hashVersion: hasher.version } });
    return { hasher, deal: d, version: v, hash: h };
  }

  it('the stored row recomputes to its content_hash, and only that hash verifies', async () => {
    const { hasher, deal, version, hash } = await hashedVersion();
    expect(hasher.hash(version, deal)).toBe(hash);
    expect(hasher.verify(version, deal, hash)).toBe(true);
    expect(hasher.verify(version, deal, crypto.randomBytes(32).toString('hex'))).toBe(false);
    expect(hasher.verify(version, deal, 'not-hex')).toBe(false);
  });

  it('any changed term, another deal or another hash version fails verification', async () => {
    const { hasher, deal, version, hash } = await hashedVersion();
    expect(hasher.verify({ ...version, pricePaisePerKg: 5999n }, deal, hash)).toBe(false);
    expect(hasher.verify({ ...version, terms: { quality: { ffa_max_pct: '5.1' } } }, deal, hash)).toBe(false);
    expect(hasher.verify({ ...version, expiresAt: new Date(version.expiresAt.getTime() + 1) }, deal, hash)).toBe(false);
    expect(hasher.verify(version, { buyerOrgId: w.outsider.id, sellerOrgId: deal.sellerOrgId }, hash)).toBe(false);
    expect(hasher.verify({ ...version, hashVersion: 'dealpass-hash-v0' }, deal, hash)).toBe(false);
    // An old hash never authorises a newer version: the version id is inside the hash.
    expect(hasher.verify({ ...version, id: crypto.randomUUID() }, deal, hash)).toBe(false);
  });
});

describe('SPEC-37: related-party candidate checks (provisional; not an approved legal definition)', () => {
  const rp = () => ctx.app.get(RelatedPartyService);

  it('unrelated parties pass; each candidate check fires on its own condition with its own reason code', async () => {
    expect(await rp().evaluate(w.buyer.id, w.seller.id)).toEqual([]);
    const pair = await dealWorld(ctx, 'm4rp');
    await ctx.owner.organizationMember.create({ data: { orgId: pair.seller.id, userId: pair.buyerOwner.userId, roleId: ROLE.staff, status: 'active',
      joinedAt: new Date() } });
    expect(await rp().evaluate(pair.buyer.id, pair.seller.id)).toEqual([{ check: 'shared_member', reason_code: 'RELATED_PARTY_SHARED_MEMBER' }]);
    const pan = crypto.randomBytes(16).toString('hex');
    const bo = crypto.randomBytes(16).toString('hex');
    const pair2 = await dealWorld(ctx, 'm4rp2');
    await ctx.owner.organization.update({ where: { id: pair2.buyer.id }, data: { panHash: `syn-${pan}`, beneficialOwnerPanHash: `syn-${bo}` } });
    await ctx.owner.organization.update({ where: { id: pair2.seller.id }, data: { panHash: `syn-${pan}x`, beneficialOwnerPanHash: `syn-${bo}` } });
    expect((await rp().evaluate(pair2.buyer.id, pair2.seller.id)).map((h) => h.check)).toEqual(['same_beneficial_owner_pan']);
  });

  it('each check is switched by the versioned setting related_party_checks (here: a future version turning them off)', async () => {
    const pair = await dealWorld(ctx, 'm4rp3');
    await ctx.owner.organizationMember.create({ data: { orgId: pair.seller.id, userId: pair.buyerOwner.userId, roleId: ROLE.staff, status: 'active',
      joinedAt: new Date() } });
    const last = await ctx.owner.systemSettingVersion.findFirstOrThrow({ where: { key: 'related_party_checks' }, orderBy: { version: 'desc' } });
    const future = new Date('2099-01-01T00:00:00Z');
    await ctx.owner.systemSettingVersion.create({ data: { key: 'related_party_checks', version: last.version + 1, effectiveFrom: future,
      value: { shared_member: false, same_org_pan: true, same_beneficial_owner_pan: true }, reason: 'Synthetic test version (future-dated)' } });
    expect((await rp().evaluate(pair.buyer.id, pair.seller.id)).map((h) => h.check)).toEqual(['shared_member']);
    expect(await rp().evaluate(pair.buyer.id, pair.seller.id, new Date('2099-06-01T00:00:00Z'))).toEqual([]);
  });
});
