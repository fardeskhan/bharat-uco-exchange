import { Injectable } from '@nestjs/common';
import { Prisma } from '@ucoex/database';
import type { Dispute } from '@ucoex/database';
import { DISPUTE_LIFECYCLE, InvalidTransitionError, kgToGrams, gramsToKg, transition } from '@ucoex/shared';
import * as crypto from 'node:crypto';
import { AuditService } from '../../platform/audit.service';
import { AppError, Errors } from '../../platform/errors';
import { raiseFlag } from '../../platform/flag-writer';
import { MailService } from '../../platform/mail.service';
import { PrismaService, Tx } from '../../platform/prisma.service';
import type { AppRequest, OrgContext } from '../../platform/request';
import { CollectionsService } from '../collections/collections.service';
import { FinanceService } from '../commission/finance.service';
import { DealFulfilmentService } from '../dealpass/deal-fulfilment.service';
import { ACTIVE_DISPUTE, DEAL_AFFECTING, dealTransition, lockDeal, partyOf, qualityTransition } from '../dealpass/deal-support';
import { DeterminationService } from '../dealpass/determination.service';
import { InventoryService } from '../inventory/inventory.service';
import { SettingsService } from '../settings/settings.service';
import { EligibilityService } from '../admin/actions/eligibility.service';

// M6 disputes (v3.2 §11.18, §10.4, §10.5, §13.10, §13.12). Disputes are opened by parties (here, or by the deal, collection and
// settlement endpoints) or by the system; COSMY Group staff claim, investigate and PROPOSE a resolution, and only an approved
// maker-checker action executes it (DisputeActions). Deadlines set flags only: nothing is decided for lateness (AUD-03, P-05).

type DState = (typeof DISPUTE_LIFECYCLE.states)[number];
type DEvent = (typeof DISPUTE_LIFECYCLE.transitions)[number]['event'];
export const OPEN_STATES: DState[] = ['open', 'under_review', 'awaiting_party'];
export const COMMISSION_CATEGORIES = ['commission_calculation', 'commission_rate'];
/** Categories a party raises through POST /disputes (quality, collection and settlement disputes have their own endpoints). */
export const PARTY_DEAL_CATEGORIES = ['quantity', 'non_delivery', 'other', ...COMMISSION_CATEGORIES];
export const OUTCOMES = ['upheld', 'rejected', 'adjusted', 'voided', 'insufficient_evidence'] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** What an approved resolution (or a changed appeal decision) does, by subject (§11.18 "executes the effects in one transaction"). */
export interface Effects {
  determination?: { final_qty_kg: string; dispatched_qty_kg?: string | null; received_qty_kg?: string | null } | null;
  quality_outcome?: 'accepted' | 'adjusted' | 'rejected' | null;
  corrected_qty_kg?: string | null;
  /** §10.5: the remainder a short receiving lot cannot cover, taken from another lot of the same aggregator. */
  cross_lot?: { lot_id: string; reason: string; inspection_evidence_ref?: string | null } | null;
  settlement_resolution?: 'confirm' | 'void' | null;
}

const DAY = 86400_000;
/** The calendar day in India for e-mails (no time zone ambiguity for the reader). */
export const istDay = (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);

