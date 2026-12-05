import { Injectable } from '@nestjs/common';
import { Prisma } from '@ucoex/database';
import * as crypto from 'node:crypto';
import { AuditService } from '../../platform/audit.service';
import { AppError, Errors } from '../../platform/errors';
import { MailService } from '../../platform/mail.service';
import { PrismaService, Tx } from '../../platform/prisma.service';
import type { AppRequest } from '../../platform/request';
import { SettingsService } from '../settings/settings.service';
import { CommissionService } from './commission.service';

// M5 commission finance (v3.2 §9.8–9.11, §11.15, §11.16). The ledger (commission_ledger) is the source of truth; invoices,
// lines, credit notes, write-offs, allocations and refunds are the "invoice side". Every money movement posts through
// CommissionService.post() (commission_post_entry) in the same transaction as its document, and obligation status changes go
// through commission_obligation_transition() — the database refuses anything else.

export const COMMISSION_TYPES = ['accrual', 'adjustment', 'reversal', 'waiver'] as const; // the entries counted in Δ(o)
const OPEN_INVOICE = ['issued', 'partially_paid', 'paid'];

export interface TaxTreatment { rate_bps: number | null; sac: string | null; supply_type?: string | null }
export interface InvoicingEntity { legal_name: string; gstin: string; pan: string; state: string; address: string }
export interface LineBalance { lineId: string; commOut: bigint; gstOut: bigint; ib: bigint }

/** India financial year (April–March) for an IST calendar date: 2026-11-20 → "2026-27". */
export function financialYear(isoDate: string): string {
  const [y, m] = isoDate.split('-').map(Number) as [number, number];
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}
/** Today's date in India (YYYY-MM-DD). */
export function istDate(d = new Date()): string {
  return new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}
/** GST on an amount at rate_bps, rounded half up to the paisa (§0.2 rounding). */
export function gstOn(amount: bigint, rateBps: number): bigint {
  if (amount <= 0n) return 0n;
  return (amount * BigInt(rateBps) + 5000n) / 10000n;
}
/** §9.8 GST split: an allocation splits in proportion to the line's outstanding commission and GST; the remainder to commission. */
export function splitAllocation(amount: bigint, commOut: bigint, gstOut: bigint): { comm: bigint; gst: bigint } {
  const total = commOut + gstOut;
  if (total <= 0n || gstOut <= 0n) return { comm: amount, gst: 0n };
  const gst = (amount * gstOut) / total; // floor: any rounding remainder goes to commission
  return { comm: amount - gst, gst };
}
const sameTreatment = (a: TaxTreatment | null, b: TaxTreatment | null) =>
  (a?.rate_bps ?? null) === (b?.rate_bps ?? null) && (a?.sac ?? null) === (b?.sac ?? null);

