import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, StreamableFile } from '@nestjs/common';
import { z } from 'zod';
import { Auth, Org, OrgPermission, Req, Staff } from '../../platform/decorators';
import { Errors } from '../../platform/errors';
import { pdfRupees, renderPdf } from '../../platform/pdf';
import { PrismaService } from '../../platform/prisma.service';
import type { AppRequest, AuthContext, OrgContext } from '../../platform/request';
import { parseBody } from '../../platform/validation';
import { AdminActionsService } from '../admin/actions/admin-actions.service';
import { FinanceService } from './finance.service';
import { ReconciliationService } from './reconciliation.service';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
const paise = z.string().regex(/^\d{1,15}$/).refine((v) => BigInt(v) > 0n, 'Must be greater than 0');
const ref = z.string().trim().min(3).max(100);
const reason = z.string().trim().min(5).max(1000);

const DraftBody = z.object({ org_id: uuid, obligation_ids: z.array(uuid).min(1).max(100), replaces_invoice_id: uuid.optional() }).strict();
const LinesBody = z.object({ obligation_ids: z.array(uuid).min(1).max(100) }).strict();
const RemoveLineBody = z.object({ line_id: uuid }).strict();
const IssueBody = z.object({ external_ref: ref, invoice_date: isoDate.optional() }).strict();
const CancelBody = z.object({ cancellation_ref: ref, reason }).strict();
const DocumentBody = z.object({ obligation_id: uuid, external_ref: ref, reason }).strict();
const PaymentBody = z.object({ payer_org_id: uuid, amount_paise: paise, received_on: isoDate,
  method: z.enum(['neft', 'rtgs', 'imps', 'upi', 'cheque', 'other_bank_transfer']), bank_reference: z.string().trim().min(3).max(64),
  evidence_file_id: uuid.optional(), note: z.string().trim().max(500).optional() }).strict();
const ReasonBody = z.object({ reason }).strict();
const AllocateBody = z.object({ line_id: uuid, amount_paise: paise }).strict();
const WaiveBody = z.object({ amount_paise: paise, credit_note_ref: ref.optional(), reason }).strict();
const WriteOffBody = z.object({ accounting_treatment: z.enum(['bad_debt_expense', 'provision_utilised', 'other']),
  gst_treatment: z.enum(['output_gst_retained', 'credit_note_issued', 'per_ca_note']), reason }).strict();
const CorrectBody = z.object({ amount_paise: z.string().regex(/^-?\d{1,15}$/).refine((v) => BigInt(v) !== 0n), document_ref: ref.optional(), reason }).strict();
const ReverseObligationBody = z.object({ credit_note_ref: ref.optional(), reason }).strict();
const CreditRefundBody = z.object({ line_id: uuid, amount_paise: paise, payee_bank_verification_ref: ref, reason }).strict();
const MarkPaidBody = z.object({ bank_reference: z.string().trim().min(3).max(64), paid_on: isoDate }).strict();

const INVOICE_STATES = ['draft', 'discarded', 'issued', 'partially_paid', 'paid', 'cancelled'];
const PAYMENT_STATES = ['recorded', 'verified', 'rejected', 'reversed'];

/** Reading the finance books is for Finance and Super Admins (and Independent Reviewers deciding finance actions see them there). */
function financeReader(req: AppRequest) {
  if (!req.staff!.roles.some((r) => r === 'finance' || r === 'super_admin')) throw Errors.forbidden();
}

// §13.12 finance endpoints. Writes need `finance:commission` (verification `finance:payment:verify`); every manual financial
// change with a checker in §5.4 is proposed as an admin action and executes only on approval (§9.12: no endpoint edits an amount).
@Controller('admin/commission')
export class AdminFinanceController {
  constructor(private readonly finance: FinanceService, private readonly actions: AdminActionsService, private readonly recon: ReconciliationService,
    private readonly prisma: PrismaService) {}

  // invoices
  @Get('invoices') @Staff()
  async invoices(@Req() req: AppRequest, @Query('status') status?: string, @Query('org_id') orgId?: string) {
    financeReader(req);
    if ((status && !INVOICE_STATES.includes(status)) || (orgId && !uuid.safeParse(orgId).success)) throw Errors.validation();
    const rows = await this.prisma.commissionInvoice.findMany({ where: { ...(status ? { status } : {}), ...(orgId ? { orgId } : {}) },
      orderBy: { createdAt: 'desc' }, take: 200, select: { id: true } });
    return Promise.all(rows.map((r) => this.finance.invoiceView(this.prisma, r.id, true)));
  }

