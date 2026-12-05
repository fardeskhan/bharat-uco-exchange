import { Injectable, OnModuleInit } from '@nestjs/common';
import type { Prisma } from '@ucoex/database';
import { z } from 'zod';
import { AuditService } from '../../platform/audit.service';
import { Errors } from '../../platform/errors';
import { ActionRegistry, StaleActionError } from '../admin/actions/action-registry';
import { VerificationService } from './verification.service';

const Revoke = z.object({ org_id: z.string().uuid() }).strict();
const InternalUnit = z.object({ org_id: z.string().uuid(), value: z.boolean(), corp01_evidence_ref: z.string().trim().min(3).max(500) }).strict();
const ChecklistItem = z.object({
  code: z.string().regex(/^[a-z0-9_]{2,40}$/),
  label: z.string().min(3).max(200),
  doc_type: z.string().regex(/^[a-z0-9_]{2,60}$/).nullable(),
  required: z.enum(['always', 'if_gstin', 'optional']),
  portal_check: z.boolean(),
}).strict();
const ChecklistActivate = z.object({
  org_type: z.enum(['generator', 'aggregator', 'buyer']),
  items: z.array(ChecklistItem).min(1).max(40),
  counsel_ref: z.string().trim().min(3).max(500), // §13.12: counsel_ref required to activate (B14/B15)
}).strict();

/** Organization-related maker-checker actions (§5.4 rows). */
@Injectable()
export class OrgActions implements OnModuleInit {
  constructor(private readonly registry: ActionRegistry, private readonly verification: VerificationService, private readonly audit: AuditService) {}

  onModuleInit(): void {
    // §5.4 "Revoke org verification": Compliance maker; Super Admin or Independent Reviewer checker; exclusions incl. org members.
    this.registry.register<z.infer<typeof Revoke>>({
      type: 'org.revoke_verification',
      targetType: 'organization',
      description: 'Revoke an organization verification',
      makerRoles: () => ['compliance'],
      checkerRoles: ['super_admin', 'independent_reviewer'],
      parse: (p) => Revoke.parse(p),
      targetId: (p) => p.org_id,
      partyOrgIds: async (p) => [p.org_id],
      validate: async (p, tx) => {
        const org = await tx.organization.findUnique({ where: { id: p.org_id } });
        if (!org) throw Errors.notFound();
        if (org.verificationStatus !== 'verified') throw Errors.conflict('INVALID_STATE_TRANSITION', 'Only a verified organization can be revoked.');
      },
      execute: async (ctx, p) => {
        const org = await ctx.tx.organization.findUniqueOrThrow({ where: { id: p.org_id } });
        if (org.verificationStatus !== 'verified') throw new StaleActionError(`Verification is now ${org.verificationStatus}.`);
        await this.verification.executeRevoke(ctx.tx, p.org_id, ctx.action.id, ctx.checkerId, ctx.action.reason, ctx.req);
        return { org_id: p.org_id, verification_status: 'revoked' };
      },
    });

    // §9.10 / B1: the internal-unit flag changes only by maker-checker backed by CORP-01 evidence; applies to obligations created afterwards.
    this.registry.register<z.infer<typeof InternalUnit>>({
      type: 'org.set_internal_unit',
      targetType: 'organization',
      description: 'Mark or unmark an org as a COSMY Group internal operating unit (CORP-01)',
      makerRoles: () => ['compliance', 'finance'],
      checkerRoles: ['super_admin', 'independent_reviewer'],
      parse: (p) => InternalUnit.parse(p),
      targetId: (p) => p.org_id,
      partyOrgIds: async (p) => [p.org_id],
      validate: async (p, tx) => {
        const org = await tx.organization.findUnique({ where: { id: p.org_id } });
        if (!org) throw Errors.notFound();
        if (org.orgType !== 'aggregator') throw Errors.business('ORG_TYPE_MISMATCH', 'Only an aggregator org (COSMY Aggregation) can be an internal unit.');
        if (org.isCosmyInternalUnit === p.value) throw Errors.conflict('NO_CHANGE', 'The flag already has this value.');
      },
      execute: async (ctx, p) => {
        const org = await ctx.tx.organization.findUniqueOrThrow({ where: { id: p.org_id } });
        if (org.isCosmyInternalUnit === p.value) throw new StaleActionError('The flag already has this value.');
        await ctx.tx.organization.update({ where: { id: p.org_id }, data: { isCosmyInternalUnit: p.value } });
        await this.audit.write(ctx.tx, { action: 'org.internal_unit_changed', resourceType: 'organization', resourceId: p.org_id,
          before: { is_cosmy_internal_unit: org.isCosmyInternalUnit }, after: { is_cosmy_internal_unit: p.value, corp01_evidence_ref: p.corp01_evidence_ref },
          reason: ctx.action.reason, makerCheckerId: ctx.action.id }, ctx.req);
        return { org_id: p.org_id, is_cosmy_internal_unit: p.value };
      },
    });

    // §5.4 "Verification checklist version activation": Compliance maker; Super Admin or Independent Reviewer checker.
    this.registry.register<z.infer<typeof ChecklistActivate>>({
      type: 'checklist.activate',
      targetType: 'verification_checklist',
      description: 'Activate a new verification checklist version',
      makerRoles: () => ['compliance'],
      checkerRoles: ['super_admin', 'independent_reviewer'],
      parse: (p) => ChecklistActivate.parse(p),
      targetId: (p) => p.org_type,
      partyOrgIds: async () => [],
      validate: async (p) => {
        const codes = new Set(p.items.map((i) => i.code));
        if (codes.size !== p.items.length) throw Errors.business('DUPLICATE_ITEM', 'Checklist item codes must be unique.');
      },
      execute: async (ctx, p) => {
        await ctx.tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'checklist:' + p.org_type}))`;
        const last = await ctx.tx.verificationChecklist.findFirst({ where: { orgType: p.org_type }, orderBy: { version: 'desc' } });
        await ctx.tx.verificationChecklist.updateMany({ where: { orgType: p.org_type, status: 'active' }, data: { status: 'retired' } });
        const c = await ctx.tx.verificationChecklist.create({ data: { orgType: p.org_type, version: (last?.version ?? 0) + 1,
          items: p.items as unknown as Prisma.InputJsonValue, status: 'active', counselRef: p.counsel_ref, counselConfirmedAt: new Date(),
          adminActionId: ctx.action.id, note: ctx.action.reason } });
        await this.audit.write(ctx.tx, { action: 'checklist.activated', resourceType: 'verification_checklist', resourceId: c.id,
          after: { org_type: p.org_type, version: c.version, counsel_ref: p.counsel_ref }, makerCheckerId: ctx.action.id }, ctx.req);
        return { checklist_id: c.id, version: c.version };
      },
    });
  }
}
