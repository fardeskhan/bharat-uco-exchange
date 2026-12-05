import { Injectable, Logger } from '@nestjs/common';
import type { AdminAction, Prisma } from '@ucoex/database';
import { ADMIN_ACTION_LIFECYCLE, InvalidTransitionError, transition } from '@ucoex/shared';
import { AuditService } from '../../../platform/audit.service';
import { AppError, Errors } from '../../../platform/errors';
import { MailService } from '../../../platform/mail.service';
import { PrismaService, Tx } from '../../../platform/prisma.service';
import type { AppRequest } from '../../../platform/request';
import { ReauthService } from '../../identity/reauth.service';
import { SettingsService } from '../../settings/settings.service';
import { ActionRegistry, DirectorCheck, StaleActionError } from './action-registry';
import { EligibilityService } from './eligibility.service';

type Status = (typeof ADMIN_ACTION_LIFECYCLE.states)[number];
const OPEN: Status[] = ['pending', 'escalated', 'external_review_required'];

export function viewAction(a: AdminAction) {
  return {
    id: a.id,
    action_type: a.actionType,
    target_type: a.targetType,
    target_id: a.targetId,
    payload: a.payload,
    reason: a.reason,
    status: a.status,
    maker_id: a.makerId,
    maker_at: a.makerAt,
    checker_id: a.checkerId,
    checker_at: a.checkerAt,
    director_id: a.directorId,
    director_at: a.directorAt,
    awaiting_director: Boolean(a.checkerId && !a.executedAt && OPEN.includes(a.status as Status)),
    eligible_approver_ids: a.eligibleApproverIds,
    escalated_at: a.escalatedAt,
    executed_at: a.executedAt,
    gross_total_tested: a.grossTotalTested?.toString() ?? null,
    threshold_applied: a.thresholdApplied?.toString() ?? null,
  };
}

function nextStatus(from: string, event: Parameters<typeof transition>[2]): Status {
  return transition(ADMIN_ACTION_LIFECYCLE, from as Status, event as never).to;
}