  @Get('invoices/:id') @Staff()
  invoice(@Param('id', ParseUUIDPipe) id: string, @Req() req: AppRequest) {
    financeReader(req);
    return this.finance.invoiceView(this.prisma, id, true).catch(() => { throw Errors.notFound(); });
  }

  @Post('invoices') @Staff('finance:commission')
  draft(@Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.finance.createDraft(parseBody(DraftBody, body), auth.userId, req);
  }

  @Post('invoices/:id/add-lines') @Staff('finance:commission') @HttpCode(200)
  addLines(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.finance.addLines(id, parseBody(LinesBody, body).obligation_ids, req);
  }

  @Post('invoices/:id/remove-line') @Staff('finance:commission') @HttpCode(200)
  removeLine(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.finance.removeLine(id, parseBody(RemoveLineBody, body).line_id, req);
  }

  @Post('invoices/:id/discard') @Staff('finance:commission') @HttpCode(200)
  discard(@Param('id', ParseUUIDPipe) id: string, @Req() req: AppRequest) {
    return this.finance.discard(id, req);
  }

  @Post('invoices/:id/issue') @Staff('finance:commission') @HttpCode(200)
  issue(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.finance.issue(id, parseBody(IssueBody, body), auth.userId, req);
  }

  @Post('invoices/:id/cancel') @Staff('finance:commission') @HttpCode(202)
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const b = parseBody(CancelBody, body);
    return this.actions.propose('commission.invoice_cancel', { invoice_id: id, cancellation_ref: b.cancellation_ref }, b.reason, auth.userId, req);
  }

  /** §13.12 supplementary-lines / credit-notes: puts an obligation's uninvoiced change (Δ) on this issued invoice. */
  @Post('invoices/:id/supplementary-lines') @Staff('finance:commission') @HttpCode(200)
  async supplementary(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.correctOn(id, parseBody(DocumentBody, body), 'supplementary_line', auth, req);
  }

  @Post('invoices/:id/credit-notes') @Staff('finance:commission') @HttpCode(200)
  async creditNote(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.correctOn(id, parseBody(DocumentBody, body), 'credit_note', auth, req);
  }

  private async correctOn(invoiceId: string, b: z.infer<typeof DocumentBody>, kind: 'supplementary_line' | 'credit_note', auth: AuthContext, req: AppRequest) {
    const line = await this.prisma.commissionInvoiceLine.findFirst({ where: { invoiceId, obligationId: b.obligation_id, status: 'active', kind: 'primary' } });
    if (!line) throw Errors.notFound();
    const delta = (await this.finance.uncovered(this.prisma, b.obligation_id)).reduce((s, e) => s + e.amount_paise, 0n);
    if ((kind === 'supplementary_line' && delta <= 0n) || (kind === 'credit_note' && delta >= 0n)) {
      throw Errors.business('NOTHING_TO_CORRECT', kind === 'credit_note' ? 'There is no uninvoiced decrease to credit.' : 'There is no uninvoiced increase to bill.');
    }
    return this.finance.correctInvoice(b.obligation_id, { external_ref: b.external_ref, reason: b.reason }, auth.userId, req);
  }

  // obligations and the corrections queue
  @Get('obligations') @Staff()
  async obligations(@Req() req: AppRequest, @Query('org_id') orgId?: string, @Query('status') status?: string) {
    financeReader(req);
    if (orgId && !uuid.safeParse(orgId).success) throw Errors.validation();
    const rows = await this.prisma.commissionObligation.findMany({ where: { ...(orgId ? { obligorOrgId: orgId } : {}), ...(status ? { status } : {}) },
      orderBy: { createdAt: 'desc' }, take: 300, include: { deal: { select: { dealCode: true } }, obligor: { select: { legalName: true } } } });
    return rows.map((o) => ({ id: o.id, deal_code: o.deal.dealCode, side: o.side, obligor_org_id: o.obligorOrgId, obligor: o.obligor.legalName,
      status: o.status, treatment: o.treatment, accrued_paise: o.accruedPaise.toString(), balance_paise: o.balancePaise.toString(),
      dispute_hold: o.disputeHold, invoice_correction_required: o.invoiceCorrectionRequired, active_invoice_line_id: o.activeInvoiceLineId }));
  }

  @Get('invoice-corrections') @Staff()
  async corrections(@Req() req: AppRequest) {
    financeReader(req);
    const rows = await this.prisma.commissionObligation.findMany({ where: { invoiceCorrectionRequired: true }, include: { deal: { select: { dealCode: true } } } });
    return Promise.all(rows.map(async (o) => ({ obligation_id: o.id, deal_code: o.deal.dealCode, side: o.side, status: o.status,
      uninvoiced_paise: (await this.finance.uncovered(this.prisma, o.id)).reduce((s, e) => s + e.amount_paise, 0n).toString() })));
  }

  @Get('reconciliation') @Staff()
  reconciliation(@Req() req: AppRequest) {
    financeReader(req);
    return this.recon.run({ raiseFlags: false });
  }

  @Post('obligations/:id/waive') @Staff('finance:commission') @HttpCode(202)
  waive(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const { reason: r, ...p } = parseBody(WaiveBody, body);
    return this.actions.propose('commission.waive', { obligation_id: id, ...p }, r, auth.userId, req);
  }

  @Post('obligations/:id/write-off') @Staff('finance:commission') @HttpCode(202)
  writeOff(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const { reason: r, ...p } = parseBody(WriteOffBody, body);
    return this.actions.propose('commission.write_off', { obligation_id: id, ...p }, r, auth.userId, req);
  }

  @Post('obligations/:id/correct') @Staff('finance:commission') @HttpCode(202)
  correct(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const { reason: r, ...p } = parseBody(CorrectBody, body);
    return this.actions.propose('commission.correct', { obligation_id: id, ...p }, r, auth.userId, req);
  }

  @Post('obligations/:id/reverse') @Staff('finance:commission') @HttpCode(202)
  reverse(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const { reason: r, ...p } = parseBody(ReverseObligationBody, body);
    return this.actions.propose('commission.reverse', { obligation_id: id, ...p }, r, auth.userId, req);
  }

  @Post('obligations/:id/credit-refund') @Staff('finance:commission') @HttpCode(202)
  creditRefund(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const { reason: r, ...p } = parseBody(CreditRefundBody, body);
    return this.actions.propose('commission.credit_refund', { obligation_id: id, ...p }, r, auth.userId, req);
  }

  @Post('write-offs/:id/reverse') @Staff('finance:commission') @HttpCode(202)
  reverseWriteOff(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.actions.propose('commission.write_off_reverse', { writeoff_id: id }, parseBody(ReasonBody, body).reason, auth.userId, req);
  }

  // payments
  @Get('payments') @Staff()
  async payments(@Req() req: AppRequest, @Query('status') status?: string) {
    financeReader(req);
    if (status && !PAYMENT_STATES.includes(status)) throw Errors.validation();
    const rows = await this.prisma.commissionPayment.findMany({ where: status ? { status } : {}, orderBy: { createdAt: 'desc' }, take: 300 });
    return rows.map((p) => this.finance.paymentView(p));
  }

  @Post('payments') @Staff('finance:commission')
  recordPayment(@Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.finance.recordPayment(parseBody(PaymentBody, body), auth.userId, req);
  }

  @Post('payments/:id/verify') @Staff('finance:payment:verify') @HttpCode(200)
  verify(@Param('id', ParseUUIDPipe) id: string, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.finance.verifyPayment(id, auth.userId, req);
  }

  @Post('payments/:id/reject') @Staff('finance:payment:verify') @HttpCode(200)
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.finance.rejectPayment(id, parseBody(ReasonBody, body).reason, auth.userId, req);
  }

  @Post('payments/:id/allocate') @Staff('finance:commission') @HttpCode(200)
  allocate(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.finance.allocate(id, parseBody(AllocateBody, body), auth.userId, req);
  }

  @Post('payments/:id/reverse') @Staff('finance:commission') @HttpCode(202)
  reversePayment(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.actions.propose('commission.payment_reverse', { payment_id: id }, parseBody(ReasonBody, body).reason, auth.userId, req);
  }

  @Post('allocations/:id/reverse') @Staff('finance:commission') @HttpCode(202)
  reverseAllocation(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.actions.propose('commission.allocation_reverse', { allocation_id: id }, parseBody(ReasonBody, body).reason, auth.userId, req);
  }

  // credit refunds
  @Get('credit-refunds') @Staff()
  async refunds(@Req() req: AppRequest) {
    financeReader(req);
    const rows = await this.prisma.commissionCreditRefund.findMany({ orderBy: { createdAt: 'desc' }, take: 200 });
    return rows.map((r) => ({ id: r.id, obligation_id: r.obligationId, line_id: r.lineId, payer_org_id: r.payerOrgId, amount_paise: r.amountPaise.toString(),
      status: r.status, bank_reference: r.bankReference, paid_on: r.paidOn?.toISOString().slice(0, 10) ?? null, failure_reason: r.failureReason, created_at: r.createdAt }));
  }

  @Post('credit-refunds/:id/mark-paid') @Staff('finance:commission') @HttpCode(200)
  markPaid(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.finance.markRefundPaid(id, parseBody(MarkPaidBody, body), req);
  }

  @Post('credit-refunds/:id/mark-failed') @Staff('finance:commission') @HttpCode(200)
  markFailed(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.finance.markRefundFailed(id, parseBody(ReasonBody, body).reason, req);
  }

  @Post('credit-refunds/:id/cancel') @Staff('finance:commission') @HttpCode(202)
  cancelRefund(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.actions.propose('commission.credit_refund_cancel', { refund_id: id }, parseBody(ReasonBody, body).reason, auth.userId, req);
  }
}

