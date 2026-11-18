import { Inject, Injectable } from '@nestjs/common';
import type { CommissionRule } from '@ucoex/database';
import { z } from 'zod';
import { APP_CONFIG, AppConfig } from '../../platform/config';
import { AppError, Errors } from '../../platform/errors';
import { PrismaService, Tx } from '../../platform/prisma.service';

type Db = Tx | PrismaService;
export type Side = 'buyer' | 'seller';

export const RULE_ACTIVATE_ACTION = 'commission.rule_activate';

const paise = z.string().regex(/^\d{1,15}$/);
const ref = z.string().trim().min(3).max(200);

/** The terms a Finance maker proposes (§12 commission_rules). rule_id is filled in by the proposal transaction (IMPL-29). */
export const RulePayload = z.object({
  rule_id: z.string().uuid().optional(),
  side: z.enum(['buyer', 'seller']),
  scope: z.enum(['default', 'org', 'deal']),
  org_id: z.string().uuid().nullable().default(null),
  rate_bps: z.number().int().min(0).max(10000),
  min_paise: paise.nullable().default(null),
  max_paise: paise.nullable().default(null),
  gst_rate_bps: z.number().int().min(0).max(10000).nullable().default(null),
  sac_code: z.string().regex(/^\d{4,8}$/).nullable().default(null),
  effective_from: z.string().datetime({ offset: true }),
  effective_to: z.string().datetime({ offset: true }).nullable().default(null),
  test_only: z.boolean(),
  commercial_validation_ref: ref.nullable().default(null),
  ca_validation_ref: ref.nullable().default(null),
  supersedes_rule_id: z.string().uuid().nullable().default(null),
}).strict();
export type RuleTerms = z.infer<typeof RulePayload>;

/** The rule snapshot stored on deal versions and obligations (§9.3: later rule changes never alter existing deals). */
export interface RuleSnapshot {
  rule_id: string;
  side: string;
  scope: string;
  org_id: string | null;
  basis: string;
  rate_bps: number;
  min_paise: string | null;
  max_paise: string | null;
  gst_rate_bps: number | null;
  sac_code: string | null;
  effective_from: string;
  effective_to: string | null;
  test_only: boolean;
  admin_action_id: string | null;
}

const PAST_GRACE_MS = 5 * 60_000;

/**
 * Commission rules (v3.2 §9.3, §12; AD-2 and SPEC-35). Rules are data, activated only by maker-checker. Nothing is seeded:
 * with no approved rule in force the resolver fails closed (422 COMMISSION_RULE_MISSING). Test-only rules exist only for
 * synthetic development: refused and ignored unless APP_ENV is local or test. B2 (rates) and B3 (base) are not approved here.
 */
@Injectable()
export class CommissionRulesService {
  constructor(private readonly prisma: PrismaService, @Inject(APP_CONFIG) private readonly config: AppConfig) {}

  testRulesAllowed(): boolean {
    return this.config.APP_ENV === 'local' || this.config.APP_ENV === 'test';
  }

  /** Proposal-time checks and creation of the pending_approval row (runs in the proposal transaction). */
  async createPending(tx: Tx, p: RuleTerms, makerId: string): Promise<string> {
    this.assertProposable(p);
    const from = new Date(p.effective_from);
    if (from.getTime() < Date.now() - PAST_GRACE_MS) throw Errors.business('EFFECTIVE_FROM_IN_PAST', 'A rule cannot take effect in the past.');
    if (p.scope === 'org' && !(await tx.organization.count({ where: { id: p.org_id! } }))) throw Errors.notFound();
    await this.assertNoOverlap(tx, p);
    const r = await tx.commissionRule.create({ data: {
      side: p.side, scope: p.scope, orgId: p.org_id, rateBps: p.rate_bps, minPaise: p.min_paise === null ? null : BigInt(p.min_paise),
      maxPaise: p.max_paise === null ? null : BigInt(p.max_paise), gstRateBps: p.gst_rate_bps, sacCode: p.sac_code, effectiveFrom: from,
      effectiveTo: p.effective_to ? new Date(p.effective_to) : null, status: 'pending_approval', testOnly: p.test_only,
      commercialValidationRef: p.commercial_validation_ref, caValidationRef: p.ca_validation_ref, supersedesRuleId: p.supersedes_rule_id,
      createdBy: makerId } });
    return r.id;
  }

