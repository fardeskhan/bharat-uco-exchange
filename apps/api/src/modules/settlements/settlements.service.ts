import { Body, Controller, Get, HttpCode, Injectable, Param, Post } from '@nestjs/common';
import { OfflineSettlementRecord } from '@ucoex/database';
import { InvalidTransitionError, SETTLEMENT_LIFECYCLE, transition } from '@ucoex/shared';
import { z } from 'zod';
import { AuditService } from '../../platform/audit.service';
import { Auth, Idempotent, Org, OrgPermission, Req } from '../../platform/decorators';
import { AppError, Errors } from '../../platform/errors';
import { raiseFlag } from '../../platform/flag-writer';
import { PrismaService, Tx } from '../../platform/prisma.service';
import type { AppRequest, AuthContext, OrgContext } from '../../platform/request';
import { parseBody, zUuid } from '../../platform/validation';
import { CollectionsService } from '../collections/collections.service';
import { DealFulfilmentService } from '../dealpass/deal-fulfilment.service';

type SState = (typeof SETTLEMENT_LIFECYCLE.states)[number];
type SEvent = 'confirm' | 'contest' | 'withdraw';

/** Shown with every settlement record (§7.1, §11.14): Category B is offline and never verified by COSMY. */
export const SETTLEMENT_NOTICE = 'Reported by the parties. COSMY Group does not process, hold or verify these funds.';
const ONE_SIDED_FLAG_DAYS = 7; // TM-D7

export interface ReportInput {
  amount_paise: string;
  method: 'UPI' | 'NEFT' | 'RTGS' | 'IMPS' | 'cheque' | 'cash' | 'other';
  reference_no?: string;
  settled_on: string;
  evidence_file_id?: string;
}

/**
 * Offline settlement records (v3.2 §7.1 Category B, §11.14, §13.9). In M2 only the collection context
 * (generator payouts by the aggregator, P-15) exists; the deal context arrives with DealPass (M5).
 * There is no wallet, escrow, balance or gateway path here: a record is a report by a party, nothing more.
 */
