import type { DealPass } from '@ucoex/database';
import { DEAL_LIFECYCLE, DEAL_QUALITY_LIFECYCLE, gramsToKg, InvalidTransitionError, kgToGrams, transition } from '@ucoex/shared';
import { z } from 'zod';
import { AppError, Errors } from '../../platform/errors';
import type { Tx } from '../../platform/prisma.service';
import type { OrgContext } from '../../platform/request';

export type DealStatus = (typeof DEAL_LIFECYCLE.states)[number];
export type DealEvent = (typeof DEAL_LIFECYCLE.transitions)[number]['event'];
export type QualityStatus = (typeof DEAL_QUALITY_LIFECYCLE.states)[number];
export type Party = 'buyer' | 'seller';

/** Deal-affecting dispute categories (§9.7 (d)); `settlement` joins them only when B27 = require. */
export const DEAL_AFFECTING = ['quantity', 'quality', 'non_delivery', 'non_response', 'other'];
/** Dispute states that count as active (§9.7 (d)). */
export const ACTIVE_DISPUTE = ['open', 'under_review', 'awaiting_party', 'determination_pending', 'appealed'];
/** States in which the deal has accepted terms (contacts revealed, B20). */
export const POST_ACCEPTANCE: DealStatus[] = ['accepted', 'dispatched', 'received', 'quantity_final', 'completed'];

export const zKg = z.string().regex(/^\d{1,11}(\.\d{1,3})?$/);
export const zPaise = z.string().regex(/^[1-9]\d{0,14}$/);
export const zHash = z.string().regex(/^[0-9a-f]{64}$/);
const termText = z.string().trim().min(1).max(200);
const termMap = z.record(z.string().trim().min(1).max(60), termText).refine((o) => Object.keys(o).length <= 20, 'At most 20 entries');
/** Free-form terms: quality specs and delivery terms/dates, all as strings (no fractional numbers, AD-5). */
export const zTerms = z.object({ quality: termMap.default({}), delivery: termMap.default({}) }).strict();
export type Terms = z.infer<typeof zTerms>;

/** Normalise a kg string to NUMERIC(14,3) text. */
export const kg3 = (v: string): string => gramsToKg(kgToGrams(v));

export function partyOf(d: Pick<DealPass, 'buyerOrgId' | 'sellerOrgId'>, orgId: string): Party | null {
  if (d.buyerOrgId === orgId) return 'buyer';
  if (d.sellerOrgId === orgId) return 'seller';
  return null;
}

export function counterpartyOrg(d: Pick<DealPass, 'buyerOrgId' | 'sellerOrgId'>, orgId: string): string {
  return d.buyerOrgId === orgId ? d.sellerOrgId : d.buyerOrgId;
}

/** Locks the deal row (FOR UPDATE) and returns it. Anything outside the caller's parties is 404 (SPEC-03). */
export async function lockDeal(tx: Tx, id: string, ctx?: OrgContext): Promise<DealPass> {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM deal_passes WHERE id = ${id}::uuid FOR UPDATE`;
  if (rows.length === 0) throw Errors.notFound();
  const d = await tx.dealPass.findUniqueOrThrow({ where: { id } });
  if (ctx && !partyOf(d, ctx.orgId)) throw Errors.notFound();
  return d;
}

export function dealTransition(from: string, event: DealEvent): { to: DealStatus; audit: string } {
  try {
    return transition(DEAL_LIFECYCLE, from as DealStatus, event);
  } catch (e) {
    if (e instanceof InvalidTransitionError) throw new AppError(409, 'INVALID_STATE_TRANSITION', `This deal is ${from}; ${event} is not possible.`);
    throw e;
  }
}

export function qualityTransition(from: string, event: (typeof DEAL_QUALITY_LIFECYCLE.transitions)[number]['event']) {
  try {
    return transition(DEAL_QUALITY_LIFECYCLE, from as QualityStatus, event);
  } catch (e) {
    if (e instanceof InvalidTransitionError) throw new AppError(409, 'INVALID_STATE_TRANSITION', `Quality is ${from}; ${event} is not possible.`);
    throw e;
  }
}

export function requirePermission(ctx: OrgContext, permission: string) {
  if (!ctx.permissions.has(permission)) throw Errors.forbidden();
}

export function notOnHold(d: DealPass) {
  if (d.disputeHold) throw new AppError(409, 'ON_HOLD', 'A dispute holds this deal; only evidence, party responses and the resolution can proceed.');
}

export function truncatedIp(ip: string | null): string | null {
  if (!ip) return null;
  const v4 = ip.replace(/^::ffff:/, '');
  const parts = v4.split('.');
  if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  return ip.split(':').slice(0, 3).join(':') + '::/48';
}
