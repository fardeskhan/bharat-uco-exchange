import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import type { DealPass, DealQuantityDetermination, DealVersion } from '@ucoex/database';
import { z } from 'zod';
import { Auth, Idempotent, Org, OrgPermission, Req } from '../../platform/decorators';
import { Errors } from '../../platform/errors';
import { PrismaService } from '../../platform/prisma.service';
import type { AppRequest, AuthContext, OrgContext } from '../../platform/request';
import { parseBody, zUuid } from '../../platform/validation';
import { DealFulfilmentService } from './deal-fulfilment.service';
import { zHash, zKg, zPaise, zTerms } from './deal-support';
import { DealsService } from './deals.service';

// §13.8 DealPass — parties only (anything else is 404, SPEC-03). No counterparty contact details appear in these responses
// ([v3.2], B20); contacts have their own audited endpoint, available only after both owners accept the same version and hash.

export function viewDeal(d: DealPass) {
  return {
    id: d.id, deal_code: d.dealCode, buyer_org_id: d.buyerOrgId, seller_org_id: d.sellerOrgId, offer_id: d.offerId, status: d.status,
    quality_status: d.qualityStatus, dispute_hold: d.disputeHold, settlement_status: d.settlementStatus,
    current_version_id: d.currentVersionId, accepted_version_id: d.acceptedVersionId, current_determination_id: d.currentDeterminationId,
    amendment_pending: Boolean(d.acceptedVersionId && d.currentVersionId && d.currentVersionId !== d.acceptedVersionId),
    final_qty_kg: d.finalQtyKg?.toFixed(3) ?? null, confirmation_overdue_at: d.confirmationOverdueAt, eway_bill_missing_at: d.ewayBillMissingAt,
    cancel_requested_at: d.cancelRequestedAt, cancel_requested_by_org_id: d.cancelRequestedByOrgId, accepted_at: d.acceptedAt,
    dispatched_at: d.dispatchedAt, received_at: d.receivedAt, claim_window_ends_at: d.claimWindowEndsAt, quantity_final_at: d.quantityFinalAt,
    completed_at: d.completedAt, created_at: d.createdAt,
  };
}

export function viewVersion(v: DealVersion) {
  return {
    id: v.id, version_no: v.versionNo, kind: v.kind, parent_version_id: v.parentVersionId, proposed_by_org_id: v.proposedByOrgId,
    terms: v.terms, qty_kg: v.qtyKg.toFixed(3), tolerance_bps: v.toleranceBps, price_paise_per_kg: v.pricePaisePerKg.toString(),
    taxable_value_paise: v.taxableValuePaise.toString(), gst_fields: v.gstFields,
    est_commission: { buyer: v.estBuyerCommissionPaise.toString(), seller: v.estSellerCommissionPaise.toString() },
    expires_at: v.expiresAt, content_hash: v.contentHash, hash_version: v.hashVersion, created_at: v.createdAt,
  };
}

export function viewDetermination(d: DealQuantityDetermination) {
  return {
    id: d.id, method: d.method, final_qty_kg: d.finalQtyKg.toFixed(3), kept_qty_kg: d.keptQtyKg?.toFixed(3) ?? null,
    returned_qty_kg: d.returnedQtyKg?.toFixed(3) ?? null, dispatched_qty_kg: d.dispatchedQtyKg?.toFixed(3) ?? null,
    received_qty_kg: d.receivedQtyKg?.toFixed(3) ?? null, basis_version_id: d.basisVersionId, price_paise_per_kg: d.pricePaisePerKg.toString(),
    quality_outcome: d.qualityOutcome, is_provisional: d.isProvisional, evidence_refs: d.evidenceRefs, rationale: d.rationale,
    dispute_id: d.disputeId, supersedes_id: d.supersedesId, at: d.at,
  };
}

const Evidence = z.array(zUuid).min(1).max(20);
const ProposeBody = z.object({ offer_id: zUuid, qty_kg: zKg, price_paise_per_kg: zPaise, terms: zTerms }).strict();
const CounterBody = z.object({ version_id: zUuid, qty_kg: zKg, price_paise_per_kg: zPaise, terms: zTerms }).strict();
const AcceptBody = z.object({ version_id: zUuid, content_hash: zHash }).strict();
const ReasonBody = z.object({ reason: z.string().trim().min(5).max(1000).optional() }).strict();
const CancelRequestBody = z.object({ reason_code: z.enum(['buyer_changed_requirement', 'seller_stock_issue', 'price_disagreement', 'logistics', 'other']),
  reason: z.string().trim().min(5).max(1000) }).strict();
