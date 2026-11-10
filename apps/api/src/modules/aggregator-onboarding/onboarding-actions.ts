import { Injectable, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../../platform/audit.service';
import { Errors } from '../../platform/errors';
import type { Tx } from '../../platform/prisma.service';
import { ActionRegistry, StaleActionError } from '../admin/actions/action-registry';
import { ApplicationsService } from './applications.service';
import { CapabilityService } from './capability.service';

const B13_MAX_FOUNDING_PARTNERS = 2; // B13: at most two named founding partners (COSMY Aggregation is not counted)
const B13_DUE_DAYS = 60;

const OrgOnly = z.object({ org_id: z.string().uuid() }).strict();
const AppOnly = z.object({ application_id: z.string().uuid() }).strict();

async function g3SignedAt(tx: Tx): Promise<Date | null> {
  const g3 = await tx.releaseGateSignoff.findFirst({ where: { gate: 'G3' }, orderBy: { signedAt: 'asc' } });
  return g3?.signedAt ?? null;
}

/** Aggregator onboarding maker-checker actions (§5.4 rows: aggregator approval / founding exception, capability, reapply block). */
@Injectable()
export class OnboardingActions implements OnModuleInit {
  constructor(private readonly registry: ActionRegistry, private readonly apps: ApplicationsService,
              private readonly capability: CapabilityService, private readonly audit: AuditService) {}

  onModuleInit(): void {
    // §5.4 "Aggregator approval / founding exception": Compliance maker; Super Admin or IR checker.
    // Exclusion "anyone holding a COSMY Aggregation membership when the applicant is COSMY Aggregation" is covered by
    // the party-org membership exclusion (the org itself is the party).
    this.registry.register<z.infer<typeof OrgOnly>>({
      type: 'aggregator.founding_exception',
      targetType: 'aggregator',
      description: 'Approve a B13 founding-aggregator exception',
      makerRoles: () => ['compliance'],
      checkerRoles: ['super_admin', 'independent_reviewer'],
      parse: (p) => OrgOnly.parse(p),
      targetId: (p) => p.org_id,
      partyOrgIds: async (p) => [p.org_id],
      validate: async (p, tx) => this.validateFounding(tx, p.org_id),
      execute: async (ctx, p) => {
        await ctx.tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('b13-founding'))`; // serialise the 2-partner cap
        await this.validateFounding(ctx.tx, p.org_id).catch((e) => { throw new StaleActionError((e as Error).message); });
        const g3 = await g3SignedAt(ctx.tx);
        await ctx.tx.aggregator.update({ where: { orgId: p.org_id }, data: { exceptionType: 'founding',
          certificateDueBy: g3 ? new Date(g3.getTime() + B13_DUE_DAYS * 86400_000) : null } });
        await this.audit.write(ctx.tx, { action: 'aggregator.founding_exception_granted', resourceType: 'aggregator', resourceId: p.org_id,
          reason: ctx.action.reason, makerCheckerId: ctx.action.id }, ctx.req);
        return { org_id: p.org_id, exception_type: 'founding' };
      },
    });

    // Application approval (§11.3 approval_pending → approved): writes the capability grant (CR6).
    this.registry.register<z.infer<typeof AppOnly>>({
      type: 'aggregator.approve',
      targetType: 'aggregator_application',
      description: 'Approve an aggregator application (capability grant)',
      makerRoles: () => ['compliance'],
      checkerRoles: ['super_admin', 'independent_reviewer'],
      parse: (p) => AppOnly.parse(p),
      targetId: (p) => p.application_id,
      partyOrgIds: async (p, tx) => [(await tx.aggregatorApplication.findUniqueOrThrow({ where: { id: p.application_id } })).orgId],
      execute: async (ctx, p) => {
        const a = await this.apps.lock(ctx.tx, p.application_id);
        if (a.status !== 'approval_pending') throw new StaleActionError(`The application is now ${a.status}.`);
        await this.apps.move(ctx.tx, a, 'approve', { decidedAt: new Date(), adminActionId: ctx.action.id }, ctx.req);
        const status = await this.capability.record(ctx.tx, { orgId: a.orgId, event: 'approve', reason: ctx.action.reason, actor: 'staff',
          makerId: ctx.action.makerId, checkerId: ctx.checkerId, adminActionId: ctx.action.id, applicationId: a.id }, ctx.req);
        return { application_id: a.id, capability_status: status };
      },
      onReject: async (ctx, p) => {
        const a = await this.apps.lock(ctx.tx, p.application_id);
        if (a.status === 'approval_pending') await this.apps.move(ctx.tx, a, 'return', {}, ctx.req, 'checker returned the recommendation');
      },
    });

    // Capability suspend / reinstate-from-suspended / revoke: maker-checker (§5.4, §13.12).
    for (const event of ['suspend', 'reinstate', 'revoke'] as const) {
      this.registry.register<z.infer<typeof OrgOnly>>({
        type: `aggregator.capability_${event}`,
        targetType: 'aggregator',
        description: `Capability ${event}`,
        makerRoles: () => ['compliance'],
        checkerRoles: ['super_admin', 'independent_reviewer'],
        parse: (p) => OrgOnly.parse(p),
        targetId: (p) => p.org_id,
        partyOrgIds: async (p) => [p.org_id],
        validate: async (p, tx) => {
          const agg = await tx.aggregator.findUnique({ where: { orgId: p.org_id } });
          if (!agg) throw Errors.notFound();
          if (event === 'reinstate' && agg.capabilityStatus !== 'suspended') {
            throw Errors.conflict('INVALID_STATE_TRANSITION', 'Only a suspended capability is reinstated by maker-checker; use the single-step reinstate from restricted.');
          }
        },
        execute: async (ctx, p) => {
          const status = await this.capability.record(ctx.tx, { orgId: p.org_id, event, reason: ctx.action.reason, actor: 'staff',
            makerId: ctx.action.makerId, checkerId: ctx.checkerId, adminActionId: ctx.action.id }, ctx.req);
          return { org_id: p.org_id, capability_status: status };
        },
      });
    }

    // P-16: clearing a fraud-related reapply block (§5.4 row added in v3.2).
    this.registry.register<z.infer<typeof AppOnly>>({
      type: 'aggapp.clear_reapply_block',
      targetType: 'aggregator_application',
      description: 'Clear a fraud-related reapply block',
      makerRoles: () => ['compliance'],
      checkerRoles: ['super_admin', 'independent_reviewer'],
      parse: (p) => AppOnly.parse(p),
      targetId: (p) => p.application_id,
      partyOrgIds: async (p, tx) => [(await tx.aggregatorApplication.findUniqueOrThrow({ where: { id: p.application_id } })).orgId],
      validate: async (p, tx) => {
        const a = await tx.aggregatorApplication.findUnique({ where: { id: p.application_id } });
        if (!a || !a.reapplyBlocked) throw Errors.business('NOT_BLOCKED', 'This application has no reapply block.');
      },
      execute: async (ctx, p) => {
        const a = await this.apps.lock(ctx.tx, p.application_id);
        if (!a.reapplyBlocked) throw new StaleActionError('The block was already cleared.');
        await ctx.tx.aggregatorApplication.update({ where: { id: a.id }, data: { reapplyBlocked: false, reapplyClearedAdminActionId: ctx.action.id } });
        await this.audit.write(ctx.tx, { action: 'aggapp.reapply_block_cleared', resourceType: 'aggregator_application', resourceId: a.id,
          reason: ctx.action.reason, makerCheckerId: ctx.action.id }, ctx.req);
        return { application_id: a.id, reapply_blocked: false };
      },
    });
  }

  private async validateFounding(tx: Tx, orgId: string): Promise<void> {
    const org = await tx.organization.findUnique({ where: { id: orgId }, include: { aggregator: true } });
    if (!org || org.orgType !== 'aggregator' || !org.aggregator) throw Errors.business('NOT_AN_AGGREGATOR', 'Founding exceptions apply to aggregator organizations.');
    if (org.verificationStatus !== 'verified') throw Errors.business('ORG_NOT_VERIFIED', 'The organization must be verified first.');
    if (org.aggregator.exceptionType === 'founding') throw Errors.conflict('ALREADY_GRANTED', 'This organization already has a founding exception.');
    if (!org.isCosmyInternalUnit) {
      const count = await tx.aggregator.count({ where: { exceptionType: 'founding', org: { isCosmyInternalUnit: false } } });
      if (count >= B13_MAX_FOUNDING_PARTNERS) {
        throw Errors.business('FOUNDING_LIMIT_REACHED', `At most ${B13_MAX_FOUNDING_PARTNERS} founding partners are allowed (B13).`);
      }
    }
  }
}
