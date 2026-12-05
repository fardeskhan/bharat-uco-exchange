import { Injectable } from '@nestjs/common';
import { DealPass } from '@ucoex/database';
import { basePaise, gramsToKg, kgToGrams } from '@ucoex/shared';
import { AuditService } from '../../platform/audit.service';
import { openDisputeRow } from '../../platform/dispute-writer';
import { AppError, Errors } from '../../platform/errors';
import { raiseFlag } from '../../platform/flag-writer';
import { MailService } from '../../platform/mail.service';
import { PrismaService, Tx } from '../../platform/prisma.service';
import type { AppRequest, OrgContext } from '../../platform/request';
import { InventoryService } from '../inventory/inventory.service';
import { SettingsService } from '../settings/settings.service';
import { ACTIVE_DISPUTE, DEAL_AFFECTING, dealTransition, kg3, lockDeal, notOnHold, partyOf, qualityTransition, zHash } from './deal-support';
import { DealsService } from './deals.service';
import { DeterminationService } from './determination.service';
import { VersionHashService } from './version-hash.service';

const DAY = 86400_000;
/** P-03 reminder days (§3.3: "Reminders on days 2 and 5. Case opens day 7"); the case day itself is the versioned setting. */
const REMINDER_DAYS = [2, 5];
const OWNER_ROLE_ID = '0195f000-0000-7000-8000-000000000101';

/**
 * DealPass fulfilment (v3.2 §4.3 steps 4–9, §9.4–§9.7, §11.13; M4 Increment 2): dispatch, receipt with the B7 tolerance rule and
 * the B6 provisional determination, mutual quantity agreement, quality, claim-window waiver and completion, plus the deal jobs.
 *
 * Invariants kept here: commission accrues only through post_determination (never from a confirmation or a deadline); deadlines
 * only open cases, set flags and send nothing that decides anything; no dispute is ever decided or closed by this code.
 */
