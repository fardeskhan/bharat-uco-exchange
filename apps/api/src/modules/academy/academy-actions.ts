import { Injectable, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../../platform/audit.service';
import { AppError, Errors } from '../../platform/errors';
import type { Tx } from '../../platform/prisma.service';
import { AcademyPaymentsService } from '../academy-payments/academy-payments.service';
import { ActionRegistry, StaleActionError } from '../admin/actions/action-registry';
import { AcademyService } from './academy.service';

// Release B maker-checker actions (v3.2 §5.4 rows):
//   Course price change, terms version activation — maker Academy Admin; checker Finance or Super Admin.
//   Certificate or enrollment revoke — maker Academy Admin or Compliance; checker Super Admin or Independent Reviewer; the holder excluded.
//   Academy refund, refund cancellation — maker Finance; checker Super Admin, Independent Reviewer or a second Finance user; the student
//   (if staff) excluded.
//   Payment mismatch resolution — maker Finance; checker Super Admin or a second Finance user.

const uuid = z.string().uuid();
const paise = z.string().regex(/^\d{1,12}$/);
const Price = z.object({ course_id: uuid, price_paise: paise }).strict();
const Terms = z.object({ course_id: uuid.nullable(), kind: z.enum(['course_terms', 'refund_policy']), body: z.string().trim().min(20).max(50000),
  counsel_ref: z.string().trim().min(3).max(200).nullable().default(null) }).strict();
const Revoke = z.object({ enrollment_id: uuid, holder_user_id: uuid.optional() }).strict();
const Refund = z.object({ transaction_id: uuid, kind: z.enum(['full', 'partial']), amount_paise: paise.refine((v) => BigInt(v) > 0n), deduction_paise: paise.default('0'),
  deduction_reason: z.string().trim().min(5).max(500).optional(), reason_code: z.enum(['before_access', 'policy', 'goodwill', 'duplicate_capture', 'mismatch', 'other']),
  note: z.string().trim().max(1000).optional(), refund_id: uuid.optional(), student_user_id: uuid.optional() }).strict();
const RefundCancel = z.object({ refund_id: uuid, student_user_id: uuid.optional() }).strict();
const Mismatch = z.object({ order_id: uuid, transaction_id: uuid, evidence: z.string().trim().min(10).max(2000) }).strict();

@Injectable()
export class AcademyActions implements OnModuleInit {
  constructor(private readonly registry: ActionRegistry, private readonly academy: AcademyService, private readonly payments: AcademyPaymentsService,
    private readonly audit: AuditService) {}

  private studentOfTxn = async (tx: Tx, transactionId: string) =>
    (await tx.coursePaymentTransaction.findUnique({ where: { id: transactionId }, include: { order: { include: { enrollment: true } } } }))?.order.enrollment.userId;

  onModuleInit(): void {
    this.registry.register<z.infer<typeof Price>>({ type: 'academy.price_change', targetType: 'academy_course', description: 'Change a course price (versioned)',
      makerRoles: () => ['academy_admin'], checkerRoles: ['finance', 'super_admin'], parse: (p) => Price.parse(p), targetId: (p) => p.course_id,
      partyOrgIds: async () => [],
      validate: async (p, tx) => { if (!(await tx.academyCourse.count({ where: { id: p.course_id } }))) throw Errors.notFound(); },
      execute: async (ctx, p) => {
        const c = await ctx.tx.academyCourse.findUniqueOrThrow({ where: { id: p.course_id } });
        const version = c.priceVersion + 1;
        await ctx.tx.academyCoursePriceHistory.create({ data: { id: crypto.randomUUID(), courseId: c.id, pricePaise: BigInt(p.price_paise), priceVersion: version,
          makerId: ctx.action.makerId, checkerId: ctx.checkerId, adminActionId: ctx.action.id } });
        await ctx.tx.academyCourse.update({ where: { id: c.id }, data: { pricePaise: BigInt(p.price_paise), priceVersion: version } });
        await this.audit.write(ctx.tx, { action: 'course.price_changed', resourceType: 'academy_course', resourceId: c.id,
          before: { price_paise: c.pricePaise.toString(), price_version: c.priceVersion }, after: { price_paise: p.price_paise, price_version: version }, makerCheckerId: ctx.action.id }, ctx.req);
        return { course_id: c.id, price_paise: p.price_paise, price_version: version }; // existing orders keep their snapshot
      },
    });

    this.registry.register<z.infer<typeof Terms>>({ type: 'academy.terms_version', targetType: 'academy_terms_version',
      description: 'Publish a course-terms or refund-policy version (counsel-approved when counsel_ref is given)', makerRoles: () => ['academy_admin'],
      checkerRoles: ['finance', 'super_admin'], parse: (p) => Terms.parse(p), targetId: () => null, partyOrgIds: async () => [],
      execute: async (ctx, p) => {
        const last = await ctx.tx.academyTermsVersion.findFirst({ where: { kind: p.kind, courseId: p.course_id }, orderBy: { version: 'desc' } });
        const now = new Date();
        const v = await ctx.tx.academyTermsVersion.create({ data: { id: crypto.randomUUID(), courseId: p.course_id, kind: p.kind, version: (last?.version ?? 0) + 1,
          body: p.body, counselApprovedAt: p.counsel_ref ? now : null, counselRef: p.counsel_ref, adminActionId: ctx.action.id, createdBy: ctx.action.makerId } });
        await this.audit.write(ctx.tx, { action: 'terms.version_published', resourceType: 'academy_terms_version', resourceId: v.id,
          after: { kind: p.kind, version: v.version, counsel_approved: Boolean(p.counsel_ref) }, makerCheckerId: ctx.action.id }, ctx.req);
        return { id: v.id, version: v.version, counsel_approved: Boolean(p.counsel_ref) };
      },
    });

    const revokeBase = { makerRoles: () => ['academy_admin', 'compliance'], checkerRoles: ['super_admin', 'independent_reviewer'], partyOrgIds: async () => [] as string[] };
    this.registry.register<z.infer<typeof Revoke>>({ ...revokeBase, type: 'academy.enrollment_revoke', targetType: 'academy_enrollment',
      description: 'Revoke an enrollment and its certificate (fraud or policy breach)', parse: (p) => Revoke.parse(p), targetId: (p) => p.enrollment_id,
      excludedUserIds: (p) => (p.holder_user_id ? [p.holder_user_id] : []),
      prepare: async (p, _m, tx) => ({ ...p, holder_user_id: (await tx.academyEnrollment.findUnique({ where: { id: p.enrollment_id } }))?.userId ?? undefined }),
      validate: async (p, tx) => {
        const e = await tx.academyEnrollment.findUnique({ where: { id: p.enrollment_id } });
        if (!e) throw Errors.notFound();
        if (!['active', 'completed', 'suspended'].includes(e.status)) throw new AppError(409, 'INVALID_STATE_TRANSITION', `The enrollment is ${e.status}.`);
      },
      execute: async (ctx, p) => {
        const e = await ctx.tx.academyEnrollment.findUniqueOrThrow({ where: { id: p.enrollment_id } });
        if (!['active', 'completed', 'suspended'].includes(e.status)) throw new StaleActionError(`The enrollment is now ${e.status}.`);
        await ctx.tx.academyEnrollment.update({ where: { id: e.id }, data: { status: 'revoked', revokedAt: new Date(), revocationAdminActionId: ctx.action.id, statusBeforeSuspension: null } });
        const c = await ctx.tx.academyCertificate.findUnique({ where: { enrollmentId: e.id } });
        if (c && c.status !== 'revoked') {
          await ctx.tx.academyCertificate.update({ where: { id: c.id }, data: { status: 'revoked', revokedAt: new Date(), revocationAdminActionId: ctx.action.id, revokeReason: ctx.action.reason } });
        }
        await this.audit.write(ctx.tx, { action: 'enrollment.revoked', resourceType: 'academy_enrollment', resourceId: e.id, before: { status: e.status }, makerCheckerId: ctx.action.id }, ctx.req);
        // §8.4: the aggregator capability is never changed automatically; Compliance reviews it separately.
        return { enrollment_id: e.id, status: 'revoked', certificate_revoked: Boolean(c) };
      },
    });

    this.registry.register<z.infer<typeof Revoke>>({ ...revokeBase, type: 'academy.certificate_revoke', targetType: 'academy_certificate',
      description: 'Revoke a certificate (it still verifies, as Revoked)', parse: (p) => Revoke.parse(p), targetId: (p) => p.enrollment_id,
      excludedUserIds: (p) => (p.holder_user_id ? [p.holder_user_id] : []),
      prepare: async (p, _m, tx) => ({ ...p, holder_user_id: (await tx.academyEnrollment.findUnique({ where: { id: p.enrollment_id } }))?.userId ?? undefined }),
      validate: async (p, tx) => {
        const c = await tx.academyCertificate.findUnique({ where: { enrollmentId: p.enrollment_id } });
        if (!c || c.status === 'revoked') throw Errors.notFound();
      },
      execute: async (ctx, p) => {
        const c = await ctx.tx.academyCertificate.findUniqueOrThrow({ where: { enrollmentId: p.enrollment_id } });
        if (c.status === 'revoked') throw new StaleActionError('Already revoked.');
        await ctx.tx.academyCertificate.update({ where: { id: c.id }, data: { status: 'revoked', revokedAt: new Date(), revocationAdminActionId: ctx.action.id, revokeReason: ctx.action.reason } });
        await this.audit.write(ctx.tx, { action: 'certificate.revoked', resourceType: 'academy_certificate', resourceId: c.id, makerCheckerId: ctx.action.id }, ctx.req);
        return { certificate_id: c.id, status: 'revoked' };
      },
    });

    const refundBase = { makerRoles: () => ['finance'], checkerRoles: ['super_admin', 'independent_reviewer', 'finance'], partyOrgIds: async () => [] as string[] };
    this.registry.register<z.infer<typeof Refund>>({ ...refundBase, type: 'academy.refund', targetType: 'course_payment_refund',
      description: 'Refund an Academy payment (full ends access; partial follows partial_refund_access)', parse: (p) => Refund.parse(p), targetId: (p) => p.refund_id ?? null,
      excludedUserIds: (p) => (p.student_user_id ? [p.student_user_id] : []),
      prepare: async (p, makerId, tx) => {
        if (p.refund_id) throw Errors.validation({ refund_id: 'Set by the server' });
        const deduction = BigInt(p.deduction_paise);
        if (deduction > 0n && (p.kind !== 'full' || !p.deduction_reason)) throw Errors.validation({ deduction_reason: 'A deduction is disclosed, full refunds only, with a reason' });
        await this.payments.assertRefundable(tx, p.transaction_id, p.kind, BigInt(p.amount_paise), deduction);
        const r = await tx.coursePaymentRefund.create({ data: { id: crypto.randomUUID(), transactionId: p.transaction_id, kind: p.kind, amountPaise: BigInt(p.amount_paise),
          deductionPaise: deduction, deductionReason: p.deduction_reason ?? null, reasonCode: p.reason_code, note: p.note ?? null, requestedBy: makerId } });
        await this.audit.write(tx, { action: 'refund.requested', resourceType: 'course_payment_refund', resourceId: r.id, after: { kind: p.kind, amount_paise: p.amount_paise },
          actorUserId: makerId });
        return { ...p, refund_id: r.id, student_user_id: await this.studentOfTxn(tx, p.transaction_id) };
      },
      execute: async (ctx, p) => {
        try {
          await this.payments.onApproved(ctx.tx, p.refund_id!, ctx.checkerId, ctx.action.id, ctx.req);
        } catch (e) {
          if (e instanceof AppError && e.status < 500) throw new StaleActionError(`${e.code}: ${e.message}`);
          throw e;
        }
        return { refund_id: p.refund_id, status: 'approved', next: 'the gateway refund is dispatched by the refund job' };
      },
      onReject: async (ctx, p) => {
        await ctx.tx.coursePaymentRefund.updateMany({ where: { id: p.refund_id!, status: 'requested' }, data: { status: 'rejected' } });
        await this.audit.write(ctx.tx, { action: 'refund.rejected', resourceType: 'course_payment_refund', resourceId: p.refund_id!, makerCheckerId: ctx.action.id }, ctx.req);
      },
    });

    this.registry.register<z.infer<typeof RefundCancel>>({ ...refundBase, type: 'academy.refund_cancel', targetType: 'course_payment_refund',
      description: 'Cancel an approved or failed refund (access is restored)', parse: (p) => RefundCancel.parse(p), targetId: (p) => p.refund_id,
      excludedUserIds: (p) => (p.student_user_id ? [p.student_user_id] : []),
      prepare: async (p, _m, tx) => {
        const r = await tx.coursePaymentRefund.findUnique({ where: { id: p.refund_id } });
        if (!r) throw Errors.notFound();
        return { ...p, student_user_id: await this.studentOfTxn(tx, r.transactionId) };
      },
      validate: async (p, tx) => {
        const r = await tx.coursePaymentRefund.findUniqueOrThrow({ where: { id: p.refund_id } });
        if (!['approved', 'failed'].includes(r.status)) throw new AppError(409, 'REFUND_NOT_CANCELLABLE', 'Only an approved or failed refund can be cancelled; processing and processed ones cannot.');
      },
      execute: async (ctx, p) => {
        const r = await ctx.tx.coursePaymentRefund.findUniqueOrThrow({ where: { id: p.refund_id }, include: { transaction: true } });
        if (!['approved', 'failed'].includes(r.status)) throw new StaleActionError(`The refund is now ${r.status}.`);
        await ctx.tx.coursePaymentRefund.update({ where: { id: r.id }, data: { status: 'cancelled', cancelAdminActionId: ctx.action.id } });
        await this.academy.reinstate(ctx.tx, r.transaction.enrollmentId, 'refund cancelled', ctx.req);
        await this.audit.write(ctx.tx, { action: 'refund.cancelled', resourceType: 'course_payment_refund', resourceId: r.id, makerCheckerId: ctx.action.id }, ctx.req);
        return { refund_id: r.id, status: 'cancelled' };
      },
    });

    this.registry.register<z.infer<typeof Mismatch>>({ type: 'academy.mismatch_resolve', targetType: 'course_payment_order',
      description: 'Resolve a payment mismatch as paid (the amount was in fact correct)', makerRoles: () => ['finance'], checkerRoles: ['super_admin', 'finance'],
      parse: (p) => Mismatch.parse(p), targetId: (p) => p.order_id, partyOrgIds: async () => [],
      validate: async (p, tx) => {
        const o = await tx.coursePaymentOrder.findUnique({ where: { id: p.order_id } });
        if (!o || o.status !== 'mismatch_review') throw new AppError(409, 'NOT_IN_MISMATCH_REVIEW', 'The order is not in mismatch review.');
        const t = await tx.coursePaymentTransaction.findUnique({ where: { id: p.transaction_id } });
        if (!t || t.orderId !== o.id || t.status !== 'captured') throw Errors.notFound();
      },
      execute: async (ctx, p) => {
        const o = await ctx.tx.coursePaymentOrder.findUniqueOrThrow({ where: { id: p.order_id } });
        if (o.status !== 'mismatch_review') throw new StaleActionError(`The order is now ${o.status}.`);
        await ctx.tx.coursePaymentOrder.update({ where: { id: o.id }, data: { status: 'paid' } });
        await ctx.tx.coursePaymentStatusEvent.create({ data: { id: crypto.randomUUID(), subject: 'order', subjectId: o.id, fromStatus: 'mismatch_review', toStatus: 'paid',
          source: 'admin', adminActionId: ctx.action.id } });
        await this.academy.activate(ctx.tx, o.enrollmentId, 'mismatch resolved', ctx.req);
        await this.audit.write(ctx.tx, { action: 'payorder.mismatch_resolved', resourceType: 'course_payment_order', resourceId: o.id, reason: p.evidence, makerCheckerId: ctx.action.id }, ctx.req);
        return { order_id: o.id, status: 'paid' };
      },
    });
  }
}