const DispatchBody = z.object({ qty_kg: zKg, evidence_file_ids: Evidence, eway_bill_no: z.string().trim().regex(/^\d{12}$/).optional() }).strict();
const ReceiveBody = z.object({ qty_kg: zKg, evidence_file_ids: Evidence }).strict();
const QuantityBody = z.object({ qty_kg: zKg, expected_determination_id: zUuid.nullable().optional() }).strict();
const QualityDisputeBody = z.object({ reason: z.string().trim().min(5).max(2000), evidence_file_ids: Evidence }).strict();
const AmendBody = z.object({ qty_kg: zKg.optional(), price_paise_per_kg: zPaise.optional(), terms: zTerms.optional() }).strict();
const HashBody = z.object({ content_hash: zHash }).strict();
const WaiverBody = z.object({ determination_id: zUuid, content_hash: zHash }).strict();

function uuid(v: string): string {
  if (!zUuid.safeParse(v).success) throw Errors.notFound();
  return v;
}

@Controller('deals')
export class DealsController {
  constructor(private readonly prisma: PrismaService, private readonly deals: DealsService, private readonly fulfilment: DealFulfilmentService) {}

  private async partyDeal(org: OrgContext, id: string): Promise<DealPass> {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    const d = await this.prisma.dealPass.findUnique({ where: { id } });
    if (!d || (d.buyerOrgId !== org.orgId && d.sellerOrgId !== org.orgId)) throw Errors.notFound();
    return d;
  }

  // ───────── reads ─────────

  @Get() @OrgPermission('deal:propose')
  async list(@Org() org: OrgContext, @Query('status') status?: string) {
    const rows = await this.prisma.dealPass.findMany({ where: { OR: [{ buyerOrgId: org.orgId }, { sellerOrgId: org.orgId }],
      ...(status ? { status } : {}) }, orderBy: { createdAt: 'desc' }, take: 200 });
    // UX-B3: the current version's terms, so lists can show quantity and price without one request per deal.
    const ids = rows.map((d) => d.currentVersionId).filter((v): v is string => Boolean(v));
    const versions = new Map((await this.prisma.dealVersion.findMany({ where: { id: { in: ids } } })).map((v) => [v.id, v]));
    return rows.map((d) => {
      const v = d.currentVersionId ? versions.get(d.currentVersionId) : undefined;
      return { ...viewDeal(d), my_side: d.buyerOrgId === org.orgId ? 'buyer' : 'seller',
        current_terms: v ? { version_no: v.versionNo, qty_kg: v.qtyKg.toFixed(3), price_paise_per_kg: v.pricePaisePerKg.toString(),
          proposed_by: v.proposedByOrgId === org.orgId ? 'you' : 'counterparty', expires_at: v.expiresAt } : null };
    });
  }

  @Get(':id') @OrgPermission('deal:propose')
  async get(@Org() org: OrgContext, @Param('id') id: string) {
    const d = await this.partyDeal(org, id);
    return { ...viewDeal(d), my_side: d.buyerOrgId === org.orgId ? 'buyer' : 'seller' };
  }

  @Get(':id/versions') @OrgPermission('deal:propose')
  async versions(@Org() org: OrgContext, @Param('id') id: string) {
    const d = await this.partyDeal(org, id);
    const rows = await this.prisma.dealVersion.findMany({ where: { dealId: d.id }, orderBy: { versionNo: 'asc' } });
    return rows.map(viewVersion);
  }

  @Get(':id/determinations') @OrgPermission('deal:propose')
  async determinations(@Org() org: OrgContext, @Param('id') id: string) {
    const d = await this.partyDeal(org, id);
    const rows = await this.prisma.dealQuantityDetermination.findMany({ where: { dealId: d.id }, orderBy: { at: 'asc' } });
    return { current_determination_id: d.currentDeterminationId, determinations: rows.map(viewDetermination) };
  }

  /** The party actions on the deal (confirmations), without IP or UA hashes. */
  @Get(':id/confirmations') @OrgPermission('deal:propose')
  async confirmations(@Org() org: OrgContext, @Param('id') id: string) {
    const d = await this.partyDeal(org, id);
    const rows = await this.prisma.dealConfirmation.findMany({ where: { dealId: d.id }, orderBy: { at: 'asc' } });
    return rows.map((c) => ({ id: c.id, type: c.type, version_id: c.dealVersionId, side: c.orgId === d.buyerOrgId ? 'buyer' : 'seller',
      determination_id: c.determinationId, confirmed_values: c.confirmedValues, reason_code: c.reasonCode, reason: c.reason,
      deal_status_at_action: c.dealStatusAtAction, content_hash_seen: c.contentHashSeen, at: c.at }));
  }

  @Get(':id/counterparty-contact') @OrgPermission(null)
  contact(@Org() org: OrgContext, @Param('id') id: string, @Req() req: AppRequest) {
    return this.deals.counterpartyContact(org, uuid(id), req);
  }

