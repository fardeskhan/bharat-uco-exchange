import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import { MarketplaceOffer, Prisma } from '@ucoex/database';
import { InvalidTransitionError, OFFER_LIFECYCLE, kgToGrams, transition } from '@ucoex/shared';
import { z } from 'zod';
import { AuditService } from '../../platform/audit.service';
import { Auth, Org, OrgPermission, Req } from '../../platform/decorators';
import { AppError, Errors } from '../../platform/errors';
import { PrismaService, Tx } from '../../platform/prisma.service';
import type { AppRequest, AuthContext, OrgContext } from '../../platform/request';
import { parseBody, zUuid } from '../../platform/validation';

type OState = (typeof OFFER_LIFECYCLE.states)[number];
type OEvent = 'publish' | 'pause' | 'resume' | 'close';
const kg = (d: Prisma.Decimal | null) => (d == null ? null : d.toFixed(3));

interface OfferInput {
  lot_id: string;
  qty_offered: string;
  min_order_kg?: string;
  indicative_price_paise_per_kg: string;
  quality?: Record<string, unknown>;
  delivery_terms?: string;
  district?: string;
  valid_until: string;
}

/**
 * Marketplace offers (v3.2 §4.3 step 1, §11.12, §13.7). An offer is published availability only: it reserves nothing
 * (reservation happens at DealPass acceptance, §10.3). Buyers see offers masked (SPEC-29).
 */
