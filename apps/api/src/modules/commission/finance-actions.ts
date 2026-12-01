import { Injectable, OnModuleInit } from '@nestjs/common';
import * as crypto from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../../platform/audit.service';
import { AppError, Errors } from '../../platform/errors';
import type { Tx } from '../../platform/prisma.service';
import { ActionRegistry, ExecutionContext, StaleActionError } from '../admin/actions/action-registry';
import { SettingsService } from '../settings/settings.service';
import { CommissionService } from './commission.service';
import { FinanceService } from './finance.service';

// M5 maker-checker actions (v3.2 §5.4 rows "Commission correction or reversal", "waiver or write-off" (+ B9 Director), "Write-off
// reversal", "Commission credit refund", "Commission invoice cancellation", "Payment or allocation reversal"). Maker: Finance.
// Checker: Super Admin or Independent Reviewer. Members of the obligor org are excluded (§5.5); the engine excludes the maker.
// Every execute() re-checks its target under a lock and throws StaleActionError if it moved since the proposal.

const paise = z.string().regex(/^-?\d{1,15}$/, 'Paise as an integer string');
const positive = z.string().regex(/^\d{1,15}$/).refine((v) => BigInt(v) > 0n, 'Must be greater than 0');
const ref = z.string().trim().min(3).max(100);
const uuid = z.string().uuid();

const AllocationReverse = z.object({ allocation_id: uuid }).strict();
const PaymentReverse = z.object({ payment_id: uuid }).strict();
const InvoiceCancel = z.object({ invoice_id: uuid, cancellation_ref: ref }).strict();
const Waive = z.object({ obligation_id: uuid, amount_paise: positive, credit_note_ref: ref.optional() }).strict();
const WriteOff = z.object({ obligation_id: uuid, accounting_treatment: z.enum(['bad_debt_expense', 'provision_utilised', 'other']),
  gst_treatment: z.enum(['output_gst_retained', 'credit_note_issued', 'per_ca_note']) }).strict();
const WriteOffReverse = z.object({ writeoff_id: uuid }).strict();
const Correct = z.object({ obligation_id: uuid, amount_paise: paise.refine((v) => BigInt(v) !== 0n, 'Must not be 0'), document_ref: ref.optional() }).strict();
const Reverse = z.object({ obligation_id: uuid, credit_note_ref: ref.optional() }).strict();
const CreditRefund = z.object({ obligation_id: uuid, line_id: uuid, amount_paise: positive, payee_bank_verification_ref: ref, refund_id: uuid.optional() }).strict();
const CreditRefundCancel = z.object({ refund_id: uuid }).strict();

const FINANCE_CHECKERS = ['super_admin', 'independent_reviewer'];

@Injectable()
export class FinanceActions implements OnModuleInit {
  constructor(private readonly registry: ActionRegistry, private readonly finance: FinanceService, private readonly commission: CommissionService,
    private readonly settings: SettingsService, private readonly audit: AuditService) {}

  private obligorOf = async (obligationId: string, tx: Tx) => {
    const o = await tx.commissionObligation.findUnique({ where: { id: obligationId }, select: { obligorOrgId: true } });
    return o ? [o.obligorOrgId] : [];
  };

  /** B9 (§5.4, AUD-07): gross executed waivers + write-offs on the obligation, plus this one, under the obligation lock. */
  private async b9(ctx: ExecutionContext, obligationId: string, amount: bigint) {
    await this.finance.lockObligation(ctx.tx, obligationId);
    const r = await ctx.tx.$queryRaw<{ s: bigint }[]>`SELECT COALESCE(SUM(-(amount_paise + gst_paise)), 0)::bigint AS s FROM commission_ledger
      WHERE obligation_id = ${obligationId}::uuid AND entry_type IN ('waiver', 'write_off')`;
    return { grossTotal: (r[0]?.s ?? 0n) + amount, threshold: await this.settings.getPaise('b9_director_threshold_paise', new Date(), ctx.tx) };
  }