  /**
   * Write routes resolve the deal against the caller's org BEFORE reading the body: a non-party always gets 404 (SPEC-03),
   * never a validation error that would differ between an existing and a missing deal.
   */
  private async party(org: OrgContext, id: string): Promise<string> {
    return (await this.partyDeal(org, id)).id;
  }

  // ───────── negotiation ─────────

  @Post() @OrgPermission('deal:propose') @Idempotent() @HttpCode(201)
  propose(@Org() org: OrgContext, @Auth() auth: AuthContext, @Body() body: unknown, @Req() req: AppRequest) {
    return this.deals.propose(org, auth.userId, parseBody(ProposeBody, body), req);
  }

  @Post(':id/counter') @OrgPermission('deal:propose') @Idempotent() @HttpCode(201)
  async counter(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.deals.counter(org, auth.userId, await this.party(org, id), parseBody(CounterBody, body), req);
  }

  @Post(':id/accept') @OrgPermission('deal:accept') @Idempotent() @HttpCode(200)
  async accept(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.deals.accept(org, auth.userId, await this.party(org, id), parseBody(AcceptBody, body), req);
  }

  @Post(':id/reject') @OrgPermission('deal:propose') @HttpCode(200)
  async reject(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.deals.reject(org, auth.userId, await this.party(org, id), parseBody(ReasonBody, body ?? {}).reason, req);
  }

  @Post(':id/withdraw') @OrgPermission('deal:propose') @HttpCode(200)
  async withdraw(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') id: string, @Req() req: AppRequest) {
    return this.deals.withdraw(org, auth.userId, await this.party(org, id), req);
  }

  @Post(':id/cancel-request') @OrgPermission('deal:accept') @Idempotent() @HttpCode(200)
  async cancelRequest(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.deals.cancelRequest(org, auth.userId, await this.party(org, id), parseBody(CancelRequestBody, body), req);
  }

  @Post(':id/cancel-agree') @OrgPermission('deal:accept') @Idempotent() @HttpCode(200)
  async cancelAgree(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') id: string, @Req() req: AppRequest) {
    return this.deals.cancelAgree(org, auth.userId, await this.party(org, id), req);
  }

  // ───────── fulfilment ─────────

  @Post(':id/dispatch') @OrgPermission('deal:propose') @Idempotent() @HttpCode(200)
  async dispatch(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.fulfilment.dispatch(org, auth.userId, await this.party(org, id), parseBody(DispatchBody, body), req);
  }

  @Post(':id/receive') @OrgPermission('deal:propose') @Idempotent() @HttpCode(200)
  async receive(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.fulfilment.receive(org, auth.userId, await this.party(org, id), parseBody(ReceiveBody, body), req);
  }

  @Post(':id/quantity/confirm') @OrgPermission('deal:accept') @Idempotent() @HttpCode(200)
  async confirmQuantity(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.fulfilment.confirmQuantity(org, auth.userId, await this.party(org, id), parseBody(QuantityBody, body), req);
  }

  @Post(':id/quality/accept') @OrgPermission('deal:accept') @Idempotent() @HttpCode(200)
  async acceptQuality(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') id: string, @Req() req: AppRequest) {
    return this.fulfilment.acceptQuality(org, auth.userId, await this.party(org, id), req);
  }

  @Post(':id/quality/dispute') @OrgPermission('deal:propose') @Idempotent() @HttpCode(200)
  async disputeQuality(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.fulfilment.disputeQuality(org, auth.userId, await this.party(org, id), parseBody(QualityDisputeBody, body), req);
  }

  @Post(':id/amendments') @OrgPermission('deal:propose') @Idempotent() @HttpCode(201)
  async amend(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.deals.proposeAmendment(org, auth.userId, await this.party(org, id), parseBody(AmendBody, body), req);
  }

  @Post(':id/amendments/:vid/accept') @OrgPermission('deal:accept') @Idempotent() @HttpCode(200)
  async acceptAmendment(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') id: string, @Param('vid') vid: string, @Body() body: unknown,
    @Req() req: AppRequest) {
    return this.deals.acceptAmendment(org, auth.userId, await this.party(org, id), uuid(vid), parseBody(HashBody, body), req);
  }

  @Post(':id/amendments/:vid/decline') @OrgPermission('deal:accept') @Idempotent() @HttpCode(200)
  async declineAmendment(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') id: string, @Param('vid') vid: string, @Body() body: unknown,
    @Req() req: AppRequest) {
    return this.deals.declineAmendment(org, auth.userId, await this.party(org, id), uuid(vid), parseBody(ReasonBody, body ?? {}).reason, req);
  }

  @Post(':id/claim-waiver') @OrgPermission('deal:accept') @Idempotent() @HttpCode(200)
  async claimWaiver(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.fulfilment.claimWaiver(org, auth.userId, await this.party(org, id), parseBody(WaiverBody, body), req);
  }
}
