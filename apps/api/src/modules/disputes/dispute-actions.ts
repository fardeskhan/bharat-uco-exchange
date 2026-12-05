import { Injectable, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { AppError, Errors } from '../../platform/errors';
import type { Tx } from '../../platform/prisma.service';
import { ActionRegistry, StaleActionError } from '../admin/actions/action-registry';
import { EligibilityService } from '../admin/actions/eligibility.service';
import { SettingsService } from '../settings/settings.service';
import { COMMISSION_CATEGORIES, DisputesService, Effects, istDay, OUTCOMES, Outcome } from './disputes.service';

// M6 maker-checker actions (v3.2 §5.4):
// - "Dispute resolution, any outcome": maker Compliance (Finance for commission disputes); checker Super Admin, Independent
//   Reviewer or a second Compliance user; members of any party, declared conflicts and the maker are excluded. The effects
//   (determination and ledger, collection correction and inventory, settlement) execute in the approval transaction.
// - "Appeal decision": Super Admin or Independent Reviewer who was neither maker nor checker of the decision under appeal.
//   DEC-M6-1 (pending formal COSMY Group approval): the decision is recorded as maker-checker — an uninvolved Super Admin proposes it
//   and an uninvolved Independent Reviewer (never a maker, by its seeded definition) or a second uninvolved Super Admin confirms it. §5.4 lists no maker; the database requires an admin action
//   for an appeal_outcome determination, and the second person is an added control, not a relaxation.

const uuid = z.string().uuid();
const kg = z.string().regex(/^\d{1,11}(\.\d{1,3})?$/);
const EffectsSchema = z.object({
  determination: z.object({ final_qty_kg: kg, dispatched_qty_kg: kg.nullable().optional(), received_qty_kg: kg.nullable().optional() }).strict().nullable().optional(),
  quality_outcome: z.enum(['accepted', 'adjusted', 'rejected']).nullable().optional(),
  corrected_qty_kg: kg.nullable().optional(),
  cross_lot: z.object({ lot_id: uuid, reason: z.string().trim().min(5).max(500), inspection_evidence_ref: uuid.nullable().optional() }).strict().nullable().optional(),
  settlement_resolution: z.enum(['confirm', 'void']).nullable().optional(),
}).strict();
const Resolve = z.object({ dispute_id: uuid, outcome: z.enum(OUTCOMES), rationale: z.string().trim().min(10).max(4000),
  evidence_refs: z.array(uuid).max(50).default([]), effects: EffectsSchema.default({}) }).strict();
const AppealDecide = z.object({ dispute_id: uuid, decision: z.enum(['upheld_original', 'changed']), outcome: z.enum(OUTCOMES).optional(),
  rationale: z.string().trim().min(10).max(4000), evidence_refs: z.array(uuid).max(50).default([]), effects: EffectsSchema.default({}),
  excluded_user_ids: z.array(uuid).max(10).optional() }).strict();

const CHECKERS = ['super_admin', 'independent_reviewer', 'compliance'];
const APPEAL_DECIDERS = ['super_admin', 'independent_reviewer'];

@Injectable()
export class DisputeActions implements OnModuleInit {
  constructor(private readonly registry: ActionRegistry, private readonly disputes: DisputesService, private readonly eligibility: EligibilityService,
    private readonly settings: SettingsService) {}

  private parties = async (disputeId: string, tx: Tx) => {
    const d = await tx.dispute.findUnique({ where: { id: disputeId } });
    return d ? this.disputes.partiesOf(tx, d) : [];
  };

  private async stale<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof AppError && e.status < 500 && !(e instanceof StaleActionError)) throw new StaleActionError(`${e.code}: ${e.message}`);
      throw e;
    }
  }

  onModuleInit(): void {
    this.registry.register<z.infer<typeof Resolve>>({ type: 'dispute.resolve', targetType: 'dispute',
      description: 'Resolve a dispute (the effects execute on approval)', makerRoles: () => ['compliance', 'finance'], checkerRoles: CHECKERS,
      makerCheck: async (p, makerId, tx) => {
        const d = await tx.dispute.findUnique({ where: { id: p.dispute_id } });
        if (!d) return false;
        try { await this.disputes.assertReviewer(tx, d, makerId); return true; } catch { return false; }
      },
      parse: (p) => Resolve.parse(p), targetId: (p) => p.dispute_id, partyOrgIds: (p, tx) => this.parties(p.dispute_id, tx),
      prepare: async (p, makerId, tx) => {
        const d = await this.disputes.lock(tx, p.dispute_id);
        if (d.status !== 'under_review') throw new AppError(409, 'INVALID_STATE_TRANSITION', `A resolution is proposed on a dispute under review (it is ${d.status}).`);
        if (COMMISSION_CATEGORIES.includes(d.category) && p.outcome === 'voided') {
          throw Errors.business('NO_EFFECTS_ON_COMMISSION', 'A commission dispute never voids the deal; Finance documents money with a commission correction.');
        }
        await this.disputes.checkProposal(tx, d, p.outcome as Outcome, p.effects as Effects, p.evidence_refs);
        await this.disputes.move(tx, d, 'propose', {}, undefined, { outcome: p.outcome }, makerId);
        return p;
      },
      execute: async (ctx, p) => {
        const d = await this.disputes.lock(ctx.tx, p.dispute_id);
        if (d.status !== 'determination_pending') throw new StaleActionError(`The dispute is ${d.status}.`);
        await this.stale(() => this.disputes.checkProposal(ctx.tx, d, p.outcome as Outcome, p.effects as Effects, p.evidence_refs));
        const done = await this.stale(() => this.disputes.execute(ctx.tx, d, p.outcome as Outcome, p.effects as Effects, p.rationale, p.evidence_refs,
          ctx.action.id, ctx.checkerId, ctx.req));
        const now = new Date();
        const days = await this.settings.getInt('appeal_window_days', now, ctx.tx); // B10, stamped on the dispute
        const u = await this.disputes.move(ctx.tx, d, 'resolve', { outcome: p.outcome, outcomeRationale: p.rationale, resolvedAt: now,
          appealDeadline: new Date(now.getTime() + days * 86400_000), adminActionId: ctx.action.id,
          resolution: { outcome: p.outcome, effects: p.effects, evidence_refs: p.evidence_refs, done } as object }, ctx.req, { outcome: p.outcome, done });
        await this.disputes.notify(ctx.tx, u, 'dispute_resolved', { outcome: p.outcome.replace(/_/g, ' '), appeal_deadline: istDay(u.appealDeadline!) }, undefined, ctx.req);
        return { dispute_id: u.id, status: u.status, outcome: u.outcome, appeal_deadline: u.appealDeadline, done };
      },
      onReject: async (ctx, p) => {
        const d = await this.disputes.lock(ctx.tx, p.dispute_id);
        if (d.status === 'determination_pending') await this.disputes.move(ctx.tx, d, 'return', {}, ctx.req, { reason: 'checker returned the proposal' });
      },
    });

    this.registry.register<z.infer<typeof AppealDecide>>({ type: 'dispute.appeal_decide', targetType: 'dispute',
      description: 'Decide the appeals on a dispute resolution (uninvolved Super Admin or Independent Reviewer)', makerRoles: () => ['super_admin'],
      checkerRoles: APPEAL_DECIDERS,
      makerCheck: async (p, makerId, tx) => {
        // The Independent Reviewer role is never a maker (seeded "checker and appeal decider of last resort"): it confirms.
        const roles = await this.eligibility.activeRoleCodes(makerId, tx);
        if (!roles.includes('super_admin')) return false;
        const d = await tx.dispute.findUnique({ where: { id: p.dispute_id } });
        if (!d?.adminActionId) return false;
        const orig = await tx.adminAction.findUnique({ where: { id: d.adminActionId } });
        if (!orig || [orig.makerId, orig.checkerId, orig.directorId].includes(makerId)) return false; // B10: not involved before
        const parties = await this.disputes.partiesOf(tx, d);
        return (await tx.organizationMember.count({ where: { userId: makerId, orgId: { in: parties } } })) === 0;
      },
      parse: (p) => AppealDecide.parse(p), targetId: (p) => p.dispute_id, partyOrgIds: (p, tx) => this.parties(p.dispute_id, tx),
      excludedUserIds: (p) => p.excluded_user_ids ?? [],
      prepare: async (p, _makerId, tx) => {
        const d = await this.disputes.lock(tx, p.dispute_id);
        if (d.status !== 'appealed') throw new AppError(409, 'INVALID_STATE_TRANSITION', `Only an appealed dispute is decided (it is ${d.status}).`);
        if (await tx.adminAction.count({ where: { actionType: 'dispute.appeal_decide', targetId: d.id, status: { in: ['pending', 'escalated', 'external_review_required'] } } })) {
          throw new AppError(409, 'DECISION_PENDING', 'An appeal decision is already waiting for approval.');
        }
        if (p.decision === 'changed') {
          if (!p.outcome) throw Errors.validation({ outcome: 'Required when the decision changes the outcome' });
          await this.disputes.checkProposal(tx, d, p.outcome as Outcome, p.effects as Effects, p.evidence_refs, true);
        }
        const orig = await tx.adminAction.findUniqueOrThrow({ where: { id: d.adminActionId! } });
        return { ...p, excluded_user_ids: [orig.makerId, ...(orig.checkerId ? [orig.checkerId] : []), ...(orig.directorId ? [orig.directorId] : [])] };
      },
      execute: async (ctx, p) => {
        const d = await this.disputes.lock(ctx.tx, p.dispute_id);
        if (d.status !== 'appealed') throw new StaleActionError(`The dispute is ${d.status}.`);
        let done: Record<string, unknown> = {};
        if (p.decision === 'changed') {
          done = await this.stale(() => this.disputes.execute(ctx.tx, d, p.outcome as Outcome, p.effects as Effects, p.rationale, p.evidence_refs,
            ctx.action.id, ctx.checkerId, ctx.req, true));
        }
        const now = new Date();
        const r = await ctx.tx.disputeAppeal.updateMany({ where: { disputeId: d.id, decidedAt: null }, data: { decision: p.decision, decidedBy: ctx.action.makerId,
          decidedAt: now, newAdminActionId: ctx.action.id } });
        const u = await this.disputes.move(ctx.tx, d, 'decide_appeal', { closedAt: now, ...(p.decision === 'changed'
          ? { outcome: p.outcome, outcomeRationale: p.rationale, resolution: { ...(d.resolution as object ?? {}), appeal: { outcome: p.outcome, effects: p.effects, done } } as object }
          : {}) }, ctx.req, { decision: p.decision, appeals_decided: r.count, done });
        await this.disputes.releaseHolds(ctx.tx, u, ctx.req);
        await this.disputes.notify(ctx.tx, u, 'dispute_appeal_decided', { decision: p.decision === 'changed' ? `outcome changed to ${p.outcome}` : 'original outcome upheld' },
          undefined, ctx.req);
        return { dispute_id: u.id, status: u.status, decision: p.decision, outcome: u.outcome, done };
      },
    });
  }
}