/** Maker-checker engine (v3.2 §5.4–§5.7, §11.19). No bypass: an ineligible decision is refused, never relaxed. */
@Injectable()
export class AdminActionsService {
  private readonly log = new Logger('AdminActions');

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ActionRegistry,
    private readonly eligibility: EligibilityService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly mail: MailService,
    private readonly reauth: ReauthService,
  ) {}

  // ───────── propose (maker) ─────────

  async propose(type: string, rawPayload: unknown, reason: string, makerId: string, req?: AppRequest) {
    const def = this.registry.get(type);
    let payload: unknown;
    try {
      payload = def.parse(rawPayload);
    } catch {
      throw Errors.validation();
    }
    if (!reason || reason.trim().length < 5) throw Errors.business('REASON_REQUIRED', 'A reason of at least 5 characters is required.');
    const action = await this.prisma.$transaction(async (tx) => {
      const mayPropose = def.makerCheck ? await def.makerCheck(payload, makerId, tx)
        : (await this.eligibility.activeRoleCodes(makerId, tx)).some((r) => def.makerRoles(payload).includes(r));
      if (!mayPropose) {
        throw Errors.forbidden('Your role cannot propose this action.');
      }
      if (def.prepare) payload = await def.prepare(payload, makerId, tx); // IMPL-29: target created atomically with its action
      if (def.validate) {
        try {
          await def.validate(payload, tx);
        } catch (e) {
          if (e instanceof InvalidTransitionError) throw new AppError(409, 'INVALID_STATE_TRANSITION', e.message);
          throw e;
        }
      }
      const party = await def.partyOrgIds(payload, tx);
      const excluded = [makerId, ...(def.excludedUserIds?.(payload) ?? [])];
      const eligible = await this.eligibility.eligibleCheckers(def.checkerRoles, party, excluded, tx);
      const status: Status = eligible.length > 0 ? 'pending' : 'external_review_required';
      const a = await tx.adminAction.create({
        data: { actionType: type, targetType: def.targetType, targetId: def.targetId(payload), payload: payload as Prisma.InputJsonValue,
          reason: reason.trim(), makerId, eligibleApproverIds: eligible, status },
      });
      await this.audit.write(tx, { action: 'admin_action.created', resourceType: 'admin_action', resourceId: a.id,
        after: viewAction(a), reason: a.reason, makerCheckerId: a.id }, req);
      if (status === 'external_review_required') {
        await this.audit.write(tx, { action: 'admin_action.external_review_required', resourceType: 'admin_action', resourceId: a.id,
          reason: 'No eligible approver exists (§5.7)', makerCheckerId: a.id }, req);
      }
      return a;
    });
    return viewAction(action);
  }

  // ───────── approve (checker, then Director where required) ─────────

  async approve(id: string, approverId: string, reauth: { password?: string; totp_code?: string }, req?: AppRequest) {
    await this.reauth.verify(approverId, reauth.password, reauth.totp_code, req);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const a = await this.lock(tx, id);
        const to = nextStatus(a.status, 'approve');
        const def = this.registry.get(a.actionType);
        const payload = def.parse(a.payload);
        const party = await def.partyOrgIds(payload, tx);
        const excluded = [a.makerId, ...(def.excludedUserIds?.(payload) ?? [])];

        let checkerId = a.checkerId;
        let directorId: string | null = null;
        if (!checkerId) {
          await this.eligibility.assertMayDecide(approverId, def.checkerRoles, party, excluded, tx);
          checkerId = approverId;
        } else {
          // Checker already approved; this decision is the Director's (a third, different person, §5.4).
          await this.eligibility.assertMayDecide(approverId, ['director'], party, [...excluded, checkerId], tx);
          directorId = approverId;
        }

        const ctx = { tx, action: a, checkerId, directorId, req };
        let dc: DirectorCheck | null = null;
        if (def.directorCheck) {
          dc = await def.directorCheck(ctx, payload); // computed under the target lock (§5.4, AUD-07)
          if (dc.grossTotal > dc.threshold && !directorId) {
            const directors = await this.eligibility.eligibleCheckers(['director'], party, [...excluded, checkerId], tx);
            const updated = await tx.adminAction.update({ where: { id }, data: { checkerId, checkerAt: new Date(), eligibleApproverIds: directors } });
            await this.audit.write(tx, { action: 'admin_action.awaiting_director', resourceType: 'admin_action', resourceId: id,
              after: { gross_total: dc.grossTotal.toString(), threshold: dc.threshold.toString() }, makerCheckerId: id }, req);
            return { ...viewAction(updated), result: null };
          }
        }

        const result = await def.execute(ctx, payload);
        const now = new Date();
        const updated = await tx.adminAction.update({
          where: { id },
          data: { status: to, checkerId, checkerAt: a.checkerAt ?? now, directorId, directorAt: directorId ? now : null,
            executedAt: now, grossTotalTested: dc?.grossTotal ?? null, thresholdApplied: dc?.threshold ?? null },
        });
        await this.audit.write(tx, { action: 'admin_action.approved', resourceType: 'admin_action', resourceId: id,
          before: { status: a.status }, after: { status: to, checker_id: checkerId, director_id: directorId }, makerCheckerId: id }, req);
        await this.audit.write(tx, { action: 'admin_action.executed', resourceType: a.targetType, resourceId: a.targetId,
          after: { action_type: a.actionType, gross_total_tested: dc?.grossTotal ?? null, threshold_applied: dc?.threshold ?? null },
          makerCheckerId: id }, req);
        return { ...viewAction(updated), result: result ?? null };
      });
    } catch (e) {
      if (e instanceof StaleActionError) {
        await this.markStale(id, e.message, req);
        throw new AppError(409, 'STALE_ACTION', e.message);
      }
      if (e instanceof InvalidTransitionError) throw new AppError(409, 'INVALID_STATE_TRANSITION', 'This action can no longer be decided.');
      throw e;
    }
  }

  // ───────── reject ─────────

  /** SVC-09 (§13.12): a rejection is a checker decision and needs the same 2FA re-authentication as an approval. */
  async reject(id: string, approverId: string, reason: string, reauth: { password?: string; totp_code?: string }, req?: AppRequest) {
    if (!reason || reason.trim().length < 5) throw Errors.business('REASON_REQUIRED', 'A reason of at least 5 characters is required.');
    await this.reauth.verify(approverId, reauth.password, reauth.totp_code, req);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const a = await this.lock(tx, id);
        const to = nextStatus(a.status, 'reject');
        const def = this.registry.get(a.actionType);
        const payload = def.parse(a.payload);
        const party = await def.partyOrgIds(payload, tx);
        const excluded = [a.makerId, ...(def.excludedUserIds?.(payload) ?? [])];
        const awaitingDirector = Boolean(a.checkerId);
        await this.eligibility.assertMayDecide(approverId, awaitingDirector ? ['director'] : def.checkerRoles, party,
          awaitingDirector ? [...excluded, a.checkerId!] : excluded, tx);
        const updated = await tx.adminAction.update({
          where: { id },
          data: { status: to, ...(awaitingDirector ? {} : { checkerId: approverId, checkerAt: new Date() }) },
        });
        if (def.onReject) await def.onReject({ tx, action: a, checkerId: approverId, directorId: null, req }, payload);
        await this.audit.write(tx, { action: 'admin_action.rejected', resourceType: 'admin_action', resourceId: id,
          before: { status: a.status }, after: { status: to, decided_by: approverId }, reason: reason.trim(), makerCheckerId: id }, req);
        return viewAction(updated);
      });
    } catch (e) {
      if (e instanceof InvalidTransitionError) throw new AppError(409, 'INVALID_STATE_TRANSITION', 'This action can no longer be decided.');
      throw e;
    }
  }

  // ───────── reads ─────────

  async inbox(userId: string) {
    const rows = await this.prisma.adminAction.findMany({
      where: { status: { in: OPEN }, eligibleApproverIds: { has: userId }, makerId: { not: userId } },
      orderBy: { makerAt: 'asc' },
    });
    return rows.map(viewAction);
  }

  async queue(statuses: string[]) {
    const rows = await this.prisma.adminAction.findMany({ where: { status: { in: statuses } }, orderBy: { makerAt: 'asc' } });
    return rows.map(viewAction);
  }

  async mine(userId: string) {
    const rows = await this.prisma.adminAction.findMany({ where: { makerId: userId }, orderBy: { makerAt: 'desc' }, take: 100 });
    return rows.map(viewAction);
  }

  async getVisible(id: string, userId: string, roles: string[]) {
    const a = await this.prisma.adminAction.findUnique({ where: { id } });
    // Independent Reviewer and Director see only actions they're asked to decide (§5.8); unrelated staff get 404.
    if (!a || !(a.makerId === userId || a.eligibleApproverIds.includes(userId) || roles.includes('super_admin'))) throw Errors.notFound();
    return viewAction(a);
  }

  // ───────── escalation, expiry, external review (P-07, §5.7, §11.19) — run hourly by the worker ─────────

  async runEscalation(now: Date = new Date()): Promise<{ escalated: number; expired: number; external: number; refreshed: number }> {
    const escalationHours = await this.settings.getInt('admin_action_escalation_hours', now);
    const expiryDays = await this.settings.getInt('admin_action_expiry_days', now);
    const open = await this.prisma.adminAction.findMany({ where: { status: { in: OPEN } }, select: { id: true } });
    const counts = { escalated: 0, expired: 0, external: 0, refreshed: 0 };

    for (const { id } of open) {
      let assigned: string[] = [];
      const notify = await this.prisma.$transaction(async (tx) => {
        const a = await this.lock(tx, id);
        if (!OPEN.includes(a.status as Status)) return null;
        const before = a.eligibleApproverIds;
        const def = this.registry.get(a.actionType);
        const payload = def.parse(a.payload);
        const party = await def.partyOrgIds(payload, tx);
        const excluded = [a.makerId, ...(def.excludedUserIds?.(payload) ?? [])];
        const eligible = a.checkerId
          ? await this.eligibility.eligibleCheckers(['director'], party, [...excluded, a.checkerId], tx)
          : await this.eligibility.eligibleCheckers(def.checkerRoles, party, excluded, tx);
        await tx.adminAction.update({ where: { id }, data: { eligibleApproverIds: eligible } });
        counts.refreshed++;
        // SVC-08: a reviewer who becomes eligible on an escalated or external-review action (e.g. an appointed temporary Independent
        // Reviewer) is told once eligibility is recorded, because only now can they open it (§5.8).
        if (a.status === 'escalated' || a.status === 'external_review_required') assigned = eligible.filter((u) => !before.includes(u));

        if (eligible.length === 0 && a.status !== 'external_review_required') {
          const to = nextStatus(a.status, 'require_external_review');
          await tx.adminAction.update({ where: { id }, data: { status: to } });
          await this.audit.write(tx, { action: 'admin_action.external_review_required', resourceType: 'admin_action', resourceId: id,
            before: { status: a.status }, after: { status: to }, reason: 'No eligible approver exists (§5.7)', makerCheckerId: id });
          counts.external++;
          return { id, kind: 'external_review_required', eligible };
        }
        if (a.status === 'pending' && a.makerAt.getTime() <= now.getTime() - escalationHours * 3600_000) {
          const to = nextStatus(a.status, 'escalate');
          await tx.adminAction.update({ where: { id }, data: { status: to, escalatedAt: now } });
          await this.audit.write(tx, { action: 'admin_action.escalated', resourceType: 'admin_action', resourceId: id,
            before: { status: a.status }, after: { status: to }, reason: `${escalationHours}h without a decision (P-07)`, makerCheckerId: id });
          counts.escalated++;
          return { id, kind: 'escalated', eligible };
        }
        if (a.status === 'escalated' && a.escalatedAt && a.escalatedAt.getTime() <= now.getTime() - expiryDays * 86400_000) {
          const to = nextStatus(a.status, 'expire');
          await tx.adminAction.update({ where: { id }, data: { status: to } });
          await this.audit.write(tx, { action: 'admin_action.expired', resourceType: 'admin_action', resourceId: id,
            before: { status: a.status }, after: { status: to }, reason: `${expiryDays} days escalated (P-07); record unchanged, maker may re-propose`,
            makerCheckerId: id });
          counts.expired++;
        }
        return null;
      });
      if (notify) await this.notifyEscalation(notify.id, notify.kind, notify.eligible);
      if (assigned.length) await this.notifyAssigned(id, assigned);
    }
    return counts;
  }

  /**
   * §5.7 as narrowed by SVC-08 (approved option 3, 23–28 Nov 2026): Super Admins, who see the global queue, and the Independent
   * Reviewers eligible for this action are told, with the list of eligible-but-unavailable people. An Independent Reviewer who cannot
   * open the action (§5.8) is not notified about it.
   */
  private async notifyEscalation(actionId: string, kind: string, eligible: string[]): Promise<void> {
    const superAdmins = await this.eligibility.usersWithAnyRole(['super_admin']);
    const reviewers = await this.eligibility.usersWithAnyRole(['independent_reviewer']);
    const recipients = [...new Set([...superAdmins, ...reviewers.filter((u) => eligible.includes(u))])];
    const users = await this.prisma.user.findMany({ where: { id: { in: [...recipients, ...eligible] } } });
    const names = users.filter((u) => eligible.includes(u.id)).map((u) => u.name).join(', ') || 'nobody';
    for (const u of users.filter((x) => recipients.includes(x.id))) {
      await this.mail.send({ to: u.email, template: `admin_action_${kind}`, data: { action_id: actionId, eligible_unavailable: names } });
    }
  }

  /** SVC-08: tell newly eligible reviewers that an escalated / external-review action now waits for their decision. */
  private async notifyAssigned(actionId: string, userIds: string[]): Promise<void> {
    const users = await this.prisma.user.findMany({ where: { id: { in: userIds } } });
    for (const u of users) await this.mail.send({ to: u.email, template: 'admin_action_assigned', data: { action_id: actionId } });
  }

  // ───────── helpers ─────────

  private async lock(tx: Tx, id: string): Promise<AdminAction> {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM admin_actions WHERE id = ${id}::uuid FOR UPDATE`;
    if (rows.length === 0) throw Errors.notFound();
    return tx.adminAction.findUniqueOrThrow({ where: { id } });
  }

  private async markStale(id: string, why: string, req?: AppRequest): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const a = await this.lock(tx, id);
      if (a.status !== 'pending' && a.status !== 'escalated') return;
      await tx.adminAction.update({ where: { id }, data: { status: nextStatus(a.status, 'mark_stale') } });
      await this.audit.write(tx, { action: 'admin_action.stale', resourceType: 'admin_action', resourceId: id,
        before: { status: a.status }, after: { status: 'stale' }, reason: why, makerCheckerId: id }, req);
    });
    this.log.warn(`admin action ${id} marked stale: ${why}`);
  }
}