  /** Outstanding (IB) on the obligation's issued lines, split into commission and GST. */
  private async outstanding(tx: Tx, obligationId: string) {
    const lines = await this.finance.activeIssuedLines(tx, obligationId);
    const balances = await Promise.all(lines.map((l) => this.finance.lineBalance(tx, l.id)));
    return { lines, balances, comm: balances.reduce((s, b) => s + b.commOut, 0n), gst: balances.reduce((s, b) => s + b.gstOut, 0n) };
  }

  onModuleInit(): void {
    const base = { makerRoles: () => ['finance'], checkerRoles: FINANCE_CHECKERS };

    this.registry.register<z.infer<typeof AllocationReverse>>({ ...base, type: 'commission.allocation_reverse', targetType: 'commission_allocation',
      description: 'Reverse one payment allocation (misallocation)', parse: (p) => AllocationReverse.parse(p), targetId: (p) => p.allocation_id,
      partyOrgIds: async (p, tx) => {
        const a = await tx.commissionPaymentAllocation.findUnique({ where: { id: p.allocation_id }, include: { payment: true } });
        return a ? [a.payment.payerOrgId] : [];
      },
      validate: async (p, tx) => {
        const a = await tx.commissionPaymentAllocation.findUnique({ where: { id: p.allocation_id } });
        if (!a || a.kind !== 'apply') throw Errors.notFound();
        if (await tx.commissionPaymentAllocation.findFirst({ where: { reversesAllocationId: a.id } })) throw new AppError(409, 'ALREADY_REVERSED', 'Already reversed.');
      },
      execute: async (ctx, p) => {
        try {
          return { reverse_allocation_id: await this.finance.reverseAllocationTx(ctx.tx, p.allocation_id, ctx.action.id, ctx.checkerId, ctx.req) };
        } catch (e) {
          if ((e as AppError).code === 'ALREADY_REVERSED') throw new StaleActionError('The allocation was reversed in the meantime.');
          throw e;
        }
      },
    });

    this.registry.register<z.infer<typeof PaymentReverse>>({ ...base, type: 'commission.payment_reverse', targetType: 'commission_payment',
      description: 'Reverse a payment (bounced or returned): every active allocation is reversed', parse: (p) => PaymentReverse.parse(p),
      targetId: (p) => p.payment_id,
      partyOrgIds: async (p, tx) => { const x = await tx.commissionPayment.findUnique({ where: { id: p.payment_id } }); return x ? [x.payerOrgId] : []; },
      validate: async (p, tx) => {
        const x = await tx.commissionPayment.findUnique({ where: { id: p.payment_id } });
        if (!x) throw Errors.notFound();
        if (x.status !== 'verified') throw new AppError(409, 'PAYMENT_NOT_VERIFIED', 'Only a verified payment can be reversed.');
      },
      execute: async (ctx, p) => {
        const pay = await this.finance.lockPayment(ctx.tx, p.payment_id);
        if (pay.status !== 'verified') throw new StaleActionError('The payment is no longer verified.');
        const applies = await ctx.tx.commissionPaymentAllocation.findMany({ where: { paymentId: pay.id, kind: 'apply' } });
        const reversed = new Set((await ctx.tx.commissionPaymentAllocation.findMany({ where: { paymentId: pay.id, kind: 'reverse' } })).map((r) => r.reversesAllocationId));
        const done: string[] = [];
        for (const a of applies) if (!reversed.has(a.id)) done.push(await this.finance.reverseAllocationTx(ctx.tx, a.id, ctx.action.id, ctx.checkerId, ctx.req));
        await ctx.tx.commissionPayment.update({ where: { id: pay.id }, data: { status: 'reversed', unallocatedPaise: 0n, reversedAt: new Date(),
          reverseAdminActionId: ctx.action.id } });
        await this.audit.write(ctx.tx, { action: 'commission_payment.reversed', resourceType: 'commission_payment', resourceId: pay.id,
          before: { status: 'verified' }, after: { status: 'reversed', reversed_allocations: done.length }, makerCheckerId: ctx.action.id }, ctx.req);
        return { payment_id: pay.id, status: 'reversed', reverse_allocation_ids: done };
      },
    });

    this.registry.register<z.infer<typeof InvoiceCancel>>({ ...base, type: 'commission.invoice_cancel', targetType: 'commission_invoice',
      description: 'Cancel an issued invoice (no payments, credit notes, write-offs or refunds on it)', parse: (p) => InvoiceCancel.parse(p),
      targetId: (p) => p.invoice_id,
      partyOrgIds: async (p, tx) => { const i = await tx.commissionInvoice.findUnique({ where: { id: p.invoice_id } }); return i ? [i.orgId] : []; },
      validate: async (p, tx) => this.assertCancellable(tx, p.invoice_id),
      execute: async (ctx, p) => {
        const tx = ctx.tx;
        await this.finance.lockInvoice(tx, p.invoice_id);
        try {
          await this.assertCancellable(tx, p.invoice_id);
        } catch (e) {
          throw new StaleActionError((e as Error).message);
        }
        const lines = await tx.commissionInvoiceLine.findMany({ where: { invoiceId: p.invoice_id, status: 'active' } });
        for (const line of lines) {
          await this.finance.lockObligation(tx, line.obligationId);
          for (const c of await tx.commissionEntryCoverage.findMany({ where: { lineId: line.id, release: null } })) {
            await tx.commissionCoverageRelease.create({ data: { id: crypto.randomUUID(), coverageId: c.id, reason: 'invoice_cancelled', invoiceId: p.invoice_id,
              adminActionId: ctx.action.id } });
          }
          const gst = await tx.commissionLedgerEntry.findFirst({ where: { obligationId: line.obligationId, entryType: 'invoice_gst', documentRef: line.id } });
          if (gst) {
            await this.commission.post(tx, line.obligationId, 'invoice_gst_reversal', 0n, { gst_paise: (-gst.gstPaise).toString(), reverses_entry_id: gst.id,
              document_ref: p.invoice_id, admin_action_id: ctx.action.id });
          }
          await tx.commissionInvoiceLine.update({ where: { id: line.id }, data: { status: 'released', releasedAt: new Date() } });
          const o = await tx.commissionObligation.findUniqueOrThrow({ where: { id: line.obligationId } });
          if (line.kind === 'primary' && o.status !== 'accrued') {
            await this.finance.transition(tx, line.obligationId, 'accrued', { id: null });
            await this.audit.write(tx, { action: 'commission.invoice_released', resourceType: 'commission_obligation', resourceId: line.obligationId,
              before: { status: o.status }, after: { status: 'accrued' }, makerCheckerId: ctx.action.id }, ctx.req);
          }
        }
        await tx.commissionInvoice.update({ where: { id: p.invoice_id }, data: { status: 'cancelled', cancellationRef: p.cancellation_ref,
          cancelAdminActionId: ctx.action.id, cancelledAt: new Date() } });
        await this.audit.write(tx, { action: 'invoice.cancelled', resourceType: 'commission_invoice', resourceId: p.invoice_id,
          after: { status: 'cancelled', cancellation_ref: p.cancellation_ref, released_lines: lines.length }, makerCheckerId: ctx.action.id }, ctx.req);
        return { invoice_id: p.invoice_id, status: 'cancelled' };
      },
    });

    this.registry.register<z.infer<typeof Waive>>({ ...base, type: 'commission.waive', targetType: 'commission_obligation',
      description: 'Waive commission (a revenue concession; a credit note if it is invoiced)', parse: (p) => Waive.parse(p),
      targetId: (p) => p.obligation_id, partyOrgIds: (p, tx) => this.obligorOf(p.obligation_id, tx),
      validate: async (p, tx) => {
        const o = await tx.commissionObligation.findUnique({ where: { id: p.obligation_id } });
        if (!o) throw Errors.notFound();
        if (!['accrued', 'due', 'partially_paid'].includes(o.status)) throw new AppError(409, 'OBLIGATION_NOT_OPEN', `The obligation is ${o.status}.`);
        if ((await this.finance.activeIssuedLines(tx, o.id)).length > 0 && !p.credit_note_ref) {
          throw Errors.business('CREDIT_NOTE_REF_REQUIRED', 'The obligation is invoiced: the waiver needs the credit note reference from the accounting system.');
        }
      },
      directorCheck: (ctx, p) => this.b9(ctx, p.obligation_id, BigInt(p.amount_paise)),
      execute: async (ctx, p) => {
        const tx = ctx.tx;
        const o = await this.finance.lockObligation(tx, p.obligation_id);
        if (!['accrued', 'due', 'partially_paid'].includes(o.status)) throw new StaleActionError(`The obligation is now ${o.status}.`);
        const amount = BigInt(p.amount_paise);
        const outstanding = o.status === 'accrued' ? o.balancePaise : (await this.outstanding(tx, o.id)).comm;
        if (amount > outstanding) throw new StaleActionError('The waiver exceeds the commission still outstanding.');
        const snap = o.ruleSnapshot as { gst_rate_bps: number | null; sac_code: string | null };
        await this.commission.post(tx, o.id, 'waiver', -amount, { admin_action_id: ctx.action.id, reason_code: 'waiver',
          tax_treatment: { rate_bps: snap.gst_rate_bps, sac: snap.sac_code, supply_type: null } });
        let document = null;
        if (o.status !== 'accrued') {
          document = await this.finance.documentUncovered(tx, o.id, { external_ref: p.credit_note_ref!, reason: 'commission waiver', admin_action_id: ctx.action.id },
            ctx.checkerId, ctx.req, { refreshObligation: false });
        }
        let after = await tx.commissionObligation.findUniqueOrThrow({ where: { id: o.id } });
        const full = after.balancePaise <= 0n && (o.status === 'accrued' || (await this.outstanding(tx, o.id)).comm <= 0n);
        if (full) await this.finance.transition(tx, o.id, 'waived');
        else if (o.status !== 'accrued') {
          await this.finance.refreshObligation(tx, o.id);
          after = await tx.commissionObligation.findUniqueOrThrow({ where: { id: o.id } });
        }
        await this.audit.write(tx, { action: 'commission.waived', resourceType: 'commission_obligation', resourceId: o.id,
          before: { status: o.status, balance_paise: o.balancePaise.toString() }, after: { status: full ? 'waived' : after.status, amount_paise: p.amount_paise,
            document }, makerCheckerId: ctx.action.id }, ctx.req);
        return { obligation_id: o.id, status: full ? 'waived' : after.status, document };
      },
    });

    this.registry.register<z.infer<typeof WriteOff>>({ ...base, type: 'commission.write_off', targetType: 'commission_obligation',
      description: 'Write off an uncollectable receivable (receivable only; the expense is booked outside the platform)',
      parse: (p) => WriteOff.parse(p), targetId: (p) => p.obligation_id, partyOrgIds: (p, tx) => this.obligorOf(p.obligation_id, tx),
      validate: async (p, tx) => {
        const o = await tx.commissionObligation.findUnique({ where: { id: p.obligation_id } });
        if (!o) throw Errors.notFound();
        if (!['due', 'partially_paid'].includes(o.status)) throw new AppError(409, 'OBLIGATION_NOT_DUE', 'Only a due or partially paid obligation can be written off.');
      },
      directorCheck: async (ctx, p) => {
        const out = await this.outstanding(ctx.tx, p.obligation_id);
        return this.b9(ctx, p.obligation_id, out.comm + out.gst);
      },
      execute: async (ctx, p) => {
        const tx = ctx.tx;
        const o = await this.finance.lockObligation(tx, p.obligation_id);
        if (!['due', 'partially_paid'].includes(o.status)) throw new StaleActionError(`The obligation is now ${o.status}.`);
        const out = await this.outstanding(tx, o.id);
        const ids: string[] = [];
        for (const b of out.balances) {
          if (b.ib <= 0n) continue;
          const w = await tx.commissionLineWriteoff.create({ data: { id: crypto.randomUUID(), lineId: b.lineId, kind: 'apply', amountPaise: b.commOut > 0n ? b.commOut : 0n,
            gstPaise: b.gstOut > 0n ? b.gstOut : 0n, accountingTreatment: p.accounting_treatment, gstTreatment: p.gst_treatment, adminActionId: ctx.action.id,
            directorId: ctx.directorId } });
          await this.commission.post(tx, o.id, 'write_off', -w.amountPaise, { gst_paise: (-w.gstPaise).toString(), admin_action_id: ctx.action.id, document_ref: w.id });
          ids.push(w.id);
        }
        if (ids.length === 0) throw new StaleActionError('Nothing is outstanding to write off.');
        await this.finance.transition(tx, o.id, 'written_off');
        for (const l of out.lines) await this.finance.refreshInvoice(tx, l.invoiceId);
        await this.audit.write(tx, { action: 'commission.written_off', resourceType: 'commission_obligation', resourceId: o.id,
          before: { status: o.status }, after: { status: 'written_off', writeoff_ids: ids, accounting_treatment: p.accounting_treatment, gst_treatment: p.gst_treatment },
          makerCheckerId: ctx.action.id }, ctx.req);
        return { obligation_id: o.id, status: 'written_off', writeoff_ids: ids };
      },
    });

    this.registry.register<z.infer<typeof WriteOffReverse>>({ ...base, type: 'commission.write_off_reverse', targetType: 'commission_writeoff',
      description: 'Reverse a write-off (for example a late recovery)', parse: (p) => WriteOffReverse.parse(p), targetId: (p) => p.writeoff_id,
      partyOrgIds: async (p, tx) => {
        const w = await tx.commissionLineWriteoff.findUnique({ where: { id: p.writeoff_id }, include: { line: { include: { obligation: true } } } });
        return w ? [w.line.obligation.obligorOrgId] : [];
      },
      validate: async (p, tx) => {
        const w = await tx.commissionLineWriteoff.findUnique({ where: { id: p.writeoff_id } });
        if (!w || w.kind !== 'apply') throw Errors.notFound();
      },
      execute: async (ctx, p) => {
        const tx = ctx.tx;
        const w = await tx.commissionLineWriteoff.findUniqueOrThrow({ where: { id: p.writeoff_id }, include: { line: true } });
        const o = await this.finance.lockObligation(tx, w.line.obligationId);
        if (await tx.commissionLineWriteoff.findFirst({ where: { reversesWriteoffId: w.id } })) throw new StaleActionError('Already reversed.');
        const entry = await tx.commissionLedgerEntry.findFirstOrThrow({ where: { obligationId: o.id, entryType: 'write_off', documentRef: w.id } });
        const rev = await tx.commissionLineWriteoff.create({ data: { id: crypto.randomUUID(), lineId: w.lineId, kind: 'reverse', reversesWriteoffId: w.id,
          amountPaise: w.amountPaise, gstPaise: w.gstPaise, accountingTreatment: w.accountingTreatment, gstTreatment: w.gstTreatment, adminActionId: ctx.action.id } });
        await this.commission.post(tx, o.id, 'write_off_reversal', -entry.amountPaise, { gst_paise: (-entry.gstPaise).toString(), reverses_entry_id: entry.id,
          admin_action_id: ctx.action.id, document_ref: rev.id });
        if (o.status === 'written_off') {
          const paid = await tx.$queryRaw<{ s: bigint }[]>`SELECT COALESCE(SUM(amount_paise + gst_paise), 0)::bigint AS s FROM commission_ledger
            WHERE obligation_id = ${o.id}::uuid AND entry_type IN ('payment','payment_reversal')`;
          await this.finance.transition(tx, o.id, (paid[0]?.s ?? 0n) < 0n ? 'partially_paid' : 'due');
        }
        await this.finance.refreshInvoice(tx, w.line.invoiceId);
        await this.audit.write(tx, { action: 'commission.write_off_reversed', resourceType: 'commission_obligation', resourceId: o.id,
          after: { writeoff_id: w.id, reversal_id: rev.id }, makerCheckerId: ctx.action.id }, ctx.req);
        return { obligation_id: o.id, reversal_id: rev.id };
      },
    });

    this.registry.register<z.infer<typeof Correct>>({ ...base, type: 'commission.correct', targetType: 'commission_obligation',
      description: 'Correct commission (an adjustment; a credit note or supplementary line if it is invoiced)', parse: (p) => Correct.parse(p),
      targetId: (p) => p.obligation_id, partyOrgIds: (p, tx) => this.obligorOf(p.obligation_id, tx),
      validate: async (p, tx) => {
        const o = await tx.commissionObligation.findUnique({ where: { id: p.obligation_id } });
        if (!o) throw Errors.notFound();
        if (!['accrued', 'due', 'partially_paid', 'paid'].includes(o.status)) throw new AppError(409, 'OBLIGATION_NOT_OPEN', `The obligation is ${o.status}.`);
        if (o.status !== 'accrued' && !p.document_ref) throw Errors.business('DOCUMENT_REF_REQUIRED', 'The obligation is invoiced: the correction needs the credit note or supplementary invoice reference.');
      },
      execute: async (ctx, p) => {
        const tx = ctx.tx;
        const o = await this.finance.lockObligation(tx, p.obligation_id);
        if (!['accrued', 'due', 'partially_paid', 'paid'].includes(o.status)) throw new StaleActionError(`The obligation is now ${o.status}.`);
        const snap = o.ruleSnapshot as { gst_rate_bps: number | null; sac_code: string | null };
        await this.commission.post(tx, o.id, 'adjustment', BigInt(p.amount_paise), { admin_action_id: ctx.action.id, reason_code: 'correction',
          tax_treatment: { rate_bps: snap.gst_rate_bps, sac: snap.sac_code, supply_type: null } });
        // §9.8 [v3]: a Finance correction executes only together with its credit note or supplementary line (K6).
        const document = o.status === 'accrued' ? null
          : await this.finance.documentUncovered(tx, o.id, { external_ref: p.document_ref!, reason: 'commission correction', admin_action_id: ctx.action.id }, ctx.checkerId, ctx.req);
        await this.audit.write(tx, { action: 'commission.adjusted', resourceType: 'commission_obligation', resourceId: o.id,
          after: { amount_paise: p.amount_paise, document }, makerCheckerId: ctx.action.id }, ctx.req);
        return { obligation_id: o.id, document };
      },
    });

    this.registry.register<z.infer<typeof Reverse>>({ ...base, type: 'commission.reverse', targetType: 'commission_obligation',
      description: 'Reverse an obligation (the net commission to zero; a credit note if it is invoiced)', parse: (p) => Reverse.parse(p),
      targetId: (p) => p.obligation_id, partyOrgIds: (p, tx) => this.obligorOf(p.obligation_id, tx),
      validate: async (p, tx) => {
        const o = await tx.commissionObligation.findUnique({ where: { id: p.obligation_id } });
        if (!o) throw Errors.notFound();
        if (!['accrued', 'due', 'partially_paid', 'paid'].includes(o.status)) throw new AppError(409, 'OBLIGATION_NOT_OPEN', `The obligation is ${o.status}.`);
        if (o.status !== 'accrued' && !p.credit_note_ref) throw Errors.business('CREDIT_NOTE_REF_REQUIRED', 'The obligation is invoiced: the reversal needs the credit note reference.');
      },
      execute: async (ctx, p) => {
        const tx = ctx.tx;
        const o = await this.finance.lockObligation(tx, p.obligation_id);
        if (!['accrued', 'due', 'partially_paid', 'paid'].includes(o.status)) throw new StaleActionError(`The obligation is now ${o.status}.`);
        const live = await tx.$queryRaw<{ id: string; amount_paise: bigint }[]>`SELECT a.id::text AS id, a.amount_paise FROM commission_ledger a
          WHERE a.obligation_id = ${o.id}::uuid AND a.entry_type = 'accrual' AND NOT EXISTS (SELECT 1 FROM commission_ledger r WHERE r.reverses_entry_id = a.id)`;
        if (live[0]) await this.commission.post(tx, o.id, 'reversal', -live[0].amount_paise, { reverses_entry_id: live[0].id, reason_code: 'obligation_reversed' });
        const rest = await tx.$queryRaw<{ s: bigint }[]>`SELECT COALESCE(SUM(amount_paise), 0)::bigint AS s FROM commission_ledger
          WHERE obligation_id = ${o.id}::uuid AND entry_type IN ('adjustment', 'waiver')`;
        const restSum = rest[0]?.s ?? 0n;
        if (restSum !== 0n) {
          const snap = o.ruleSnapshot as { gst_rate_bps: number | null; sac_code: string | null };
          await this.commission.post(tx, o.id, 'adjustment', -restSum, { admin_action_id: ctx.action.id, reason_code: 'obligation_reversed',
            tax_treatment: { rate_bps: snap.gst_rate_bps, sac: snap.sac_code, supply_type: null } });
        }
        const document = o.status === 'accrued' ? null
          : await this.finance.documentUncovered(tx, o.id, { external_ref: p.credit_note_ref!, reason: 'obligation reversed', admin_action_id: ctx.action.id }, ctx.checkerId, ctx.req,
            { refreshObligation: false });
        await this.finance.transition(tx, o.id, 'reversed');
        await this.audit.write(tx, { action: 'commission.reversed', resourceType: 'commission_obligation', resourceId: o.id,
          before: { status: o.status }, after: { status: 'reversed', document }, makerCheckerId: ctx.action.id }, ctx.req);
        return { obligation_id: o.id, status: 'reversed', document };
      },
    });

    this.registry.register<z.infer<typeof CreditRefund>>({ ...base, type: 'commission.credit_refund', targetType: 'commission_credit_refund',
      description: 'Refund a credit balance (payee bank details verified offline first)', parse: (p) => CreditRefund.parse(p),
      targetId: (p) => p.refund_id ?? null, partyOrgIds: (p, tx) => this.obligorOf(p.obligation_id, tx),
      prepare: async (p, makerId, tx) => {
        if (p.refund_id) throw Errors.validation([{ path: 'refund_id', message: 'Set by the server' }]);
        await this.assertRefundable(tx, p.obligation_id, p.line_id, BigInt(p.amount_paise));
        const o = await tx.commissionObligation.findUniqueOrThrow({ where: { id: p.obligation_id } });
        const r = await tx.commissionCreditRefund.create({ data: { id: crypto.randomUUID(), obligationId: o.id, lineId: p.line_id, payerOrgId: o.obligorOrgId,
          amountPaise: BigInt(p.amount_paise), payeeBankVerificationRef: p.payee_bank_verification_ref, requestedBy: makerId } });
        await this.audit.write(tx, { action: 'credit_refund.requested', resourceType: 'commission_credit_refund', resourceId: r.id,
          after: { obligation_id: o.id, line_id: p.line_id, amount_paise: p.amount_paise }, actorUserId: makerId });
        return { ...p, refund_id: r.id };
      },
      execute: async (ctx, p) => {
        const tx = ctx.tx;
        const r = await tx.commissionCreditRefund.findUniqueOrThrow({ where: { id: p.refund_id! } });
        if (r.status !== 'requested') throw new StaleActionError(`The refund is ${r.status}.`);
        await this.finance.lockObligation(tx, r.obligationId);
        try {
          await this.assertRefundable(tx, r.obligationId, r.lineId, r.amountPaise, r.id);
        } catch (e) {
          throw new StaleActionError((e as Error).message);
        }
        await tx.commissionCreditRefund.update({ where: { id: r.id }, data: { status: 'approved', adminActionId: ctx.action.id } });
        await this.audit.write(tx, { action: 'credit_refund.approved', resourceType: 'commission_credit_refund', resourceId: r.id,
          before: { status: 'requested' }, after: { status: 'approved' }, makerCheckerId: ctx.action.id }, ctx.req);
        return { refund_id: r.id, status: 'approved' };
      },
      onReject: async (ctx, p) => {
        const r = await ctx.tx.commissionCreditRefund.findUnique({ where: { id: p.refund_id! } });
        if (r?.status === 'requested') {
          await ctx.tx.commissionCreditRefund.update({ where: { id: r.id }, data: { status: 'rejected' } });
          await this.audit.write(ctx.tx, { action: 'credit_refund.rejected', resourceType: 'commission_credit_refund', resourceId: r.id,
            before: { status: 'requested' }, after: { status: 'rejected' }, makerCheckerId: ctx.action.id }, ctx.req);
        }
      },
    });

    this.registry.register<z.infer<typeof CreditRefundCancel>>({ ...base, type: 'commission.credit_refund_cancel', targetType: 'commission_credit_refund',
      description: 'Cancel an approved, unpaid credit refund', parse: (p) => CreditRefundCancel.parse(p), targetId: (p) => p.refund_id,
      partyOrgIds: async (p, tx) => { const r = await tx.commissionCreditRefund.findUnique({ where: { id: p.refund_id } }); return r ? [r.payerOrgId] : []; },
      validate: async (p, tx) => {
        const r = await tx.commissionCreditRefund.findUnique({ where: { id: p.refund_id } });
        if (!r) throw Errors.notFound();
        if (r.status !== 'approved') throw new AppError(409, 'REFUND_NOT_APPROVED', 'Only an approved, unpaid refund can be cancelled (a paid one can only fail).');
      },
      execute: async (ctx, p) => {
        const r = await ctx.tx.commissionCreditRefund.findUniqueOrThrow({ where: { id: p.refund_id } });
        if (r.status !== 'approved') throw new StaleActionError(`The refund is ${r.status}.`);
        await ctx.tx.commissionCreditRefund.update({ where: { id: r.id }, data: { status: 'cancelled' } });
        await this.audit.write(ctx.tx, { action: 'credit_refund.cancelled', resourceType: 'commission_credit_refund', resourceId: r.id,
          before: { status: 'approved' }, after: { status: 'cancelled' }, makerCheckerId: ctx.action.id }, ctx.req);
        return { refund_id: r.id, status: 'cancelled' };
      },
    });
  }

