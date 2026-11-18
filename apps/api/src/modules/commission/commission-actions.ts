import { Injectable, OnModuleInit } from '@nestjs/common';
import { AuditService } from '../../platform/audit.service';
import { Errors } from '../../platform/errors';
import { ActionRegistry, StaleActionError } from '../admin/actions/action-registry';
import { CommissionRulesService, RULE_ACTIVATE_ACTION, RulePayload, RuleTerms } from './commission-rules.service';

/**
 * §5.4 "Commission rule activation": maker Finance; checker Super Admin or Independent Reviewer; the maker excluded (the engine
 * always excludes the maker). For an org-scoped rule, members of that org are excluded too (§5.5 party membership).
 * Proposal creates the rule as pending_approval in the same transaction (IMPL-29); approval activates it; rejection returns it
 * to draft. Execution re-checks everything under a lock, so an approval never activates something that changed (→ stale).
 */
@Injectable()
export class CommissionActions implements OnModuleInit {
  constructor(private readonly registry: ActionRegistry, private readonly rules: CommissionRulesService, private readonly audit: AuditService) {}

  onModuleInit(): void {
    this.registry.register<RuleTerms>({
      type: RULE_ACTIVATE_ACTION,
      targetType: 'commission_rule',
      description: 'Activate a commission rule (versioned, effective-dated)',
      makerRoles: () => ['finance'],
      checkerRoles: ['super_admin', 'independent_reviewer'],
      parse: (p) => RulePayload.parse(p),
      targetId: (p) => p.rule_id ?? null,
      partyOrgIds: async (p) => (p.org_id ? [p.org_id] : []),
      prepare: async (p, makerId, tx) => {
        if (p.rule_id) throw Errors.validation([{ path: 'rule_id', message: 'Set by the server' }]);
        const ruleId = await this.rules.createPending(tx, p, makerId);
        await this.audit.write(tx, { action: 'commission.rule_proposed', resourceType: 'commission_rule', resourceId: ruleId,
          after: { ...p, rule_id: ruleId }, actorUserId: makerId });
        return { ...p, rule_id: ruleId };
      },
      validate: async (p, tx) => {
        const r = await tx.commissionRule.findUnique({ where: { id: p.rule_id! } });
        if (!r || r.status !== 'pending_approval') throw Errors.notFound();
      },
      execute: async (ctx, p) => {
        const tx = ctx.tx;
        await tx.$queryRaw`SELECT id FROM commission_rules WHERE id = ${p.rule_id!}::uuid FOR UPDATE`;
        const r = await tx.commissionRule.findUniqueOrThrow({ where: { id: p.rule_id! } });
        if (r.status !== 'pending_approval') throw new StaleActionError('The rule is no longer pending approval.');
        // Fail closed again at execution: the environment or the validation references may not allow it now.
        try {
          this.rules.assertProposable(p);
        } catch (e) {
          throw new StaleActionError((e as Error).message);
        }
        if (p.supersedes_rule_id) {
          await tx.$queryRaw`SELECT id FROM commission_rules WHERE id = ${p.supersedes_rule_id}::uuid FOR UPDATE`;
          const old = await tx.commissionRule.findUniqueOrThrow({ where: { id: p.supersedes_rule_id } });
          if (old.status !== 'active') throw new StaleActionError('The rule to supersede is no longer active.');
          if (old.effectiveTo === null || old.effectiveTo > r.effectiveFrom) {
            if (old.effectiveTo !== null) throw new StaleActionError('The superseded rule already ends after this rule starts.');
            await tx.commissionRule.update({ where: { id: old.id }, data: { effectiveTo: r.effectiveFrom } });
            await this.audit.write(tx, { action: 'commission.rule_superseded', resourceType: 'commission_rule', resourceId: old.id,
              after: { effective_to: r.effectiveFrom, superseded_by: r.id }, makerCheckerId: ctx.action.id }, ctx.req);
          }
        }
        try {
          await tx.commissionRule.update({ where: { id: r.id }, data: { status: 'active', adminActionId: ctx.action.id } });
        } catch (e) {
          if (String((e as Error)?.message ?? e).includes('commission_rules_no_overlap')) {
            throw new StaleActionError('Another active rule now overlaps this period.');
          }
          throw e;
        }
        await this.audit.write(tx, { action: 'commission.rule_activated', resourceType: 'commission_rule', resourceId: r.id,
          before: { status: 'pending_approval' }, after: { status: 'active', ...this.rules.snapshot({ ...r, status: 'active', adminActionId: ctx.action.id }) },
          makerCheckerId: ctx.action.id }, ctx.req);
        return { rule_id: r.id, status: 'active' };
      },
      onReject: async (ctx, p) => {
        const r = await ctx.tx.commissionRule.findUnique({ where: { id: p.rule_id! } });
        if (r?.status === 'pending_approval') {
          await ctx.tx.commissionRule.update({ where: { id: r.id }, data: { status: 'draft' } });
          await this.audit.write(ctx.tx, { action: 'commission.rule_rejected', resourceType: 'commission_rule', resourceId: r.id,
            before: { status: 'pending_approval' }, after: { status: 'draft' }, makerCheckerId: ctx.action.id }, ctx.req);
        }
      },
    });
  }
}