@Injectable()
export class DealFulfilmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly inventory: InventoryService,
    private readonly deals: DealsService,
    private readonly determinations: DeterminationService,
    private readonly hasher: VersionHashService,
    private readonly mail: MailService,
  ) {}

  /** Evidence files must be the acting org's own, verified uploads for purpose `evidence` (§10.1 pattern). */
  private async requireEvidence(tx: Tx, orgId: string, ids: string[]) {
    if (ids.length === 0) throw Errors.business('EVIDENCE_REQUIRED', 'At least one evidence file is required.');
    if (new Set(ids).size !== ids.length) throw Errors.validation({ evidence_file_ids: 'duplicate file id' });
    const files = await tx.file.findMany({ where: { id: { in: ids }, orgId, purpose: 'evidence' } });
    if (files.length !== ids.length) throw Errors.notFound();
    if (files.some((f) => f.uploadStatus !== 'verified' || !f.sha256)) throw Errors.business('FILE_NOT_VERIFIED', 'Complete each evidence upload first.');
  }

  private async disputeDays(tx: Tx, at: Date) {
    return { slaDays: await this.settings.getInt('dispute_sla_days', at, tx), partyResponseDays: await this.settings.getInt('dispute_party_response_days', at, tx),
      evidenceDays: await this.settings.getInt('dispute_evidence_deadline_days', at, tx) };
  }

  /** Sets the deal hold and the hold flag on both obligations (§9.5 S2: "the hold is set on both sides while the dispute is open"). */
  private async setHold(tx: Tx, deal: DealPass, disputeId: string, req?: AppRequest) {
    await tx.dealPass.update({ where: { id: deal.id }, data: { disputeHold: true } });
    await tx.commissionObligation.updateMany({ where: { dealId: deal.id }, data: { disputeHold: true } });
    await this.audit.write(tx, { action: 'deal.hold_set', resourceType: 'deal', resourceId: deal.id, after: { dispute_id: disputeId } }, req);
  }

  // ───────── dispatch (§11.13 accepted → dispatched, P-10) ─────────

  async dispatch(ctx: OrgContext, userId: string, id: string, input: { qty_kg: string; evidence_file_ids: string[]; eway_bill_no?: string }, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const deal = await lockDeal(tx, id, ctx);
      if (partyOf(deal, ctx.orgId) !== 'seller') throw Errors.forbidden('Only the seller dispatches.');
      dealTransition(deal.status, 'dispatch');
      notOnHold(deal);
      await this.requireEvidence(tx, ctx.orgId, input.evidence_file_ids);
      const qty = kg3(input.qty_kg);
      const items = await tx.dealItem.findMany({ where: { dealId: deal.id, dealVersionId: deal.acceptedVersionId!, reserveMovementId: { not: null },
        dispatchMovementId: null } });
      const reserved = items.reduce((t, i) => t + kgToGrams(i.qtyKg.toFixed(3)), 0n);
      const g = kgToGrams(qty);
      // SPEC-42 (reading recorded): dispatch is from the reservation; more than reserved is refused, the undispatched rest is released.
      if (g <= 0n || g > reserved) throw Errors.business('DISPATCH_QUANTITY_INVALID', 'The dispatched quantity must be more than 0 and at most the reserved quantity.');

      // P-10 e-way bill: the mode and threshold in force at dispatch, stamped on the deal.
      const now = new Date();
      const mode = await this.settings.get<'off' | 'alert' | 'require'>('eway_bill_mode', now, tx);
      const threshold = await this.settings.getPaise('eway_bill_threshold_paise', now, tx);
      const version = await tx.dealVersion.findUniqueOrThrow({ where: { id: deal.acceptedVersionId! } });
      const value = basePaise(qty, version.pricePaisePerKg);
      const missing = !input.eway_bill_no && value > threshold;
      if (missing && mode === 'require') throw Errors.business('EWAY_BILL_REQUIRED', 'An e-way bill number is required for this consignment value (P-10).');

      let left = g;
      for (const i of items) {
        const take = left < kgToGrams(i.qtyKg.toFixed(3)) ? left : kgToGrams(i.qtyKg.toFixed(3));
        if (take > 0n) {
          const mv = await this.inventory.apply(tx, i.lotId, 'dispatch', gramsToKg(take), userId,
            { deal_item_id: i.id, evidence_refs: input.evidence_file_ids }, req);
          await tx.dealItem.update({ where: { id: i.id }, data: { dispatchMovementId: mv.movement_id } });
        }
        const rest = kgToGrams(i.qtyKg.toFixed(3)) - take;
        if (rest > 0n) {
          await this.inventory.apply(tx, i.lotId, 'release', gramsToKg(rest), userId,
            { deal_item_id: i.id, reason_code: 'undispatched_remainder' }, req);
        }
        left -= take;
      }

      await this.deals.confirm(tx, deal, version.id, ctx, userId, 'dispatch', req,
        { confirmedValues: { qty_kg: qty, evidence_file_ids: input.evidence_file_ids, eway_bill_no: input.eway_bill_no ?? null } });
      const t = dealTransition(deal.status, 'dispatch');
      const d = await tx.dealPass.update({ where: { id: deal.id }, data: { status: t.to, dispatchedAt: now, ewayBillModeAtDispatch: mode,
        ...(missing && mode === 'alert' ? { ewayBillMissingAt: now } : {}) } });
      await this.audit.write(tx, { action: t.audit, resourceType: 'deal', resourceId: deal.id, before: { status: deal.status },
        after: { status: t.to, qty_kg: qty, eway_bill_mode: mode, eway_bill_missing: missing } }, req);
      if (missing && mode === 'alert') {
        await raiseFlag(tx, this.audit, { ruleCode: 'eway_bill_missing', severity: 'medium', resourceType: 'deal', resourceId: deal.id, orgId: ctx.orgId,
          details: { value_paise: value.toString(), threshold_paise: threshold.toString(), mode } }, req);
      }
      return { deal_id: d.id, status: d.status, dispatched_qty_kg: qty, eway_bill_missing: missing && mode === 'alert' };
    });
  }

  // ───────── receipt (§11.13 dispatched → received; §9.5 S2; B6, B7, B24) ─────────

  async receive(ctx: OrgContext, userId: string, id: string, input: { qty_kg: string; evidence_file_ids: string[] }, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const deal = await lockDeal(tx, id, ctx);
      if (partyOf(deal, ctx.orgId) !== 'buyer') throw Errors.forbidden('Only the buyer records receipt.');
      const t = dealTransition(deal.status, 'receive');
      notOnHold(deal);
      await this.requireEvidence(tx, ctx.orgId, input.evidence_file_ids);
      const received = kg3(input.qty_kg);
      const dispatch = await tx.dealConfirmation.findFirstOrThrow({ where: { dealId: deal.id, type: 'dispatch' }, orderBy: { at: 'desc' } });
      const dispatched = kg3(String((dispatch.confirmedValues as { qty_kg: string }).qty_kg));
      const now = new Date();
      const claimDays = await this.settings.getInt('deal_claim_window_days', now, tx); // B24, stamped at receipt (§9.7)
      await this.deals.confirm(tx, deal, deal.acceptedVersionId!, ctx, userId, 'receipt', req,
        { confirmedValues: { qty_kg: received, evidence_file_ids: input.evidence_file_ids } });
      await tx.dealPass.update({ where: { id: deal.id }, data: { status: t.to, receivedAt: now, claimWindowEndsAt: new Date(now.getTime() + claimDays * DAY) } });
      await this.audit.write(tx, { action: t.audit, resourceType: 'deal', resourceId: deal.id, before: { status: deal.status },
        after: { status: t.to, received_qty_kg: received, dispatched_qty_kg: dispatched, claim_window_days: claimDays } }, req);

      // B7: the tolerance stamped on the accepted version. Within it, the buyer's received kg is final (tolerance_rule).
      const version = await tx.dealVersion.findUniqueOrThrow({ where: { id: deal.acceptedVersionId! } });
      const dg = kgToGrams(dispatched);
      const rg = kgToGrams(received);
      const diff = dg > rg ? dg - rg : rg - dg;
      const within = diff * 10000n <= dg * BigInt(version.toleranceBps);
      if (within) {
        const det = await this.determinations.postInTx(tx, deal.id, null, { method: 'tolerance_rule', final_qty_kg: received, dispatched_qty_kg: dispatched,
          received_qty_kg: received, evidence_refs: input.evidence_file_ids }, null, req);
        return { deal_id: deal.id, status: det.deal_status, outcome: 'tolerance_rule', determination: det };
      }
      // Outside tolerance: a quantity dispute opens automatically (exempt from the claim window), the hold is set, and with B6 a
      // provisional undisputed_minimum determination accrues on min(dispatched, received). Nothing is decided.
      const fresh = await tx.dealPass.findUniqueOrThrow({ where: { id: deal.id } });
      const dispute = await openDisputeRow(tx, this.audit, { subjectType: 'deal', subjectId: deal.id, category: 'quantity', affectsCommission: true,
        affectedSides: ['buyer', 'seller'], raisedByOrgId: null, raisedByUserId: null, evidenceRefs: [],
        description: `Automatic: received ${received} kg vs dispatched ${dispatched} kg is outside the ${version.toleranceBps} bps tolerance (B7)`,
        ...(await this.disputeDays(tx, now)) }, req, now);
      await this.setHold(tx, fresh, dispute.id, req);
      const b6 = await this.settings.get<boolean>('provisional_accrual_on_quantity_dispute', now, tx);
      if (!b6) return { deal_id: deal.id, status: t.to, outcome: 'quantity_dispute', dispute_id: dispute.id, determination: null };
      const det = await this.determinations.postInTx(tx, deal.id, null, { method: 'undisputed_minimum', final_qty_kg: dg < rg ? dispatched : received,
        dispatched_qty_kg: dispatched, received_qty_kg: received, dispute_id: dispute.id, evidence_refs: input.evidence_file_ids,
        rationale: 'Provisional (B6): min(dispatched, received) while the quantity dispute is open' }, null, req);
      return { deal_id: deal.id, status: det.deal_status, outcome: 'quantity_dispute', dispute_id: dispute.id, determination: det };
    });
  }

  // ───────── mutual quantity agreement (§13.8 quantity/confirm) ─────────

  /**
   * Each party's owner confirms a figure against the current determination. When both have confirmed the same figure on the same
   * current determination, a `mutual_agreement` determination supersedes it (§9.4; 409 STALE_DETERMINATION if another landed).
   * SPEC-44 (approved, DEC-IMPL-1): once the mutual determination is posted, the system-opened quantity dispute closes by recorded
   * bilateral agreement (closeByAgreement), from open, under_review or awaiting_party (§11.18). Party-raised disputes, other categories
   * and disputes in determination_pending or later are untouched.
   */
  async confirmQuantity(ctx: OrgContext, userId: string, id: string, input: { qty_kg: string; expected_determination_id?: string | null }, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const deal = await lockDeal(tx, id, ctx);
      if (!['received', 'quantity_final'].includes(deal.status)) throw new AppError(409, 'INVALID_STATE_TRANSITION', `This deal is ${deal.status}.`);
      if (input.expected_determination_id !== undefined && input.expected_determination_id !== deal.currentDeterminationId) {
        throw new AppError(409, 'STALE_DETERMINATION', 'Another determination was posted for this deal. Reload and try again.');
      }
      const qty = kg3(input.qty_kg);
      await this.deals.confirm(tx, deal, deal.acceptedVersionId!, ctx, userId, 'quantity_confirm', req,
        { confirmedValues: { qty_kg: qty, current_determination_id: deal.currentDeterminationId } });
      const other = deal.buyerOrgId === ctx.orgId ? deal.sellerOrgId : deal.buyerOrgId;
      const theirs = await tx.dealConfirmation.findFirst({ where: { dealId: deal.id, orgId: other, type: 'quantity_confirm' }, orderBy: { at: 'desc' } });
      const tv = theirs?.confirmedValues as { qty_kg: string; current_determination_id: string | null } | null;
      if (!tv || tv.qty_kg !== qty || tv.current_determination_id !== deal.currentDeterminationId) {
        return { deal_id: deal.id, status: deal.status, agreed: false, your_qty_kg: qty, their_qty_kg: tv?.current_determination_id === deal.currentDeterminationId ? tv?.qty_kg ?? null : null };
      }
      const dispatch = await tx.dealConfirmation.findFirst({ where: { dealId: deal.id, type: 'dispatch' }, orderBy: { at: 'desc' } });
      const receipt = await tx.dealConfirmation.findFirst({ where: { dealId: deal.id, type: 'receipt' }, orderBy: { at: 'desc' } });
      const det = await this.determinations.postInTx(tx, deal.id, deal.currentDeterminationId, { method: 'mutual_agreement', final_qty_kg: qty,
        dispatched_qty_kg: (dispatch?.confirmedValues as { qty_kg?: string } | null)?.qty_kg ?? null,
        received_qty_kg: (receipt?.confirmedValues as { qty_kg?: string } | null)?.qty_kg ?? null,
        rationale: 'Both parties confirmed the same quantity (§13.8 quantity/confirm)' }, userId, req, { withdrawsAppeal: true });
      const now = new Date();
      const withdrawn = await this.withdrawAppealsByAgreement(tx, deal.id, det.determination_id, qty, userId, now, req);
      const closed = await this.closeByAgreement(tx, deal.id, det.determination_id, qty, now, req);
      if (withdrawn.length && !closed.length) await this.releaseHoldIfClear(tx, deal.id, now, 'appeal withdrawn by mutual agreement (§11.18)', withdrawn, req);
      const status = await this.tryComplete(tx, deal.id, now, req);
      return { deal_id: deal.id, status: status === 'completed' ? status : det.deal_status, agreed: true, determination: det,
        closed_dispute_ids: [...withdrawn, ...closed], appeals_withdrawn: withdrawn };
    });
  }

  // ───────── quality (§9.5 S3, §13.8; SPEC-41) ─────────

  async acceptQuality(ctx: OrgContext, userId: string, id: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const deal = await lockDeal(tx, id, ctx);
      if (partyOf(deal, ctx.orgId) !== 'buyer') throw Errors.forbidden('Only the buyer accepts quality.');
      if (!['received', 'quantity_final'].includes(deal.status)) throw new AppError(409, 'INVALID_STATE_TRANSITION', `This deal is ${deal.status}.`);
      const q = qualityTransition(deal.qualityStatus, 'accept');
      await this.deals.confirm(tx, deal, deal.acceptedVersionId!, ctx, userId, 'quality_accept', req);
      await tx.dealPass.update({ where: { id: deal.id }, data: { qualityStatus: q.to } });
      await this.audit.write(tx, { action: q.audit, resourceType: 'deal', resourceId: deal.id, before: { quality_status: deal.qualityStatus },
        after: { quality_status: q.to } }, req);
      const status = await this.tryComplete(tx, deal.id, new Date(), req);
      return { deal_id: deal.id, status, quality_status: q.to };
    });
  }

  async disputeQuality(ctx: OrgContext, userId: string, id: string, input: { reason: string; evidence_file_ids: string[] }, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const deal = await lockDeal(tx, id, ctx);
      if (partyOf(deal, ctx.orgId) !== 'buyer') throw Errors.forbidden('Only the buyer disputes quality.');
      if (!['received', 'quantity_final'].includes(deal.status)) throw new AppError(409, 'INVALID_STATE_TRANSITION', `This deal is ${deal.status}.`);
      const now = new Date();
      if (await this.claimWindowClosed(tx, deal, now)) throw Errors.business('CLAIM_WINDOW_CLOSED', 'The claim window for this deal has closed (§9.7).');
      const q = qualityTransition(deal.qualityStatus, 'dispute'); // SPEC-41: from pending only
      await this.requireEvidence(tx, ctx.orgId, input.evidence_file_ids);
      await this.deals.confirm(tx, deal, deal.acceptedVersionId!, ctx, userId, 'quality_dispute', req,
        { reason: input.reason, confirmedValues: { evidence_file_ids: input.evidence_file_ids } });
      const dispute = await openDisputeRow(tx, this.audit, { subjectType: 'deal', subjectId: deal.id, category: 'quality', affectsCommission: true,
        affectedSides: ['buyer', 'seller'], raisedByOrgId: ctx.orgId, raisedByUserId: userId, description: input.reason,
        evidenceRefs: input.evidence_file_ids, ...(await this.disputeDays(tx, now)) }, req, now);
      await tx.dealPass.update({ where: { id: deal.id }, data: { qualityStatus: q.to } });
      await this.audit.write(tx, { action: q.audit, resourceType: 'deal', resourceId: deal.id, before: { quality_status: deal.qualityStatus },
        after: { quality_status: q.to, dispute_id: dispute.id } }, req);
      await this.setHold(tx, deal, dispute.id, req);
      return { deal_id: deal.id, status: deal.status, quality_status: q.to, dispute_id: dispute.id };
    });
  }

  // ───────── claim window and early waiver (§9.7, B24) ─────────

  private async bothWaived(tx: Tx, deal: DealPass): Promise<boolean> {
    if (!deal.currentDeterminationId) return false;
    const n = await tx.dealConfirmation.count({ where: { dealId: deal.id, type: 'claim_waiver', determinationId: deal.currentDeterminationId,
      orgId: { in: [deal.buyerOrgId, deal.sellerOrgId] } } });
    return n === 2;
  }

  async claimWindowClosed(tx: Tx, deal: DealPass, now: Date): Promise<boolean> {
    if (deal.claimWindowEndsAt && now >= deal.claimWindowEndsAt) return true;
    return this.bothWaived(tx, deal);
  }

  /**
   * SPEC-44: close the system-opened quantity dispute(s) of a deal by recorded bilateral agreement, inside the transaction that posted
   * the mutual_agreement determination. Only disputes the system raised (raised_by_org_id null), category quantity, and still undecided
   * (open / under_review / awaiting_party) are closed; a dispute already pending a staff determination, appealed or resolved is left to
   * the dispute workflow. This is a consensual closure, not a merits decision (outcome 'mutual_agreement', its own audit event). The
   * deal and obligation holds are released only when no other deal-affecting dispute remains. Returns the closed dispute ids.
   */
  private async closeByAgreement(tx: Tx, dealId: string, determinationId: string, qty: string, now: Date, req?: AppRequest): Promise<string[]> {
    const rows = await tx.dispute.findMany({ where: { subjectType: 'deal', subjectId: dealId, category: 'quantity', raisedByOrgId: null,
      status: { in: ['open', 'under_review', 'awaiting_party'] } } });
    for (const d of rows) {
      const r = await tx.dispute.updateMany({ where: { id: d.id, status: d.status }, data: { status: 'closed', outcome: 'mutual_agreement', resolvedAt: now,
        outcomeRationale: `Closed by bilateral agreement: both parties confirmed ${qty} kg; mutual_agreement determination ${determinationId} (SPEC-44)` } });
      if (r.count !== 1) throw new AppError(409, 'DISPUTE_CHANGED', 'The dispute changed while closing it. Try again.');
      await this.audit.write(tx, { action: 'dispute.closed_by_agreement', resourceType: 'dispute', resourceId: d.id,
        before: { status: d.status }, after: { status: 'closed', outcome: 'mutual_agreement', determination_id: determinationId, qty_kg: qty } }, req);
    }
    if (rows.length > 0) await this.releaseHoldIfClear(tx, dealId, now, 'quantity dispute closed by bilateral agreement (SPEC-44)', rows.map((d) => d.id), req);
    return rows.map((d) => d.id);
  }

  /** The deal and obligation holds are released only when no other deal-affecting dispute remains active or resolved. */
  private async releaseHoldIfClear(tx: Tx, dealId: string, now: Date, reason: string, disputeIds: string[], req?: AppRequest) {
    if ((await this.activeOrResolvedDealDisputes(tx, dealId, now)) !== 0) return;
    await tx.dealPass.update({ where: { id: dealId }, data: { disputeHold: false } });
    await tx.commissionObligation.updateMany({ where: { dealId }, data: { disputeHold: false } });
    await this.audit.write(tx, { action: 'deal.hold_released', resourceType: 'deal', resourceId: dealId, after: { reason, dispute_ids: disputeIds } }, req);
  }

  /**
   * §9.4 step 3, §11.18 "appealed → closed (appeal withdrawn)": a mutual_agreement determination posted while a deal dispute is
   * appealed closes that dispute in the same transaction, and every undecided appeal on it is recorded as `withdrawn` (decided by the
   * party user whose confirmation completed the agreement). The merits outcome of the resolution is kept; the agreed quantity is the
   * new current determination. A pending appeal-decision proposal then fails as stale when a checker tries to approve it.
   */
  private async withdrawAppealsByAgreement(tx: Tx, dealId: string, determinationId: string, qty: string, userId: string, now: Date,
    req?: AppRequest): Promise<string[]> {
    const rows = await tx.dispute.findMany({ where: { subjectType: 'deal', subjectId: dealId, status: 'appealed' } });
    for (const d of rows) {
      const r = await tx.dispute.updateMany({ where: { id: d.id, status: 'appealed' }, data: { status: 'closed', closedAt: now } });
      if (r.count !== 1) throw new AppError(409, 'DISPUTE_CHANGED', 'The dispute changed while closing it. Try again.');
      const a = await tx.disputeAppeal.updateMany({ where: { disputeId: d.id, decidedAt: null }, data: { decision: 'withdrawn', decidedBy: userId, decidedAt: now } });
      await this.audit.write(tx, { action: 'dispute.appeal_withdrawn', resourceType: 'dispute', resourceId: d.id, before: { status: 'appealed' },
        after: { status: 'closed', outcome: d.outcome, appeals_withdrawn: a.count, determination_id: determinationId, qty_kg: qty } }, req);
    }
    return rows.map((d) => d.id);
  }

  private async activeOrResolvedDealDisputes(tx: Tx, dealId: string, at: Date): Promise<number> {
    const requireSettlement = await this.settings.get<boolean>('completion_requires_settlement', at, tx); // B27
    return tx.dispute.count({ where: { subjectType: 'deal', subjectId: dealId,
      category: { in: requireSettlement ? [...DEAL_AFFECTING, 'settlement'] : DEAL_AFFECTING }, status: { in: [...ACTIVE_DISPUTE, 'resolved'] } } });
  }

  /** POST /deals/{id}/claim-waiver {determination_id, content_hash} — each owner waives for its own org (§9.7). */
  async claimWaiver(ctx: OrgContext, userId: string, id: string, input: { determination_id: string; content_hash: string }, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const deal = await lockDeal(tx, id, ctx);
      const now = new Date();
      if (!(await this.settings.get<boolean>('claim_waiver_enabled', now, tx))) throw Errors.business('CLAIM_WAIVER_DISABLED', 'Early waiver of the claim window is disabled (B24).');
      if (deal.status !== 'quantity_final') throw new AppError(409, 'INVALID_STATE_TRANSITION', `This deal is ${deal.status}.`);
      if (deal.currentDeterminationId !== input.determination_id) throw new AppError(409, 'STALE_DETERMINATION', 'Waive against the current determination.');
      if (deal.disputeHold || (await this.activeOrResolvedDealDisputes(tx, deal.id, now)) > 0) throw Errors.business('ON_HOLD', 'A dispute on this deal is open.');
      if (deal.claimWindowEndsAt && now >= deal.claimWindowEndsAt) throw Errors.business('CLAIM_WINDOW_CLOSED', 'The claim window has already closed.');
      const det = await tx.dealQuantityDetermination.findUniqueOrThrow({ where: { id: input.determination_id } });
      if (det.isProvisional) throw Errors.business('DETERMINATION_PROVISIONAL', 'A provisional determination cannot be waived against.');
      if (!['accepted', 'adjusted'].includes(deal.qualityStatus)) throw Errors.business('QUALITY_NOT_RESOLVED', 'Quality must be accepted or adjusted first.');
      const v = await tx.dealVersion.findUniqueOrThrow({ where: { id: deal.acceptedVersionId! } });
      if (!zHash.safeParse(input.content_hash).success || !this.hasher.verify(v, deal, input.content_hash)) {
        throw new AppError(409, 'HASH_MISMATCH', 'The terms you saw do not match the version in force.');
      }
      await this.deals.confirm(tx, deal, v.id, ctx, userId, 'claim_waiver', req, { determinationId: det.id, contentHashSeen: input.content_hash });
      await this.audit.write(tx, { action: 'deal.claim_waived', resourceType: 'deal', resourceId: deal.id, after: { org_id: ctx.orgId, determination_id: det.id } }, req);
      const both = await this.bothWaived(tx, deal);
      if (both) await this.audit.write(tx, { action: 'deal.claim_window_closed', resourceType: 'deal', resourceId: deal.id, after: { by: 'waiver', determination_id: det.id } }, req);
      const status = await this.tryComplete(tx, deal.id, now, req);
      return { deal_id: deal.id, status, claim_window_closed: both };
    });
  }

  // ───────── completion (§9.7 (a)–(f)) ─────────

  /** Completes the deal when every §9.7 condition holds; otherwise does nothing. Returns the resulting status. Never reopens. */
  async tryComplete(tx: Tx, dealId: string, now: Date, req?: AppRequest): Promise<string> {
    const deal = await lockDeal(tx, dealId);
    if (deal.status !== 'quantity_final' || !deal.currentDeterminationId) return deal.status;
    const det = await tx.dealQuantityDetermination.findUniqueOrThrow({ where: { id: deal.currentDeterminationId } });
    if (det.isProvisional) return deal.status; // (a)
    if (!['accepted', 'adjusted'].includes(deal.qualityStatus)) return deal.status; // (b)
    if (!(await this.claimWindowClosed(tx, deal, now))) return deal.status; // (c)
    if ((await this.activeOrResolvedDealDisputes(tx, deal.id, now)) > 0) return deal.status; // (d), (e)
    if ((await this.settings.get<boolean>('completion_requires_settlement', now, tx)) && deal.settlementStatus !== 'confirmed') return deal.status; // (f)
    const t = dealTransition(deal.status, 'complete');
    await tx.dealPass.update({ where: { id: deal.id }, data: { status: t.to, completedAt: now } });
    await this.audit.write(tx, { action: t.audit, resourceType: 'deal', resourceId: deal.id, before: { status: deal.status },
      after: { status: t.to, determination_id: det.id, quality_status: deal.qualityStatus, settlement_status: deal.settlementStatus }, actorUserId: null }, req);
    return t.to;
  }

  // ───────── jobs (§16.9) — alerts, flags and cases only; never a decision ─────────

  /** Hourly (P-01): negotiating deals whose latest version has expired → `expired`. */
  async runVersionExpiry(now: Date = new Date()): Promise<number> {
    const due = await this.prisma.dealPass.findMany({ where: { status: 'negotiating', currentVersion: { expiresAt: { lte: now } } }, select: { id: true } });
    let n = 0;
    for (const { id } of due) {
      await this.prisma.$transaction(async (tx) => {
        const d = await lockDeal(tx, id);
        const v = d.currentVersionId ? await tx.dealVersion.findUnique({ where: { id: d.currentVersionId } }) : null;
        if (d.status !== 'negotiating' || !v || v.expiresAt > now) return;
        const t = dealTransition(d.status, 'expire');
        await tx.dealPass.update({ where: { id }, data: { status: t.to } });
        await this.audit.write(tx, { action: t.audit, resourceType: 'deal', resourceId: id, before: { status: d.status }, after: { status: t.to, version_id: v.id },
          reason: 'version expires_at passed (P-01, system)', actorUserId: null });
        n++;
      });
    }
    return n;
  }

  /**
   * Daily (P-03, §9.5 S1): a dispatch with no receipt after P-03 days sets `confirmation_overdue_at` and opens a `non_response`
   * dispute assigned to Compliance. No status change, no accrual, no finding against the silent party.
   */
  async runNonResponse(now: Date = new Date()): Promise<number> {
    await this.runReceiptReminders(now);
    const days = await this.settings.getInt('deal_non_response_case_days', now);
    const due = await this.prisma.dealPass.findMany({ where: { status: 'dispatched', confirmationOverdueAt: null,
      dispatchedAt: { lte: new Date(now.getTime() - days * DAY) } }, select: { id: true } });
    for (const { id } of due) {
      await this.prisma.$transaction(async (tx) => {
        const d = await lockDeal(tx, id);
        if (d.status !== 'dispatched' || d.confirmationOverdueAt) return;
        await tx.dealPass.update({ where: { id }, data: { confirmationOverdueAt: now } });
        await this.audit.write(tx, { action: 'deal.confirmation_overdue', resourceType: 'deal', resourceId: id, after: { days, waiting_for: 'buyer receipt' },
          actorUserId: null });
        const dispute = await openDisputeRow(tx, this.audit, { subjectType: 'deal', subjectId: id, category: 'non_response', affectsCommission: true,
          affectedSides: ['buyer', 'seller'], raisedByOrgId: null, raisedByUserId: null, evidenceRefs: [],
          description: `Automatic (P-03): no receipt recorded ${days} days after dispatch`, ...(await this.disputeDays(tx, now)) }, undefined, now);
        await this.setHold(tx, d, dispute.id);
      });
    }
    return due.length;
  }

  /**
   * P-03 "Reminders on days 2 and 5" (§3.3, §9.5 S1): the buyer's owners are reminded to record receipt. Each reminder is sent
   * once per deal (recorded as `deal.receipt_reminder_sent` with the day). A reminder decides nothing and changes nothing.
   */
  async runReceiptReminders(now: Date = new Date()): Promise<number> {
    const due = await this.prisma.dealPass.findMany({ where: { status: 'dispatched', dispatchedAt: { lte: new Date(now.getTime() - REMINDER_DAYS[0] * DAY) } } });
    let sent = 0;
    for (const d of due) {
      const elapsed = (now.getTime() - d.dispatchedAt!.getTime()) / DAY;
      for (const day of REMINDER_DAYS) {
        if (elapsed < day) continue;
        const done = await this.prisma.auditLog.count({ where: { action: 'deal.receipt_reminder_sent', resourceId: d.id, reason: `day ${day}` } });
        if (done) continue;
        const owners = await this.prisma.organizationMember.findMany({ where: { orgId: d.buyerOrgId, status: 'active', roleId: OWNER_ROLE_ID },
          include: { user: { select: { email: true } } } });
        for (const o of owners) {
          if (o.user) await this.mail.send({ to: o.user.email, template: 'deal_receipt_reminder', data: { deal_code: d.dealCode, day: String(day) } });
        }
        await this.audit.write(this.prisma, { action: 'deal.receipt_reminder_sent', resourceType: 'deal', resourceId: d.id, reason: `day ${day}`,
          after: { recipients: owners.length }, actorUserId: null });
        sent++;
      }
    }
    return sent;
  }

  /** Daily (P-09): an accepted deal not dispatched after P-09 days raises a flag. The reservation is never released by this. */
  async runReservationAlert(now: Date = new Date()): Promise<number> {
    const days = await this.settings.getInt('reservation_alert_days', now);
    const due = await this.prisma.dealPass.findMany({ where: { status: 'accepted', acceptedAt: { lte: new Date(now.getTime() - days * DAY) } } });
    for (const d of due) {
      await this.prisma.$transaction((tx) => raiseFlag(tx, this.audit, { ruleCode: 'reservation_not_dispatched', severity: 'low', resourceType: 'deal',
        resourceId: d.id, orgId: d.sellerOrgId, details: { days, accepted_at: d.acceptedAt?.toISOString(), note: 'Alert only: nothing is released (P-09)' } }));
    }
    return due.length;
  }

  /** Hourly `claim-window-close` (§9.7): checks completion of quantity_final deals. Deadlines never accrue anything. */
  async runCompletion(now: Date = new Date()): Promise<number> {
    const due = await this.prisma.dealPass.findMany({ where: { status: 'quantity_final' }, select: { id: true } });
    let n = 0;
    for (const { id } of due) {
      const s = await this.prisma.$transaction((tx) => this.tryComplete(tx, id, now));
      if (s === 'completed') n++;
    }
    return n;
  }
}
