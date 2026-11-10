import { Injectable } from '@nestjs/common';
import { CAPABILITY_LIFECYCLE, InvalidTransitionError, transition } from '@ucoex/shared';
import { AuditService } from '../../platform/audit.service';
import { AppError, Errors } from '../../platform/errors';
import { PrismaService, Tx } from '../../platform/prisma.service';
import type { AppRequest } from '../../platform/request';

type CapState = (typeof CAPABILITY_LIFECYCLE.states)[number];
type CapEvent = 'apply' | 'approve' | 'restrict' | 'suspend' | 'reinstate' | 'revoke';

export interface GrantInput {
  orgId: string;
  event: CapEvent;
  reason: string;
  actor: 'staff' | 'system';
  makerId?: string | null;
  checkerId?: string | null;
  adminActionId?: string | null;
  applicationId?: string | null;
}

/**
 * Aggregator capability (v3.2 §11.3): derived from the latest org_capability_grants row (🔒) and written ONLY here,
 * in the same transaction as the grant. Course payment or completion never grants it (CR6).
 */
@Injectable()
export class CapabilityService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async record(tx: Tx, g: GrantInput, req?: AppRequest): Promise<CapState> {
    await tx.$queryRaw`SELECT org_id FROM aggregators WHERE org_id = ${g.orgId}::uuid FOR UPDATE`;
    const agg = await tx.aggregator.findUnique({ where: { orgId: g.orgId } });
    if (!agg) throw Errors.business('NOT_AN_AGGREGATOR', 'This organization is not an aggregator.');
    let to: CapState;
    let audit: string;
    try {
      ({ to, audit } = transition(CAPABILITY_LIFECYCLE, agg.capabilityStatus as CapState, g.event as never));
    } catch (e) {
      if (e instanceof InvalidTransitionError) throw new AppError(409, 'INVALID_STATE_TRANSITION', e.message);
      throw e;
    }
    await tx.orgCapabilityGrant.create({ data: { orgId: g.orgId, capability: 'aggregator', action: g.event, resultingStatus: to,
      applicationId: g.applicationId ?? null, adminActionId: g.adminActionId ?? null, makerId: g.makerId ?? null, checkerId: g.checkerId ?? null,
      actor: g.actor, reason: g.reason } });
    await tx.aggregator.update({ where: { orgId: g.orgId }, data: { capabilityStatus: to,
      ...(g.event === 'approve' ? { approvedAt: new Date(), approvedApplicationId: g.applicationId ?? null } : {}) } });
    await this.audit.write(tx, { action: audit, resourceType: 'aggregator', resourceId: g.orgId, before: { capability_status: agg.capabilityStatus },
      after: { capability_status: to }, reason: g.reason, makerCheckerId: g.adminActionId ?? null,
      actorPlatformRole: g.actor === 'system' ? 'system' : undefined }, req);
    return to;
  }

  async history(orgId: string) {
    const rows = await this.prisma.orgCapabilityGrant.findMany({ where: { orgId }, orderBy: { at: 'asc' } });
    return rows.map((r) => ({ action: r.action, resulting_status: r.resultingStatus, actor: r.actor, reason: r.reason, maker_id: r.makerId,
      checker_id: r.checkerId, admin_action_id: r.adminActionId, application_id: r.applicationId, at: r.at }));
  }
}