@Injectable()
export class OffersService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  view(o: MarketplaceOffer & { lot?: { lotCode: string; qtyAvailable: Prisma.Decimal; status: string } }) {
    return { id: o.id, lot_id: o.lotId, lot_code: o.lot?.lotCode, lot_status: o.lot?.status, lot_qty_available: o.lot ? kg(o.lot.qtyAvailable) : undefined,
      qty_offered: kg(o.qtyOffered), min_order_kg: kg(o.minOrderKg), indicative_price_paise_per_kg: o.indicativePricePaisePerKg.toString(),
      quality: o.quality, delivery_terms: o.deliveryTerms, district: o.district, valid_until: o.validUntil, status: o.status,
      published_at: o.publishedAt, closed_at: o.closedAt, created_at: o.createdAt };
  }

  /** SPEC-29: what a buyer (or another aggregator) sees before acceptance. No seller identity, contact or lot code. */
  maskedView(o: MarketplaceOffer & { lot: { ucoGrade: string | null } }) {
    return { id: o.id, seller: 'Verified aggregator', qty_offered: kg(o.qtyOffered), min_order_kg: kg(o.minOrderKg),
      indicative_price_paise_per_kg: o.indicativePricePaisePerKg.toString(), quality: o.quality, uco_grade: o.lot.ucoGrade,
      delivery_terms: o.deliveryTerms, district: o.district, valid_until: o.validUntil };
  }

  private requireSeller(ctx: OrgContext) {
    if (ctx.orgType !== 'aggregator') throw Errors.business('ORG_TYPE_MISMATCH', 'Offers are published by aggregator organizations.');
    if (ctx.verificationStatus !== 'verified') throw Errors.business('ORG_NOT_VERIFIED', 'Your organization must be verified first.');
  }

  private validate(input: Partial<OfferInput>) {
    if (input.qty_offered && kgToGrams(input.qty_offered) <= 0n) throw Errors.business('INVALID_QUANTITY', 'The offered quantity must be more than 0.');
    if (input.min_order_kg && input.qty_offered && kgToGrams(input.min_order_kg) > kgToGrams(input.qty_offered)) {
      throw Errors.business('INVALID_QUANTITY', 'The minimum order cannot exceed the offered quantity.');
    }
    if (input.valid_until && new Date(input.valid_until) <= new Date()) throw Errors.business('INVALID_VALIDITY', 'valid_until must be in the future.');
  }

  private async lock(tx: Tx, id: string): Promise<MarketplaceOffer> {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM marketplace_offers WHERE id = ${id}::uuid FOR UPDATE`;
    if (rows.length === 0) throw Errors.notFound();
    return tx.marketplaceOffer.findUniqueOrThrow({ where: { id } });
  }

  async create(ctx: OrgContext, userId: string, input: OfferInput, req: AppRequest) {
    this.requireSeller(ctx);
    this.validate(input);
    return this.prisma.$transaction(async (tx) => {
      const lot = await tx.inventoryLot.findUnique({ where: { id: input.lot_id } });
      if (!lot || lot.orgId !== ctx.orgId) throw Errors.notFound();
      if (lot.status === 'closed') throw new AppError(409, 'LOT_CLOSED', 'The lot is closed.');
      const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.orgId } });
      const o = await tx.marketplaceOffer.create({ data: { sellerOrgId: ctx.orgId, lotId: lot.id, qtyOffered: new Prisma.Decimal(input.qty_offered),
        minOrderKg: input.min_order_kg ? new Prisma.Decimal(input.min_order_kg) : null, indicativePricePaisePerKg: BigInt(input.indicative_price_paise_per_kg),
        quality: (input.quality ?? {}) as Prisma.InputJsonValue, deliveryTerms: input.delivery_terms ?? null, district: input.district ?? org.district,
        validUntil: new Date(input.valid_until), createdBy: userId } });
      await this.audit.write(tx, { action: 'offer.created', resourceType: 'marketplace_offer', resourceId: o.id, after: { ...input, status: 'draft' } }, req);
      return this.view({ ...o, lot });
    });
  }

  async update(ctx: OrgContext, id: string, input: Partial<Omit<OfferInput, 'lot_id'>>, req: AppRequest) {
    this.requireSeller(ctx);
    return this.prisma.$transaction(async (tx) => {
      const o = await this.lock(tx, id);
      if (o.sellerOrgId !== ctx.orgId) throw Errors.notFound();
      if (!['draft', 'paused'].includes(o.status)) throw new AppError(409, 'INVALID_STATE_TRANSITION', 'Only draft or paused offers can be edited.');
      this.validate({ qty_offered: input.qty_offered ?? o.qtyOffered.toFixed(3), min_order_kg: input.min_order_kg ?? o.minOrderKg?.toFixed(3),
        valid_until: input.valid_until });
      const u = await tx.marketplaceOffer.update({ where: { id }, data: {
        ...(input.qty_offered ? { qtyOffered: new Prisma.Decimal(input.qty_offered) } : {}),
        ...(input.min_order_kg ? { minOrderKg: new Prisma.Decimal(input.min_order_kg) } : {}),
        ...(input.indicative_price_paise_per_kg ? { indicativePricePaisePerKg: BigInt(input.indicative_price_paise_per_kg) } : {}),
        ...(input.quality ? { quality: input.quality as Prisma.InputJsonValue } : {}),
        ...(input.delivery_terms !== undefined ? { deliveryTerms: input.delivery_terms } : {}),
        ...(input.district !== undefined ? { district: input.district } : {}),
        ...(input.valid_until ? { validUntil: new Date(input.valid_until) } : {}) }, include: { lot: true } });
      await this.audit.write(tx, { action: 'offer.updated', resourceType: 'marketplace_offer', resourceId: id, after: input }, req);
      return this.view(u);
    });
  }

  private async move(tx: Tx, o: MarketplaceOffer, event: OEvent | 'expire', data: Prisma.MarketplaceOfferUncheckedUpdateInput, req?: AppRequest, reason?: string) {
    let to: OState;
    let audit: string;
    try {
      ({ to, audit } = transition(OFFER_LIFECYCLE, o.status as OState, event));
    } catch (e) {
      if (e instanceof InvalidTransitionError) {
        await this.audit.write(this.prisma, { action: 'offer.transition_rejected', resourceType: 'marketplace_offer', resourceId: o.id,
          before: { status: o.status }, reason: event }, req);
        throw new AppError(409, 'INVALID_STATE_TRANSITION', e.message);
      }
      throw e;
    }
    const u = await tx.marketplaceOffer.update({ where: { id: o.id }, data: { ...data, status: to }, include: { lot: true } });
    await this.audit.write(tx, { action: audit, resourceType: 'marketplace_offer', resourceId: o.id, before: { status: o.status }, after: { status: to },
      reason: reason ?? null }, req);
    return this.view(u);
  }

  /** draft → published, or paused → published. Guard (§11.12): capability approved (not restricted), lot active, qty ≤ available. */
  async publish(ctx: OrgContext, id: string, req: AppRequest) {
    this.requireSeller(ctx);
    if (ctx.orgStatus !== 'active') throw Errors.business('ORG_RESTRICTED', 'Your organization cannot publish offers while restricted.');
    return this.prisma.$transaction(async (tx) => {
      const o = await this.lock(tx, id);
      if (o.sellerOrgId !== ctx.orgId) throw Errors.notFound();
      const agg = await tx.aggregator.findUnique({ where: { orgId: ctx.orgId } });
      if (agg?.capabilityStatus !== 'approved') throw Errors.business('CAPABILITY_NOT_APPROVED', 'Publishing offers needs an approved capability.');
      const rows = await tx.$queryRaw<{ status: string; qty_available: Prisma.Decimal }[]>`
        SELECT status, qty_available FROM inventory_lots WHERE id = ${o.lotId}::uuid FOR SHARE`;
      const lot = rows[0];
      if (lot.status !== 'active') throw new AppError(409, 'LOT_NOT_ACTIVE', 'The lot must be active to publish an offer.');
      if (o.qtyOffered.greaterThan(new Prisma.Decimal(lot.qty_available))) {
        throw new AppError(409, 'INSUFFICIENT_QUANTITY', 'The offered quantity is more than the lot has available.');
      }
      if (o.validUntil <= new Date()) throw Errors.business('INVALID_VALIDITY', 'This offer has already passed its valid_until.');
      return this.move(tx, o, o.status === 'paused' ? 'resume' : 'publish', { publishedAt: o.publishedAt ?? new Date() }, req);
    });
  }

  async pause(ctx: OrgContext, id: string, req: AppRequest) {
    this.requireSeller(ctx);
    return this.prisma.$transaction(async (tx) => {
      const o = await this.lock(tx, id);
      if (o.sellerOrgId !== ctx.orgId) throw Errors.notFound();
      return this.move(tx, o, 'pause', {}, req);
    });
  }

  async close(ctx: OrgContext, id: string, req: AppRequest) {
    this.requireSeller(ctx);
    return this.prisma.$transaction(async (tx) => {
      const o = await this.lock(tx, id);
      if (o.sellerOrgId !== ctx.orgId) throw Errors.notFound();
      return this.move(tx, o, 'close', { closedAt: new Date() }, req);
    });
  }

  async listOwn(ctx: OrgContext, status?: string) {
    const rows = await this.prisma.marketplaceOffer.findMany({ where: { sellerOrgId: ctx.orgId, ...(status ? { status } : {}) },
      include: { lot: true, _count: { select: { deals: { where: { status: 'negotiating' } } } } },
      orderBy: { createdAt: 'desc' }, take: 500 });
    // UX-B2: proposals still under negotiation against each of the seller's own offers (the "Bids" column of the design).
    return rows.map((o) => ({ ...this.view(o), open_proposals: o._count.deals }));
  }

  /**
   * UX-B1: indicative prices from offers published on COSMY — not verified market rates (design gap G-06). A bucket is
   * returned only when at least K_SELLERS distinct sellers contributed, so no single seller's price can be read off it.
   * Same audience as browsing (verified, active, not a generator, not a collection agent).
   */
  async indicativePrices(ctx: OrgContext, days: number) {
    if (ctx.verificationStatus !== 'verified' || ctx.orgStatus === 'suspended' || ctx.orgStatus === 'closed') {
      throw Errors.business('ORG_NOT_VERIFIED', 'Price information needs a verified organization.');
    }
    if (ctx.orgType === 'generator') throw Errors.business('ORG_TYPE_MISMATCH', 'Price information is for buyers and aggregators.');
    if (ctx.roleCode === 'collection_agent') throw Errors.forbidden();
    const K = K_SELLERS;
    const daily = await this.prisma.$queryRaw<{ day: Date; avg: bigint; offers: number; sellers: number }[]>`
      SELECT (o.published_at AT TIME ZONE 'Asia/Kolkata')::date AS day, ROUND(AVG(o.indicative_price_paise_per_kg))::bigint AS avg,
             COUNT(*)::int AS offers, COUNT(DISTINCT o.seller_org_id)::int AS sellers
      FROM marketplace_offers o
      WHERE o.published_at IS NOT NULL AND o.published_at >= now() - make_interval(days => ${days}::int)
      GROUP BY 1 HAVING COUNT(DISTINCT o.seller_org_id) >= ${K} ORDER BY 1`;
    // Current window vs the window before it, per seller state and for all states together (all_states = 1).
    const windows = await this.prisma.$queryRaw<{ state: string | null; period: string; avg: bigint; sellers: number; all_states: number }[]>`
      SELECT x.state, x.period, ROUND(AVG(x.price))::bigint AS avg, COUNT(DISTINCT x.seller)::int AS sellers,
             GROUPING(x.state)::int AS all_states
      FROM (SELECT s.state, o.seller_org_id AS seller, o.indicative_price_paise_per_kg AS price,
                   CASE WHEN o.published_at >= now() - make_interval(days => ${days}::int) THEN 'current' ELSE 'previous' END AS period
            FROM marketplace_offers o JOIN organizations s ON s.id = o.seller_org_id
            WHERE o.published_at IS NOT NULL AND o.published_at >= now() - make_interval(days => ${days * 2}::int)) x
      GROUP BY GROUPING SETS ((x.state, x.period), (x.period))
      HAVING COUNT(DISTINCT x.seller) >= ${K}`;
    const overall = (period: string) => windows.find((w) => w.all_states === 1 && w.period === period);
    const pick = (state: string, period: string) => windows.find((w) => w.all_states === 0 && w.state === state && w.period === period);
    const change = (cur?: { avg: bigint }, prev?: { avg: bigint }) =>
      cur && prev && prev.avg > 0n ? Number(((cur.avg - prev.avg) * 10000n) / prev.avg) / 100 : null;
    const overallCur = overall('current');
    const states = [...new Set(windows.filter((w) => w.all_states === 0 && w.state).map((w) => w.state as string))];
    return {
      basis: 'indicative_offer_prices',
      min_sellers_per_bucket: K,
      days,
      series: daily.map((d) => ({ date: d.day.toISOString().slice(0, 10), avg_paise_per_kg: d.avg.toString(), offers: d.offers })),
      overall: overallCur ? { avg_paise_per_kg: overallCur.avg.toString(), change_pct: change(overallCur, overall('previous')) } : null,
      by_state: states.map((st) => ({ state: st, cur: pick(st, 'current'), prev: pick(st, 'previous') }))
        .filter((x) => x.cur).map((x) => ({ state: x.state, avg_paise_per_kg: x.cur!.avg.toString(), change_pct: change(x.cur, x.prev) }))
        .sort((a, b) => Number(BigInt(b.avg_paise_per_kg) - BigInt(a.avg_paise_per_kg))),
    };
  }

  async getOwn(ctx: OrgContext, id: string) {
    const o = await this.prisma.marketplaceOffer.findUnique({ where: { id }, include: { lot: true } });
    if (!o || o.sellerOrgId !== ctx.orgId) throw Errors.notFound();
    return this.view(o);
  }

  /** §13.7 browse: verified buyers and approved aggregators; published, unexpired offers only; masked. */
  async browse(ctx: OrgContext, f: { district?: string; min_qty_kg?: string }) {
    if (ctx.verificationStatus !== 'verified' || ctx.orgStatus === 'suspended' || ctx.orgStatus === 'closed') {
      throw Errors.business('ORG_NOT_VERIFIED', 'Browsing offers needs a verified organization.');
    }
    if (ctx.orgType === 'generator') throw Errors.business('ORG_TYPE_MISMATCH', 'Offers are visible to buyers and approved aggregators.');
    // §5.2 "Browse offers": collection agents — (UAT-17).
    if (ctx.roleCode === 'collection_agent') throw Errors.forbidden('Collection agents cannot browse offers.');
    if (ctx.orgType === 'aggregator') {
      const agg = await this.prisma.aggregator.findUnique({ where: { orgId: ctx.orgId } });
      if (agg?.capabilityStatus !== 'approved') throw Errors.business('CAPABILITY_NOT_APPROVED', 'Browsing needs an approved capability.');
    }
    const rows = await this.prisma.marketplaceOffer.findMany({ where: { status: 'published', validUntil: { gt: new Date() },
      ...(f.district ? { district: { equals: f.district, mode: 'insensitive' } } : {}),
      ...(f.min_qty_kg ? { qtyOffered: { gte: new Prisma.Decimal(f.min_qty_kg) } } : {}) },
      include: { lot: { select: { ucoGrade: true } } }, orderBy: { publishedAt: 'desc' }, take: 200 });
    return rows.map((o) => this.maskedView(o as MarketplaceOffer & { lot: { ucoGrade: string | null } }));
  }

  /** Hourly job (§11.12): published offers past valid_until → expired. */
  async runExpiry(now: Date = new Date()): Promise<number> {
    const due = await this.prisma.marketplaceOffer.findMany({ where: { status: 'published', validUntil: { lte: now } }, select: { id: true } });
    for (const d of due) {
      await this.prisma.$transaction(async (tx) => {
        const o = await this.lock(tx, d.id);
        if (o.status === 'published' && o.validUntil <= now) await this.move(tx, o, 'expire', {}, undefined, 'valid_until passed (system)');
      });
    }
    return due.length;
  }
}

const zKg = z.string().regex(/^\d{1,11}(\.\d{1,3})?$/);
/** UX-B1: minimum distinct sellers behind any published price bucket. */
export const K_SELLERS = 3;
const PRICE_WINDOWS = new Set([7, 30, 90, 365]);
const zPaise = z.string().regex(/^[1-9]\d{0,14}$/);
const Fields = { qty_offered: zKg, min_order_kg: zKg.optional(), indicative_price_paise_per_kg: zPaise,
  quality: z.record(z.string(), z.unknown()).optional(), delivery_terms: z.string().trim().max(500).optional(),
  district: z.string().trim().max(80).optional(), valid_until: z.string().datetime({ offset: true }) };
const CreateBody = z.object({ lot_id: zUuid, ...Fields }).strict();
const PatchBody = z.object(Fields).partial().strict();

function uuid(v: string): string {
  if (!zUuid.safeParse(v).success) throw Errors.notFound();
  return v;
}

// §13.7 offers (aggregator `offer:manage`).
@Controller('offers')
export class OffersController {
  constructor(private readonly svc: OffersService) {}

  @Post() @OrgPermission('offer:manage') @HttpCode(201)
  create(@Org() org: OrgContext, @Auth() auth: AuthContext, @Body() body: unknown, @Req() req: AppRequest) {
    return this.svc.create(org, auth.userId, parseBody(CreateBody, body), req);
  }

  @Get() @OrgPermission('offer:manage')
  list(@Org() org: OrgContext, @Query('status') status?: string) {
    if (status && !OFFER_LIFECYCLE.states.includes(status as OState)) throw Errors.validation();
    return this.svc.listOwn(org, status);
  }

  @Get(':id') @OrgPermission('offer:manage')
  get(@Org() org: OrgContext, @Param('id') id: string) {
    return this.svc.getOwn(org, uuid(id));
  }

  @Patch(':id') @OrgPermission('offer:manage')
  update(@Org() org: OrgContext, @Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.svc.update(org, uuid(id), parseBody(PatchBody, body), req);
  }

  @Post(':id/publish') @OrgPermission('offer:manage') @HttpCode(200)
  publish(@Org() org: OrgContext, @Param('id') id: string, @Req() req: AppRequest) {
    return this.svc.publish(org, uuid(id), req);
  }

  @Post(':id/pause') @OrgPermission('offer:manage') @HttpCode(200)
  pause(@Org() org: OrgContext, @Param('id') id: string, @Req() req: AppRequest) {
    return this.svc.pause(org, uuid(id), req);
  }

  @Post(':id/close') @OrgPermission('offer:manage') @HttpCode(200)
  close(@Org() org: OrgContext, @Param('id') id: string, @Req() req: AppRequest) {
    return this.svc.close(org, uuid(id), req);
  }
}

// §13.7 GET /marketplace/offers (masked).
@Controller('marketplace')
export class MarketplaceController {
  constructor(private readonly svc: OffersService) {}

  @Get('offers') @OrgPermission(null)
  browse(@Org() org: OrgContext, @Query('district') district?: string, @Query('min_qty_kg') minQty?: string) {
    if (minQty && !zKg.safeParse(minQty).success) throw Errors.validation();
    return this.svc.browse(org, { district: district?.slice(0, 80), min_qty_kg: minQty });
  }

  // UX-B1: indicative prices from COSMY offers (aggregated, k-thresholded). days ∈ 7, 30, 90, 365.
  @Get('indicative-prices') @OrgPermission(null)
  prices(@Org() org: OrgContext, @Query('days') days?: string) {
    const d = Number(days ?? '30');
    if (!PRICE_WINDOWS.has(d)) throw Errors.validation();
    return this.svc.indicativePrices(org, d);
  }
}
