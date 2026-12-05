import { Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../../platform/audit.service';
import { raiseFlag } from '../../platform/flag-writer';
import { PrismaService } from '../../platform/prisma.service';
import type { RuleSnapshot } from './commission-rules.service';
import { CommissionService } from './commission.service';
import { FinanceService } from './finance.service';

export interface ObligationCheck {
  obligation_id: string;
  obligor_org_id: string;
  status: string;
  lb: string; ib: string; delta: string; r1: string;
  lb_net: string; r5_expected: string; r5: string;
}

export interface ReconciliationReport {
  at: string;
  obligations: number;
  r1_failures: ObligationCheck[];
  r5_failures: ObligationCheck[];
  r2_failures: { payment_id: string; amount: string; allocated: string; unallocated: string }[];
  r3_failures: { allocation_id: string; reason: string }[];
  r4: { lb_total: string; ib_total: string; delta_total: string; difference: string };
  unapplied_receipts: string;
  invoice_corrections_pending: number;
  ok: boolean;
}

/**
 * Reconciliation invariants R1–R5 (v3.2 §9.8 (d)), computed independently from the ledger (LB) and the invoice side (IB):
 *  R1 LB(o) = Σ IB(active issued lines of o) + Δ(o)       R2 verified payment = Σ active allocations + unallocated
 *  R3 one ledger entry per allocation, equal and opposite  R4 the month-end control total
 *  R5 LB_net(o) recomputed from first principles (the target accrual of the current determination plus every other movement)
 * Run nightly by the commission-reconciliation job and on demand by Finance. Any difference raises a high-severity flag for
 * review; nothing is corrected automatically (§9.12).
 */
@Injectable()
export class ReconciliationService {
  private readonly log = new Logger('Reconciliation');

  constructor(private readonly prisma: PrismaService, private readonly finance: FinanceService, private readonly commission: CommissionService,
    private readonly audit: AuditService) {}

  async checkObligation(id: string): Promise<ObligationCheck> {
    const o = await this.prisma.commissionObligation.findUniqueOrThrow({ where: { id }, include: { deal: { include: { currentDetermination: true } } } });
    const sums = await this.prisma.$queryRaw<{ entry_type: string; amount: bigint; gst: bigint }[]>`
      SELECT entry_type, COALESCE(SUM(amount_paise), 0)::bigint AS amount, COALESCE(SUM(gst_paise), 0)::bigint AS gst
        FROM commission_ledger WHERE obligation_id = ${id}::uuid GROUP BY entry_type`;
    const by = (t: string) => sums.find((s) => s.entry_type === t) ?? { amount: 0n, gst: 0n };
    const lb = sums.reduce((s, x) => s + x.amount + x.gst, 0n);
    const lbNet = sums.reduce((s, x) => s + x.amount, 0n);
    const lines = await this.finance.activeIssuedLines(this.prisma, id);
    let ib = 0n;
    for (const l of lines) ib += (await this.finance.lineBalance(this.prisma, l.id)).ib;
    const delta = (await this.finance.uncovered(this.prisma, id)).reduce((s, e) => s + e.amount_paise, 0n);

    // R5: the live accrual must equal the target of the current determination; every other commission-share movement is added.
    let target = 0n;
    const det = o.deal.currentDetermination;
    const hasLive = by('accrual').amount + by('reversal').amount !== 0n;
    if (det && hasLive) target = this.commission.target(o.ruleSnapshot as unknown as RuleSnapshot, det.finalQtyKg.toString(), det.pricePaisePerKg).commission;
    const others = ['adjustment', 'waiver', 'write_off', 'write_off_reversal', 'payment', 'payment_reversal', 'credit_refund', 'credit_refund_reversal']
      .reduce((s, t) => s + by(t).amount, 0n);
    const expected = target + others;
    return { obligation_id: id, obligor_org_id: o.obligorOrgId, status: o.status, lb: lb.toString(), ib: ib.toString(), delta: delta.toString(),
      r1: (lb - ib - delta).toString(), lb_net: lbNet.toString(), r5_expected: expected.toString(), r5: (lbNet - expected).toString() };
  }

  async run(opts: { raiseFlags?: boolean } = {}): Promise<ReconciliationReport> {
    const obligations = await this.prisma.commissionObligation.findMany({ where: { status: { not: 'pending' } }, select: { id: true } });
    const checks: ObligationCheck[] = [];
    for (const { id } of obligations) checks.push(await this.checkObligation(id));

    const r2 = await this.prisma.$queryRaw<{ id: string; amount: bigint; allocated: bigint; unallocated: bigint }[]>`
      SELECT p.id::text AS id, p.amount_paise AS amount, p.unallocated_paise AS unallocated,
             COALESCE((SELECT SUM(CASE a.kind WHEN 'apply' THEN a.amount_paise ELSE -a.amount_paise END) FROM commission_payment_allocations a WHERE a.payment_id = p.id), 0)::bigint AS allocated
        FROM commission_payments p WHERE p.status = 'verified'`;
    const r3 = await this.prisma.$queryRaw<{ id: string; kind: string; amount: bigint; n: number; total: bigint | null }[]>`
      SELECT a.id::text AS id, a.kind, a.amount_paise AS amount, COUNT(e.id)::int AS n, SUM(e.amount_paise + e.gst_paise)::bigint AS total
        FROM commission_payment_allocations a LEFT JOIN commission_ledger e ON e.allocation_id = a.id GROUP BY a.id`;
    const unapplied = await this.prisma.commissionPayment.aggregate({ where: { status: 'verified' }, _sum: { unallocatedPaise: true } });
    const corrections = await this.prisma.commissionObligation.count({ where: { invoiceCorrectionRequired: true } });

    const lbTotal = checks.reduce((s, c) => s + BigInt(c.lb), 0n);
    const ibTotal = checks.reduce((s, c) => s + BigInt(c.ib), 0n);
    const deltaTotal = checks.reduce((s, c) => s + BigInt(c.delta), 0n);
    const report: ReconciliationReport = {
      at: new Date().toISOString(),
      obligations: checks.length,
      r1_failures: checks.filter((c) => c.r1 !== '0'),
      r5_failures: checks.filter((c) => c.r5 !== '0'),
      r2_failures: r2.filter((p) => p.amount !== p.allocated + p.unallocated)
        .map((p) => ({ payment_id: p.id, amount: p.amount.toString(), allocated: p.allocated.toString(), unallocated: p.unallocated.toString() })),
      r3_failures: r3.filter((a) => a.n !== 1 || a.total !== (a.kind === 'apply' ? -a.amount : a.amount))
        .map((a) => ({ allocation_id: a.id, reason: a.n !== 1 ? `${a.n} ledger entries` : 'amount does not match' })),
      r4: { lb_total: lbTotal.toString(), ib_total: ibTotal.toString(), delta_total: deltaTotal.toString(), difference: (lbTotal - ibTotal - deltaTotal).toString() },
      unapplied_receipts: (unapplied._sum.unallocatedPaise ?? 0n).toString(),
      invoice_corrections_pending: corrections,
      ok: false,
    };
    report.ok = report.r1_failures.length === 0 && report.r5_failures.length === 0 && report.r2_failures.length === 0
      && report.r3_failures.length === 0 && report.r4.difference === '0';

    if (opts.raiseFlags && !report.ok) {
      await this.prisma.$transaction(async (tx) => {
        for (const c of [...report.r1_failures, ...report.r5_failures]) {
          await raiseFlag(tx, this.audit, { ruleCode: 'ledger_reconciliation', severity: 'high', resourceType: 'commission_obligation', resourceId: c.obligation_id,
            orgId: c.obligor_org_id, details: { r1: c.r1, r5: c.r5 } });
        }
        for (const p of report.r2_failures) {
          await raiseFlag(tx, this.audit, { ruleCode: 'ledger_reconciliation', severity: 'high', resourceType: 'commission_payment', resourceId: p.payment_id,
            orgId: null, details: p });
        }
        for (const a of report.r3_failures) {
          await raiseFlag(tx, this.audit, { ruleCode: 'ledger_reconciliation', severity: 'high', resourceType: 'commission_allocation', resourceId: a.allocation_id,
            orgId: null, details: a });
        }
      });
      this.log.error(JSON.stringify({ event: 'reconciliation.failed', r1: report.r1_failures.length, r2: report.r2_failures.length,
        r3: report.r3_failures.length, r5: report.r5_failures.length, r4_difference: report.r4.difference }));
    }
    return report;
  }
}
