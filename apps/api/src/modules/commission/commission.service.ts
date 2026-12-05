import { Injectable } from '@nestjs/common';
import { Prisma } from '@ucoex/database';
import { basePaise, calcCommission } from '@ucoex/shared';
import { AuditService } from '../../platform/audit.service';
import { AppError } from '../../platform/errors';
import { PrismaService, Tx } from '../../platform/prisma.service';
import type { AppRequest } from '../../platform/request';
import type { RuleSnapshot, Side } from './commission-rules.service';

const SIDES: Side[] = ['buyer', 'seller']; // lock order: buyer side first, then seller side (§9.4 step 5)

/** Errors raised by commission_post_entry() (database) and the API code each maps to. Any of them means a broken invariant. */
const POSTING_ERRORS = ['OBLIGATION_NOT_FOUND', 'ENTRY_TYPE_NOT_AVAILABLE', 'OBLIGATION_CLOSED', 'INVALID_AMOUNT', 'DETERMINATION_MISMATCH',
  'UNREVERSED_ACCRUAL', 'REVERSAL_TARGET_INVALID', 'ALREADY_REVERSED', 'REVERSAL_NOT_EXACT', 'INTERNAL_OBLIGATION', 'INVALID_ADJUSTMENT',
  'INVALID_WAIVER', 'INVALID_WRITE_OFF', 'ADMIN_ACTION_REQUIRED', 'ALLOCATION_MISMATCH', 'INVALID_GST_ENTRY', 'OBLIGATION_TRANSITION_INVALID'];

export type EntryType = 'accrual' | 'reversal' | 'adjustment' | 'waiver' | 'write_off' | 'write_off_reversal' | 'invoice_gst'
  | 'invoice_gst_reversal' | 'credit_note_gst' | 'payment' | 'payment_reversal' | 'credit_refund' | 'credit_refund_reversal';

/** Statuses after which nothing is re-posted to an obligation (§11.15). */
const CLOSED = ['waived', 'reversed', 'written_off'];
/** Statuses with a line on an invoice (draft or issued). */
const INVOICED = ['invoiced', 'due', 'partially_paid', 'paid'];

export interface RepostResult {
  side: Side;
  obligation_id: string;
  base_paise: string;
  target_paise: string;
  reversed_entry_id: string | null;
  reversal_entry_id: string | null;
  accrual_entry_id: string | null;
}

/**
 * Commission obligations and the M4 posting path (v3.2 §9.3, §9.4 step 5, §9.8, §11.15; AD-1). Only `accrual` and `reversal`
 * are posted, always through commission_post_entry(); everything is uncovered (no invoices exist before M5). This service never
 * writes the ledger or the obligation caches directly — the database refuses it.
 */
