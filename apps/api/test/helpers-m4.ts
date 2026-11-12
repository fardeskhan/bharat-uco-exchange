import * as crypto from 'node:crypto';
import type { PrismaClient } from '@ucoex/database';
import { newUser, Session, TestCtx } from './helpers';
import { ROLE } from './helpers-m2';

// M4 fixtures. Synthetic organisations, users and stock only. Deals are built with the owner client (fixture shortcut):
// the participant propose/accept flow is Increment 2, so Increment 1 tests construct deals in a given state directly and
// then exercise the database controls (app role) and the services (determination posting, commission).

export interface DealWorld {
  buyerOwner: Session;
  sellerOwner: Session;
  outsiderOwner: Session;
  buyerStaff: Session;
  buyer: { id: string };
  seller: { id: string };
  outsider: { id: string };
  offerId: string;
  lotId: string;
}

const hex = (n: number) => crypto.randomBytes(n).toString('hex');

async function org(db: PrismaClient, orgType: 'buyer' | 'aggregator', name: string) {
  const o = await db.organization.create({ data: { orgType, legalName: `Synthetic ${name} ${hex(3)}`, verificationStatus: 'verified',
    gstinExemptionReason: 'Synthetic test organisation (no GSTIN)', district: 'Chhatrapati Sambhajinagar', state: 'Maharashtra', pincode: '431001' } });
  if (orgType === 'aggregator') await db.aggregator.create({ data: { orgId: o.id, capabilityStatus: 'approved', approvedAt: new Date() } });
  else await db.buyer.create({ data: { orgId: o.id, eligibilityStatus: 'approved' } });
  return o;
}

async function member(db: PrismaClient, orgId: string, userId: string, roleId: string) {
  await db.organizationMember.create({ data: { orgId, userId, roleId, status: 'active', joinedAt: new Date() } });
}

export async function dealWorld(ctx: TestCtx, prefix: string): Promise<DealWorld> {
  const db = ctx.owner;
  const [buyerOwner, sellerOwner, outsiderOwner, buyerStaff] = [await newUser(ctx, `${prefix}b`), await newUser(ctx, `${prefix}s`),
    await newUser(ctx, `${prefix}o`), await newUser(ctx, `${prefix}bs`)];
  const buyer = await org(db, 'buyer', 'Buyer');
  const seller = await org(db, 'aggregator', 'Aggregator');
  const outsider = await org(db, 'buyer', 'Outsider');
  await member(db, buyer.id, buyerOwner.userId, ROLE.owner);
  await member(db, buyer.id, buyerStaff.userId, ROLE.staff);
  await member(db, seller.id, sellerOwner.userId, ROLE.owner);
  await member(db, outsider.id, outsiderOwner.userId, ROLE.owner);
  const loc = await db.storageLocation.create({ data: { orgId: seller.id, name: 'Synthetic store', address: '2 Test Road', pincode: '431001',
    ownership: 'own' } });
  const lot = await db.inventoryLot.create({ data: { orgId: seller.id, lotCode: `LOT-${hex(4)}`, storageLocationId: loc.id, createdBy: sellerOwner.userId } });
  const offer = await db.marketplaceOffer.create({ data: { sellerOrgId: seller.id, lotId: lot.id, qtyOffered: '1000.000',
    indicativePricePaisePerKg: 6000n, validUntil: new Date(Date.now() + 7 * 86400_000), status: 'published', createdBy: sellerOwner.userId,
    publishedAt: new Date() } });
  return { buyerOwner, sellerOwner, outsiderOwner, buyerStaff, buyer, seller, outsider, offerId: offer.id, lotId: lot.id };
}

/** A negotiating deal with no versions (owner client). */
export async function bareDeal(ctx: TestCtx, w: DealWorld, db: PrismaClient = ctx.owner) {
  return db.dealPass.create({ data: { dealCode: `DP-${hex(5)}`, buyerOrgId: w.buyer.id, sellerOrgId: w.seller.id, offerId: w.offerId,
    aggregatorOrgId: w.seller.id, createdBy: w.buyerOwner.userId } });
}

export const NO_RULE_SNAPSHOT = { rule_id: null, rate_bps: 0, min_paise: null, max_paise: null, gst_rate_bps: null, sac_code: null,
  basis: 'taxable_value_excl_gst', test_only: true };

export interface VersionInput {
  qtyKg?: string;
  pricePaisePerKg?: bigint;
  toleranceBps?: number;
  kind?: 'proposal' | 'counter' | 'amendment';
  parentVersionId?: string | null;
  versionNo?: number;
  buyerSnapshot?: object;
  sellerSnapshot?: object;
  contentHash?: string;
}

/** A version row (owner client). The real dealpass-hash-v1 hash is computed by the service; fixtures may pass any 64-hex value. */
export async function addVersion(ctx: TestCtx, w: DealWorld, dealId: string, v: VersionInput = {}) {
  const qty = v.qtyKg ?? '1000.000';
  const price = v.pricePaisePerKg ?? 6000n;
  return ctx.owner.dealVersion.create({ data: {
    dealId, versionNo: v.versionNo ?? 1, kind: v.kind ?? 'proposal', parentVersionId: v.parentVersionId ?? null,
    proposedByOrgId: w.buyer.id, proposedByUserId: w.buyerOwner.userId,
    terms: { quality: { ffa_max_pct: '5.0' }, delivery: { incoterm: 'ex_works', district: 'Chhatrapati Sambhajinagar' } },
    qtyKg: qty, toleranceBps: v.toleranceBps ?? 50, pricePaisePerKg: price, taxableValuePaise: (BigInt(Math.round(Number(qty) * 1000)) * price) / 1000n,
    gstFields: { hsn: null, rate_bps: null, note: 'values per the CA (pending)' },
    buyerCommissionRuleSnapshot: v.buyerSnapshot ?? NO_RULE_SNAPSHOT, sellerCommissionRuleSnapshot: v.sellerSnapshot ?? NO_RULE_SNAPSHOT,
    estBuyerCommissionPaise: 0n, estSellerCommissionPaise: 0n, expiresAt: new Date(Date.now() + 72 * 3600_000),
    contentHash: v.contentHash ?? hex(32), hashVersion: 'dealpass-hash-v1' } });
}

/** Moves a fixture deal to a state directly (owner client: the guard trigger applies to the app role only). */
export async function forceDeal(ctx: TestCtx, dealId: string, data: Record<string, unknown>) {
  return ctx.owner.dealPass.update({ where: { id: dealId }, data });
}

export { hex };