@Injectable()
export class SettlementsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly collections: CollectionsService,
              private readonly dealFulfilment: DealFulfilmentService) {}

  view(s: OfflineSettlementRecord) {
    return { id: s.id, context: s.context, collection_record_id: s.collectionRecordId, deal_id: s.dealId, payer_org_id: s.payerOrgId,
      payee_org_id: s.payeeOrgId, reported_amount_paise: s.reportedAmountPaise.toString(), currency: s.currency, method: s.method,
      reference_no: s.referenceNo, settled_on: s.settledOn.toISOString().slice(0, 10), reported_by_org_id: s.reportedByOrgId, status: s.status,
      counter_reported_amount_paise: s.counterReportedAmountPaise?.toString() ?? null, counterparty_acted_at: s.counterpartyActedAt,
      dispute_id: s.disputeId, created_at: s.createdAt, notice: SETTLEMENT_NOTICE };
  }

  private async lock(tx: Tx, id: string): Promise<OfflineSettlementRecord> {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM offline_settlement_records WHERE id = ${id}::uuid FOR UPDATE`;
    if (rows.length === 0) throw Errors.notFound();
    return tx.offlineSettlementRecord.findUniqueOrThrow({ where: { id } });
  }

  private next(s: OfflineSettlementRecord, event: SEvent): { to: SState; audit: string } {
    try {
      return transition(SETTLEMENT_LIFECYCLE, s.status as SState, event);
    } catch (e) {
      if (e instanceof InvalidTransitionError) throw new AppError(409, 'INVALID_STATE_TRANSITION', e.message);
      throw e;
    }
  }

  /** POST /collections/{id}/records/{rid}/settlements — payer (aggregator) or payee (generator). */
  async reportCollection(ctx: OrgContext, userId: string, requestId: string, recordId: string, input: ReportInput, req: AppRequest) {
    const amount = BigInt(input.amount_paise);
    if (amount <= 0n) throw Errors.business('INVALID_AMOUNT', 'The amount must be more than 0.');
    return this.prisma.$transaction(async (tx) => {
      const r = await this.collections.lock(tx, requestId);
      if (r.generatorOrgId !== ctx.orgId && r.aggregatorOrgId !== ctx.orgId) throw Errors.notFound();
      if (!r.aggregatorOrgId) throw Errors.notFound();
      const rec = await this.collections.loadRecord(tx, requestId, recordId);
      if (rec.supersededBy || rec.void) throw new AppError(409, 'INVALID_STATE_TRANSITION', 'Report payouts against the current record only.');
      if (!['collected', 'confirmed', 'disputed'].includes(r.status)) {
        throw new AppError(409, 'INVALID_STATE_TRANSITION', 'Payouts can be reported once a collection has been recorded.');
      }
      if (input.evidence_file_id) {
        const f = await tx.file.findFirst({ where: { id: input.evidence_file_id, orgId: ctx.orgId, purpose: 'evidence', uploadStatus: 'verified' } });
        if (!f) throw Errors.notFound();
      }
      const s = await tx.offlineSettlementRecord.create({ data: { context: 'collection', collectionRecordId: rec.id, payerOrgId: r.aggregatorOrgId,
        payeeOrgId: r.generatorOrgId, reportedAmountPaise: amount, method: input.method, referenceNo: input.reference_no ?? null,
        settledOn: new Date(input.settled_on), reportedByOrgId: ctx.orgId, reportedByUserId: userId, evidenceFileId: input.evidence_file_id ?? null } });
      await this.audit.write(tx, { action: 'settlement.reported', resourceType: 'offline_settlement_record', resourceId: s.id,
        after: { context: 'collection', amount_paise: amount, method: input.method, reported_by_org_id: ctx.orgId } }, req);
      if (input.reference_no) {
        // A repeated (payer, reference) is a fraud signal for reviewers, not a block (§12, idx non-unique).
        const dup = await tx.offlineSettlementRecord.count({ where: { payerOrgId: r.aggregatorOrgId, referenceNo: input.reference_no, id: { not: s.id } } });
        if (dup > 0) {
          await raiseFlag(tx, this.audit, { ruleCode: 'settlement_duplicate_reference', severity: 'medium', resourceType: 'offline_settlement_record',
            resourceId: s.id, orgId: r.aggregatorOrgId, details: { reference_no: input.reference_no, others: dup } }, req);
        }
      }
      return this.view(s);
    });
  }

  private counterpartyOf(s: OfflineSettlementRecord): string {
    return s.reportedByOrgId === s.payerOrgId ? s.payeeOrgId : s.payerOrgId;
  }

  private visible(ctx: OrgContext, s: OfflineSettlementRecord) {
    if (s.payerOrgId !== ctx.orgId && s.payeeOrgId !== ctx.orgId) throw Errors.notFound();
  }

  async get(ctx: OrgContext, id: string) {
    const s = await this.prisma.offlineSettlementRecord.findUnique({ where: { id } });
    if (!s) throw Errors.notFound();
    this.visible(ctx, s);
    return this.view(s);
  }

  async listForRecord(ctx: OrgContext, requestId: string, recordId: string) {
    const r = await this.prisma.collectionRequest.findUnique({ where: { id: requestId } });
    if (!r || (r.generatorOrgId !== ctx.orgId && r.aggregatorOrgId !== ctx.orgId)) throw Errors.notFound();
    const rows = await this.prisma.offlineSettlementRecord.findMany({ where: { collectionRecordId: recordId, collectionRecord: { requestId } },
      orderBy: { createdAt: 'asc' } });
    return rows.map((s) => this.view(s));
  }

  async confirm(ctx: OrgContext, userId: string, id: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const s = await this.lock(tx, id);
      this.visible(ctx, s);
      if (this.counterpartyOf(s) !== ctx.orgId) throw Errors.forbidden('Only the counterparty can confirm this report.');
      const t = this.next(s, 'confirm');
      const u = await tx.offlineSettlementRecord.update({ where: { id }, data: { status: t.to, counterpartyUserId: userId, counterpartyActedAt: new Date() } });
      await this.audit.write(tx, { action: t.audit, resourceType: 'offline_settlement_record', resourceId: id, before: { status: s.status },
        after: { status: t.to } }, req);
      if (u.context === 'deal' && u.dealId) await this.refreshDealStatus(tx, u.dealId, req);
      return this.view(u);
    });
  }

  async contest(ctx: OrgContext, userId: string, id: string, input: { counter_reported_amount_paise?: string; note: string }, req: AppRequest) {
    const counter = input.counter_reported_amount_paise != null ? BigInt(input.counter_reported_amount_paise) : null;
    if (counter != null && counter <= 0n) throw Errors.business('INVALID_AMOUNT', 'The amount must be more than 0.');
    return this.prisma.$transaction(async (tx) => {
      const s = await this.lock(tx, id);
      this.visible(ctx, s);
      if (this.counterpartyOf(s) !== ctx.orgId) throw Errors.forbidden('Only the counterparty can contest this report.');
      const t = this.next(s, 'contest');
      const d = await this.collections.openDispute(tx, { subjectType: 'settlement', subjectId: s.id, category: 'settlement', raisedByOrgId: ctx.orgId,
        raisedByUserId: userId, description: input.note, evidenceRefs: [], affectedSides: ['payer', 'payee'] }, req);
      const u = await tx.offlineSettlementRecord.update({ where: { id }, data: { status: t.to, counterReportedAmountPaise: counter,
        counterpartyUserId: userId, counterpartyActedAt: new Date(), disputeId: d.id } });
      await this.audit.write(tx, { action: t.audit, resourceType: 'offline_settlement_record', resourceId: id, before: { status: s.status },
        after: { status: t.to, counter_reported_amount_paise: counter, dispute_id: d.id }, reason: input.note }, req);
      if (u.context === 'deal' && u.dealId) await this.refreshDealStatus(tx, u.dealId, req);
      return this.view(u);
    });
  }

  async withdraw(ctx: OrgContext, id: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const s = await this.lock(tx, id);
      this.visible(ctx, s);
      if (s.reportedByOrgId !== ctx.orgId) throw Errors.forbidden('Only the reporting party can withdraw this report.');
      const t = this.next(s, 'withdraw'); // only from `reported`, i.e. before the counterparty acts
      const u = await tx.offlineSettlementRecord.update({ where: { id }, data: { status: t.to } });
      await this.audit.write(tx, { action: t.audit, resourceType: 'offline_settlement_record', resourceId: id, before: { status: s.status },
        after: { status: t.to } }, req);
      if (u.context === 'deal' && u.dealId) await this.refreshDealStatus(tx, u.dealId, req);
      return this.view(u);
    });
  }

  // ───────── deal context (M4 Increment 2; §4.3 step 8, §9.2, §11.14, §13.9) ─────────

  /**
   * POST /deals/{id}/settlements — a party reports a buyer → seller payment (or a seller → buyer refund, §9.6) made directly between
   * them. It never touches commission (§9.2 rule 2). The deal's settlement_status is derived from its records after each change.
   */
  async reportDeal(ctx: OrgContext, userId: string, dealId: string, input: ReportInput & { payer: 'buyer' | 'seller' }, req: AppRequest) {
    const amount = BigInt(input.amount_paise);
    if (amount <= 0n) throw Errors.business('INVALID_AMOUNT', 'The amount must be more than 0.');
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM deal_passes WHERE id = ${dealId}::uuid FOR UPDATE`;
      if (rows.length === 0) throw Errors.notFound();
      const deal = await tx.dealPass.findUniqueOrThrow({ where: { id: dealId } });
      if (deal.buyerOrgId !== ctx.orgId && deal.sellerOrgId !== ctx.orgId) throw Errors.notFound();
      if (!deal.acceptedAt) throw new AppError(409, 'INVALID_STATE_TRANSITION', 'Settlements can be reported once both parties have accepted the deal.');
      if (input.evidence_file_id) {
        const f = await tx.file.findFirst({ where: { id: input.evidence_file_id, orgId: ctx.orgId, purpose: 'evidence', uploadStatus: 'verified' } });
        if (!f) throw Errors.notFound();
      }
      const payer = input.payer === 'buyer' ? deal.buyerOrgId : deal.sellerOrgId;
      const payee = input.payer === 'buyer' ? deal.sellerOrgId : deal.buyerOrgId;
      const s = await tx.offlineSettlementRecord.create({ data: { context: 'deal', dealId, payerOrgId: payer, payeeOrgId: payee,
        reportedAmountPaise: amount, method: input.method, referenceNo: input.reference_no ?? null, settledOn: new Date(input.settled_on),
        reportedByOrgId: ctx.orgId, reportedByUserId: userId, evidenceFileId: input.evidence_file_id ?? null } });
      await this.audit.write(tx, { action: 'settlement.reported', resourceType: 'offline_settlement_record', resourceId: s.id,
        after: { context: 'deal', deal_id: dealId, amount_paise: amount, method: input.method, payer: input.payer, reported_by_org_id: ctx.orgId } }, req);
      if (input.reference_no) {
        const dup = await tx.offlineSettlementRecord.count({ where: { payerOrgId: payer, referenceNo: input.reference_no, id: { not: s.id } } });
        if (dup > 0) {
          await raiseFlag(tx, this.audit, { ruleCode: 'settlement_duplicate_reference', severity: 'medium', resourceType: 'offline_settlement_record',
            resourceId: s.id, orgId: payer, details: { reference_no: input.reference_no, others: dup } }, req);
        }
      }
      await this.refreshDealStatus(tx, dealId, req);
      return this.view(s);
    });
  }

  async assertDealParty(ctx: OrgContext, dealId: string): Promise<void> {
    const deal = await this.prisma.dealPass.findUnique({ where: { id: dealId }, select: { buyerOrgId: true, sellerOrgId: true } });
    if (!deal || (deal.buyerOrgId !== ctx.orgId && deal.sellerOrgId !== ctx.orgId)) throw Errors.notFound();
  }

  async listForDeal(ctx: OrgContext, dealId: string) {
    const deal = await this.prisma.dealPass.findUnique({ where: { id: dealId } });
    if (!deal || (deal.buyerOrgId !== ctx.orgId && deal.sellerOrgId !== ctx.orgId)) throw Errors.notFound();
    const rows = await this.prisma.offlineSettlementRecord.findMany({ where: { context: 'deal', dealId }, orderBy: { createdAt: 'asc' } });
    return { deal_id: dealId, settlement_status: deal.settlementStatus, notice: SETTLEMENT_NOTICE, records: rows.map((s) => this.view(s)) };
  }

  /**
   * §11.13 derived settlement_status from the deal's non-voided records: none → not_reported; any contested → contested;
   * all confirmed → confirmed; some confirmed → partially_confirmed; otherwise reported. Under B27 = require a confirmation may
   * complete the deal (§9.7 (f)); under decouple it never affects the deal.
   */
  private async refreshDealStatus(tx: Tx, dealId: string, req?: AppRequest) {
    const recs = await tx.offlineSettlementRecord.findMany({ where: { context: 'deal', dealId, status: { not: 'voided' } }, select: { status: true } });
    const st = recs.length === 0 ? 'not_reported' : recs.some((r) => r.status === 'contested') ? 'contested'
      : recs.every((r) => r.status === 'confirmed') ? 'confirmed' : recs.some((r) => r.status === 'confirmed') ? 'partially_confirmed' : 'reported';
    const deal = await tx.dealPass.findUniqueOrThrow({ where: { id: dealId } });
    if (deal.settlementStatus === st) return;
    await tx.dealPass.update({ where: { id: dealId }, data: { settlementStatus: st } });
    await this.audit.write(tx, { action: 'deal.settlement_status_changed', resourceType: 'deal', resourceId: dealId,
      before: { settlement_status: deal.settlementStatus }, after: { settlement_status: st } }, req);
    if (st === 'confirmed') await this.dealFulfilment.tryComplete(tx, dealId, new Date(), req);
  }

  /** TM-D7: one-sided claims older than 7 days are flagged for reviewers. Never auto-confirmed. */
  async flagStaleOneSided(now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - ONE_SIDED_FLAG_DAYS * 86400_000);
    const stale = await this.prisma.offlineSettlementRecord.findMany({ where: { status: 'reported', createdAt: { lte: cutoff } } });
    for (const s of stale) {
      await this.prisma.$transaction((tx) => raiseFlag(tx, this.audit, { ruleCode: 'settlement_one_sided_stale', severity: 'low',
        resourceType: 'offline_settlement_record', resourceId: s.id, orgId: s.reportedByOrgId, details: { days: ONE_SIDED_FLAG_DAYS } }));
    }
    return stale.length;
  }
}

