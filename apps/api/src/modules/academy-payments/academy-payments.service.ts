import { Inject, Injectable, forwardRef } from '@nestjs/common';
import type { CoursePaymentOrder, CoursePaymentTransaction } from '@ucoex/database';
import { AuditService } from '../../platform/audit.service';
import { AppError, Errors } from '../../platform/errors';
import { raiseFlag } from '../../platform/flag-writer';
import { PrismaService, Tx } from '../../platform/prisma.service';
import type { AppRequest } from '../../platform/request';
import { AcademyService } from '../academy/academy.service';
import { SettingsService } from '../settings/settings.service';
import { AcademyGatewayProvider, GatewayPayment, GatewayRefund } from './gateway';

// Release B Academy payments (v3.2 §7 controls 1–7, §8.4, §8.5, §11.4, §11.5, §11.17). Category A revenue only; the gateway is never
// used for commission. Activation needs TWO independent confirmations: the checkout signature (key secret) AND a server fetch of the
// payment (or a webhook verified over the raw body with the webhook secret, followed by the same fetch). Client callbacks alone never
// activate anything. Every order and transaction status change is written to course_payment_status_events.

type Source = 'checkout' | 'verify_endpoint' | 'webhook' | 'reconcile' | 'admin' | 'job';
const ORDER_TTL_MS = 24 * 3600_000;
const RECONCILE_AFTER_MS = 30 * 60_000;

