import { Injectable } from '@nestjs/common';
import { DealPass, DealVersion, Prisma } from '@ucoex/database';
import { basePaise, CanonicalisationError, kgToGrams } from '@ucoex/shared';
import * as crypto from 'node:crypto';
import { AuditService } from '../../platform/audit.service';
import { CryptoService } from '../../platform/crypto.service';
import { AppError, Errors } from '../../platform/errors';
import { raiseFlag } from '../../platform/flag-writer';
import { PrismaService, Tx } from '../../platform/prisma.service';
import { AppRequest, clientIp, OrgContext } from '../../platform/request';
import { CommissionRulesService, RuleSnapshot } from '../commission/commission-rules.service';
import { CommissionService } from '../commission/commission.service';
import { InventoryService } from '../inventory/inventory.service';
import { SettingsService } from '../settings/settings.service';
import { DeterminationService } from './determination.service';
import { RelatedPartyService } from './related-party.service';
import { VersionHashService } from './version-hash.service';
import {
  counterpartyOrg, DealStatus, dealTransition, kg3, lockDeal, notOnHold, partyOf, POST_ACCEPTANCE, qualityTransition, requirePermission,
  Terms, truncatedIp,
} from './deal-support';

export interface ProposeInput { offer_id: string; qty_kg: string; price_paise_per_kg: string; terms: Terms }
export interface CounterInput { version_id: string; qty_kg: string; price_paise_per_kg: string; terms: Terms }
export interface AmendInput { qty_kg?: string; price_paise_per_kg?: string; terms?: Terms }

type ConfirmationType = 'terms_accept' | 'terms_reject' | 'withdraw' | 'dispatch' | 'receipt' | 'quantity_confirm' | 'quality_accept'
  | 'quality_dispute' | 'cancel_request' | 'cancel_agree' | 'amendment_accept' | 'amendment_decline' | 'claim_waiver';

/**
 * DealPass negotiation, atomic acceptance, cancellation, contacts and amendments (v3.2 §4.3, §9.1, §11.13, §13.8; M4 Increment 2).
 * Every write locks the deal first. Every party action writes a deal_confirmations row with what the user saw.
 */