const ReportBody = z.object({
  amount_paise: z.string().regex(/^[1-9]\d{0,14}$/), method: z.enum(['UPI', 'NEFT', 'RTGS', 'IMPS', 'cheque', 'cash', 'other']),
  reference_no: z.string().trim().min(1).max(100).optional(), settled_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  evidence_file_id: zUuid.optional(),
}).strict();
const ContestBody = z.object({ counter_reported_amount_paise: z.string().regex(/^[1-9]\d{0,14}$/).optional(),
  note: z.string().trim().min(5).max(1000) }).strict();

function uuid(v: string): string {
  if (!zUuid.safeParse(v).success) throw Errors.notFound();
  return v;
}

// §13.9 /collections/{id}/records/{rid}/settlements
@Controller('collections')
export class CollectionSettlementsController {
  constructor(private readonly svc: SettlementsService) {}

  @Post(':id/records/:rid/settlements') @OrgPermission('settlement:report') @Idempotent() @HttpCode(201)
  report(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') id: string, @Param('rid') rid: string, @Body() body: unknown,
    @Req() req: AppRequest) {
    return this.svc.reportCollection(org, auth.userId, uuid(id), uuid(rid), parseBody(ReportBody, body), req);
  }

  @Get(':id/records/:rid/settlements') @OrgPermission(null)
  list(@Org() org: OrgContext, @Param('id') id: string, @Param('rid') rid: string) {
    return this.svc.listForRecord(org, uuid(id), uuid(rid));
  }
}