@Injectable()
export class FinanceService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly settings: SettingsService,
    private readonly commission: CommissionService, private readonly mail: MailService) {}

  // ───────── shared ledger reads (used by actions and reconciliation) ─────────

  /** Commission entries of an obligation with no ACTIVE coverage: Δ(o) is their sum (§9.8). */
  async uncovered(tx: Tx | PrismaService, obligationId: string) {
    return tx.$queryRaw<{ id: string; amount_paise: bigint; tax_treatment: TaxTreatment | null; entry_type: string }[]>`
      SELECT e.id::text AS id, e.amount_paise, e.tax_treatment, e.entry_type FROM commission_ledger e
       WHERE e.obligation_id = ${obligationId}::uuid AND e.entry_type IN ('accrual','adjustment','reversal','waiver')
         AND NOT EXISTS (SELECT 1 FROM commission_entry_coverage c WHERE c.entry_id = e.id
                           AND NOT EXISTS (SELECT 1 FROM commission_coverage_releases r WHERE r.coverage_id = c.id))
       ORDER BY e.at, e.id`;
  }

  /** IB(line) and its commission and GST shares, computed only from invoice-side tables (§9.8 (c)). */
  async lineBalance(tx: Tx | PrismaService, lineId: string): Promise<LineBalance> {
    const r = await tx.$queryRaw<{ amount: bigint; gst: bigint; pay_amt: bigint; pay_gst: bigint; cn_amt: bigint; cn_gst: bigint;
      wo_amt: bigint; wo_gst: bigint; refunds: bigint }[]>`
      SELECT l.amount_paise AS amount, l.gst_paise AS gst,
        COALESCE((SELECT SUM(e.amount_paise) FROM commission_ledger e JOIN commission_payment_allocations a ON a.id = e.allocation_id WHERE a.line_id = l.id), 0)::bigint AS pay_amt,
        COALESCE((SELECT SUM(e.gst_paise) FROM commission_ledger e JOIN commission_payment_allocations a ON a.id = e.allocation_id WHERE a.line_id = l.id), 0)::bigint AS pay_gst,
        COALESCE((SELECT SUM(c.amount_paise) FROM commission_credit_notes c WHERE c.line_id = l.id), 0)::bigint AS cn_amt,
        COALESCE((SELECT SUM(c.gst_paise) FROM commission_credit_notes c WHERE c.line_id = l.id), 0)::bigint AS cn_gst,
        COALESCE((SELECT SUM(CASE w.kind WHEN 'apply' THEN w.amount_paise ELSE -w.amount_paise END) FROM commission_line_writeoffs w WHERE w.line_id = l.id), 0)::bigint AS wo_amt,
        COALESCE((SELECT SUM(CASE w.kind WHEN 'apply' THEN w.gst_paise ELSE -w.gst_paise END) FROM commission_line_writeoffs w WHERE w.line_id = l.id), 0)::bigint AS wo_gst,
        COALESCE((SELECT SUM(f.amount_paise) FROM commission_credit_refunds f WHERE f.line_id = l.id AND f.status = 'paid'), 0)::bigint AS refunds
      FROM commission_invoice_lines l WHERE l.id = ${lineId}::uuid`;
    const b = r[0];
    if (!b) throw Errors.notFound();
    const commOut = b.amount + b.pay_amt - b.cn_amt - b.wo_amt + b.refunds;
    const gstOut = b.gst + b.pay_gst - b.cn_gst - b.wo_gst;
    return { lineId, commOut, gstOut, ib: commOut + gstOut };
  }

  /** Active lines of an obligation on an issued (or later) invoice — the lines that count in R1. */
  async activeIssuedLines(tx: Tx | PrismaService, obligationId: string) {
    return tx.commissionInvoiceLine.findMany({ where: { obligationId, status: 'active', invoice: { status: { in: OPEN_INVOICE } } },
      orderBy: { createdAt: 'asc' } });
  }

  async lockObligation(tx: Tx, obligationId: string) {
    await tx.$queryRaw`SELECT id FROM commission_obligations WHERE id = ${obligationId}::uuid FOR UPDATE`;
    return tx.commissionObligation.findUniqueOrThrow({ where: { id: obligationId } });
  }

  async transition(tx: Tx, obligationId: string, to: string, line?: { id: string | null }) {
    try {
      await tx.$executeRaw`SELECT commission_obligation_transition(${obligationId}::uuid, ${to}, ${line?.id ?? null}::uuid, ${line !== undefined})`;
    } catch (e) {
      if (String((e as Error).message).includes('OBLIGATION_TRANSITION_INVALID')) {
        throw new AppError(409, 'OBLIGATION_TRANSITION_INVALID', 'This commission obligation cannot move to that status now.');
      }
      throw e;
    }
  }

  /** §11.15: an obligation with an issued line is due, partially_paid or paid according to its ledger balance and payments. */
  async refreshObligation(tx: Tx, obligationId: string): Promise<string> {
    const o = await tx.commissionObligation.findUniqueOrThrow({ where: { id: obligationId } });
    if (!['due', 'partially_paid', 'paid'].includes(o.status)) return o.status;
    const paid = await tx.$queryRaw<{ s: bigint }[]>`SELECT COALESCE(SUM(amount_paise + gst_paise), 0)::bigint AS s FROM commission_ledger
      WHERE obligation_id = ${obligationId}::uuid AND entry_type IN ('payment','payment_reversal')`;
    const to = o.balancePaise <= 0n ? 'paid' : (paid[0]?.s ?? 0n) < 0n ? 'partially_paid' : 'due';
    if (to !== o.status) {
      await this.transition(tx, obligationId, to);
      await this.audit.write(tx, { action: to === 'paid' ? 'commission.paid' : 'commission.reopened', resourceType: 'commission_obligation',
        resourceId: obligationId, before: { status: o.status }, after: { status: to, balance_paise: o.balancePaise.toString() } });
    }
    return to;
  }

  /** §11.16: issued → partially_paid → paid from the lines' IB and allocations (and back on reversals). */
  async refreshInvoice(tx: Tx, invoiceId: string): Promise<string> {
    const inv = await tx.commissionInvoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { lines: { where: { status: 'active' } } } });
    if (!OPEN_INVOICE.includes(inv.status)) return inv.status;
    const balances = await Promise.all(inv.lines.map((l) => this.lineBalance(tx, l.id)));
    const applied = await tx.$queryRaw<{ s: bigint }[]>`SELECT COALESCE(SUM(CASE kind WHEN 'apply' THEN amount_paise ELSE -amount_paise END), 0)::bigint AS s
      FROM commission_payment_allocations WHERE invoice_id = ${invoiceId}::uuid`;
    const to = balances.length > 0 && balances.every((b) => b.ib <= 0n) ? 'paid' : (applied[0]?.s ?? 0n) > 0n ? 'partially_paid' : 'issued';
    if (to !== inv.status) {
      await tx.commissionInvoice.update({ where: { id: invoiceId }, data: { status: to } });
      await this.audit.write(tx, { action: `invoice.${to}`, resourceType: 'commission_invoice', resourceId: invoiceId,
        before: { status: inv.status }, after: { status: to } });
    }
    return to;
  }

  private async cover(tx: Tx, entryIds: string[], doc: { lineId?: string; creditNoteId?: string; writeoffId?: string; creditRefundId?: string }) {
    for (const entryId of entryIds) {
      await tx.commissionEntryCoverage.create({ data: { id: crypto.randomUUID(), entryId, lineId: doc.lineId ?? null, creditNoteId: doc.creditNoteId ?? null,
        writeoffId: doc.writeoffId ?? null, creditRefundId: doc.creditRefundId ?? null } });
    }
  }

  /** The uncovered entries as one document: they must share one tax treatment (§9.8 [v3]) — otherwise 422 MIXED_TAX_TREATMENT. */
  private coveredSet(entries: { id: string; amount_paise: bigint; tax_treatment: TaxTreatment | null }[]) {
    const t = entries[0]?.tax_treatment ?? null;
    if (entries.some((e) => !sameTreatment(e.tax_treatment, t))) {
      throw Errors.business('MIXED_TAX_TREATMENT', 'These commission entries have different tax treatments; issue one document per treatment.');
    }
    const sum = entries.reduce((s, e) => s + e.amount_paise, 0n);
    return { treatment: t, sum, ids: entries.map((e) => e.id) };
  }

  private rateOf(t: TaxTreatment | null): number {
    if (t?.rate_bps === null || t?.rate_bps === undefined) {
      throw Errors.business('TAX_RATE_MISSING', 'The commission rule has no GST rate. The rate needs the CA\'s confirmation (G2-L2) before invoicing.');
    }
    return t.rate_bps;
  }

  // ───────── invoices (§9.10 steps 1–2, §11.16) ─────────

  /** Draft: one primary line per accrued external obligation of one org, for its uncovered amount Δ(o). */
  async createDraft(input: { org_id: string; obligation_ids: string[]; replaces_invoice_id?: string }, userId: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const org = await tx.organization.findUnique({ where: { id: input.org_id } });
      if (!org) throw Errors.notFound();
      if (input.replaces_invoice_id) {
        const old = await tx.commissionInvoice.findUnique({ where: { id: input.replaces_invoice_id } });
        if (!old || old.status !== 'cancelled' || old.orgId !== input.org_id) {
          throw Errors.business('REPLACES_INVALID', 'Only a cancelled invoice of the same organization can be replaced.');
        }
      }
      const invoice = await tx.commissionInvoice.create({ data: { id: crypto.randomUUID(), orgId: input.org_id, createdBy: userId,
        replacesInvoiceId: input.replaces_invoice_id ?? null } });
      await this.audit.write(tx, { action: 'invoice.drafted', resourceType: 'commission_invoice', resourceId: invoice.id,
        after: { org_id: input.org_id, replaces_invoice_id: input.replaces_invoice_id ?? null } }, req);
      await this.addLinesTx(tx, invoice.id, input.obligation_ids, req);
      return this.invoiceView(tx, invoice.id, true);
    });
  }

  async addLines(invoiceId: string, obligationIds: string[], req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      await this.addLinesTx(tx, invoiceId, obligationIds, req);
      return this.invoiceView(tx, invoiceId, true);
    });
  }

  private async addLinesTx(tx: Tx, invoiceId: string, obligationIds: string[], req: AppRequest) {
    const inv = await this.lockInvoice(tx, invoiceId);
    if (inv.status !== 'draft') throw new AppError(409, 'INVOICE_NOT_DRAFT', 'Lines can be added only to a draft invoice.');
    for (const oid of [...new Set(obligationIds)].sort()) {
      const o = await this.lockObligation(tx, oid);
      if (o.obligorOrgId !== inv.orgId) throw Errors.business('ORG_MISMATCH', 'Every line must be an obligation of the invoiced organization.');
      if (o.treatment !== 'external') throw Errors.business('INTERNAL_OBLIGATION', 'Internal obligations are never invoiced (§9.10).');
      if (o.status !== 'accrued') throw new AppError(409, 'OBLIGATION_NOT_ACCRUED', `Obligation ${oid} is ${o.status}; only accrued obligations are invoiced.`);
      const set = this.coveredSet(await this.uncovered(tx, oid));
      if (set.sum <= 0n) throw Errors.business('NOTHING_TO_INVOICE', `Obligation ${oid} has no uninvoiced commission.`);
      const gst = gstOn(set.sum, this.rateOf(set.treatment));
      const line = await tx.commissionInvoiceLine.create({ data: { id: crypto.randomUUID(), invoiceId, obligationId: oid, kind: 'primary',
        amountPaise: set.sum, gstPaise: gst, taxTreatment: { rate_bps: set.treatment?.rate_bps ?? null, sac: set.treatment?.sac ?? null } } })
        .catch((e) => {
          if ((e as { code?: string }).code === 'P2002') throw new AppError(409, 'ALREADY_INVOICED', 'This obligation is already on an active invoice line.');
          throw e;
        });
      await this.transition(tx, oid, 'invoiced', { id: line.id });
      await this.audit.write(tx, { action: 'commission.invoiced', resourceType: 'commission_obligation', resourceId: oid,
        before: { status: 'accrued' }, after: { status: 'invoiced', line_id: line.id, invoice_id: invoiceId, amount_paise: set.sum.toString() } }, req);
    }
  }

  async removeLine(invoiceId: string, lineId: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const inv = await this.lockInvoice(tx, invoiceId);
      if (inv.status !== 'draft') throw new AppError(409, 'INVOICE_NOT_DRAFT', 'Lines can be removed only from a draft invoice.');
      const line = await tx.commissionInvoiceLine.findFirst({ where: { id: lineId, invoiceId, status: 'active' } });
      if (!line) throw Errors.notFound();
      await this.releaseDraftLine(tx, line.id, line.obligationId, req);
      return this.invoiceView(tx, invoiceId, true);
    });
  }

  async discard(invoiceId: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const inv = await this.lockInvoice(tx, invoiceId);
      if (inv.status !== 'draft') throw new AppError(409, 'INVOICE_NOT_DRAFT', 'Only a draft invoice can be discarded; an issued one is cancelled (maker-checker).');
      for (const l of await tx.commissionInvoiceLine.findMany({ where: { invoiceId, status: 'active' } })) await this.releaseDraftLine(tx, l.id, l.obligationId, req);
      await tx.commissionInvoice.update({ where: { id: invoiceId }, data: { status: 'discarded' } });
      await this.audit.write(tx, { action: 'invoice.discarded', resourceType: 'commission_invoice', resourceId: invoiceId,
        before: { status: 'draft' }, after: { status: 'discarded' } }, req);
      return { id: invoiceId, status: 'discarded' };
    });
  }

  private async releaseDraftLine(tx: Tx, lineId: string, obligationId: string, req: AppRequest) {
    await this.lockObligation(tx, obligationId);
    await tx.commissionInvoiceLine.update({ where: { id: lineId }, data: { status: 'released', releasedAt: new Date() } });
    await this.transition(tx, obligationId, 'accrued', { id: null });
    await this.audit.write(tx, { action: 'commission.invoice_released', resourceType: 'commission_obligation', resourceId: obligationId,
      before: { status: 'invoiced', line_id: lineId }, after: { status: 'accrued' }, reason: 'draft line removed' }, req);
  }

  /**
   * Issue (§9.10 step 2): needs the B26 entity; numbers come from a gapless per-FY sequence inside the transaction; each line
   * must still equal its obligation's Δ (otherwise 409 INVOICE_STALE: remove and re-add it); GST is posted (invoice_gst) and
   * the entries are covered by the line; obligations become due. No editing after issue.
   */
  async issue(invoiceId: string, input: { external_ref: string; invoice_date?: string }, userId: string, req: AppRequest) {
    const result = await this.prisma.$transaction(async (tx) => {
      const inv = await this.lockInvoice(tx, invoiceId);
      if (inv.status !== 'draft') throw new AppError(409, 'INVOICE_NOT_DRAFT', `This invoice is ${inv.status}.`);
      const entity = await this.settings.get<InvoicingEntity | null>('commission_invoicing_entity', new Date(), tx);
      if (!entity || !entity.legal_name || !entity.gstin || !entity.state) {
        throw Errors.business('INVOICING_ENTITY_NOT_CONFIGURED', 'COSMY Group has not configured the invoicing entity (B26: CORP-01 and CA validation). Invoices cannot be issued yet.');
      }
      const lines = await tx.commissionInvoiceLine.findMany({ where: { invoiceId, status: 'active' }, orderBy: { createdAt: 'asc' } });
      if (lines.length === 0) throw Errors.business('INVOICE_EMPTY', 'The invoice has no lines.');
      const org = await tx.organization.findUniqueOrThrow({ where: { id: inv.orgId } });
      if (!org.state) throw Errors.business('PLACE_OF_SUPPLY_UNKNOWN', 'The organization has no state recorded, so the place of supply is unknown.');
      const supplyType = org.state.trim().toLowerCase() === entity.state.trim().toLowerCase() ? 'intra_state' : 'inter_state';
      let subtotal = 0n;
      let gstTotal = 0n;
      for (const line of lines) {
        await this.lockObligation(tx, line.obligationId);
        const set = this.coveredSet(await this.uncovered(tx, line.obligationId));
        if (set.sum !== line.amountPaise || !sameTreatment(set.treatment, line.taxTreatment as unknown as TaxTreatment)) {
          throw new AppError(409, 'INVOICE_STALE', 'A line no longer matches its obligation (the commission changed). Remove the line and add it again.');
        }
        await this.cover(tx, set.ids, { lineId: line.id });
        if (line.gstPaise > 0n) {
          await this.commission.post(tx, line.obligationId, 'invoice_gst', 0n, { gst_paise: line.gstPaise.toString(), document_ref: line.id,
            tax_treatment: { ...(line.taxTreatment as object), supply_type: supplyType } });
        }
        await this.transition(tx, line.obligationId, 'due');
        await this.audit.write(tx, { action: 'commission.due', resourceType: 'commission_obligation', resourceId: line.obligationId,
          before: { status: 'invoiced' }, after: { status: 'due', invoice_id: invoiceId } }, req);
        subtotal += line.amountPaise;
        gstTotal += line.gstPaise;
      }
      const invoiceDate = input.invoice_date ?? istDate();
      const fy = financialYear(invoiceDate);
      const counter = await tx.$queryRaw<{ last_no: number }[]>`
        INSERT INTO commission_invoice_counters (fy, last_no) VALUES (${fy}, 1)
        ON CONFLICT (fy) DO UPDATE SET last_no = commission_invoice_counters.last_no + 1 RETURNING last_no`;
      const dueDays = await this.settings.getInt('invoice_due_days', new Date(), tx);
      const due = new Date(`${invoiceDate}T00:00:00Z`);
      due.setUTCDate(due.getUTCDate() + dueDays);
      await tx.commissionInvoice.update({ where: { id: invoiceId }, data: { status: 'issued', fy, invoiceNo: counter[0]!.last_no,
        invoiceDate: new Date(`${invoiceDate}T00:00:00Z`), dueDate: due, issuingEntity: entity as unknown as Prisma.InputJsonValue,
        supplyType, subtotalPaise: subtotal, gstPaise: gstTotal, totalPaise: subtotal + gstTotal, externalRef: input.external_ref,
        issuedBy: userId, issuedAt: new Date() } });
      await this.audit.write(tx, { action: 'invoice.issued', resourceType: 'commission_invoice', resourceId: invoiceId,
        before: { status: 'draft' }, after: { status: 'issued', fy, invoice_no: counter[0]!.last_no, total_paise: (subtotal + gstTotal).toString(),
          external_ref: input.external_ref, due_date: due.toISOString().slice(0, 10) } }, req);
      return this.invoiceView(tx, invoiceId, true);
    });
    await this.notifyOrg(result.org_id, 'commission_invoice_issued', { invoice_no: result.number ?? '', total: result.total_paise,
      due_date: result.due_date ?? '' });
    return result;
  }

  /**
   * §9.8 posting rule for Finance: puts the obligation's uncovered commission (Δ) on its issued invoice — a supplementary line
   * for an increase, a credit note for a decrease — and clears invoice_correction_required. Used by the invoice-corrections
   * queue and by the correction, waiver and reversal actions (inside their approval transaction).
   */
  async documentUncovered(tx: Tx, obligationId: string, doc: { external_ref: string; reason: string; admin_action_id?: string | null },
    userId: string, req?: AppRequest, opts: { refreshObligation?: boolean } = {}): Promise<{ kind: 'supplementary_line' | 'credit_note' | 'none'; id: string | null }> {
    const o = await this.lockObligation(tx, obligationId);
    const set = this.coveredSet(await this.uncovered(tx, obligationId));
    const lines = await this.activeIssuedLines(tx, obligationId);
    const primary = lines.find((l) => l.kind === 'primary');
    if (!primary) throw Errors.business('NO_ISSUED_INVOICE', 'This obligation has no issued invoice line; its commission stays uninvoiced (Δ).');
    let out: { kind: 'supplementary_line' | 'credit_note' | 'none'; id: string | null } = { kind: 'none', id: null };
    if (set.sum > 0n) {
      const gst = gstOn(set.sum, this.rateOf(set.treatment));
      const line = await tx.commissionInvoiceLine.create({ data: { id: crypto.randomUUID(), invoiceId: primary.invoiceId, obligationId,
        kind: 'supplementary', amountPaise: set.sum, gstPaise: gst, taxTreatment: { rate_bps: set.treatment?.rate_bps ?? null, sac: set.treatment?.sac ?? null } } });
      await this.cover(tx, set.ids, { lineId: line.id });
      if (gst > 0n) await this.commission.post(tx, obligationId, 'invoice_gst', 0n, { gst_paise: gst.toString(), document_ref: line.id, tax_treatment: line.taxTreatment });
      await this.audit.write(tx, { action: 'invoice.supplementary_line', resourceType: 'commission_invoice', resourceId: primary.invoiceId,
        after: { line_id: line.id, obligation_id: obligationId, amount_paise: set.sum.toString(), gst_paise: gst.toString(), external_ref: doc.external_ref },
        reason: doc.reason, makerCheckerId: doc.admin_action_id ?? null }, req);
      out = { kind: 'supplementary_line', id: line.id };
    } else if (set.sum < 0n) {
      const amount = -set.sum;
      const gst = gstOn(amount, this.rateOf(set.treatment));
      const note = await tx.commissionCreditNote.create({ data: { id: crypto.randomUUID(), invoiceId: primary.invoiceId, lineId: primary.id,
        amountPaise: amount, gstPaise: gst, taxTreatment: { rate_bps: set.treatment?.rate_bps ?? null, sac: set.treatment?.sac ?? null },
        externalRef: doc.external_ref, reason: doc.reason, adminActionId: doc.admin_action_id ?? null, issuedBy: userId } });
      await this.cover(tx, set.ids, { creditNoteId: note.id });
      if (gst > 0n) await this.commission.post(tx, obligationId, 'credit_note_gst', 0n, { gst_paise: (-gst).toString(), document_ref: note.id, tax_treatment: note.taxTreatment });
      await this.audit.write(tx, { action: 'invoice.credit_note_issued', resourceType: 'commission_invoice', resourceId: primary.invoiceId,
        after: { credit_note_id: note.id, line_id: primary.id, amount_paise: amount.toString(), gst_paise: gst.toString(), external_ref: doc.external_ref },
        reason: doc.reason, makerCheckerId: doc.admin_action_id ?? null }, req);
      out = { kind: 'credit_note', id: note.id };
    }
    if (o.invoiceCorrectionRequired) await tx.commissionObligation.update({ where: { id: obligationId }, data: { invoiceCorrectionRequired: false } });
    // Waivers and reversals set their own terminal status (waived / reversed): a zero balance there is not "paid" (§11.15).
    if (opts.refreshObligation !== false) await this.refreshObligation(tx, obligationId);
    await this.refreshInvoice(tx, primary.invoiceId);
    return out;
  }

  async correctInvoice(obligationId: string, doc: { external_ref: string; reason: string }, userId: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const r = await this.documentUncovered(tx, obligationId, doc, userId, req);
      if (r.kind === 'none') throw Errors.business('NOTHING_TO_CORRECT', 'This obligation has no uninvoiced change.');
      return r;
    });
  }

  // ───────── payments (§9.10 step 3, §9.9) ─────────

  async recordPayment(input: { payer_org_id: string; amount_paise: string; received_on: string; method: string; bank_reference: string;
    evidence_file_id?: string; note?: string }, userId: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const org = await tx.organization.findUnique({ where: { id: input.payer_org_id } });
      if (!org) throw Errors.notFound();
      if (input.evidence_file_id) {
        const f = await tx.file.findUnique({ where: { id: input.evidence_file_id } });
        if (!f || f.uploadStatus !== 'verified') throw Errors.business('EVIDENCE_INVALID', 'The evidence file is not a verified upload.');
      }
      const p = await tx.commissionPayment.create({ data: { id: crypto.randomUUID(), payerOrgId: input.payer_org_id, amountPaise: BigInt(input.amount_paise),
        receivedOn: new Date(`${input.received_on}T00:00:00Z`), method: input.method, bankReference: input.bank_reference.trim(),
        evidenceFileId: input.evidence_file_id ?? null, note: input.note ?? null, recordedBy: userId } })
        .catch((e) => {
          if ((e as { code?: string }).code === 'P2002') throw new AppError(409, 'DUPLICATE_PAYMENT', 'A payment with this bank reference and date is already recorded for this organization.');
          throw e;
        });
      await this.audit.write(tx, { action: 'commission_payment.recorded', resourceType: 'commission_payment', resourceId: p.id,
        after: { payer_org_id: p.payerOrgId, amount_paise: p.amountPaise.toString(), received_on: input.received_on, method: p.method } }, req);
      return this.paymentView(p);
    });
  }

  /** Verification against the bank statement by a different user than the recorder (§5.4; DB CHECK as the backstop). */
  async verifyPayment(paymentId: string, userId: string, req: AppRequest) {
    const r = await this.prisma.$transaction(async (tx) => {
      const p = await this.lockPayment(tx, paymentId);
      if (p.status !== 'recorded') throw new AppError(409, 'PAYMENT_NOT_RECORDED', `This payment is ${p.status}.`);
      if (p.recordedBy === userId) throw Errors.forbidden('The person who recorded a payment cannot verify it (§5.4).');
      const v = await tx.commissionPayment.update({ where: { id: paymentId }, data: { status: 'verified', verifiedBy: userId, verifiedAt: new Date(),
        unallocatedPaise: p.amountPaise } });
      await this.audit.write(tx, { action: 'commission_payment.verified', resourceType: 'commission_payment', resourceId: paymentId,
        before: { status: 'recorded' }, after: { status: 'verified' } }, req);
      return this.paymentView(v);
    });
    await this.notifyOrg(r.payer_org_id, 'commission_payment_verified', { amount: r.amount_paise, received_on: r.received_on });
    return r;
  }

  async rejectPayment(paymentId: string, reason: string, userId: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const p = await this.lockPayment(tx, paymentId);
      if (p.status !== 'recorded') throw new AppError(409, 'PAYMENT_NOT_RECORDED', `This payment is ${p.status}.`);
      if (p.recordedBy === userId) throw Errors.forbidden('The person who recorded a payment cannot decide on it (§5.4).');
      const v = await tx.commissionPayment.update({ where: { id: paymentId }, data: { status: 'rejected', verifiedBy: userId, verifiedAt: new Date(), rejectedReason: reason } });
      await this.audit.write(tx, { action: 'commission_payment.rejected', resourceType: 'commission_payment', resourceId: paymentId,
        before: { status: 'recorded' }, after: { status: 'rejected' }, reason }, req);
      return this.paymentView(v);
    });
  }

  /** Allocation (§9.9): ≤ the payment's unallocated amount and ≤ IB(line), split commission/GST, one `payment` entry (R3). */
  async allocate(paymentId: string, input: { line_id: string; amount_paise: string }, userId: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const p = await this.lockPayment(tx, paymentId);
      if (p.status !== 'verified') throw new AppError(409, 'PAYMENT_NOT_VERIFIED', 'Only a verified payment can be allocated.');
      const amount = BigInt(input.amount_paise);
      if (amount <= 0n || amount > p.unallocatedPaise) throw Errors.business('ALLOCATION_EXCEEDS_PAYMENT', 'The amount exceeds the unallocated part of this payment.');
      const line = await tx.commissionInvoiceLine.findUnique({ where: { id: input.line_id }, include: { invoice: true } });
      if (!line || line.status !== 'active' || !OPEN_INVOICE.includes(line.invoice.status)) throw Errors.business('LINE_NOT_OPEN', 'The line is not on an issued invoice.');
      if (line.invoice.orgId !== p.payerOrgId) throw Errors.business('PAYER_MISMATCH', 'The payment and the invoice belong to different organizations.');
      await this.lockObligation(tx, line.obligationId);
      const b = await this.lineBalance(tx, line.id);
      if (amount > b.ib) throw Errors.business('ALLOCATION_EXCEEDS_LINE', 'The amount exceeds what is outstanding on this line.');
      const split = splitAllocation(amount, b.commOut, b.gstOut);
      const alloc = await tx.commissionPaymentAllocation.create({ data: { id: crypto.randomUUID(), paymentId, invoiceId: line.invoiceId, lineId: line.id,
        kind: 'apply', amountPaise: amount, createdBy: userId } });
      await this.commission.post(tx, line.obligationId, 'payment', -split.comm, { gst_paise: (-split.gst).toString(), allocation_id: alloc.id,
        tax_treatment: line.taxTreatment });
      await tx.commissionPayment.update({ where: { id: paymentId }, data: { unallocatedPaise: p.unallocatedPaise - amount } });
      await this.audit.write(tx, { action: 'commission.payment_applied', resourceType: 'commission_obligation', resourceId: line.obligationId,
        after: { allocation_id: alloc.id, payment_id: paymentId, line_id: line.id, amount_paise: amount.toString(), commission_paise: split.comm.toString(),
          gst_paise: split.gst.toString() } }, req);
      await this.refreshObligation(tx, line.obligationId);
      await this.refreshInvoice(tx, line.invoiceId);
      return { allocation_id: alloc.id, commission_paise: split.comm.toString(), gst_paise: split.gst.toString(),
        unallocated_paise: (p.unallocatedPaise - amount).toString() };
    });
  }

  /** Reverses one apply allocation (executed by an approved admin action): reverse row + exact `payment_reversal` entry. */
  async reverseAllocationTx(tx: Tx, allocationId: string, actionId: string, userId: string, req?: AppRequest) {
    const a = await tx.commissionPaymentAllocation.findUnique({ where: { id: allocationId }, include: { line: true } });
    if (!a || a.kind !== 'apply') throw Errors.notFound();
    if (await tx.commissionPaymentAllocation.findFirst({ where: { reversesAllocationId: a.id } })) {
      throw new AppError(409, 'ALREADY_REVERSED', 'This allocation is already reversed.');
    }
    await this.lockPayment(tx, a.paymentId);
    await this.lockObligation(tx, a.line.obligationId);
    const entry = await tx.commissionLedgerEntry.findFirstOrThrow({ where: { allocationId: a.id, entryType: 'payment' } });
    const rev = await tx.commissionPaymentAllocation.create({ data: { id: crypto.randomUUID(), paymentId: a.paymentId, invoiceId: a.invoiceId, lineId: a.lineId,
      kind: 'reverse', amountPaise: a.amountPaise, reversesAllocationId: a.id, adminActionId: actionId, createdBy: userId } });
    await this.commission.post(tx, a.line.obligationId, 'payment_reversal', -entry.amountPaise, { gst_paise: (-entry.gstPaise).toString(),
      reverses_entry_id: entry.id, allocation_id: rev.id, admin_action_id: actionId });
    const p = await tx.commissionPayment.findUniqueOrThrow({ where: { id: a.paymentId } });
    if (p.status === 'verified') await tx.commissionPayment.update({ where: { id: p.id }, data: { unallocatedPaise: p.unallocatedPaise + a.amountPaise } });
    await this.audit.write(tx, { action: 'commission.payment_reversed', resourceType: 'commission_obligation', resourceId: a.line.obligationId,
      after: { reversed_allocation_id: a.id, reverse_allocation_id: rev.id, amount_paise: a.amountPaise.toString() }, makerCheckerId: actionId }, req);
    await this.refreshObligation(tx, a.line.obligationId);
    await this.refreshInvoice(tx, a.invoiceId);
    return rev.id;
  }

  // ───────── credit refunds after approval (§11.20) ─────────

  /** approved → paid: only now is the `credit_refund` (+) entry posted and IB raised; the amount is re-checked under the lock. */
  async markRefundPaid(refundId: string, input: { bank_reference: string; paid_on: string }, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM commission_credit_refunds WHERE id = ${refundId}::uuid FOR UPDATE`;
      const r = await tx.commissionCreditRefund.findUnique({ where: { id: refundId } });
      if (!r) throw Errors.notFound();
      if (r.status !== 'approved') throw new AppError(409, 'REFUND_NOT_APPROVED', `The refund is ${r.status}.`);
      await this.lockObligation(tx, r.obligationId);
      const b = await this.lineBalance(tx, r.lineId);
      if (r.amountPaise > -b.ib) throw Errors.business('REFUND_EXCEEDS_CREDIT', 'The credit balance is now smaller than this refund. Cancel it and request a new one.');
      await tx.commissionCreditRefund.update({ where: { id: r.id }, data: { status: 'paid', bankReference: input.bank_reference, paidOn: new Date(`${input.paid_on}T00:00:00Z`) } });
      const entry = await this.commission.post(tx, r.obligationId, 'credit_refund', r.amountPaise, { document_ref: r.id });
      await this.refreshObligation(tx, r.obligationId);
      const line = await tx.commissionInvoiceLine.findUniqueOrThrow({ where: { id: r.lineId } });
      await this.refreshInvoice(tx, line.invoiceId);
      await this.audit.write(tx, { action: 'credit_refund.paid', resourceType: 'commission_credit_refund', resourceId: r.id,
        before: { status: 'approved' }, after: { status: 'paid', entry_id: entry, paid_on: input.paid_on } }, req);
      return { refund_id: r.id, status: 'paid' };
    });
  }

  /** paid → failed: a `credit_refund_reversal` (−) restores the credit balance in the same transaction (R1 holds). */
  async markRefundFailed(refundId: string, reason: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM commission_credit_refunds WHERE id = ${refundId}::uuid FOR UPDATE`;
      const r = await tx.commissionCreditRefund.findUnique({ where: { id: refundId } });
      if (!r) throw Errors.notFound();
      if (r.status !== 'paid') throw new AppError(409, 'REFUND_NOT_PAID', 'Only a paid refund can fail; an unpaid one is cancelled.');
      await this.lockObligation(tx, r.obligationId);
      const paid = await tx.commissionLedgerEntry.findFirstOrThrow({ where: { obligationId: r.obligationId, entryType: 'credit_refund', documentRef: r.id } });
      await tx.commissionCreditRefund.update({ where: { id: r.id }, data: { status: 'failed', failedAt: new Date(), failureReason: reason } });
      await this.commission.post(tx, r.obligationId, 'credit_refund_reversal', -paid.amountPaise, { reverses_entry_id: paid.id, document_ref: r.id });
      await this.refreshObligation(tx, r.obligationId);
      const line = await tx.commissionInvoiceLine.findUniqueOrThrow({ where: { id: r.lineId } });
      await this.refreshInvoice(tx, line.invoiceId);
      await this.audit.write(tx, { action: 'credit_refund.failed', resourceType: 'commission_credit_refund', resourceId: r.id,
        before: { status: 'paid' }, after: { status: 'failed' }, reason }, req);
      return { refund_id: r.id, status: 'failed' };
    });
  }

  // ───────── locks and views ─────────

  async lockInvoice(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM commission_invoices WHERE id = ${id}::uuid FOR UPDATE`;
    const inv = await tx.commissionInvoice.findUnique({ where: { id } });
    if (!inv) throw Errors.notFound();
    return inv;
  }

  async lockPayment(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM commission_payments WHERE id = ${id}::uuid FOR UPDATE`;
    const p = await tx.commissionPayment.findUnique({ where: { id } });
    if (!p) throw Errors.notFound();
    return p;
  }

  paymentView(p: { id: string; payerOrgId: string; amountPaise: bigint; receivedOn: Date; method: string; bankReference: string; status: string;
    unallocatedPaise: bigint; recordedBy: string; verifiedBy: string | null; verifiedAt: Date | null; rejectedReason: string | null; createdAt: Date;
    evidenceFileId?: string | null }) {
    return { id: p.id, payer_org_id: p.payerOrgId, amount_paise: p.amountPaise.toString(), received_on: p.receivedOn.toISOString().slice(0, 10),
      method: p.method, bank_reference: p.bankReference, status: p.status, unallocated_paise: p.unallocatedPaise.toString(),
      recorded_by: p.recordedBy, verified_by: p.verifiedBy, verified_at: p.verifiedAt, rejected_reason: p.rejectedReason,
      evidence_file_id: p.evidenceFileId ?? null, created_at: p.createdAt };
  }

  /** Invoice with its lines and their balances. `staff` adds internal fields; participants see their own org only (caller checks). */
  async invoiceView(db: Tx | PrismaService, invoiceId: string, staff: boolean) {
    const inv = await db.commissionInvoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { lines: { orderBy: { createdAt: 'asc' } } } });
    const deals = await db.commissionObligation.findMany({ where: { id: { in: inv.lines.map((l) => l.obligationId) } },
      select: { id: true, side: true, deal: { select: { dealCode: true } } } });
    const byObligation = new Map(deals.map((d) => [d.id, d]));
    // Staff only: the allocations and write-offs on each line, so Finance can propose reversing one (§13.12). Read-only.
    const lineIds = inv.lines.map((l) => l.id);
    const [allocs, wos] = staff ? await Promise.all([
      db.commissionPaymentAllocation.findMany({ where: { lineId: { in: lineIds } }, orderBy: { at: 'asc' } }),
      db.commissionLineWriteoff.findMany({ where: { lineId: { in: lineIds } }, orderBy: { at: 'asc' } }),
    ]) : [[], []];
    const reversedAllocs = new Set(allocs.map((a) => a.reversesAllocationId).filter(Boolean));
    const reversedWos = new Set(wos.map((w) => w.reversesWriteoffId).filter(Boolean));
    const activity = (lineId: string) => (staff ? {
      allocations: allocs.filter((a) => a.lineId === lineId).map((a) => ({ id: a.id, kind: a.kind, payment_id: a.paymentId, amount_paise: a.amountPaise.toString(),
        at: a.at, reversed: reversedAllocs.has(a.id) })),
      writeoffs: wos.filter((w) => w.lineId === lineId).map((w) => ({ id: w.id, kind: w.kind, amount_paise: w.amountPaise.toString(), gst_paise: w.gstPaise.toString(),
        accounting_treatment: w.accountingTreatment, gst_treatment: w.gstTreatment, at: w.at, reversed: reversedWos.has(w.id) })),
    } : {});
    const lines = await Promise.all(inv.lines.map(async (l) => ({
      ...activity(l.id),
      id: l.id, obligation_id: l.obligationId, deal_code: byObligation.get(l.obligationId)?.deal.dealCode ?? null, side: byObligation.get(l.obligationId)?.side ?? null,
      kind: l.kind, status: l.status, amount_paise: l.amountPaise.toString(), gst_paise: l.gstPaise.toString(), tax_treatment: l.taxTreatment,
      outstanding_paise: l.status === 'active' && OPEN_INVOICE.includes(inv.status) ? (await this.lineBalance(db, l.id)).ib.toString() : null,
    })));
    const today = istDate();
    const dueDate = inv.dueDate?.toISOString().slice(0, 10) ?? null;
    const outstanding = lines.reduce((s, l) => s + BigInt(l.outstanding_paise ?? '0'), 0n);
    return {
      id: inv.id, org_id: inv.orgId, status: inv.status, number: inv.fy && inv.invoiceNo ? `${inv.fy}/${String(inv.invoiceNo).padStart(5, '0')}` : null,
      fy: inv.fy, invoice_no: inv.invoiceNo, invoice_date: inv.invoiceDate?.toISOString().slice(0, 10) ?? null, due_date: dueDate,
      overdue: Boolean(dueDate && OPEN_INVOICE.includes(inv.status) && inv.status !== 'paid' && today > dueDate && outstanding > 0n),
      supply_type: inv.supplyType, issuing_entity: inv.issuingEntity, subtotal_paise: inv.subtotalPaise.toString(), gst_paise: inv.gstPaise.toString(),
      total_paise: inv.totalPaise.toString(), outstanding_paise: outstanding.toString(), external_ref: inv.externalRef, replaces_invoice_id: inv.replacesInvoiceId,
      cancellation_ref: inv.cancellationRef, issued_at: inv.issuedAt, cancelled_at: inv.cancelledAt, created_at: inv.createdAt, lines,
      ...(staff ? { created_by: inv.createdBy, issued_by: inv.issuedBy } : {}),
    };
  }

  /** E-mail the org owner(s) about a finance event (never blocks the financial transaction: called after commit). */
  async notifyOrg(orgId: string, template: string, data: Record<string, string>) {
    const role = await this.prisma.role.findFirst({ where: { code: 'org_owner' }, select: { id: true } });
    if (!role) return;
    const owners = await this.prisma.organizationMember.findMany({ where: { orgId, status: 'active', removedAt: null, roleId: role.id },
      include: { user: { select: { email: true } } } });
    for (const o of owners) if (o.user) await this.mail.send({ to: o.user.email, template, data: { org_id: orgId, ...data } });
  }
}