  assertProposable(p: RuleTerms): void {
    if (p.test_only && !this.testRulesAllowed()) {
      throw Errors.business('TEST_RULE_NOT_ALLOWED', 'Test-only commission rules exist only in local and test environments.');
    }
    if (!p.test_only && (!p.commercial_validation_ref || !p.ca_validation_ref)) {
      // Approval condition 1: no production rate or base without commercial and CA validation.
      throw Errors.business('VALIDATION_REFS_REQUIRED',
        'A commission rule needs both a commercial-validation reference and a CA-validation reference (B2, B3).');
    }
    if (p.scope === 'deal') throw Errors.business('RULE_SCOPE_NOT_SUPPORTED', 'Deal-scoped rules are not available in this release.');
    if ((p.scope === 'org') !== (p.org_id !== null)) throw Errors.validation([{ path: 'org_id', message: 'Required for org scope only' }]);
    if (p.effective_to && new Date(p.effective_to) <= new Date(p.effective_from)) {
      throw Errors.validation([{ path: 'effective_to', message: 'Must be after effective_from' }]);
    }
    if (p.min_paise !== null && p.max_paise !== null && BigInt(p.min_paise) > BigInt(p.max_paise)) {
      throw Errors.validation([{ path: 'max_paise', message: 'Must be at least min_paise' }]);
    }
  }

  /** An active rule with the same key and an overlapping window blocks the proposal, unless it is the rule being superseded. */
  async assertNoOverlap(tx: Tx, p: RuleTerms): Promise<void> {
    const from = new Date(p.effective_from);
    const to = p.effective_to ? new Date(p.effective_to) : null;
    const clash = await tx.commissionRule.findMany({ where: {
      status: 'active', side: p.side, scope: p.scope, orgId: p.org_id, testOnly: p.test_only,
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: from } }], ...(to ? { effectiveFrom: { lt: to } } : {}) } });
    for (const c of clash) {
      if (c.id !== p.supersedes_rule_id) throw Errors.conflict('RULE_OVERLAP', 'An active rule for the same side and scope overlaps this period.');
    }
    if (p.supersedes_rule_id) {
      const old = await tx.commissionRule.findUnique({ where: { id: p.supersedes_rule_id } });
      if (!old || old.status !== 'active' || old.side !== p.side || old.scope !== p.scope || old.orgId !== p.org_id
          || old.testOnly !== p.test_only) {
        throw Errors.business('SUPERSEDED_RULE_INVALID', 'The rule to supersede must be an active rule with the same side, scope and kind.');
      }
      if (old.effectiveFrom >= from) throw Errors.business('SUPERSEDED_RULE_INVALID', 'A new version must start after the rule it supersedes.');
    }
  }

  /**
   * The rule in force for a side and obligor at `at`. Non-test rules always win; test-only rules are considered only in
   * local/test. Org-scoped beats default. Fails closed: 422 COMMISSION_RULE_MISSING.
   */
  async resolve(side: Side, obligorOrgId: string, at: Date = new Date(), db: Db = this.prisma): Promise<CommissionRule> {
    const rows = await db.commissionRule.findMany({ where: {
      status: 'active', side, effectiveFrom: { lte: at }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }],
      AND: [{ OR: [{ scope: 'default' }, { scope: 'org', orgId: obligorOrgId }] }],
      ...(this.testRulesAllowed() ? {} : { testOnly: false }) } });
    const rank = (r: CommissionRule) => (r.testOnly ? 2 : 0) + (r.scope === 'org' ? 0 : 1);
    const best = rows.sort((a, b) => rank(a) - rank(b))[0];
    if (!best) {
      throw new AppError(422, 'COMMISSION_RULE_MISSING', `No approved commission rule is in force for the ${side} side.`);
    }
    return best;
  }

  snapshot(r: CommissionRule): RuleSnapshot {
    return { rule_id: r.id, side: r.side, scope: r.scope, org_id: r.orgId, basis: r.basis, rate_bps: r.rateBps,
      min_paise: r.minPaise?.toString() ?? null, max_paise: r.maxPaise?.toString() ?? null, gst_rate_bps: r.gstRateBps, sac_code: r.sacCode,
      effective_from: r.effectiveFrom.toISOString(), effective_to: r.effectiveTo?.toISOString() ?? null, test_only: r.testOnly,
      admin_action_id: r.adminActionId };
  }

  view(r: CommissionRule) {
    return { id: r.id, status: r.status, ...this.snapshot(r), commercial_validation_ref: r.commercialValidationRef,
      ca_validation_ref: r.caValidationRef, supersedes_rule_id: r.supersedesRuleId, created_by: r.createdBy, created_at: r.createdAt };
  }

  async list(status?: string) {
    const rows = await this.prisma.commissionRule.findMany({ where: status ? { status } : {}, orderBy: [{ side: 'asc' }, { effectiveFrom: 'asc' }] });
    return rows.map((r) => this.view(r));
  }
}