@Injectable()
export class DisputesService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly settings: SettingsService,
    private readonly determinations: DeterminationService, private readonly fulfilment: DealFulfilmentService,
    private readonly collections: CollectionsService, private readonly inventory: InventoryService, private readonly finance: FinanceService,
    private readonly eligibility: EligibilityService, private readonly mail: MailService) {}

  // ───────── helpers ─────────

  async lock(tx: Tx, id: string): Promise<Dispute> {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM disputes WHERE id = ${id}::uuid FOR UPDATE`;
    if (rows.length === 0) throw Errors.notFound();
    return tx.dispute.findUniqueOrThrow({ where: { id } });
  }

  /** §11.18 status move through the lifecycle (the disputes guard trigger enforces the same graph in the database). */
  async move(tx: Tx, d: Dispute, event: DEvent, data: Prisma.DisputeUncheckedUpdateInput, req?: AppRequest, extra: Record<string, unknown> = {},
    actorUserId?: string | null): Promise<Dispute> {
    let t: { to: DState; audit: string };
    try {
      t = transition(DISPUTE_LIFECYCLE, d.status as DState, event);
    } catch (e) {
      if (e instanceof InvalidTransitionError) throw new AppError(409, 'INVALID_STATE_TRANSITION', `This dispute is ${d.status}; ${event} is not possible.`);
      throw e;
    }
    const r = await tx.dispute.updateMany({ where: { id: d.id, status: d.status }, data: { ...data, status: t.to } as Prisma.DisputeUncheckedUpdateManyInput });
    if (r.count !== 1) throw new AppError(409, 'DISPUTE_CHANGED', 'The dispute changed in the meantime. Reload and try again.');
    await this.audit.write(tx, { action: t.audit, resourceType: 'dispute', resourceId: d.id, before: { status: d.status }, after: { status: t.to, ...extra },
      ...(actorUserId !== undefined ? { actorUserId } : {}) }, req);
    return tx.dispute.findUniqueOrThrow({ where: { id: d.id } });
  }

  /** The organizations party to a dispute's subject (§5.5 exclusions, §13.10 visibility). */
  async partiesOf(db: Tx | PrismaService, d: Pick<Dispute, 'subjectType' | 'subjectId'>): Promise<string[]> {
    if (d.subjectType === 'deal') {
      const x = await db.dealPass.findUnique({ where: { id: d.subjectId }, select: { buyerOrgId: true, sellerOrgId: true } });
      return x ? [x.buyerOrgId, x.sellerOrgId] : [];
    }
    if (d.subjectType === 'collection') {
      const x = await db.collectionRequest.findUnique({ where: { id: d.subjectId }, select: { generatorOrgId: true, aggregatorOrgId: true } });
      return x ? [x.generatorOrgId, ...(x.aggregatorOrgId ? [x.aggregatorOrgId] : [])] : [];
    }
    if (d.subjectType === 'settlement') {
      const x = await db.offlineSettlementRecord.findUnique({ where: { id: d.subjectId }, select: { payerOrgId: true, payeeOrgId: true } });
      return x ? [x.payerOrgId, x.payeeOrgId] : [];
    }
    if (d.subjectType === 'commission') {
      const x = await db.commissionObligation.findUnique({ where: { id: d.subjectId }, select: { obligorOrgId: true } });
      return x ? [x.obligorOrgId] : [];
    }
    return [];
  }

  private async days(tx: Tx, at: Date) {
    return { sla: await this.settings.getInt('dispute_sla_days', at, tx), response: await this.settings.getInt('dispute_party_response_days', at, tx),
      evidence: await this.settings.getInt('dispute_evidence_deadline_days', at, tx) };
  }

  /** Evidence files must be the acting org's own verified `evidence` uploads (§10.1 pattern). */
  private async requireFiles(tx: Tx, orgId: string | null, ids: string[]) {
    if (new Set(ids).size !== ids.length) throw Errors.validation({ evidence_file_ids: 'duplicate file id' });
    if (ids.length === 0) return;
    const files = await tx.file.findMany({ where: { id: { in: ids }, ...(orgId ? { orgId } : {}), purpose: 'evidence' } });
    if (files.length !== ids.length) throw Errors.notFound();
    if (files.some((f) => f.uploadStatus !== 'verified' || !f.sha256)) throw Errors.business('FILE_NOT_VERIFIED', 'Complete each evidence upload first.');
  }

  view(d: Dispute & { evidence?: { id: string; kind: string; orgId: string | null; userId: string; fileId: string | null; comment: string | null; internal: boolean; at: Date }[];
    notices?: { id: string; proposedTreatment: string; notice: string; responseDueAt: Date; at: Date }[];
    appeals?: { id: string; appellantOrgId: string; grounds: string; decision: string | null; decidedAt: Date | null; createdAt: Date }[] }, staff: boolean) {
    return {
      id: d.id, subject_type: d.subjectType, subject_id: d.subjectId, category: d.category, status: d.status, outcome: d.outcome,
      outcome_rationale: d.outcomeRationale, description: d.description, raised_by_org_id: d.raisedByOrgId, raised_by: d.raisedByOrgId ? 'party' : 'system',
      affects_commission: d.affectsCommission, affected_sides: d.affectedSides, sla_due_at: d.slaDueAt, party_response_due_at: d.partyResponseDueAt,
      evidence_due_at: d.evidenceDueAt, evidence_overdue: Boolean(d.evidenceOverdueAt), requested_from_org_id: d.requestedFromOrgId,
      resolved_at: d.resolvedAt, appeal_deadline: d.appealDeadline, closed_at: d.closedAt, created_at: d.createdAt,
      ...(staff ? { assigned_to: d.assignedTo, admin_action_id: d.adminActionId, sla_breached_at: d.slaBreachedAt, resolution: d.resolution,
        party_response_missed_at: d.partyResponseMissedAt } : {}),
      evidence: (d.evidence ?? []).filter((e) => staff || !e.internal).map((e) => ({ id: e.id, kind: e.kind, org_id: e.orgId,
        by: staff ? e.userId : undefined, file_id: e.fileId, comment: e.comment, internal: e.internal, at: e.at })),
      notices: (d.notices ?? []).map((n) => ({ id: n.id, proposed_treatment: n.proposedTreatment, notice: n.notice, response_due_at: n.responseDueAt, at: n.at })),
      appeals: (d.appeals ?? []).map((a) => ({ id: a.id, appellant_org_id: a.appellantOrgId, grounds: a.grounds, decision: a.decision, decided_at: a.decidedAt,
        at: a.createdAt })),
    };
  }

  private detail(db: Tx | PrismaService, id: string) {
    return db.dispute.findUnique({ where: { id }, include: { evidence: { orderBy: { at: 'asc' } }, notices: { orderBy: { at: 'asc' } },
      appeals: { orderBy: { createdAt: 'asc' } } } });
  }

  // ───────── notifications (transactional outbox; delivered by send-notification-email with retries) ─────────

  /** E-mails the owners of the given organizations (default: every party) inside the caller's transaction, and audits it. */
  async notify(tx: Tx, d: Dispute, template: string, extra: Record<string, string> = {}, orgIds?: string[], req?: AppRequest) {
    const orgs = orgIds ?? await this.partiesOf(tx, d);
    const role = await tx.role.findFirst({ where: { code: 'org_owner' }, select: { id: true } });
    if (!role || orgs.length === 0) return 0;
    const owners = await tx.organizationMember.findMany({ where: { orgId: { in: orgs }, status: 'active', removedAt: null, roleId: role.id },
      include: { user: { select: { email: true } } } });
    const emails = [...new Set(owners.map((o) => o.user?.email).filter((x): x is string => Boolean(x)))];
    const data = { ref: d.id.slice(0, 8), category: d.category.replace(/_/g, ' '), subject: d.subjectType, ...extra };
    for (const to of emails) await this.mail.enqueue(tx, { to, template, data });
    await this.audit.write(tx, { action: 'dispute.notified', resourceType: 'dispute', resourceId: d.id, after: { template, recipients: emails.length } }, req);
    return emails.length;
  }

  private async notifyStaff(tx: Tx, d: Dispute, template: string, extra: Record<string, string>) {
    const role = await tx.role.findFirst({ where: { code: 'super_admin' }, select: { id: true } });
    if (!role) return 0;
    const grants = await tx.platformStaffRole.findMany({ where: { roleId: role.id, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      select: { userId: true } });
    const users = await tx.user.findMany({ where: { id: { in: grants.map((g) => g.userId) }, status: 'active' }, select: { email: true } });
    const data = { ref: d.id.slice(0, 8), category: d.category.replace(/_/g, ' '), subject: d.subjectType, ...extra };
    for (const u of users) await this.mail.enqueue(tx, { to: u.email, template, data });
    await this.audit.write(tx, { action: 'dispute.notified', resourceType: 'dispute', resourceId: d.id, after: { template, recipients: users.length, audience: 'super_admin' },
      actorUserId: null });
    return users.length;
  }

  // ───────── participant (§13.10) ─────────

  /** POST /disputes: deal (quantity, non_delivery, other, commission_*) and commission obligation disputes. */
  async open(ctx: OrgContext, userId: string, input: { subject_type: 'deal' | 'commission'; subject_id: string; category: string; description: string;
    evidence_file_ids: string[] }, req: AppRequest) {
    if (!PARTY_DEAL_CATEGORIES.includes(input.category)) {
      throw Errors.business('CATEGORY_NOT_AVAILABLE', input.category === 'quality'
        ? 'Quality is disputed from the DealPass (quality → dispute).' : 'Collection and settlement disputes are raised from the collection or settlement.');
    }
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      await this.requireFiles(tx, ctx.orgId, input.evidence_file_ids);
      let dealId: string;
      let side: 'buyer' | 'seller';
      if (input.subject_type === 'commission') {
        if (!COMMISSION_CATEGORIES.includes(input.category)) throw Errors.business('CATEGORY_NOT_AVAILABLE', 'A commission dispute is about the calculation or the rate.');
        const o = await tx.commissionObligation.findUnique({ where: { id: input.subject_id } });
        if (!o || o.obligorOrgId !== ctx.orgId) throw Errors.notFound();
        dealId = o.dealId;
        side = o.side as 'buyer' | 'seller';
      } else {
        dealId = input.subject_id;
        const deal = await lockDeal(tx, dealId, ctx);
        side = partyOf(deal, ctx.orgId)!;
      }
      const deal = await lockDeal(tx, dealId);
      if (!ctx.permissions.has(input.subject_type === 'commission' ? 'commission:read' : 'deal:propose')) throw Errors.forbidden();
      const commissionCat = COMMISSION_CATEGORIES.includes(input.category);
      if (deal.status === 'completed' && !commissionCat) throw Errors.business('DEAL_COMPLETED', 'On a completed deal only commission disputes can be raised.');
      if (!commissionCat) {
        if (input.category === 'non_delivery') {
          if (side !== 'buyer') throw Errors.forbidden('Only the buyer reports non-delivery.');
          if (deal.status !== 'dispatched') throw new AppError(409, 'INVALID_STATE_TRANSITION', 'Non-delivery is reported on a dispatched deal.');
        } else if (!['received', 'quantity_final'].includes(deal.status) && !(input.category === 'other' && deal.status === 'dispatched')) {
          throw new AppError(409, 'INVALID_STATE_TRANSITION', `A ${input.category} dispute cannot be raised on a ${deal.status} deal.`);
        }
        if (['received', 'quantity_final'].includes(deal.status) && await this.fulfilment.claimWindowClosed(tx, deal, now)) {
          throw Errors.business('CLAIM_WINDOW_CLOSED', 'The claim window for this deal has closed (B24).');
        }
      } else if (!['accepted', 'dispatched', 'received', 'quantity_final', 'completed'].includes(deal.status)) {
        throw new AppError(409, 'INVALID_STATE_TRANSITION', 'Commission disputes concern an accepted deal.');
      }
      const dup = await tx.dispute.count({ where: { subjectType: input.subject_type, subjectId: input.subject_id, category: input.category,
        raisedByOrgId: ctx.orgId, status: { in: [...ACTIVE_DISPUTE, 'resolved'] } } });
      if (dup) throw new AppError(409, 'DISPUTE_EXISTS', 'You already have an active dispute of this kind on it.');
      const t = await this.days(tx, now);
      const d = await tx.dispute.create({ data: { subjectType: input.subject_type, subjectId: input.subject_id, category: input.category,
        affectsCommission: true, affectedSides: commissionCat ? [side] : ['buyer', 'seller'], raisedByOrgId: ctx.orgId, raisedByUserId: userId,
        description: input.description, evidenceRefs: input.evidence_file_ids, slaDueAt: new Date(now.getTime() + t.sla * DAY),
        partyResponseDueAt: new Date(now.getTime() + t.response * DAY), evidenceDueAt: new Date(now.getTime() + t.evidence * DAY) } });
      for (const f of input.evidence_file_ids) {
        await tx.disputeEvidence.create({ data: { id: crypto.randomUUID(), disputeId: d.id, kind: 'evidence', orgId: ctx.orgId, userId, fileId: f } });
      }
      await this.audit.write(tx, { action: 'dispute.opened', resourceType: 'dispute', resourceId: d.id,
        after: { subject_type: input.subject_type, subject_id: input.subject_id, category: input.category, raised_by: 'party' } }, req);
      // Holds (§9.5 S2, §9.10): a deal-affecting dispute holds the deal and both sides; a commission dispute holds that side only.
      if (commissionCat) {
        await tx.commissionObligation.updateMany({ where: { dealId, side }, data: { disputeHold: true } });
      } else {
        await tx.dealPass.update({ where: { id: dealId }, data: { disputeHold: true } });
        await tx.commissionObligation.updateMany({ where: { dealId }, data: { disputeHold: true } });
        await this.audit.write(tx, { action: 'deal.hold_set', resourceType: 'deal', resourceId: dealId, after: { dispute_id: d.id } }, req);
      }
      await this.notify(tx, d, 'dispute_opened', {}, undefined, req);
      return this.view((await this.detail(tx, d.id))!, false);
    });
  }

  async listMine(ctx: OrgContext, status?: string) {
    const deals = await this.prisma.dealPass.findMany({ where: { OR: [{ buyerOrgId: ctx.orgId }, { sellerOrgId: ctx.orgId }] }, select: { id: true } });
    const reqs = await this.prisma.collectionRequest.findMany({ where: { OR: [{ generatorOrgId: ctx.orgId }, { aggregatorOrgId: ctx.orgId }] }, select: { id: true } });
    const sets = await this.prisma.offlineSettlementRecord.findMany({ where: { OR: [{ payerOrgId: ctx.orgId }, { payeeOrgId: ctx.orgId }] }, select: { id: true } });
    const obs = await this.prisma.commissionObligation.findMany({ where: { obligorOrgId: ctx.orgId }, select: { id: true } });
    const rows = await this.prisma.dispute.findMany({ where: { ...(status ? { status } : {}), OR: [
      { subjectType: 'deal', subjectId: { in: deals.map((x) => x.id) } }, { subjectType: 'collection', subjectId: { in: reqs.map((x) => x.id) } },
      { subjectType: 'settlement', subjectId: { in: sets.map((x) => x.id) } }, { subjectType: 'commission', subjectId: { in: obs.map((x) => x.id) } }] },
      orderBy: { createdAt: 'desc' }, take: 200 });
    return rows.map((d) => this.view(d, false));
  }

  async getMine(ctx: OrgContext, id: string) {
    const d = await this.detail(this.prisma, id);
    if (!d || !(await this.partiesOf(this.prisma, d)).includes(ctx.orgId)) throw Errors.notFound();
    return this.view(d, false);
  }

  /** POST /disputes/{id}/evidence — a party adds evidence or a comment; a response from the party asked returns it to review. */
  async addEvidence(ctx: OrgContext, userId: string, id: string, input: { comment?: string; evidence_file_ids: string[] }, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const d = await this.lock(tx, id);
      if (!(await this.partiesOf(tx, d)).includes(ctx.orgId)) throw Errors.notFound();
      if (!['open', 'under_review', 'awaiting_party', 'determination_pending'].includes(d.status)) {
        throw new AppError(409, 'INVALID_STATE_TRANSITION', `Evidence can no longer be added (the dispute is ${d.status}).`);
      }
      if (!input.comment && input.evidence_file_ids.length === 0) throw Errors.validation({ comment: 'A comment or a file is required' });
      await this.requireFiles(tx, ctx.orgId, input.evidence_file_ids);
      const response = d.status === 'awaiting_party' && d.requestedFromOrgId === ctx.orgId;
      const kind = response ? (await tx.disputeNotice.count({ where: { disputeId: d.id, aggregatorOrgId: ctx.orgId } }) ? 'notice_response' : 'response') : 'evidence';
      const rows = input.evidence_file_ids.length ? input.evidence_file_ids.map((f, i) => ({ fileId: f, comment: i === 0 ? input.comment ?? null : null }))
        : [{ fileId: null, comment: input.comment ?? null }];
      for (const r of rows) await tx.disputeEvidence.create({ data: { id: crypto.randomUUID(), disputeId: d.id, kind, orgId: ctx.orgId, userId, ...r } });
      if (input.evidence_file_ids.length) {
        await tx.dispute.update({ where: { id: d.id }, data: { evidenceRefs: [...d.evidenceRefs, ...input.evidence_file_ids] } });
      }
      await this.audit.write(tx, { action: 'dispute.evidence_added', resourceType: 'dispute', resourceId: d.id,
        after: { kind, files: input.evidence_file_ids.length, comment: Boolean(input.comment) } }, req);
      if (response) await this.move(tx, d, 'respond', { requestedFromOrgId: null }, req, { responded_by_org_id: ctx.orgId });
      return this.view((await this.detail(tx, d.id))!, false);
    });
  }

  /** POST /disputes/{id}/withdraw — the raiser, before a resolution is proposed. */
  async withdraw(ctx: OrgContext, id: string, reason: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const d = await this.lock(tx, id);
      if (!(await this.partiesOf(tx, d)).includes(ctx.orgId)) throw Errors.notFound();
      if (d.raisedByOrgId !== ctx.orgId) throw Errors.forbidden('Only the organization that raised the dispute can withdraw it.');
      if (ctx.roleCode !== 'org_owner') throw Errors.forbidden('The organization owner withdraws a dispute.');
      const u = await this.move(tx, d, 'withdraw', { closedAt: new Date() }, req, { reason });
      await this.releaseHolds(tx, u, req);
      await this.notify(tx, u, 'dispute_withdrawn', {}, undefined, req);
      return this.view(u, false);
    });
  }

  /** POST /disputes/{id}/appeal (B10): a party, once, before appeal_deadline, against a merits resolution. */
  async appeal(ctx: OrgContext, userId: string, id: string, input: { grounds: string; evidence_file_ids: string[] }, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const d = await this.lock(tx, id);
      if (!(await this.partiesOf(tx, d)).includes(ctx.orgId)) throw Errors.notFound();
      if (ctx.roleCode !== 'org_owner') throw Errors.forbidden('The organization owner appeals a resolution.');
      if (!['resolved', 'appealed'].includes(d.status) || !d.appealDeadline || !d.outcome || d.outcome === 'mutual_agreement') {
        throw Errors.business('NOT_APPEALABLE', 'Only a dispute resolution can be appealed.');
      }
      if (new Date() >= d.appealDeadline) throw Errors.business('APPEAL_WINDOW_CLOSED', 'The appeal window has closed (B10).');
      if (await tx.disputeAppeal.count({ where: { disputeId: d.id, appellantOrgId: ctx.orgId } })) {
        throw new AppError(409, 'ALREADY_APPEALED', 'Your organization has already appealed this resolution.');
      }
      await this.requireFiles(tx, ctx.orgId, input.evidence_file_ids);
      await tx.disputeAppeal.create({ data: { id: crypto.randomUUID(), disputeId: d.id, appellantOrgId: ctx.orgId, appellantUserId: userId,
        grounds: input.grounds, evidenceRefs: input.evidence_file_ids } });
      await tx.disputeEvidence.create({ data: { id: crypto.randomUUID(), disputeId: d.id, kind: 'appeal', orgId: ctx.orgId, userId, comment: input.grounds } });
      const u = d.status === 'resolved' ? await this.move(tx, d, 'appeal', {}, req, { appellant_org_id: ctx.orgId })
        : (await this.audit.write(tx, { action: 'dispute.appealed', resourceType: 'dispute', resourceId: d.id, after: { appellant_org_id: ctx.orgId } }, req), d);
      await this.notify(tx, u, 'dispute_appealed', {}, undefined, req);
      return this.view((await this.detail(tx, u.id))!, false);
    });
  }

  // ───────── staff (§13.12, single-step actions with a reason and audit, §5.4) ─────────

  async adminList(f: { status?: string; subject_type?: string }) {
    const rows = await this.prisma.dispute.findMany({ where: { ...(f.status ? { status: f.status } : {}), ...(f.subject_type ? { subjectType: f.subject_type } : {}) },
      orderBy: [{ slaDueAt: 'asc' }], take: 300 });
    return rows.map((d) => this.view(d, true));
  }

  async adminGet(id: string) {
    const d = await this.detail(this.prisma, id);
    if (!d) throw Errors.notFound();
    return { ...this.view(d, true), parties: await this.partiesOf(this.prisma, d) };
  }

  /** Commission disputes are Finance's; everything else is Compliance's (§5.4 "Dispute resolution" maker). */
  async assertReviewer(tx: Tx | PrismaService, d: Dispute, userId: string) {
    const roles = await this.eligibility.activeRoleCodes(userId, tx as Tx);
    const ok = COMMISSION_CATEGORIES.includes(d.category) || d.subjectType === 'commission' ? roles.includes('finance') || roles.includes('compliance')
      : roles.includes('compliance');
    if (!ok) throw Errors.forbidden(COMMISSION_CATEGORIES.includes(d.category) ? 'Commission disputes are reviewed by Finance.' : 'Disputes are reviewed by Compliance.');
    const members = await tx.organizationMember.count({ where: { userId, orgId: { in: await this.partiesOf(tx, d) } } });
    if (members) throw Errors.forbidden('You are a member of a party to this dispute (§5.5).');
  }

  async claim(userId: string, id: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const d = await this.lock(tx, id);
      await this.assertReviewer(tx, d, userId);
      const u = await this.move(tx, d, 'claim', { assignedTo: userId, claimedAt: new Date() }, req, { assigned_to: userId });
      await this.notify(tx, u, 'dispute_under_review', {}, undefined, req);
      return this.view(u, true);
    });
  }

  async requestInfo(userId: string, id: string, input: { org_id: string; message: string }, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const d = await this.lock(tx, id);
      await this.assertReviewer(tx, d, userId);
      if (!(await this.partiesOf(tx, d)).includes(input.org_id)) throw Errors.validation({ org_id: 'Not a party to this dispute' });
      const now = new Date();
      const days = await this.settings.getInt('dispute_party_response_days', now, tx);
      await tx.disputeEvidence.create({ data: { id: crypto.randomUUID(), disputeId: d.id, kind: 'info_request', orgId: null, userId, comment: input.message } });
      const due = new Date(now.getTime() + days * DAY);
      const u = await this.move(tx, d, 'request_info', { requestedFromOrgId: input.org_id, partyResponseDueAt: due,
        partyResponseMissedAt: null }, req, { requested_from_org_id: input.org_id });
      await this.notify(tx, u, 'dispute_info_requested', { due: istDay(due) }, [input.org_id], req);
      return this.view(u, true);
    });
  }

  /** §10.5, P-06: the notice the aggregator must get before a cross-lot adjustment or a collection loss is proposed. */
  async aggregatorNotice(userId: string, id: string, input: { proposed_treatment: 'same_lot' | 'cross_lot' | 'collection_loss'; notice: string }, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const d = await this.lock(tx, id);
      await this.assertReviewer(tx, d, userId);
      if (d.subjectType !== 'collection') throw Errors.business('NOT_A_COLLECTION_DISPUTE', 'Treatment notices concern collection disputes.');
      const r = await tx.collectionRequest.findUniqueOrThrow({ where: { id: d.subjectId } });
      if (!r.aggregatorOrgId) throw Errors.business('NO_AGGREGATOR', 'The collection has no aggregator.');
      const now = new Date();
      const days = await this.settings.getInt('aggregator_notice_days', now, tx);
      const due = new Date(now.getTime() + days * DAY);
      await tx.disputeNotice.create({ data: { id: crypto.randomUUID(), disputeId: d.id, aggregatorOrgId: r.aggregatorOrgId, proposedTreatment: input.proposed_treatment,
        notice: input.notice, issuedBy: userId, responseDueAt: due } });
      await tx.disputeEvidence.create({ data: { id: crypto.randomUUID(), disputeId: d.id, kind: 'notice', orgId: null, userId, comment: input.notice } });
      const u = await this.move(tx, d, 'request_info', { requestedFromOrgId: r.aggregatorOrgId, partyResponseDueAt: due, partyResponseMissedAt: null }, req,
        { notice: input.proposed_treatment, aggregator_org_id: r.aggregatorOrgId });
      await this.notify(tx, u, 'dispute_aggregator_notice', { due: istDay(due), treatment: input.proposed_treatment.replace(/_/g, ' ') }, [r.aggregatorOrgId], req);
      return this.view(u, true);
    });
  }

  async internalNote(userId: string, id: string, note: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const d = await this.lock(tx, id);
      await tx.disputeEvidence.create({ data: { id: crypto.randomUUID(), disputeId: d.id, kind: 'internal_note', orgId: null, userId, comment: note, internal: true } });
      await this.audit.write(tx, { action: 'dispute.internal_note', resourceType: 'dispute', resourceId: d.id, after: { length: note.length } }, req);
      return { ok: true };
    });
  }

  // ───────── resolution effects (executed by DisputeActions inside the approval transaction) ─────────

  /** Checks a proposal against the dispute and its subject now (proposal time) — the same checks run again at execution. */
  async checkProposal(tx: Tx, d: Dispute, outcome: Outcome, effects: Effects, evidenceRefs: string[], forAppeal = false) {
    if (outcome !== 'insufficient_evidence' && evidenceRefs.length === 0) {
      throw Errors.business('EVIDENCE_REFERENCE_REQUIRED', 'A resolution needs at least one evidence reference (§11.18).');
    }
    const known = new Set([...d.evidenceRefs, ...(await tx.disputeEvidence.findMany({ where: { disputeId: d.id }, select: { id: true, fileId: true } }))
      .flatMap((e) => [e.id, ...(e.fileId ? [e.fileId] : [])]), ...(await tx.disputeAppeal.findMany({ where: { disputeId: d.id } })).flatMap((a) => a.evidenceRefs)]);
    if (evidenceRefs.some((r) => !known.has(r))) throw Errors.business('EVIDENCE_REFERENCE_UNKNOWN', 'Each evidence reference must be on this dispute.');
    if (d.subjectType === 'deal') await this.checkDeal(tx, d, outcome, effects, forAppeal);
    else if (d.subjectType === 'collection') await this.collectionPlan(tx, d, outcome, effects);
    else if (d.subjectType === 'settlement') {
      if (!effects.settlement_resolution) throw Errors.validation({ 'effects.settlement_resolution': 'confirm or void' });
      const s = await tx.offlineSettlementRecord.findUniqueOrThrow({ where: { id: d.subjectId } });
      if (s.status !== 'contested' && !forAppeal) throw new AppError(409, 'INVALID_STATE_TRANSITION', `The settlement record is ${s.status}.`);
    } else if (effects.determination || effects.corrected_qty_kg || effects.settlement_resolution) {
      throw Errors.business('NO_EFFECTS_ON_COMMISSION', 'A commission dispute is decided here; Finance documents any adjustment with a commission correction.');
    }
  }

  private async checkDeal(tx: Tx, d: Dispute, outcome: Outcome, e: Effects, forAppeal: boolean) {
    const deal = await tx.dealPass.findUniqueOrThrow({ where: { id: d.subjectId } });
    if (COMMISSION_CATEGORIES.includes(d.category)) {
      if (e.determination || e.quality_outcome) throw Errors.business('NO_EFFECTS_ON_COMMISSION', 'A commission dispute does not change the deal.');
      return;
    }
    if (outcome === 'voided') {
      if (forAppeal) throw Errors.business('CHANGE_NOT_SUPPORTED', 'An appeal decision does not void a deal; uphold or change the determination.');
      if (!['dispatched', 'received', 'quantity_final'].includes(deal.status)) throw new AppError(409, 'INVALID_STATE_TRANSITION', `A ${deal.status} deal cannot be voided.`);
      const obs = await tx.commissionObligation.findMany({ where: { dealId: deal.id } });
      if (obs.some((o) => !['pending', 'accrued', 'reversed'].includes(o.status))) {
        throw Errors.business('OBLIGATION_INVOICED', 'Commission on this deal is invoiced: Finance must cancel the invoice or reverse the obligation first.');
      }
      return;
    }
    if (d.category === 'quality' && !forAppeal && !e.quality_outcome && outcome !== 'insufficient_evidence') {
      throw Errors.validation({ 'effects.quality_outcome': 'accepted, adjusted or rejected' });
    }
    const current = deal.currentDeterminationId ? await tx.dealQuantityDetermination.findUnique({ where: { id: deal.currentDeterminationId } }) : null;
    const needsFinal = ['quantity', 'non_response', 'non_delivery'].includes(d.category) && (!current || current.isProvisional);
    if (needsFinal && !e.determination) throw Errors.validation({ 'effects.determination': 'A final quantity is required: the deal has no final determination' });
    if (e.determination && !['received', 'quantity_final', 'dispatched'].includes(deal.status)) {
      throw new AppError(409, 'INVALID_STATE_TRANSITION', `No determination can be posted on a ${deal.status} deal.`);
    }
    if (e.determination && deal.status === 'dispatched') throw new AppError(409, 'INVALID_STATE_TRANSITION', 'The deal is not received yet: record the receipt or void it.');
  }

  /** The collection effects (§10.4, §10.5): the record it corrects, the lot that received it, and the inventory delta. */
  private async collectionPlan(tx: Tx, d: Dispute, outcome: Outcome, e: Effects) {
    const recs = await tx.collectionRecord.findMany({ where: { requestId: d.subjectId }, include: { confirmations: true, supersededBy: { select: { id: true } },
      void: { select: { id: true } } } });
    const current = recs.find((r) => !r.supersededBy && !r.void);
    if (!current) throw new AppError(409, 'INVALID_STATE_TRANSITION', 'The collection has no current record.');
    const chain: string[] = [];
    for (let x: typeof current | undefined = current; x; x = x.supersedesId ? recs.find((r) => r.id === x!.supersedesId) : undefined) chain.push(x.id);
    const receipt = await tx.inventoryMovement.findFirst({ where: { type: 'receipt', collectionRecordId: { in: chain } } });
    const oldG = kgToGrams(current.qtyKg.toFixed(3));
    const newG = outcome === 'voided' ? 0n : kgToGrams(e.corrected_qty_kg ?? current.qtyKg.toFixed(3));
    if (outcome !== 'voided' && newG <= 0n) throw Errors.validation({ 'effects.corrected_qty_kg': 'More than 0 (void the record instead)' });
    let lossG = 0n;
    let sameLotG = 0n;
    let crossG = 0n;
    let crossLot: { id: string; reason: string; evidence: string | null } | null = null;
    if (e.cross_lot && !(receipt && newG < oldG)) {
      throw Errors.business('CROSS_LOT_NOT_APPLICABLE', 'A cross-lot adjustment only covers a downward correction of oil already received (cross-lot gains are not allowed, §10.5).');
    }
    if (receipt && newG < oldG) {
      const lot = await tx.inventoryLot.findUniqueOrThrow({ where: { id: receipt.lotId } });
      const avail = kgToGrams(lot.qtyAvailable.toFixed(3));
      const dec = oldG - newG;
      sameLotG = dec > avail ? avail : dec;
      const rest = dec - sameLotG;
      if (e.cross_lot) {
        // §10.5 "Cross-lot adjustment": L2 of the same aggregator org, active or quarantined, with enough available; a different storage
        // location needs a stock-count or inspection evidence reference; the proposal records why L2 was chosen. Notice first (P-06).
        if (rest === 0n) throw Errors.business('CROSS_LOT_NOT_NEEDED', 'The receiving lot covers the whole correction; no cross-lot adjustment is needed.');
        if (!(await tx.disputeNotice.count({ where: { disputeId: d.id, proposedTreatment: 'cross_lot' } }))) {
          throw Errors.business('AGGREGATOR_NOTICE_REQUIRED', 'A cross-lot adjustment needs an aggregator treatment notice first (§10.5, P-06).');
        }
        const l2 = await tx.inventoryLot.findUnique({ where: { id: e.cross_lot.lot_id } });
        if (!l2 || l2.id === lot.id) throw Errors.validation({ 'effects.cross_lot.lot_id': 'Another lot of the same aggregator' });
        if (l2.orgId !== lot.orgId) throw Errors.business('CROSS_ORG_CORRECTION', 'A cross-lot adjustment never moves stock between organizations (XLOT-04).');
        if (!['active', 'quarantined'].includes(l2.status)) throw Errors.business('LOT_NOT_ELIGIBLE', `Lot ${l2.lotCode} is ${l2.status}.`);
        if (kgToGrams(l2.qtyAvailable.toFixed(3)) < rest) throw Errors.business('CROSS_LOT_INSUFFICIENT', `Lot ${l2.lotCode} does not have ${gramsToKg(rest)} kg available.`);
        const evidence = e.cross_lot.inspection_evidence_ref ?? null;
        if (l2.storageLocationId !== lot.storageLocationId) {
          if (!evidence) throw Errors.business('INSPECTION_EVIDENCE_REQUIRED', 'Lots at different storage locations need a stock-count or inspection evidence reference (§10.5).');
          const known = await tx.disputeEvidence.count({ where: { disputeId: d.id, OR: [{ id: evidence }, { fileId: evidence }] } });
          if (!known && !d.evidenceRefs.includes(evidence)) throw Errors.business('EVIDENCE_REFERENCE_UNKNOWN', 'The inspection evidence must be on this dispute.');
        }
        crossG = rest;
        crossLot = { id: l2.id, reason: e.cross_lot.reason, evidence };
      } else {
        lossG = rest;
        if (lossG > 0n && !(await tx.disputeNotice.count({ where: { disputeId: d.id, proposedTreatment: 'collection_loss' } }))) {
          throw Errors.business('AGGREGATOR_NOTICE_REQUIRED', 'The lot is short: a collection loss needs an aggregator treatment notice first (§10.5, P-06).');
        }
      }
    }
    return { current, receipt, oldG, newG, lossG, sameLotG, crossG, crossLot };
  }

  /** Executes an approved resolution or a changed appeal decision. Returns what was done (stored on the dispute). */
  async execute(tx: Tx, d: Dispute, outcome: Outcome, e: Effects, rationale: string, evidenceRefs: string[], actionId: string, checkerId: string,
    req: AppRequest | undefined, appeal = false): Promise<Record<string, unknown>> {
    const done: Record<string, unknown> = {};
    if (d.subjectType === 'deal' && !COMMISSION_CATEGORIES.includes(d.category)) {
      const deal = await lockDeal(tx, d.subjectId);
      if (outcome === 'voided') {
        if (deal.status === 'quantity_final') {
          const det = await this.determinations.postResolution(tx, deal.id, deal.currentDeterminationId, { method: 'return', final_qty_kg: '0',
            dispute_id: d.id, evidence_refs: evidenceRefs, rationale }, actionId, checkerId, req);
          done.determination_id = det.determination_id;
        } else {
          const t = dealTransition(deal.status, 'void_by_dispute');
          await tx.dealPass.update({ where: { id: deal.id }, data: { status: t.to } });
          await this.audit.write(tx, { action: t.audit, resourceType: 'deal', resourceId: deal.id, before: { status: deal.status }, after: { status: t.to, dispute_id: d.id },
            makerCheckerId: actionId }, req);
        }
        // Commission: nothing is due on a voided deal (pending → reversed; a zeroed accrual → reversed).
        for (const o of await tx.commissionObligation.findMany({ where: { dealId: deal.id } })) {
          if (o.status === 'pending') await tx.commissionObligation.update({ where: { id: o.id }, data: { status: 'reversed' } });
          else if (o.status === 'accrued') await this.finance.transition(tx, o.id, 'reversed');
        }
        done.deal_status = 'voided';
      } else {
        if (e.determination) {
          const det = await this.determinations.postResolution(tx, deal.id, deal.currentDeterminationId, { method: appeal ? 'appeal_outcome' : 'dispute_resolution',
            final_qty_kg: e.determination.final_qty_kg, dispatched_qty_kg: e.determination.dispatched_qty_kg ?? null,
            received_qty_kg: e.determination.received_qty_kg ?? null, dispute_id: d.id, evidence_refs: evidenceRefs, rationale,
            quality_outcome: e.quality_outcome ?? null }, actionId, checkerId, req);
          done.determination_id = det.determination_id;
          done.final_qty_kg = det.final_qty_kg;
        }
        if (e.quality_outcome) {
          const fresh = await tx.dealPass.findUniqueOrThrow({ where: { id: deal.id } });
          const event = e.quality_outcome === 'accepted' ? 'resolve_accept' : e.quality_outcome === 'adjusted' ? 'adjust' : 'reject';
          if (fresh.qualityStatus !== e.quality_outcome) {
            const q = qualityTransition(fresh.qualityStatus, event);
            await tx.dealPass.update({ where: { id: deal.id }, data: { qualityStatus: q.to } });
            await this.audit.write(tx, { action: q.audit, resourceType: 'deal', resourceId: deal.id, before: { quality_status: fresh.qualityStatus },
              after: { quality_status: q.to, dispute_id: d.id }, makerCheckerId: actionId }, req);
          }
          done.quality_status = e.quality_outcome;
        }
      }
    } else if (d.subjectType === 'collection') {
      Object.assign(done, await this.executeCollection(tx, d, outcome, e, rationale, evidenceRefs, actionId, checkerId, req));
    } else if (d.subjectType === 'settlement') {
      const s = await tx.offlineSettlementRecord.findUniqueOrThrow({ where: { id: d.subjectId } });
      if (s.status !== 'contested') throw new AppError(409, 'INVALID_STATE_TRANSITION', `The settlement record is ${s.status}.`);
      const to = e.settlement_resolution === 'confirm' ? 'confirmed' : 'voided';
      await tx.offlineSettlementRecord.update({ where: { id: s.id }, data: { status: to } });
      await this.audit.write(tx, { action: 'settlement.resolved', resourceType: 'offline_settlement_record', resourceId: s.id, before: { status: s.status },
        after: { status: to, dispute_id: d.id }, makerCheckerId: actionId }, req);
      done.settlement_status = to;
    }
    return done;
  }

  private async executeCollection(tx: Tx, d: Dispute, outcome: Outcome, e: Effects, rationale: string, evidenceRefs: string[], actionId: string,
    checkerId: string, req?: AppRequest) {
    const r = await this.collections.lock(tx, d.subjectId);
    const plan = await this.collectionPlan(tx, d, outcome, e);
    const { current, receipt, oldG, newG, lossG, sameLotG, crossG, crossLot } = plan;
    const done: Record<string, unknown> = {};
    let correctionId: string;
    if (outcome === 'voided') {
      await tx.collectionRecordVoid.create({ data: { recordId: current.id, disputeId: d.id, adminActionId: actionId, reason: rationale } });
      correctionId = current.id;
      if (r.status === 'disputed') await this.collections.move(tx, r, 'void', {}, req, rationale, { dispute_id: d.id });
      done.record_voided = current.id;
    } else {
      // §10.4: the approved resolution re-issues the record as decided (R′); it needs no generator confirmation.
      const rec = await tx.collectionRecord.create({ data: { assignmentId: current.assignmentId, requestId: current.requestId,
        qtyKg: new Prisma.Decimal(gramsToKg(newG)), measurementMethod: current.measurementMethod, quality: (current.quality ?? {}) as Prisma.InputJsonValue,
        contamination: current.contamination, agentUserId: current.agentUserId, submittedBy: checkerId, supersedesId: current.id,
        supersedeReason: rationale, correctionKind: 'dispute_resolution', createdByDisputeId: d.id, adminActionId: actionId, evidenceRefs } });
      correctionId = rec.id;
      if (r.status === 'disputed') await this.collections.move(tx, r, 'resolve', {}, req, rationale, { dispute_id: d.id, record_id: rec.id });
      done.correction_record_id = rec.id;
      done.qty_kg = gramsToKg(newG);
    }
    // §10.5 inventory: only when the original was received into a lot.
    if (receipt && newG !== oldG) {
      const meta = { collection_record_id: receipt.collectionRecordId!, correction_record_id: correctionId, correction_origin_lot_id: receipt.lotId,
        correction_kind: 'same_lot' as const, dispute_id: d.id, admin_action_id: actionId, evidence_refs: evidenceRefs };
      if (newG > oldG) {
        await this.inventory.apply(tx, receipt.lotId, 'adjust_gain', gramsToKg(newG - oldG), checkerId, { ...meta, reason_code: 'collection_understated', reason: rationale }, req);
        done.adjust_gain_kg = gramsToKg(newG - oldG);
      } else {
        if (sameLotG > 0n) {
          await this.inventory.apply(tx, receipt.lotId, 'adjust_loss', gramsToKg(sameLotG), checkerId, { ...meta, reason_code: 'collection_overstated', reason: rationale }, req);
          done.adjust_loss_kg = gramsToKg(sameLotG);
        }
        if (crossG > 0n && crossLot) {
          // The movement keeps R as the record, R′ as the correction and L1 as the origin; the lot adjusted is L2 (§10.5 provenance table).
          await this.inventory.apply(tx, crossLot.id, 'adjust_loss', gramsToKg(crossG), checkerId, { ...meta, correction_kind: 'cross_lot',
            reason_code: 'collection_overstated', reason: `${rationale} — L2 chosen: ${crossLot.reason}`,
            evidence_refs: crossLot.evidence ? [...new Set([...evidenceRefs, crossLot.evidence])] : evidenceRefs }, req);
          done.cross_lot = { lot_id: crossLot.id, qty_kg: gramsToKg(crossG) };
        }
        if (lossG > 0n) {
          const lot = await tx.inventoryLot.findUniqueOrThrow({ where: { id: receipt.lotId } });
          const flag = await raiseFlag(tx, this.audit, { ruleCode: 'collection_overstatement', severity: 'high', resourceType: 'collection_request', resourceId: r.id,
            orgId: lot.orgId, details: { dispute_id: d.id, qty_kg: gramsToKg(lossG) } });
          await tx.collectionLoss.create({ data: { aggregatorOrgId: lot.orgId, collectionRecordId: receipt.collectionRecordId!, correctionRecordId: correctionId,
            originLotId: lot.id, qtyKg: new Prisma.Decimal(gramsToKg(lossG)), reasonCode: 'collection_overstated', reason: rationale, disputeId: d.id,
            adminActionId: actionId, fraudFlagId: flag } });
          done.collection_loss_kg = gramsToKg(lossG);
        }
      }
    }
    return done;
  }

  /** Holds stay while a deal-affecting dispute is active or resolved-in-appeal-window; released when none remains (§9.7 (d)). */
  async releaseHolds(tx: Tx, d: Dispute, req?: AppRequest) {
    let dealId: string | null = null;
    if (d.subjectType === 'deal') dealId = d.subjectId;
    if (d.subjectType === 'commission') dealId = (await tx.commissionObligation.findUnique({ where: { id: d.subjectId } }))?.dealId ?? null;
    if (!dealId) return;
    const remaining = await tx.dispute.findMany({ where: { OR: [{ subjectType: 'deal', subjectId: dealId },
      { subjectType: 'commission', subjectId: { in: (await tx.commissionObligation.findMany({ where: { dealId }, select: { id: true } })).map((o) => o.id) } }],
      status: { in: [...ACTIVE_DISPUTE, 'resolved'] } } });
    const dealAffecting = remaining.some((x) => x.subjectType === 'deal' && DEAL_AFFECTING.includes(x.category));
    if (!dealAffecting) {
      const deal = await tx.dealPass.findUniqueOrThrow({ where: { id: dealId } });
      if (deal.disputeHold) {
        await tx.dealPass.update({ where: { id: dealId }, data: { disputeHold: false } });
        await this.audit.write(tx, { action: 'deal.hold_released', resourceType: 'deal', resourceId: dealId, after: { dispute_id: d.id } }, req);
      }
      for (const side of ['buyer', 'seller']) {
        const sideDispute = remaining.some((x) => COMMISSION_CATEGORIES.includes(x.category) && x.affectedSides.includes(side));
        if (!sideDispute) await tx.commissionObligation.updateMany({ where: { dealId, side, disputeHold: true }, data: { disputeHold: false } });
      }
    }
  }

  // ───────── jobs (flags only; AUD-03) ─────────

  /** Hourly: SLA breach (escalation), evidence overdue (P-05), party response missed (P-04: lift that party's hold). Never decides. */
  async runDeadlines(now: Date) {
    const out = { sla_breached: 0, evidence_overdue: 0, response_missed: 0 };
    const sla = await this.prisma.dispute.findMany({ where: { status: { in: ['open', 'under_review', 'awaiting_party', 'determination_pending'] }, slaDueAt: { lt: now },
      slaBreachedAt: null } });
    for (const d of sla) {
      await this.prisma.$transaction(async (tx) => {
        const r = await tx.dispute.updateMany({ where: { id: d.id, slaBreachedAt: null }, data: { slaBreachedAt: now } });
        if (r.count !== 1) return;
        await raiseFlag(tx, this.audit, { ruleCode: 'dispute_sla_breached', severity: 'medium', resourceType: 'dispute', resourceId: d.id, orgId: null,
          details: { sla_due_at: d.slaDueAt.toISOString(), status: d.status, escalate_to: 'super_admin' } });
        await this.audit.write(tx, { action: 'dispute.sla_breached', resourceType: 'dispute', resourceId: d.id, after: { status: d.status }, actorUserId: null });
        await this.notifyStaff(tx, d, 'dispute_sla_breached', { status: d.status.replace(/_/g, ' ') });
        out.sla_breached++;
      });
    }
    const ev = await this.prisma.dispute.findMany({ where: { status: { in: ['open', 'under_review', 'awaiting_party'] }, evidenceDueAt: { lt: now },
      evidenceOverdueAt: null, category: { in: ['quantity', 'quality'] } } });
    for (const d of ev) {
      const files = await this.prisma.disputeEvidence.count({ where: { disputeId: d.id, fileId: { not: null }, orgId: { not: null } } });
      if (files > 0 || d.evidenceRefs.length > 0) continue;
      await this.prisma.$transaction(async (tx) => {
        const r = await tx.dispute.updateMany({ where: { id: d.id, evidenceOverdueAt: null }, data: { evidenceOverdueAt: now } });
        if (r.count === 1) {
          await this.audit.write(tx, { action: 'dispute.evidence_overdue', resourceType: 'dispute', resourceId: d.id, after: { status: d.status }, actorUserId: null });
          out.evidence_overdue++;
        }
      });
    }
    const missed = await this.prisma.dispute.findMany({ where: { status: 'awaiting_party', partyResponseDueAt: { lt: now }, partyResponseMissedAt: null,
      requestedFromOrgId: { not: null } } });
    for (const d of missed) {
      await this.prisma.$transaction(async (tx) => {
        const r = await tx.dispute.updateMany({ where: { id: d.id, status: 'awaiting_party', partyResponseMissedAt: null }, data: { partyResponseMissedAt: now } });
        if (r.count !== 1) return;
        // §11.18 SLA row: the hold on THAT party's obligation is lifted (overdue handling resumes). Nothing else changes.
        if (d.subjectType === 'deal') {
          await tx.commissionObligation.updateMany({ where: { dealId: d.subjectId, obligorOrgId: d.requestedFromOrgId!, disputeHold: true }, data: { disputeHold: false } });
        }
        await this.audit.write(tx, { action: 'dispute.party_response_missed', resourceType: 'dispute', resourceId: d.id,
          after: { org_id: d.requestedFromOrgId }, actorUserId: null });
        out.response_missed++;
      });
    }
    return out;
  }

  /** Hourly: resolved disputes whose B10 appeal window passed with no appeal close, and holds are released (§11.18). */
  async runClose(now: Date) {
    const due = await this.prisma.dispute.findMany({ where: { status: 'resolved', appealDeadline: { lt: now } } });
    let closed = 0;
    for (const d of due) {
      await this.prisma.$transaction(async (tx) => {
        const fresh = await this.lock(tx, d.id);
        if (fresh.status !== 'resolved') return;
        const u = await this.move(tx, fresh, 'close', { closedAt: now }, undefined, { reason: 'appeal window passed' }, null);
        await this.releaseHolds(tx, u);
        closed++;
      });
    }
    return { closed };
  }
}