// §13.11 participant finance: the obligor org's own invoices, payments, statement and documents (owner / finance staff).
@Controller('commission')
export class CommissionFinanceController {
  constructor(private readonly finance: FinanceService, private readonly prisma: PrismaService) {}

  @Get('invoices') @OrgPermission('commission:read')
  async invoices(@Org() org: OrgContext) {
    const rows = await this.prisma.commissionInvoice.findMany({ where: { orgId: org.orgId, status: { in: ['issued', 'partially_paid', 'paid', 'cancelled'] } },
      orderBy: { issuedAt: 'desc' }, take: 200, select: { id: true } });
    return Promise.all(rows.map((r) => this.finance.invoiceView(this.prisma, r.id, false)));
  }

  @Get('invoices/:id') @OrgPermission('commission:read')
  async invoice(@Param('id', ParseUUIDPipe) id: string, @Org() org: OrgContext) {
    return this.finance.invoiceView(this.prisma, await this.ownInvoice(id, org), false);
  }

  /** A statement of the invoice as recorded on the platform. The tax invoice itself is issued by the invoicing entity (B26). */
  @Get('invoices/:id/pdf') @OrgPermission('commission:read')
  async invoicePdf(@Param('id', ParseUUIDPipe) id: string, @Org() org: OrgContext) {
    const v = await this.finance.invoiceView(this.prisma, await this.ownInvoice(id, org), false);
    const e = v.issuing_entity as { legal_name?: string; gstin?: string } | null;
    const lines = [
      { text: 'Bharat UCO Exchange - commission invoice statement', bold: true, size: 14 },
      { text: `Invoice ${v.number} dated ${v.invoice_date}, due ${v.due_date} (${v.status})` },
      { text: `Issued by ${e?.legal_name ?? ''} (GSTIN ${e?.gstin ?? ''}); accounting reference ${v.external_ref}` },
      { text: 'The GST tax invoice is the document issued by the invoicing entity under the reference above.' },
      { text: '' },
      ...v.lines.filter((l) => l.status === 'active').map((l) => ({ text: `${l.kind === 'primary' ? 'Line' : 'Supplementary line'} DealPass ${l.deal_code} (${l.side}): `
        + `${pdfRupees(l.amount_paise)} + GST ${pdfRupees(l.gst_paise)}; outstanding ${pdfRupees(l.outstanding_paise ?? '0')}` })),
      { text: '' },
      { text: `Total ${pdfRupees(v.total_paise)}; outstanding ${pdfRupees(v.outstanding_paise)}`, bold: true },
      { text: 'Bharat UCO Exchange is operated by COSMY Group.' },
    ];
    return new StreamableFile(renderPdf(`Invoice ${v.number}`, lines), { type: 'application/pdf', disposition: `attachment; filename="invoice-${v.fy}-${v.invoice_no}.pdf"` });
  }