@Injectable()
export class AcademyPaymentsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly settings: SettingsService,
    private readonly provider: AcademyGatewayProvider, @Inject(forwardRef(() => AcademyService)) private readonly academy: AcademyService) {}

  private async event(tx: Tx, subject: 'order' | 'transaction' | 'refund', subjectId: string, from: string | null, to: string, source: Source,
    extra: { gatewayEventId?: string | null; adminActionId?: string | null } = {}) {
    await tx.coursePaymentStatusEvent.create({ data: { id: crypto.randomUUID(), subject, subjectId, fromStatus: from, toStatus: to, source,
      gatewayEventId: extra.gatewayEventId ?? null, adminActionId: extra.adminActionId ?? null } });
  }

  // ───────── orders (§11.4) ─────────

  /** A gateway order at the enrollment's price snapshot. One open order per enrollment; a retry returns the open one. */
  async createOrder(userId: string, enrollmentId: string, amount: bigint, priceVersion: number, idemKey: string | undefined, req: AppRequest) {
    const gw = this.provider.require();
    const open = await this.prisma.coursePaymentOrder.findFirst({ where: { enrollmentId, status: { in: ['created', 'attempted'] }, expiresAt: { gt: new Date() } } });
    if (open?.gatewayOrderId) return this.orderView(open, gw.publicKeyId());
    const id = crypto.randomUUID();
    const g = await gw.createOrder(amount, id, { purpose: 'academy', cpo_id: id });
    const o = await this.prisma.$transaction(async (tx) => {
      const row = await tx.coursePaymentOrder.create({ data: { id, enrollmentId, amountPaise: amount, priceVersion, gateway: gw.name, gatewayOrderId: g.id,
        receipt: id, idempotencyKey: idemKey ?? null, createdBy: userId, expiresAt: new Date(Date.now() + ORDER_TTL_MS) } });
      await this.event(tx, 'order', id, null, 'created', 'checkout');
      await this.audit.write(tx, { action: 'payorder.created', resourceType: 'course_payment_order', resourceId: id, after: { amount_paise: amount.toString(), gateway: gw.name } }, req);
      return row;
    });
    return this.orderView(o, gw.publicKeyId());
  }

  private orderView(o: CoursePaymentOrder, keyId: string) {
    return { order_id: o.id, gateway: o.gateway, gateway_order_id: o.gatewayOrderId, key_id: keyId, amount_paise: o.amountPaise.toString(), currency: o.currency,
      status: o.status, expires_at: o.expiresAt };
  }

  /** POST /academy/payments/verify — confirmation 1 (signature) plus confirmation 2 (fetch). */
  async verify(userId: string, input: { gateway_order_id: string; gateway_payment_id: string; signature: string }, req: AppRequest) {
    const gw = this.provider.require();
    const o = await this.prisma.coursePaymentOrder.findUnique({ where: { gatewayOrderId: input.gateway_order_id }, include: { enrollment: true } });
    if (!o || o.enrollment.userId !== userId) throw Errors.notFound();
    if (!gw.verifyCheckout(input.gateway_order_id, input.gateway_payment_id, input.signature)) {
      await this.audit.write(this.prisma, { action: 'payorder.signature_invalid', resourceType: 'course_payment_order', resourceId: o.id }, req);
      throw Errors.business('SIGNATURE_INVALID', 'The payment could not be verified.');
    }
    const p = await gw.fetchPayment(input.gateway_payment_id);
    const r = await this.apply(o.id, p, 'verify_endpoint', null, req);
    const e = await this.prisma.academyEnrollment.findUniqueOrThrow({ where: { id: o.enrollmentId } });
    return { order_status: r.order_status, enrollment_id: e.id, enrollment_status: e.status };
  }

  /** Applies one gateway payment fact to its order, idempotently (unique gateway_payment_id, conditional activation). */
  async apply(orderId: string, p: GatewayPayment, source: Source, gatewayEventId: string | null, req?: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM course_payment_orders WHERE id = ${orderId}::uuid FOR UPDATE`;
      const o = await tx.coursePaymentOrder.findUniqueOrThrow({ where: { id: orderId } });
      const known = await tx.coursePaymentTransaction.findUnique({ where: { gatewayPaymentId: p.id } });
      const txStatus = p.status === 'captured' ? 'captured' : p.status === 'failed' ? 'failed' : 'authorized';
      if (known) {
        if (known.status === 'authorized' && txStatus !== 'authorized') {
          await tx.coursePaymentTransaction.update({ where: { id: known.id }, data: { status: txStatus, ...(txStatus === 'captured' ? { capturedAt: new Date() } : {}) } });
          await this.event(tx, 'transaction', known.id, known.status, txStatus, source, { gatewayEventId });
        } else {
          return { order_status: o.status, duplicate_event: true };
        }
      }
      const mismatch = p.order_id !== o.gatewayOrderId || BigInt(p.amount) !== o.amountPaise || p.currency !== 'INR' || p.notes?.purpose !== 'academy';
      const txn = known ? await tx.coursePaymentTransaction.findUniqueOrThrow({ where: { id: known.id } })
        : await tx.coursePaymentTransaction.create({ data: { id: crypto.randomUUID(), orderId: o.id, enrollmentId: o.enrollmentId, gatewayPaymentId: p.id,
          amountPaise: BigInt(p.amount), currency: p.currency, method: p.method, status: txStatus, gatewayFeePaise: p.fee === null ? null : BigInt(p.fee),
          gatewayTaxPaise: p.tax === null ? null : BigInt(p.tax), capturedAt: txStatus === 'captured' ? new Date() : null } });
      if (!known) await this.event(tx, 'transaction', txn.id, null, txStatus, source, { gatewayEventId });

      const move = async (to: string) => {
        if (o.status === to) return;
        await tx.coursePaymentOrder.update({ where: { id: o.id }, data: { status: to } });
        await this.event(tx, 'order', o.id, o.status, to, source, { gatewayEventId });
        await this.audit.write(tx, { action: `payorder.${to === 'mismatch_review' ? 'mismatch' : to}`, resourceType: 'course_payment_order', resourceId: o.id,
          before: { status: o.status }, after: { status: to, payment_id: p.id } }, req);
      };
      if (txStatus === 'captured' && mismatch) {
        // §8 control 4: never activated; Finance is alerted.
        if (o.status !== 'paid') await move('mismatch_review');
        await raiseFlag(tx, this.audit, { ruleCode: 'academy_payment_mismatch', severity: 'high', resourceType: 'course_payment_order', resourceId: o.id, orgId: null,
          details: { payment_id: p.id, amount: p.amount, currency: p.currency, order: p.order_id, purpose: p.notes?.purpose ?? null } });
        return { order_status: o.status === 'paid' ? 'paid' : 'mismatch_review' };
      }
      if (txStatus === 'captured') {
        if (o.status === 'paid' || (await tx.coursePaymentTransaction.count({ where: { enrollmentId: o.enrollmentId, status: 'captured', isDuplicate: false, id: { not: txn.id } } }))) {
          // §11.5: a second capture for the same enrollment activates nothing; a refund request goes to Finance automatically.
          await tx.coursePaymentTransaction.update({ where: { id: txn.id }, data: { isDuplicate: true } });
          await tx.coursePaymentRefund.create({ data: { id: crypto.randomUUID(), transactionId: txn.id, kind: 'partial', amountPaise: txn.amountPaise,
            reasonCode: 'duplicate_capture', note: 'Automatic: second capture for the same enrollment', requestedBy: o.createdBy } });
          await raiseFlag(tx, this.audit, { ruleCode: 'academy_duplicate_capture', severity: 'medium', resourceType: 'course_payment_transaction', resourceId: txn.id,
            orgId: null, details: { order_id: o.id } });
          return { order_status: o.status, duplicate_capture: true };
        }
        await move('paid');
        await this.academy.activate(tx, o.enrollmentId, `payment ${p.id}`, req);
        return { order_status: 'paid' };
      }
      if (txStatus === 'failed') {
        if (o.status === 'created') await move('attempted');
        const fresh = await tx.coursePaymentOrder.findUniqueOrThrow({ where: { id: o.id } });
        if (fresh.status === 'attempted') {
          await tx.coursePaymentOrder.update({ where: { id: o.id }, data: { status: 'failed' } });
          await this.event(tx, 'order', o.id, 'attempted', 'failed', source, { gatewayEventId });
        }
        return { order_status: 'failed' };
      }
      if (o.status === 'created') await move('attempted');
      return { order_status: 'attempted' };
    });
  }

  // ───────── webhooks (§7 controls 2–3, §8.4 "Dedicated gateway scope") ─────────

  /** POST /academy-payments/webhook: verified over the RAW body; stored once per event id; applied idempotently; 200 fast. */
  async webhook(rawBody: Buffer, signature: string | undefined, eventIdHeader: string | undefined) {
    const gw = this.provider.require();
    const valid = Boolean(signature) && gw.verifyWebhook(rawBody, signature!);
    let body: { event?: string; payload?: Record<string, { entity?: Record<string, unknown> }> } = {};
    try { body = JSON.parse(rawBody.toString('utf8')); } catch { /* stored as received */ }
    const eventId = eventIdHeader ?? `nohdr_${crypto.randomUUID()}`;
    const payment = body.payload?.payment?.entity as GatewayPayment | undefined;
    const purpose = (payment?.notes?.purpose as string | undefined) ?? null;
    const existing = await this.prisma.gatewayWebhookEvent.findUnique({ where: { gateway_eventId: { gateway: gw.name, eventId } } });
    if (existing) return { stored: false, duplicate: true };
    const row = await this.prisma.gatewayWebhookEvent.create({ data: { id: crypto.randomUUID(), gateway: gw.name, gatewayAccount: 'academy', eventId,
      eventType: body.event ?? 'unknown', signatureValid: valid, purposeTag: purpose, payload: body as object } }).catch(() => null);
    if (!row) return { stored: false, duplicate: true }; // a concurrent delivery of the same event
    if (!valid) {
      await this.mark(row.id, 'failed', 'signature invalid');
      throw new AppError(400, 'SIGNATURE_INVALID', 'Webhook signature invalid.');
    }
    try {
      await this.processEvent(row.id, body, eventId);
    } catch (e) {
      await this.mark(row.id, 'failed', (e as Error).message.slice(0, 500));
    }
    return { stored: true };
  }

  private async mark(id: string, status: 'processed' | 'ignored' | 'failed', error: string | null = null) {
    await this.prisma.gatewayWebhookEvent.update({ where: { id }, data: { processStatus: status, processedAt: new Date(), error } });
  }

  private async processEvent(rowId: string, body: { event?: string; payload?: Record<string, { entity?: Record<string, unknown> }> }, eventId: string) {
    const gw = this.provider.require();
    const ev = body.event ?? '';
    const pay = body.payload?.payment?.entity as GatewayPayment | undefined;
    const refund = body.payload?.refund?.entity as GatewayRefund | undefined;
    const dispute = body.payload?.dispute?.entity as { id?: string; payment_id?: string } | undefined;
    if (pay && pay.notes?.purpose !== 'academy') {
      await this.prisma.$transaction((tx) => raiseFlag(tx, this.audit, { ruleCode: 'gateway_event_unknown_purpose', severity: 'medium', resourceType: 'gateway_webhook_event',
        resourceId: rowId, orgId: null, details: { event: ev } }));
      return this.mark(rowId, 'ignored', 'purpose is not academy');
    }
    if (ev.startsWith('payment.') && !ev.startsWith('payment.dispute') && pay) {
      const o = await this.prisma.coursePaymentOrder.findUnique({ where: { gatewayOrderId: pay.order_id } });
      if (!o) return this.mark(rowId, 'ignored', 'unknown order');
      await this.apply(o.id, await gw.fetchPayment(pay.id), 'webhook', eventId); // confirmed by a fetch
      return this.mark(rowId, 'processed');
    }
    if (ev.startsWith('refund.') && refund) {
      await this.applyRefund(await gw.fetchRefund(refund.id), 'webhook', eventId);
      return this.mark(rowId, 'processed');
    }
    if (ev.startsWith('payment.dispute.') && dispute?.payment_id) {
      await this.applyDispute(dispute.payment_id, ev, dispute.id ?? eventId, eventId);
      return this.mark(rowId, 'processed');
    }
    return this.mark(rowId, 'ignored', `event ${ev} not handled`);
  }

  // ───────── reconciliation (§8.4 "Reconciliation") ─────────

  /** Every 15 minutes: unpaid orders older than 30 minutes are fetched and applied; orders past 24 h expire; enrollments cancel. */
  async runReconcile(now: Date) {
    const gw = this.provider.gateway;
    const out = { checked: 0, expired: 0 };
    if (!gw) return out;
    const stale = await this.prisma.coursePaymentOrder.findMany({ where: { status: { in: ['created', 'attempted', 'failed'] }, createdAt: { lt: new Date(now.getTime() - RECONCILE_AFTER_MS) } } });
    for (const o of stale) {
      out.checked++;
      for (const p of o.gatewayOrderId ? await gw.orderPayments(o.gatewayOrderId) : []) await this.apply(o.id, p, 'reconcile', null);
      const fresh = await this.prisma.coursePaymentOrder.findUniqueOrThrow({ where: { id: o.id } });
      if (['created', 'attempted', 'failed'].includes(fresh.status) && fresh.expiresAt < now) {
        await this.prisma.$transaction(async (tx) => {
          const r = await tx.coursePaymentOrder.updateMany({ where: { id: o.id, status: fresh.status }, data: { status: 'expired' } });
          if (r.count !== 1) return;
          await this.event(tx, 'order', o.id, fresh.status, 'expired', 'job');
          const open = await tx.coursePaymentOrder.count({ where: { enrollmentId: o.enrollmentId, status: { in: ['created', 'attempted', 'paid', 'mismatch_review'] } } });
          if (!open) {
            const c = await tx.academyEnrollment.updateMany({ where: { id: o.enrollmentId, status: 'pending_payment' }, data: { status: 'cancelled', cancelledAt: now } });
            if (c.count) await this.audit.write(tx, { action: 'enrollment.cancelled', resourceType: 'academy_enrollment', resourceId: o.enrollmentId, after: { reason: 'order expired' } });
          }
          out.expired++;
        });
      }
    }
    return out;
  }

  // ───────── refunds (§8.5, §11.17) ─────────

  /** Remaining refundable amount under the transaction lock: captured − refunded − open refunds (requested / approved / processing / failed). */
  async remaining(tx: Tx, txn: CoursePaymentTransaction, excludeRefundId?: string) {
    const open = await tx.coursePaymentRefund.aggregate({ where: { transactionId: txn.id, status: { in: ['requested', 'approved', 'processing', 'failed'] },
      ...(excludeRefundId ? { id: { not: excludeRefundId } } : {}) }, _sum: { amountPaise: true, deductionPaise: true } });
    return txn.amountPaise - txn.refundedAmountPaise - (open._sum.amountPaise ?? 0n) - (open._sum.deductionPaise ?? 0n);
  }

  async assertRefundable(tx: Tx, transactionId: string, kind: 'full' | 'partial', amount: bigint, deduction: bigint, excludeRefundId?: string) {
    await tx.$queryRaw`SELECT id FROM course_payment_transactions WHERE id = ${transactionId}::uuid FOR UPDATE`;
    const txn = await tx.coursePaymentTransaction.findUnique({ where: { id: transactionId } });
    if (!txn) throw Errors.notFound();
    if (txn.status === 'disputed') throw Errors.business('PAYMENT_DISPUTED', 'A chargeback is open on this payment; it cannot be refunded now.');
    if (!['captured', 'partially_refunded'].includes(txn.status)) throw new AppError(409, 'NOT_REFUNDABLE', `The payment is ${txn.status}.`);
    const rest = await this.remaining(tx, txn, excludeRefundId);
    if (amount + deduction > rest) throw Errors.business('REFUND_EXCEEDS_REMAINING', 'The refund exceeds what remains refundable.');
    if (kind === 'full' && amount + deduction !== rest) throw Errors.business('FULL_REFUND_AMOUNT', 'A full refund (plus any disclosed deduction) equals the remaining captured amount.');
    const e = await tx.academyEnrollment.findUniqueOrThrow({ where: { id: txn.enrollmentId } });
    if (e.status === 'completed' && !(await this.settings.get<boolean>('refund_after_completion_allowed', new Date(), tx))) {
      throw Errors.business('REFUND_AFTER_COMPLETION_NOT_ALLOWED', 'Refunds after completion are not allowed by the current policy (B12).');
    }
    return { txn, enrollment: e };
  }

  /** On approval (§11.17): a full refund suspends access; a partial one only if partial_refund_access = suspend. Then the gateway is asked. */
  async onApproved(tx: Tx, refundId: string, checkerId: string, actionId: string, req?: AppRequest) {
    const r = await tx.coursePaymentRefund.findUniqueOrThrow({ where: { id: refundId }, include: { transaction: true } });
    if (r.status !== 'requested') throw new AppError(409, 'REFUND_NOT_REQUESTED', `The refund is ${r.status}.`);
    await this.assertRefundable(tx, r.transactionId, r.kind as 'full' | 'partial', r.amountPaise, r.deductionPaise, r.id);
    if (checkerId === r.requestedBy) throw Errors.forbidden('The requester cannot approve this refund.');
    await tx.coursePaymentRefund.update({ where: { id: r.id }, data: { status: 'approved', approvedBy: checkerId, adminActionId: actionId } });
    await this.event(tx, 'refund', r.id, 'requested', 'approved', 'admin', { adminActionId: actionId });
    const suspendPartial = (await this.settings.get<string>('partial_refund_access', new Date(), tx)) === 'suspend';
    if (r.kind === 'full' || suspendPartial) await this.academy.suspend(tx, r.transaction.enrollmentId, `refund ${r.kind} approved`, req);
  }

  /** approved | failed → processing: the gateway refund, with the refund id as the idempotency key (§8 control 6). */
  async dispatchRefund(refundId: string, source: Source = 'job') {
    const gw = this.provider.require();
    const r = await this.prisma.coursePaymentRefund.findUniqueOrThrow({ where: { id: refundId }, include: { transaction: true } });
    if (!['approved', 'failed'].includes(r.status)) return r.status;
    const g = await gw.refund(r.transaction.gatewayPaymentId, r.amountPaise, r.id);
    await this.prisma.$transaction(async (tx) => {
      const u = await tx.coursePaymentRefund.updateMany({ where: { id: r.id, status: r.status }, data: { status: 'processing', gatewayRefundId: g.id, processingAt: new Date(), failureReason: null } });
      if (u.count === 1) await this.event(tx, 'refund', r.id, r.status, 'processing', source);
    });
    return 'processing';
  }

  async runRefundDispatch() {
    if (!this.provider.gateway) return { dispatched: 0 };
    const due = await this.prisma.coursePaymentRefund.findMany({ where: { status: 'approved' }, select: { id: true } });
    for (const r of due) await this.dispatchRefund(r.id);
    const stuck = await this.prisma.coursePaymentRefund.count({ where: { status: 'processing', processingAt: { lt: new Date(Date.now() - 7 * 86400_000) } } });
    return { dispatched: due.length, processing_over_7_days: stuck };
  }

  /** refund.processed / refund.failed, confirmed by a fetch (§11.17). */
  async applyRefund(g: GatewayRefund, source: Source, gatewayEventId: string | null) {
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.coursePaymentRefund.findUnique({ where: { gatewayRefundId: g.id }, include: { transaction: true } });
      if (!r || r.status !== 'processing') return { applied: false };
      await tx.$queryRaw`SELECT id FROM course_payment_transactions WHERE id = ${r.transactionId}::uuid FOR UPDATE`;
      if (g.status === 'failed') {
        await tx.coursePaymentRefund.update({ where: { id: r.id }, data: { status: 'failed', failureReason: 'gateway reported failure' } });
        await this.event(tx, 'refund', r.id, 'processing', 'failed', source, { gatewayEventId });
        return { applied: true, status: 'failed' };
      }
      if (g.status !== 'processed') return { applied: false };
      const txn = await tx.coursePaymentTransaction.findUniqueOrThrow({ where: { id: r.transactionId } });
      const refunded = txn.refundedAmountPaise + r.amountPaise;
      const to = refunded + r.deductionPaise >= txn.amountPaise || r.kind === 'full' ? 'refunded' : 'partially_refunded';
      await tx.coursePaymentRefund.update({ where: { id: r.id }, data: { status: 'processed', processedAt: new Date() } });
      await this.event(tx, 'refund', r.id, 'processing', 'processed', source, { gatewayEventId });
      if (txn.status !== 'disputed') {
        await tx.coursePaymentTransaction.update({ where: { id: txn.id }, data: { refundedAmountPaise: refunded, status: to } });
        await this.event(tx, 'transaction', txn.id, txn.status, to, source, { gatewayEventId });
      }
      await this.audit.write(tx, { action: 'refund.processed', resourceType: 'course_payment_refund', resourceId: r.id, after: { kind: r.kind, amount_paise: r.amountPaise.toString() } });
      if (r.kind === 'full') await this.academy.finaliseRefund(tx, txn.enrollmentId, { refundId: r.id });
      return { applied: true, status: 'processed' };
    });
  }

  // ───────── chargebacks (§8.5 rules 5, 6, 9) ─────────

  async applyDispute(gatewayPaymentId: string, event: string, disputeRef: string, gatewayEventId: string | null) {
    return this.prisma.$transaction(async (tx) => {
      const txn = await tx.coursePaymentTransaction.findUnique({ where: { gatewayPaymentId } });
      if (!txn) return { applied: false };
      await tx.$queryRaw`SELECT id FROM course_payment_transactions WHERE id = ${txn.id}::uuid FOR UPDATE`;
      const opened = /dispute\.created$/.test(event);
      const won = /dispute\.won$/.test(event);
      const lost = /dispute\.lost$/.test(event);
      if (opened) {
        if (txn.status === 'refunded') {
          await tx.coursePaymentTransaction.update({ where: { id: txn.id }, data: { disputeAfterRefund: true, paymentDisputeRef: disputeRef } });
          await this.audit.write(tx, { action: 'paytxn.dispute_after_refund', resourceType: 'course_payment_transaction', resourceId: txn.id });
          return { applied: true };
        }
        if (!['captured', 'partially_refunded'].includes(txn.status)) return { applied: false };
        await tx.coursePaymentTransaction.update({ where: { id: txn.id }, data: { status: 'disputed', statusBeforeDispute: txn.status, paymentDisputeRef: disputeRef } });
        await this.event(tx, 'transaction', txn.id, txn.status, 'disputed', 'webhook', { gatewayEventId });
        await this.academy.suspend(tx, txn.enrollmentId, 'payment dispute (chargeback) opened');
        return { applied: true };
      }
      if (txn.status !== 'disputed') return { applied: false };
      if (won) {
        await tx.coursePaymentTransaction.update({ where: { id: txn.id }, data: { status: txn.statusBeforeDispute!, statusBeforeDispute: null } });
        await this.event(tx, 'transaction', txn.id, 'disputed', txn.statusBeforeDispute!, 'webhook', { gatewayEventId });
        await this.academy.reinstate(tx, txn.enrollmentId, 'payment dispute won');
        return { applied: true };
      }
      if (lost) {
        await tx.coursePaymentTransaction.update({ where: { id: txn.id }, data: { status: 'refunded', refundedAmountPaise: txn.amountPaise, statusBeforeDispute: null } });
        await this.event(tx, 'transaction', txn.id, 'disputed', 'refunded', 'webhook', { gatewayEventId });
        await this.academy.finaliseRefund(tx, txn.enrollmentId, { disputeRef });
        return { applied: true };
      }
      return { applied: false };
    });
  }

  // ───────── staff reads ─────────

  async adminOrders(status?: string) {
    const rows = await this.prisma.coursePaymentOrder.findMany({ where: status ? { status } : {}, orderBy: { createdAt: 'desc' }, take: 200,
      include: { transactions: true } });
    return rows.map((o) => ({ id: o.id, enrollment_id: o.enrollmentId, amount_paise: o.amountPaise.toString(), gateway: o.gateway, gateway_order_id: o.gatewayOrderId,
      status: o.status, created_at: o.createdAt, transactions: o.transactions.map((t) => ({ id: t.id, gateway_payment_id: t.gatewayPaymentId, status: t.status,
        amount_paise: t.amountPaise.toString(), refunded_amount_paise: t.refundedAmountPaise.toString(), is_duplicate: t.isDuplicate })) }));
  }

  async adminRefunds() {
    const rows = await this.prisma.coursePaymentRefund.findMany({ orderBy: { createdAt: 'desc' }, take: 200 });
    return rows.map((r) => ({ id: r.id, transaction_id: r.transactionId, kind: r.kind, amount_paise: r.amountPaise.toString(), deduction_paise: r.deductionPaise.toString(),
      reason_code: r.reasonCode, status: r.status, gateway_refund_id: r.gatewayRefundId, created_at: r.createdAt }));
  }

  /** POST /admin/academy/payments/{id}/reconcile — re-fetch this order's payments from the gateway (`finance:payments`). */
  async reconcileOne(orderId: string) {
    const gw = this.provider.require();
    const o = await this.prisma.coursePaymentOrder.findUnique({ where: { id: orderId } });
    if (!o || !o.gatewayOrderId) throw Errors.notFound();
    const ps = await gw.orderPayments(o.gatewayOrderId);
    for (const p of ps) await this.apply(o.id, p, 'reconcile', null);
    return { order_id: o.id, payments: ps.length, status: (await this.prisma.coursePaymentOrder.findUniqueOrThrow({ where: { id: o.id } })).status };
  }
}