  /** §9.10 cancellation conditions: no active allocations, credit notes, write-offs or credit refunds on the invoice. */
  private async assertCancellable(tx: Tx, invoiceId: string) {
    const inv = await tx.commissionInvoice.findUnique({ where: { id: invoiceId } });
    if (!inv) throw Errors.notFound();
    if (inv.status === 'partially_paid' || inv.status === 'paid') {
      throw new AppError(409, 'INVOICE_HAS_ACTIVITY', 'The invoice has payments allocated: reverse or reallocate them first, or use a credit note.');
    }
    if (inv.status !== 'issued') throw new AppError(409, 'INVOICE_NOT_ISSUED', 'Only an issued invoice can be cancelled.');
    const lines = (await tx.commissionInvoiceLine.findMany({ where: { invoiceId }, select: { id: true } })).map((l) => l.id);
    const [alloc, notes, wos, refunds] = await Promise.all([
      tx.$queryRaw<{ s: bigint }[]>`SELECT COALESCE(SUM(CASE kind WHEN 'apply' THEN amount_paise ELSE -amount_paise END), 0)::bigint AS s
        FROM commission_payment_allocations WHERE invoice_id = ${invoiceId}::uuid`,
      tx.commissionCreditNote.count({ where: { invoiceId } }),
      tx.commissionLineWriteoff.count({ where: { lineId: { in: lines } } }),
      tx.commissionCreditRefund.count({ where: { lineId: { in: lines }, status: { notIn: ['rejected', 'cancelled'] } } }),
    ]);
    if ((alloc[0]?.s ?? 0n) !== 0n || notes > 0 || wos > 0 || refunds > 0) {
      throw new AppError(409, 'INVOICE_HAS_ACTIVITY', 'The invoice has payments, credit notes, write-offs or refunds: reverse or reallocate them first, or use a credit note.');
    }
  }

  /** A refund is at most the line's credit balance (negative IB), net of other open refunds. */
  private async assertRefundable(tx: Tx, obligationId: string, lineId: string, amount: bigint, excludeRefundId?: string) {
    const line = await tx.commissionInvoiceLine.findUnique({ where: { id: lineId } });
    if (!line || line.obligationId !== obligationId) throw Errors.notFound();
    const b = await this.finance.lineBalance(tx, lineId);
    const open = await tx.commissionCreditRefund.aggregate({ where: { lineId, status: { in: ['requested', 'approved'] },
      ...(excludeRefundId ? { id: { not: excludeRefundId } } : {}) }, _sum: { amountPaise: true } });
    const credit = -b.ib - (open._sum.amountPaise ?? 0n);
    if (amount > credit) throw Errors.business('REFUND_EXCEEDS_CREDIT', 'The refund exceeds the credit balance on this line.');
  }
}