  @Get('payments') @OrgPermission('commission:read')
  async payments(@Org() org: OrgContext) {
    const rows = await this.prisma.commissionPayment.findMany({ where: { payerOrgId: org.orgId, status: { in: ['verified', 'reversed'] } },
      orderBy: { receivedOn: 'desc' }, take: 200 });
    return rows.map((p) => ({ id: p.id, amount_paise: p.amountPaise.toString(), received_on: p.receivedOn.toISOString().slice(0, 10), method: p.method,
      bank_reference: p.bankReference, status: p.status, unallocated_paise: p.unallocatedPaise.toString() }));
  }

  /** §9.10 step 3: a receipt acknowledgement for a verified payment. */
  @Get('payments/:id/receipt.pdf') @OrgPermission('commission:read')
  async receipt(@Param('id', ParseUUIDPipe) id: string, @Org() org: OrgContext) {
    const p = await this.prisma.commissionPayment.findUnique({ where: { id }, include: { allocations: true } });
    if (!p || p.payerOrgId !== org.orgId || p.status !== 'verified') throw Errors.notFound();
    const payer = await this.prisma.organization.findUniqueOrThrow({ where: { id: p.payerOrgId } });
    const applied = p.allocations.reduce((s, a) => s + (a.kind === 'apply' ? a.amountPaise : -a.amountPaise), 0n);
    const lines = [
      { text: 'Bharat UCO Exchange - payment receipt acknowledgement', bold: true, size: 14 },
      { text: `Received from ${payer.legalName}` },
      { text: `Amount ${pdfRupees(p.amountPaise)} received on ${p.receivedOn.toISOString().slice(0, 10)} by ${p.method.toUpperCase()}, reference ${p.bankReference}` },
      { text: `Verified by COSMY Group Finance on ${p.verifiedAt?.toISOString().slice(0, 10) ?? ''}` },
      { text: `Applied to invoices ${pdfRupees(applied)}; not yet applied ${pdfRupees(p.unallocatedPaise)}` },
      { text: '' },
      { text: 'This acknowledges a commission payment to COSMY Group. It is not a tax invoice.' },
      { text: 'Bharat UCO Exchange is operated by COSMY Group.' },
    ];
    return new StreamableFile(renderPdf('Payment receipt', lines), { type: 'application/pdf', disposition: `attachment; filename="receipt-${p.id}.pdf"` });
  }