@Injectable()
export class CommissionService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  /** Target commission for a side: clamp(round_half_up(round_half_up(qty × price) × rate / 10000), min, max)  (§9.3). */
  target(snapshot: RuleSnapshot, finalQtyKg: string, pricePaisePerKg: bigint): { base: bigint; commission: bigint } {
    const base = basePaise(finalQtyKg, pricePaisePerKg);
    const commission = calcCommission(base, { rateBps: snapshot.rate_bps, minPaise: snapshot.min_paise === null ? null : BigInt(snapshot.min_paise),
      maxPaise: snapshot.max_paise === null ? null : BigInt(snapshot.max_paise) });
    return { base, commission };
  }

  /**
   * Creates both obligations as `pending` with the accepted version's rule snapshots (§11.15 "(create) → pending").
   * `treatment` comes from the obligor's is_cosmy_internal_unit at creation (§9.10 [v3.2]). Called inside the acceptance
   * transaction (Increment 2); here it is the only creation path.
   */
  async createObligations(tx: Tx, deal: { id: string; buyerOrgId: string; sellerOrgId: string },
    version: { buyerCommissionRuleSnapshot: unknown; sellerCommissionRuleSnapshot: unknown }, req?: AppRequest) {
    const out = [];
    for (const side of SIDES) {
      const obligorOrgId = side === 'buyer' ? deal.buyerOrgId : deal.sellerOrgId;
      const org = await tx.organization.findUniqueOrThrow({ where: { id: obligorOrgId }, select: { isCosmyInternalUnit: true } });
      const snapshot = (side === 'buyer' ? version.buyerCommissionRuleSnapshot : version.sellerCommissionRuleSnapshot) as Prisma.InputJsonValue;
      const o = await tx.commissionObligation.create({ data: { dealId: deal.id, side, obligorOrgId,
        treatment: org.isCosmyInternalUnit ? 'internal' : 'external', ruleSnapshot: snapshot } });
      await this.audit.write(tx, { action: 'commission.obligation_created', resourceType: 'commission_obligation', resourceId: o.id,
        after: { deal_id: deal.id, side, obligor_org_id: obligorOrgId, treatment: o.treatment, status: o.status } }, req);
      out.push(o);
    }
    return out;
  }

  /**
   * §9.4 step 5 for one deal: lock both obligations (buyer first), reverse the live accrual of each (tied to the previous
   * determination) and accrue the new target. Must run inside the determination transaction, after the deal lock.
   */
  async repost(tx: Tx, dealId: string, det: { id: string; finalQtyKg: string; pricePaisePerKg: bigint }, req?: AppRequest): Promise<RepostResult[]> {
    const locked = await tx.$queryRaw<{ id: string; side: Side }[]>`
      SELECT id, side FROM commission_obligations WHERE deal_id = ${dealId}::uuid
      ORDER BY CASE side WHEN 'buyer' THEN 0 ELSE 1 END FOR UPDATE`;
    if (locked.length !== 2) throw new AppError(409, 'OBLIGATIONS_MISSING', 'The deal has no commission obligations to post to.');
    const results: RepostResult[] = [];
    for (const { id } of locked) {
      const o = await tx.commissionObligation.findUniqueOrThrow({ where: { id } });
      if (CLOSED.includes(o.status)) {
        throw new AppError(409, 'OBLIGATION_CLOSED', `The ${o.side} obligation is ${o.status}; it cannot be re-posted.`);
      }
      const snapshot = o.ruleSnapshot as unknown as RuleSnapshot;
      // A zero final quantity (a `return` voiding the deal, §11.13) earns no commission: the minimum (§9.3) applies to a trade, not to none.
      const { base, commission } = /^0+(\.0+)?$/.test(det.finalQtyKg) ? { base: 0n, commission: 0n }
        : this.target(snapshot, det.finalQtyKg, det.pricePaisePerKg);
      const live = await tx.$queryRaw<{ id: string; amount_paise: bigint }[]>`
        SELECT a.id::text AS id, a.amount_paise FROM commission_ledger a
         WHERE a.obligation_id = ${o.id}::uuid AND a.entry_type = 'accrual'
           AND NOT EXISTS (SELECT 1 FROM commission_ledger r WHERE r.reverses_entry_id = a.id)`;
      let reversal: string | null = null;
      if (live.length > 0) {
        reversal = await this.post(tx, o.id, 'reversal', -live[0].amount_paise, { reverses_entry_id: live[0].id, determination_id: det.id,
          reason_code: 're_determination' });
      }
      let accrual: string | null = null;
      if (commission > 0n) {
        accrual = await this.post(tx, o.id, 'accrual', commission, { determination_id: det.id, basis_paise: base.toString(),
          // §9.8 [v3]: the entry's tax treatment from the rule snapshot. Supply type needs the place of supply, which the CA has
          // not confirmed (G2-L2): recorded as null, not assumed.
          tax_treatment: { rate_bps: snapshot.gst_rate_bps, sac: snapshot.sac_code, supply_type: null } });
      }
      // §9.8 posting rule: a system re-posting on an invoiced obligation stays UNCOVERED (Δ) and flags the obligation, so
      // Finance's "Invoice corrections pending" queue issues the credit note or supplementary line. R1 still holds.
      if (INVOICED.includes(o.status) && (reversal || accrual)) {
        await tx.commissionObligation.update({ where: { id: o.id }, data: { invoiceCorrectionRequired: true } });
      }
      const after = await tx.commissionObligation.findUniqueOrThrow({ where: { id: o.id } });
      await this.audit.write(tx, { action: live.length > 0 ? 'commission.adjusted' : 'commission.accrued', resourceType: 'commission_obligation',
        resourceId: o.id, before: { status: o.status, accrued_paise: o.accruedPaise.toString() },
        after: { status: after.status, accrued_paise: after.accruedPaise.toString(), determination_id: det.id, base_paise: base.toString(),
          target_paise: commission.toString() } }, req);
      results.push({ side: o.side as Side, obligation_id: o.id, base_paise: base.toString(), target_paise: commission.toString(),
        reversed_entry_id: live[0]?.id ?? null, reversal_entry_id: reversal, accrual_entry_id: accrual });
    }
    return results;
  }

  /** The only way any service posts to the ledger: commission_post_entry() in the caller's transaction. */
  async post(tx: Tx, obligationId: string, type: EntryType, amount: bigint, meta: Record<string, unknown>): Promise<string> {
    try {
      const r = await tx.$queryRaw<{ id: string }[]>`
        SELECT commission_post_entry(${obligationId}::uuid, ${type}, ${amount.toString()}::bigint, ${JSON.stringify(meta)}::jsonb)::text AS id`;
      return r[0].id;
    } catch (e) {
      const code = POSTING_ERRORS.find((c) => String((e as Error).message).includes(c));
      if (code) throw new AppError(409, code, `Commission posting refused: ${code}`);
      throw e;
    }
  }

  // ───────── reads (§13.11, participant: the obligor org only) ─────────

  async obligationsFor(orgId: string, status?: string) {
    const rows = await this.prisma.commissionObligation.findMany({ where: { obligorOrgId: orgId, ...(status ? { status } : {}) },
      orderBy: { createdAt: 'desc' }, take: 200 });
    const dets = await this.prisma.dealPass.findMany({ where: { id: { in: rows.map((r) => r.dealId) } },
      select: { id: true, dealCode: true, currentDetermination: { select: { isProvisional: true } } } });
    const byDeal = new Map(dets.map((d) => [d.id, d]));
    return rows.map((o) => ({
      id: o.id, deal_id: o.dealId, deal_code: byDeal.get(o.dealId)?.dealCode ?? null, side: o.side, status: o.status, treatment: o.treatment,
      accrued_paise: o.accruedPaise.toString(), balance_paise: o.balancePaise.toString(), dispute_hold: o.disputeHold,
      provisional: Boolean(byDeal.get(o.dealId)?.currentDetermination?.isProvisional) && o.status === 'accrued',
      rule: { rate_bps: (o.ruleSnapshot as unknown as RuleSnapshot).rate_bps, test_only: (o.ruleSnapshot as unknown as RuleSnapshot).test_only },
    }));
  }
}