const DealReportBody = ReportBody.extend({ payer: z.enum(['buyer', 'seller']).default('buyer') }).strict();

// §13.9 /deals/{id}/settlements (Category B: offline, between the parties; COSMY never processes, holds or verifies these funds).
@Controller('deals')
export class DealSettlementsController {
  constructor(private readonly svc: SettlementsService) {}

  @Post(':id/settlements') @OrgPermission('settlement:report') @Idempotent() @HttpCode(201)
  async report(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    // Party first, then the body: a non-party always gets 404 (SPEC-03).
    await this.svc.assertDealParty(org, uuid(id));
    return this.svc.reportDeal(org, auth.userId, id, parseBody(DealReportBody, body), req);
  }

  @Get(':id/settlements') @OrgPermission(null)
  list(@Org() org: OrgContext, @Param('id') id: string) {
    return this.svc.listForDeal(org, uuid(id));
  }
}

// §13.9 /settlements/{id}/*
@Controller('settlements')
export class SettlementsController {
  constructor(private readonly svc: SettlementsService) {}

  @Get(':id') @OrgPermission(null)
  get(@Org() org: OrgContext, @Param('id') id: string) {
    return this.svc.get(org, uuid(id));
  }

  @Post(':id/confirm') @OrgPermission('settlement:report') @Idempotent() @HttpCode(200)
  confirm(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') id: string, @Req() req: AppRequest) {
    return this.svc.confirm(org, auth.userId, uuid(id), req);
  }

  @Post(':id/contest') @OrgPermission('settlement:report') @Idempotent() @HttpCode(200)
  contest(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.svc.contest(org, auth.userId, uuid(id), parseBody(ContestBody, body), req);
  }

  @Post(':id/withdraw') @OrgPermission('settlement:report') @HttpCode(200)
  withdraw(@Org() org: OrgContext, @Param('id') id: string, @Req() req: AppRequest) {
    return this.svc.withdraw(org, uuid(id), req);
  }
}
