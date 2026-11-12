import { Controller, Get, Param } from '@nestjs/common';
import type { DealPass, DealQuantityDetermination, DealVersion } from '@ucoex/database';
import { Org, OrgPermission } from '../../platform/decorators';
import { Errors } from '../../platform/errors';
import { PrismaService } from '../../platform/prisma.service';
import type { OrgContext } from '../../platform/request';
import { zUuid } from '../../platform/validation';

// §13.8 GET /deals/{id}, /versions, /determinations — parties only (anything else is 404, SPEC-03). No counterparty contact
// details appear in these responses ([v3.2], B20); contacts get their own audited endpoint in Increment 2.

export function viewDeal(d: DealPass) {
  return {
    id: d.id, deal_code: d.dealCode, buyer_org_id: d.buyerOrgId, seller_org_id: d.sellerOrgId, offer_id: d.offerId, status: d.status,
    quality_status: d.qualityStatus, dispute_hold: d.disputeHold, settlement_status: d.settlementStatus,
    current_version_id: d.currentVersionId, accepted_version_id: d.acceptedVersionId, current_determination_id: d.currentDeterminationId,
    final_qty_kg: d.finalQtyKg?.toFixed(3) ?? null, confirmation_overdue_at: d.confirmationOverdueAt, eway_bill_missing_at: d.ewayBillMissingAt,
    cancel_requested_at: d.cancelRequestedAt, accepted_at: d.acceptedAt, dispatched_at: d.dispatchedAt, received_at: d.receivedAt,
    claim_window_ends_at: d.claimWindowEndsAt, quantity_final_at: d.quantityFinalAt, completed_at: d.completedAt, created_at: d.createdAt,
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

@Controller('deals')
export class DealsController {
  constructor(private readonly prisma: PrismaService) {}

  private async partyDeal(org: OrgContext, id: string): Promise<DealPass> {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    const d = await this.prisma.dealPass.findUnique({ where: { id } });
    if (!d || (d.buyerOrgId !== org.orgId && d.sellerOrgId !== org.orgId)) throw Errors.notFound();
    return d;
  }

  @Get(':id') @OrgPermission('deal:propose')
  async get(@Org() org: OrgContext, @Param('id') id: string) {
    return viewDeal(await this.partyDeal(org, id));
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
}