@Injectable()
export class DealsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
    private readonly settings: SettingsService,
    private readonly inventory: InventoryService,
    private readonly rules: CommissionRulesService,
    private readonly commission: CommissionService,
    private readonly determinations: DeterminationService,
    private readonly hasher: VersionHashService,
    private readonly relatedParty: RelatedPartyService,
  ) {}

  // ───────── shared helpers ─────────

  /** A deal_confirmations row (§9.1): user, org, time, truncated IP, UA hash, terms version, the hash the user saw, the values. */
  async confirm(tx: Tx, deal: DealPass, versionId: string, ctx: OrgContext, userId: string, type: ConfirmationType, req: AppRequest | undefined,
    extra: { contentHashSeen?: string | null; confirmedValues?: Record<string, unknown>; reasonCode?: string; reason?: string; determinationId?: string } = {}) {
    const termsVersion = await this.settings.get<string>('participant_agreement_version', new Date(), tx);
    try {
      return await tx.dealConfirmation.create({ data: { dealId: deal.id, dealVersionId: versionId, orgId: ctx.orgId, userId, type,
        determinationId: extra.determinationId ?? null, confirmedValues: (extra.confirmedValues ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        reasonCode: extra.reasonCode ?? null, reason: extra.reason ?? null, dealStatusAtAction: deal.status, contentHashSeen: extra.contentHashSeen ?? null,
        termsVersion, ip: req ? truncatedIp(clientIp(req)) : null, uaHash: req ? this.crypto.uaHash(req.headers['user-agent']) : null } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new AppError(409, 'ALREADY_CONFIRMED', 'Your organization has already recorded this action on this version.');
      }
      throw e;
    }
  }

  private async move(tx: Tx, deal: DealPass, event: Parameters<typeof dealTransition>[1], data: Prisma.DealPassUncheckedUpdateInput,
    req?: AppRequest, extra: { reason?: string; after?: Record<string, unknown>; actorUserId?: string | null } = {}) {
    const t = dealTransition(deal.status, event);
    const updated = await tx.dealPass.update({ where: { id: deal.id }, data: { ...data, status: t.to } });
    await this.audit.write(tx, { action: t.audit, resourceType: 'deal', resourceId: deal.id, before: { status: deal.status },
      after: { status: t.to, ...(extra.after ?? {}) }, reason: extra.reason ?? null,
      ...(extra.actorUserId !== undefined ? { actorUserId: extra.actorUserId } : {}) }, req);
    return updated;
  }

  /** Verified buyer, or approved aggregator buying from another seller (§11.13 create, SPEC-40). */
  private async requireEligibleBuyer(tx: Tx, ctx: OrgContext) {
    if (ctx.verificationStatus !== 'verified') throw Errors.business('ORG_NOT_VERIFIED', 'Your organization must be verified first.');
    if (ctx.orgStatus !== 'active') throw Errors.business('ORG_RESTRICTED', 'Your organization cannot start deals while restricted or suspended.');
    if (ctx.orgType === 'aggregator') {
      const agg = await tx.aggregator.findUnique({ where: { orgId: ctx.orgId } });
      if (agg?.capabilityStatus !== 'approved') throw Errors.business('CAPABILITY_NOT_APPROVED', 'Buying needs an approved aggregator capability.');
    } else if (ctx.orgType !== 'buyer') {
      throw Errors.business('ORG_TYPE_MISMATCH', 'Deals are proposed by buyers or approved aggregators.');
    }
  }

  private async snapshots(tx: Tx, deal: { buyerOrgId: string; sellerOrgId: string }, at: Date) {
    const b = this.rules.snapshot(await this.rules.resolve('buyer', deal.buyerOrgId, at, tx));
    const s = this.rules.snapshot(await this.rules.resolve('seller', deal.sellerOrgId, at, tx));
    return { b, s };
  }

  /**
   * Writes a version (§9.1, AD-5): the server computes the taxable value, both commission estimates from the snapshots, the
   * expiry (P-01) and the dealpass-hash-v1 content hash from the values it stores. The client's JSON is never hashed.
   */
  private async writeVersion(tx: Tx, deal: DealPass, v: { kind: 'proposal' | 'counter' | 'amendment'; parent: DealVersion | null; qtyKg: string;
    pricePaisePerKg: bigint; toleranceBps: number; terms: Terms; buyerSnapshot: RuleSnapshot; sellerSnapshot: RuleSnapshot; ctx: OrgContext; userId: string }) {
    const now = new Date();
    const qty = kg3(v.qtyKg);
    if (kgToGrams(qty) <= 0n) throw Errors.business('INVALID_QUANTITY', 'The quantity must be more than 0 kg.');
    const hours = await this.settings.getInt('deal_version_expiry_hours', now, tx);
    const last = await tx.dealVersion.findFirst({ where: { dealId: deal.id }, orderBy: { versionNo: 'desc' }, select: { versionNo: true } });
    const draft = {
      id: crypto.randomUUID(), dealId: deal.id, versionNo: (last?.versionNo ?? 0) + 1, kind: v.kind, parentVersionId: v.parent?.id ?? null,
      qtyKg: new Prisma.Decimal(qty), toleranceBps: v.toleranceBps, pricePaisePerKg: v.pricePaisePerKg,
      taxableValuePaise: basePaise(qty, v.pricePaisePerKg), terms: v.terms as unknown as Prisma.JsonValue,
      gstFields: { hsn: null, rate_bps: null, note: 'GST fields only; values per the CA (B3, G2-L2)' } as Prisma.JsonValue,
      buyerCommissionRuleSnapshot: v.buyerSnapshot as unknown as Prisma.JsonValue, sellerCommissionRuleSnapshot: v.sellerSnapshot as unknown as Prisma.JsonValue,
      estBuyerCommissionPaise: this.commission.target(v.buyerSnapshot, qty, v.pricePaisePerKg).commission,
      estSellerCommissionPaise: this.commission.target(v.sellerSnapshot, qty, v.pricePaisePerKg).commission,
      expiresAt: new Date(now.getTime() + hours * 3600_000),
    };
    let contentHash: string;
    try {
      contentHash = this.hasher.hash(draft, deal);
    } catch (e) {
      if (e instanceof CanonicalisationError) throw Errors.business('INVALID_TERMS', `The terms have no single canonical form: ${e.message}`);
      throw e;
    }
    const created = await tx.dealVersion.create({ data: { ...draft, qtyKg: qty, terms: draft.terms as Prisma.InputJsonValue,
      gstFields: draft.gstFields as Prisma.InputJsonValue, buyerCommissionRuleSnapshot: draft.buyerCommissionRuleSnapshot as Prisma.InputJsonValue,
      sellerCommissionRuleSnapshot: draft.sellerCommissionRuleSnapshot as Prisma.InputJsonValue, proposedByOrgId: v.ctx.orgId, proposedByUserId: v.userId,
      contentHash, hashVersion: this.hasher.version } });
    return created;
  }

  private versionResult(deal: DealPass, v: DealVersion) {
    return { deal_id: deal.id, deal_code: deal.dealCode, version_id: v.id, version_no: v.versionNo, kind: v.kind, content_hash: v.contentHash,
      hash_version: v.hashVersion, expires_at: v.expiresAt, taxable_value_paise: v.taxableValuePaise.toString(),
      est_commission: { buyer: v.estBuyerCommissionPaise.toString(), seller: v.estSellerCommissionPaise.toString() } };
  }

  // ───────── propose, counter, reject, withdraw (§11.13 negotiating) ─────────

  /** POST /deals (§13.8): the buyer proposes version 1 against a published offer. */
  async propose(ctx: OrgContext, userId: string, input: ProposeInput, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      await this.requireEligibleBuyer(tx, ctx);
      const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM marketplace_offers WHERE id = ${input.offer_id}::uuid FOR SHARE`;
      if (rows.length === 0) throw Errors.notFound();
      const offer = await tx.marketplaceOffer.findUniqueOrThrow({ where: { id: input.offer_id } });
      if (offer.status !== 'published' || offer.validUntil <= new Date()) throw Errors.notFound(); // not browsable = not visible
      // SPEC-40: never the seller's own offer (the database CHECK backs this up).
      if (offer.sellerOrgId === ctx.orgId) throw Errors.business('OWN_OFFER', 'You cannot buy from your own offer.');
      const seller = await tx.organization.findUniqueOrThrow({ where: { id: offer.sellerOrgId } });
      if (seller.status !== 'active') throw Errors.business('ORG_RESTRICTED', 'This seller cannot take new deals at the moment.');
      const qty = kg3(input.qty_kg);
      const g = kgToGrams(qty);
      if (g <= 0n || g > kgToGrams(offer.qtyOffered.toFixed(3))) throw Errors.business('INVALID_QUANTITY', 'The quantity must be more than 0 and at most the offered quantity.');
      if (offer.minOrderKg && g < kgToGrams(offer.minOrderKg.toFixed(3))) throw Errors.business('BELOW_MIN_ORDER', 'The quantity is below the offer\'s minimum order.');

      // Related-party block (§4.3, TM-I6; SPEC-37 provisional candidate checks). Each hit is audited and flagged for Compliance.
      const hits = await this.relatedParty.evaluate(ctx.orgId, offer.sellerOrgId, new Date(), tx);
      if (hits.length > 0) {
        await this.audit.write(this.prisma, { action: 'deal.related_party_blocked', resourceType: 'marketplace_offer', resourceId: offer.id,
          after: { buyer_org_id: ctx.orgId, seller_org_id: offer.sellerOrgId, checks: hits } }, req);
        await this.prisma.$transaction((t2) => raiseFlag(t2, this.audit, { ruleCode: 'deal_related_party', severity: 'high',
          resourceType: 'marketplace_offer', resourceId: offer.id, orgId: ctx.orgId,
          details: { seller_org_id: offer.sellerOrgId, checks: hits.map((h) => h.check), provisional: 'SPEC-37 candidate checks' } }, req));
        throw Errors.business('RELATED_PARTY', 'This deal is blocked by a related-party check.', { reason_codes: hits.map((h) => h.reason_code) });
      }

      const now = new Date();
      const deal = await tx.dealPass.create({ data: { dealCode: `DP-${crypto.randomBytes(5).toString('hex').toUpperCase()}`, buyerOrgId: ctx.orgId,
        sellerOrgId: offer.sellerOrgId, aggregatorOrgId: offer.sellerOrgId, offerId: offer.id, createdBy: userId } });
      const { b, s } = await this.snapshots(tx, deal, now); // 422 COMMISSION_RULE_MISSING with no rule in force (AD-2)
      const tolerance = await this.settings.getInt('quantity_tolerance_bps', now, tx); // B7, stamped on the version
      const v = await this.writeVersion(tx, deal, { kind: 'proposal', parent: null, qtyKg: qty, pricePaisePerKg: BigInt(input.price_paise_per_kg),
        toleranceBps: tolerance, terms: input.terms, buyerSnapshot: b, sellerSnapshot: s, ctx, userId });
      const d = await tx.dealPass.update({ where: { id: deal.id }, data: { currentVersionId: v.id } });
      await this.audit.write(tx, { action: 'deal.proposed', resourceType: 'deal', resourceId: deal.id,
        after: { offer_id: offer.id, version_id: v.id, qty_kg: qty, price_paise_per_kg: input.price_paise_per_kg, content_hash: v.contentHash } }, req);
      return this.versionResult(d, v);
    });
  }

  /** POST /deals/{id}/counter: the counterparty of the latest version proposes new terms (§11.13 negotiating → negotiating). */
  async counter(ctx: OrgContext, userId: string, id: string, input: CounterInput, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const deal = await lockDeal(tx, id, ctx);
      if (deal.status !== 'negotiating') throw new AppError(409, 'INVALID_STATE_TRANSITION', `This deal is ${deal.status}.`);
      const current = await tx.dealVersion.findUniqueOrThrow({ where: { id: deal.currentVersionId! } });
      if (input.version_id !== current.id) throw new AppError(409, 'VERSION_CONFLICT', 'Counter on the latest version only.');
      if (current.expiresAt <= new Date()) throw new AppError(410, 'VERSION_EXPIRED', 'This version has expired.');
      if (current.proposedByOrgId === ctx.orgId) throw Errors.business('NOT_COUNTERPARTY', 'Only the other party can counter your latest version.');
      if (ctx.orgStatus !== 'active') throw Errors.business('ORG_RESTRICTED', 'Your organization cannot negotiate while restricted or suspended.');
      const offer = await tx.marketplaceOffer.findUniqueOrThrow({ where: { id: deal.offerId } });
      const g = kgToGrams(kg3(input.qty_kg));
      if (g <= 0n || g > kgToGrams(offer.qtyOffered.toFixed(3))) {
        throw Errors.business('INVALID_QUANTITY', 'The quantity must be more than 0 and at most the offered quantity.');
      }
      // The rule snapshots are taken afresh: a counter is a new proposal of terms (rules in force now; TM-A4).
      const { b, s } = await this.snapshots(tx, deal, new Date());
      const v = await this.writeVersion(tx, deal, { kind: 'counter', parent: current, qtyKg: input.qty_kg, pricePaisePerKg: BigInt(input.price_paise_per_kg),
        toleranceBps: current.toleranceBps, terms: input.terms, buyerSnapshot: b, sellerSnapshot: s, ctx, userId });
      const t = dealTransition(deal.status, 'counter');
      const d = await tx.dealPass.update({ where: { id: deal.id }, data: { currentVersionId: v.id } });
      await this.audit.write(tx, { action: t.audit, resourceType: 'deal', resourceId: deal.id,
        after: { version_id: v.id, parent_version_id: current.id, content_hash: v.contentHash } }, req);
      return this.versionResult(d, v);
    });
  }

  /**
   * POST /deals/{id}/accept {version_id, content_hash} (§9.1 rules 2–3, §11.13, B20). The server recomputes the hash from the
   * stored version and compares it in constant time. When both owners have accepted the same version, in this transaction:
   * lots are locked and reserved (deal_items), both obligations are created `pending`, the deal becomes `accepted`, and
   * contacts become visible. Any failure rolls back all of it.
   */
  async accept(ctx: OrgContext, userId: string, id: string, input: { version_id: string; content_hash: string }, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const deal = await lockDeal(tx, id, ctx);
      if (deal.status !== 'negotiating') throw new AppError(409, 'INVALID_STATE_TRANSITION', `This deal is ${deal.status}.`);
      const v = await tx.dealVersion.findUniqueOrThrow({ where: { id: deal.currentVersionId! } });
      if (input.version_id !== v.id) throw new AppError(409, 'VERSION_CONFLICT', 'A newer version exists. Review it before accepting.');
      if (v.expiresAt <= new Date()) throw new AppError(410, 'VERSION_EXPIRED', 'This version has expired; a new version is needed (P-01).');
      if (!this.hasher.verify(v, deal, input.content_hash)) {
        await this.audit.write(this.prisma, { action: 'deal.accept_hash_mismatch', resourceType: 'deal', resourceId: deal.id,
          after: { version_id: v.id, content_hash_seen: input.content_hash } }, req);
        throw new AppError(409, 'HASH_MISMATCH', 'The terms you saw do not match the stored version. Reload and review them.');
      }
      if (ctx.orgStatus !== 'active') throw Errors.business('ORG_RESTRICTED', 'Your organization cannot accept deals while restricted or suspended.');
      await this.confirm(tx, deal, v.id, ctx, userId, 'terms_accept', req, { contentHashSeen: input.content_hash,
        confirmedValues: { qty_kg: v.qtyKg.toFixed(3), price_paise_per_kg: v.pricePaisePerKg.toString() } });
      await this.audit.write(tx, { action: 'deal.terms_accepted', resourceType: 'deal', resourceId: deal.id,
        after: { version_id: v.id, org_id: ctx.orgId, content_hash: v.contentHash } }, req);

      const other = counterpartyOrg(deal, ctx.orgId);
      const otherAccepted = await tx.dealConfirmation.count({ where: { dealVersionId: v.id, orgId: other, type: 'terms_accept' } });
      if (!otherAccepted) return { deal_id: deal.id, status: deal.status, waiting_for: partyOf(deal, other), version_id: v.id };

      // Both owners accepted the same version and hash: lock terms atomically (§9.1 rule 3).
      // Lock the lot BEFORE inserting the deal item: the item's foreign key takes a KEY SHARE lock on the lot, so two concurrent
      // acceptances that each inserted first and then asked for FOR UPDATE would deadlock (seen on Linux CI, 40P01 → 500).
      // Taking FOR UPDATE first serialises them: the second waits, then gets 409 INSUFFICIENT_QUANTITY (O-02).
      const lotId = (await tx.marketplaceOffer.findUniqueOrThrow({ where: { id: deal.offerId }, select: { lotId: true } })).lotId;
      await this.lockLot(tx, lotId);
      const item = await tx.dealItem.create({ data: { dealId: deal.id, dealVersionId: v.id, lotId, qtyKg: v.qtyKg.toFixed(3) } });
      const [mv] = await this.inventory.reserve(tx, [{ lot_id: item.lotId, qty_kg: v.qtyKg.toFixed(3) }], userId, { deal_item_id: item.id }, req);
      await tx.dealItem.update({ where: { id: item.id }, data: { reserveMovementId: mv.movement_id } });
      await this.commission.createObligations(tx, deal, v, req);
      const accepted = await this.move(tx, deal, 'accept', { acceptedVersionId: v.id, acceptedAt: new Date() }, req,
        { after: { accepted_version_id: v.id, content_hash: v.contentHash, reserved_kg: v.qtyKg.toFixed(3), lot_id: item.lotId } });
      await this.audit.write(tx, { action: 'deal.contacts_revealed', resourceType: 'deal', resourceId: deal.id, after: { version_id: v.id } }, req);
      return { deal_id: accepted.id, status: accepted.status, accepted_version_id: v.id, contacts_revealed: true };
    });
  }

  /** POST /deals/{id}/reject: the counterparty of the latest version ends the negotiation. */
  async reject(ctx: OrgContext, userId: string, id: string, reason: string | undefined, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const deal = await lockDeal(tx, id, ctx);
      if (deal.status !== 'negotiating') throw new AppError(409, 'INVALID_STATE_TRANSITION', `This deal is ${deal.status}.`);
      const v = await tx.dealVersion.findUniqueOrThrow({ where: { id: deal.currentVersionId! } });
      if (v.proposedByOrgId === ctx.orgId) throw Errors.business('NOT_COUNTERPARTY', 'Withdraw your own version instead of rejecting it.');
      await this.confirm(tx, deal, v.id, ctx, userId, 'terms_reject', req, { reason });
      const d = await this.move(tx, deal, 'reject', {}, req, { reason });
      return { deal_id: d.id, status: d.status };
    });
  }

  /** POST /deals/{id}/withdraw: the proposer of the latest version withdraws it before the counterparty accepts. */
  async withdraw(ctx: OrgContext, userId: string, id: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const deal = await lockDeal(tx, id, ctx);
      if (deal.status !== 'negotiating') throw new AppError(409, 'INVALID_STATE_TRANSITION', `This deal is ${deal.status}.`);
      const v = await tx.dealVersion.findUniqueOrThrow({ where: { id: deal.currentVersionId! } });
      if (v.proposedByOrgId !== ctx.orgId) throw Errors.business('NOT_PROPOSER', 'Only the proposer of the latest version can withdraw it.');
      if (await tx.dealConfirmation.count({ where: { dealVersionId: v.id, orgId: counterpartyOrg(deal, ctx.orgId), type: 'terms_accept' } })) {
        throw new AppError(409, 'ALREADY_ACCEPTED_BY_COUNTERPARTY', 'The counterparty has already accepted this version.');
      }
      await this.confirm(tx, deal, v.id, ctx, userId, 'withdraw', req);
      const d = await this.move(tx, deal, 'withdraw', {}, req);
      return { deal_id: d.id, status: d.status };
    });
  }

  // ───────── cancellation (§9.1 rule 6, B19, SPEC-38) ─────────

  /** POST /deals/{id}/cancel-request {reason_code, reason}: one side asks; a one-sided request is a Compliance flag only. */
  async cancelRequest(ctx: OrgContext, userId: string, id: string, input: { reason_code: string; reason: string }, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const deal = await lockDeal(tx, id, ctx);
      if (deal.status !== 'accepted') throw new AppError(409, 'CANCEL_NOT_ALLOWED', 'Cancellation is possible only after acceptance and before dispatch.');
      if (deal.cancelRequestedAt) {
        throw new AppError(409, deal.cancelRequestedByOrgId === ctx.orgId ? 'ALREADY_REQUESTED' : 'CANCEL_REQUESTED_BY_COUNTERPARTY',
          deal.cancelRequestedByOrgId === ctx.orgId ? 'You have already asked to cancel.' : 'The other party has asked to cancel: agree to it instead.');
      }
      await this.confirm(tx, deal, deal.acceptedVersionId!, ctx, userId, 'cancel_request', req, { reasonCode: input.reason_code, reason: input.reason });
      await tx.dealPass.update({ where: { id: deal.id }, data: { cancelRequestedAt: new Date(), cancelRequestedByOrgId: ctx.orgId } });
      await this.audit.write(tx, { action: 'deal.cancel_requested', resourceType: 'deal', resourceId: deal.id,
        after: { by_org_id: ctx.orgId, reason_code: input.reason_code, stage: deal.status }, reason: input.reason }, req);
      await raiseFlag(tx, this.audit, { ruleCode: 'deal_cancel_requested', severity: 'low', resourceType: 'deal', resourceId: deal.id,
        orgId: ctx.orgId, details: { reason_code: input.reason_code, note: 'One-sided cancel request (SPEC-38): never cancels by itself' } }, req);
      return { deal_id: deal.id, status: deal.status, cancel_requested_by: partyOf(deal, ctx.orgId) };
    });
  }

  /**
   * POST /deals/{id}/cancel-agree: the other party agrees. The reservation is released and both obligations become `reversed`
   * with no ledger entries (nothing was accrued, §9.5 "Cancelled after acceptance, before dispatch").
   */
  async cancelAgree(ctx: OrgContext, userId: string, id: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const deal = await lockDeal(tx, id, ctx);
      if (deal.status !== 'accepted') throw new AppError(409, 'CANCEL_NOT_ALLOWED', 'Cancellation is possible only after acceptance and before dispatch.');
      if (!deal.cancelRequestedAt || deal.cancelRequestedByOrgId === ctx.orgId) {
        throw new AppError(409, 'NO_COUNTERPARTY_REQUEST', 'There is no cancel request from the other party to agree to.');
      }
      await this.confirm(tx, deal, deal.acceptedVersionId!, ctx, userId, 'cancel_agree', req);
      await this.releaseReservations(tx, deal, userId, 'deal_cancelled', req);
      const obligations = await tx.commissionObligation.findMany({ where: { dealId: deal.id } });
      for (const o of obligations) {
        if (o.status !== 'pending') throw new AppError(409, 'OBLIGATION_CLOSED', `The ${o.side} obligation is ${o.status}.`);
        await tx.commissionObligation.update({ where: { id: o.id }, data: { status: 'reversed' } });
        await this.audit.write(tx, { action: 'commission.reversed', resourceType: 'commission_obligation', resourceId: o.id,
          before: { status: 'pending' }, after: { status: 'reversed', ledger_entries: 0 }, reason: 'deal cancelled before accrual' }, req);
      }
      const d = await this.move(tx, deal, 'cancel', {}, req, { after: { requested_by_org_id: deal.cancelRequestedByOrgId, agreed_by_org_id: ctx.orgId } });
      return { deal_id: d.id, status: d.status };
    });
  }

  private async lockLot(tx: Tx, lotId: string) {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM inventory_lots WHERE id = ${lotId}::uuid FOR UPDATE`;
    if (rows.length === 0) throw Errors.notFound();
  }

  /** Releases every still-reserved, undispatched item of the accepted version. */
  async releaseReservations(tx: Tx, deal: DealPass, userId: string | null, reasonCode: string, req?: AppRequest) {
    const items = await tx.dealItem.findMany({ where: { dealId: deal.id, dealVersionId: deal.acceptedVersionId!, reserveMovementId: { not: null },
      dispatchMovementId: null } });
    for (const i of items) {
      await this.inventory.apply(tx, i.lotId, 'release', i.qtyKg.toFixed(3), userId, { deal_item_id: i.id, reason_code: reasonCode }, req);
    }
  }

  // ───────── contacts (B20) ─────────

  /** GET /deals/{id}/counterparty-contact: 403 before acceptance; every view is audited (`deal.contact_viewed`). */
  async counterpartyContact(ctx: OrgContext, id: string, req: AppRequest) {
    if (!ctx.permissions.has('deal:propose') && !ctx.permissions.has('deal:accept')) throw Errors.forbidden();
    const deal = await this.prisma.dealPass.findUnique({ where: { id } });
    if (!deal || !partyOf(deal, ctx.orgId)) throw Errors.notFound();
    if (!deal.acceptedAt) throw new AppError(403, 'CONTACT_NOT_REVEALED', 'Contacts are shown only after both owners accept the same version (B20).');
    const otherId = counterpartyOrg(deal, ctx.orgId);
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: otherId } });
    const owners = await this.prisma.organizationMember.findMany({ where: { orgId: otherId, status: 'active', roleId: '0195f000-0000-7000-8000-000000000101' },
      include: { user: { select: { name: true, email: true, mobileE164: true } } } });
    await this.audit.write(this.prisma, { action: 'deal.contact_viewed', resourceType: 'deal', resourceId: deal.id,
      after: { counterparty_org_id: otherId } }, req);
    return { deal_id: deal.id, organization: { id: org.id, legal_name: org.legalName, trade_name: org.tradeName, address_line1: org.addressLine1,
      address_line2: org.addressLine2, city: org.city, district: org.district, state: org.state, pincode: org.pincode },
      contacts: owners.filter((m) => m.user).map((m) => ({ name: m.user!.name, email: m.user!.email, mobile: m.user!.mobileE164, role: 'owner' })) };
  }

  // ───────── amendments (§9.1 rule 4, §11.13 "Amendments") ─────────

  /** POST /deals/{id}/amendments: a party proposes an amendment version; the accepted version stays in force until both accept. */
  async proposeAmendment(ctx: OrgContext, userId: string, id: string, input: AmendInput, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const deal = await lockDeal(tx, id, ctx);
      if (!['accepted', 'dispatched', 'received', 'quantity_final'].includes(deal.status)) {
        throw new AppError(409, 'AMENDMENT_NOT_ALLOWED', `Amendments are not possible in ${deal.status}.`);
      }
      if (deal.currentVersionId !== deal.acceptedVersionId) throw new AppError(409, 'AMENDMENT_PENDING', 'Another amendment is waiting for a decision.');
      const base = await tx.dealVersion.findUniqueOrThrow({ where: { id: deal.acceptedVersionId! } });
      const qty = input.qty_kg ? kg3(input.qty_kg) : base.qtyKg.toFixed(3);
      const price = input.price_paise_per_kg ? BigInt(input.price_paise_per_kg) : base.pricePaisePerKg;
      const baseTerms = base.terms as unknown as Terms;
      const terms: Terms = input.terms ?? baseTerms;
      // §11.13: in quantity_final only price and quality terms can change.
      if (deal.status === 'quantity_final' && (qty !== base.qtyKg.toFixed(3)
          || JSON.stringify(terms.delivery ?? {}) !== JSON.stringify(baseTerms.delivery ?? {}))) {
        throw Errors.business('AMENDMENT_FIELD_NOT_ALLOWED', 'After quantity_final only the price and the quality terms can be amended.');
      }
      if (qty === base.qtyKg.toFixed(3) && price === base.pricePaisePerKg && JSON.stringify(terms) === JSON.stringify(baseTerms)) {
        throw Errors.business('NO_CHANGE', 'The amendment does not change any term.');
      }
      // After dispatch the goods have moved: a quantity amendment changes the agreed figure only (no inventory movement). Before
      // dispatch, acceptance moves the reservation (acceptAmendment).
      const v = await this.writeVersion(tx, deal, { kind: 'amendment', parent: base, qtyKg: qty, pricePaisePerKg: price, toleranceBps: base.toleranceBps,
        terms, buyerSnapshot: base.buyerCommissionRuleSnapshot as unknown as RuleSnapshot,
        sellerSnapshot: base.sellerCommissionRuleSnapshot as unknown as RuleSnapshot, ctx, userId });
      const d = await tx.dealPass.update({ where: { id: deal.id }, data: { currentVersionId: v.id } });
      await this.audit.write(tx, { action: 'deal.amendment_proposed', resourceType: 'deal', resourceId: deal.id,
        after: { version_id: v.id, parent_version_id: base.id, qty_kg: qty, price_paise_per_kg: price.toString(), content_hash: v.contentHash } }, req);
      return this.versionResult(d, v);
    });
  }

  /**
   * POST /deals/{id}/amendments/{vid}/accept {content_hash}: each party's owner accepts (hash check). When both have, the amendment
   * comes into force. Before dispatch a quantity change moves the reservation; in quantity_final acceptance posts a
   * `price_adjustment` determination (§9.4, §9.6) in the same transaction (409 STALE_DETERMINATION if another landed).
   */
  async acceptAmendment(ctx: OrgContext, userId: string, id: string, vid: string, input: { content_hash: string }, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const deal = await lockDeal(tx, id, ctx);
      const v = await this.pendingAmendment(tx, deal, vid);
      if (!this.hasher.verify(v, deal, input.content_hash)) throw new AppError(409, 'HASH_MISMATCH', 'The terms you saw do not match the stored amendment.');
      if (v.expiresAt <= new Date()) throw new AppError(410, 'VERSION_EXPIRED', 'This amendment has expired; propose it again.');
      await this.confirm(tx, deal, v.id, ctx, userId, 'amendment_accept', req, { contentHashSeen: input.content_hash,
        confirmedValues: { qty_kg: v.qtyKg.toFixed(3), price_paise_per_kg: v.pricePaisePerKg.toString() } });
      const other = counterpartyOrg(deal, ctx.orgId);
      if (!(await tx.dealConfirmation.count({ where: { dealVersionId: v.id, orgId: other, type: 'amendment_accept' } }))) {
        return { deal_id: deal.id, status: deal.status, amendment_version_id: v.id, waiting_for: partyOf(deal, other) };
      }
      const previous = await tx.dealVersion.findUniqueOrThrow({ where: { id: deal.acceptedVersionId! } });
      let determination = null;
      if (deal.status === 'accepted' && !v.qtyKg.equals(previous.qtyKg)) {
        // Move the reservation to the amended quantity (release the old item, reserve the new one) — never a negative stock.
        const lotId = (await tx.marketplaceOffer.findUniqueOrThrow({ where: { id: deal.offerId }, select: { lotId: true } })).lotId;
        await this.lockLot(tx, lotId); // before any deal_items insert (see accept)
        await this.releaseReservations(tx, deal, userId, 'amendment', req);
        const item = await tx.dealItem.create({ data: { dealId: deal.id, dealVersionId: v.id, lotId, qtyKg: v.qtyKg.toFixed(3) } });
        const [mv] = await this.inventory.reserve(tx, [{ lot_id: lotId, qty_kg: v.qtyKg.toFixed(3) }], userId, { deal_item_id: item.id }, req);
        await tx.dealItem.update({ where: { id: item.id }, data: { reserveMovementId: mv.movement_id } });
      }
      await tx.dealPass.update({ where: { id: deal.id }, data: { acceptedVersionId: v.id } });
      if (deal.status === 'quantity_final') {
        determination = await this.determinations.postInTx(tx, deal.id, deal.currentDeterminationId, { method: 'price_adjustment',
          final_qty_kg: deal.finalQtyKg!.toFixed(3), basis_version_id: v.id, rationale: 'Amendment accepted by both parties (§9.6)' }, userId, req);
        if (deal.qualityStatus !== 'adjusted' && deal.qualityStatus !== 'rejected') {
          const q = qualityTransition(deal.qualityStatus, 'adjust');
          await tx.dealPass.update({ where: { id: deal.id }, data: { qualityStatus: q.to } });
          await this.audit.write(tx, { action: q.audit, resourceType: 'deal', resourceId: deal.id, before: { quality_status: deal.qualityStatus },
            after: { quality_status: q.to, basis_version_id: v.id } }, req);
        }
      }
      await this.audit.write(tx, { action: 'deal.amendment_accepted', resourceType: 'deal', resourceId: deal.id,
        before: { accepted_version_id: previous.id }, after: { accepted_version_id: v.id, content_hash: v.contentHash,
          determination_id: determination?.determination_id ?? null } }, req);
      return { deal_id: deal.id, status: determination?.deal_status ?? deal.status, accepted_version_id: v.id, determination };
    });
  }

  /** POST /deals/{id}/amendments/{vid}/decline: either party declines; the accepted version stays in force. */
  async declineAmendment(ctx: OrgContext, userId: string, id: string, vid: string, reason: string | undefined, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const deal = await lockDeal(tx, id, ctx);
      const v = await this.pendingAmendment(tx, deal, vid);
      await this.confirm(tx, deal, v.id, ctx, userId, 'amendment_decline', req, { reason });
      await tx.dealPass.update({ where: { id: deal.id }, data: { currentVersionId: deal.acceptedVersionId } });
      await this.audit.write(tx, { action: 'deal.amendment_declined', resourceType: 'deal', resourceId: deal.id,
        after: { version_id: v.id, declined_by_org_id: ctx.orgId }, reason: reason ?? null }, req);
      return { deal_id: deal.id, status: deal.status, accepted_version_id: deal.acceptedVersionId };
    });
  }

  private async pendingAmendment(tx: Tx, deal: DealPass, vid: string): Promise<DealVersion> {
    if (deal.status === 'completed' || !POST_ACCEPTANCE.includes(deal.status as DealStatus)) {
      throw new AppError(409, 'AMENDMENT_NOT_ALLOWED', `Amendments are not possible in ${deal.status}.`);
    }
    const v = await tx.dealVersion.findUnique({ where: { id: vid } });
    if (!v || v.dealId !== deal.id) throw Errors.notFound();
    if (v.kind !== 'amendment' || deal.currentVersionId !== v.id || deal.acceptedVersionId === v.id) {
      throw new AppError(409, 'VERSION_CONFLICT', 'This is not the pending amendment of the deal.');
    }
    notOnHoldUnlessQualityResolution(deal);
    return v;
  }
}

/**
 * §9.1 rule 7: a dispute hold blocks deal transitions except evidence, party responses and the resolution. A price amendment in
 * quantity_final is the parties' own resolution of a quality dispute (§9.5 S3 (b)), so it stays possible; earlier amendments
 * under a hold are refused.
 */
function notOnHoldUnlessQualityResolution(deal: DealPass) {
  if (deal.status !== 'quantity_final') notOnHold(deal);
}