  /** §13.11 statement: ledger entries (with the deal), invoices, payments and the credit balance for a period. */
  @Get('statement') @OrgPermission('commission:read')
  async statement(@Org() org: OrgContext, @Query('from') from?: string, @Query('to') to?: string) {
    if ((from && !isoDate.safeParse(from).success) || (to && !isoDate.safeParse(to).success)) throw Errors.validation();
    const range = { ...(from ? { gte: new Date(`${from}T00:00:00+05:30`) } : {}), ...(to ? { lte: new Date(`${to}T23:59:59+05:30`) } : {}) };
    const entries = await this.prisma.commissionLedgerEntry.findMany({ where: { obligorOrgId: org.orgId, ...(from || to ? { at: range } : {}) },
      orderBy: { at: 'asc' }, take: 2000 });
    const deals = await this.prisma.dealPass.findMany({ where: { id: { in: [...new Set(entries.map((e) => e.dealId))] } }, select: { id: true, dealCode: true } });
    const code = new Map(deals.map((d) => [d.id, d.dealCode]));
    const external = await this.prisma.commissionObligation.findMany({ where: { obligorOrgId: org.orgId, treatment: 'external' }, select: { balancePaise: true } });
    const balance = external.reduce((s, o) => s + o.balancePaise, 0n);
    return {
      org_id: org.orgId, from: from ?? null, to: to ?? null,
      entries: entries.map((e) => ({ at: e.at, deal_code: code.get(e.dealId) ?? null, side: e.side, type: e.entryType, amount_paise: e.amountPaise.toString(),
        gst_paise: e.gstPaise.toString() })),
      balance_paise: balance.toString(), credit_balance_paise: (balance < 0n ? -balance : 0n).toString(),
    };
  }

  private async ownInvoice(id: string, org: OrgContext): Promise<string> {
    const inv = await this.prisma.commissionInvoice.findUnique({ where: { id }, select: { id: true, orgId: true, status: true } });
    if (!inv || inv.orgId !== org.orgId || inv.status === 'draft' || inv.status === 'discarded') throw Errors.notFound(); // SPEC-03: not yours → 404
    return inv.id;
  }
}
