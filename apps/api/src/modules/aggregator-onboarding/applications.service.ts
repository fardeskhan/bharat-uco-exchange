import { Injectable } from '@nestjs/common';
import type { AggregatorApplication, Prisma } from '@ucoex/database';
import { AuditService } from '../../platform/audit.service';
import { AppError, Errors } from '../../platform/errors';
import { PrismaService, Tx } from '../../platform/prisma.service';
import type { AppRequest, OrgContext } from '../../platform/request';
import { SettingsService } from '../settings/settings.service';
import { CapabilityService } from './capability.service';

type AppStatus = 'draft' | 'submitted' | 'under_review' | 'info_requested' | 'approval_pending' | 'approved' | 'rejected' | 'withdrawn';

// §11.3 Aggregator application transitions (single source here; status CHECK in the DB uses the same names).
const T: Record<string, { from: AppStatus[]; to: AppStatus; audit: string }> = {
  submit: { from: ['draft'], to: 'submitted', audit: 'aggapp.submitted' },
  claim: { from: ['submitted'], to: 'under_review', audit: 'aggapp.claimed' },
  request_info: { from: ['under_review'], to: 'info_requested', audit: 'aggapp.info_requested' },
  respond: { from: ['info_requested'], to: 'under_review', audit: 'aggapp.responded' },
  recommend: { from: ['under_review'], to: 'approval_pending', audit: 'aggapp.approval_recommended' },
  approve: { from: ['approval_pending'], to: 'approved', audit: 'aggapp.approved' },
  return: { from: ['approval_pending'], to: 'under_review', audit: 'aggapp.returned' },
  reject: { from: ['under_review'], to: 'rejected', audit: 'aggapp.rejected' },
  withdraw: { from: ['draft', 'submitted', 'info_requested'], to: 'withdrawn', audit: 'aggapp.withdrawn' },
};

export function appView(a: AggregatorApplication) {
  return { id: a.id, org_id: a.orgId, status: a.status, exception_type: a.exceptionType, certificate_id: a.certificateId,
    service_pincodes: a.servicePincodes, storage_summary: a.storageSummary, vehicles: a.vehicles, declaration_version: a.declarationVersion,
    reason_code: a.reasonCode, review_note: a.reviewNote, submitted_at: a.submittedAt, decided_at: a.decidedAt, reapply_after: a.reapplyAfter,
    reapply_blocked: a.reapplyBlocked, created_at: a.createdAt };
}

export interface AppInput {
  service_pincodes: string[];
  storage_summary: string;
  vehicles?: { registration_no: string; capacity_kg?: number }[];
  declaration_version: string;
}

/** Aggregator applications (v3.2 §8.3, §11.3, §13.5, §13.12). Release A: founding-exception basis only (B13). */
@Injectable()
export class ApplicationsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly settings: SettingsService,
              private readonly capability: CapabilityService) {}

  async lock(tx: Tx, id: string): Promise<AggregatorApplication> {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM aggregator_applications WHERE id = ${id}::uuid FOR UPDATE`;
    if (rows.length === 0) throw Errors.notFound();
    return tx.aggregatorApplication.findUniqueOrThrow({ where: { id } });
  }

  async move(tx: Tx, a: AggregatorApplication, event: keyof typeof T, data: Prisma.AggregatorApplicationUpdateInput, req?: AppRequest,
    reason?: string): Promise<AggregatorApplication> {
    const t = T[event];
    if (!t.from.includes(a.status as AppStatus)) {
      await this.audit.write(tx, { action: 'aggapp.transition_rejected', resourceType: 'aggregator_application', resourceId: a.id,
        before: { status: a.status }, reason: String(event) }, req);
      throw new AppError(409, 'INVALID_STATE_TRANSITION', `Application: "${String(event)}" is not allowed in state "${a.status}".`);
    }
    const updated = await tx.aggregatorApplication.update({ where: { id: a.id }, data: { ...data, status: t.to } });
    await this.audit.write(tx, { action: t.audit, resourceType: 'aggregator_application', resourceId: a.id, actorOrgId: a.orgId,
      before: { status: a.status }, after: { status: t.to }, reason: reason ?? null }, req);
    return updated;
  }

  private requireOwnerAggregator(ctx: OrgContext) {
    if (ctx.orgType !== 'aggregator') throw Errors.business('ORG_TYPE_MISMATCH', 'Only aggregator organizations can apply.');
    if (ctx.roleCode !== 'org_owner') throw Errors.forbidden('Only the organization owner can manage the application.');
  }

  private async own(ctx: OrgContext, id: string, tx: Tx | PrismaService = this.prisma) {
    const a = await tx.aggregatorApplication.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!a) throw Errors.notFound();
    return a;
  }

  async list(ctx: OrgContext) {
    const rows = await this.prisma.aggregatorApplication.findMany({ where: { orgId: ctx.orgId }, orderBy: { createdAt: 'desc' } });
    return rows.map(appView);
  }

  async create(ctx: OrgContext, userId: string, input: AppInput, req: AppRequest) {
    this.requireOwnerAggregator(ctx);
    return this.prisma.$transaction(async (tx) => {
      const a = await tx.aggregatorApplication.create({ data: { orgId: ctx.orgId, applicantUserId: userId, servicePincodes: input.service_pincodes,
        storageSummary: input.storage_summary, vehicles: (input.vehicles ?? []) as Prisma.InputJsonValue, declarationVersion: input.declaration_version } });
      await this.audit.write(tx, { action: 'aggapp.created', resourceType: 'aggregator_application', resourceId: a.id, after: appView(a) }, req);
      return appView(a);
    });
  }

  async update(ctx: OrgContext, id: string, input: Partial<AppInput>, req: AppRequest) {
    this.requireOwnerAggregator(ctx);
    return this.prisma.$transaction(async (tx) => {
      const a = await this.lock(tx, (await this.own(ctx, id, tx)).id);
      if (a.status !== 'draft') throw new AppError(409, 'INVALID_STATE_TRANSITION', 'Only a draft application can be edited.');
      const u = await tx.aggregatorApplication.update({ where: { id }, data: {
        ...(input.service_pincodes ? { servicePincodes: input.service_pincodes } : {}),
        ...(input.storage_summary ? { storageSummary: input.storage_summary } : {}),
        ...(input.vehicles ? { vehicles: input.vehicles as Prisma.InputJsonValue } : {}),
        ...(input.declaration_version ? { declarationVersion: input.declaration_version } : {}) } });
      await this.audit.write(tx, { action: 'aggapp.updated', resourceType: 'aggregator_application', resourceId: id, before: appView(a), after: appView(u) }, req);
      return appView(u);
    });
  }

  /** §11.3 draft → submitted: verified org, certificate or approved B13 exception, cooldown passed, not blocked. */
  async submit(ctx: OrgContext, id: string, req: AppRequest) {
    this.requireOwnerAggregator(ctx);
    return this.prisma.$transaction(async (tx) => {
      const a = await this.lock(tx, (await this.own(ctx, id, tx)).id);
      const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.orgId } });
      if (org.verificationStatus !== 'verified') throw Errors.business('ORG_NOT_VERIFIED', 'The organization must be verified before applying.');
      if (org.status !== 'active') throw Errors.business('ORG_NOT_ACTIVE', 'This organization is not active.');
      const blocked = await tx.aggregatorApplication.findFirst({ where: { orgId: ctx.orgId, reapplyBlocked: true } });
      if (blocked) throw Errors.business('REAPPLY_BLOCKED', 'A previous application was rejected for fraud. Reapplication needs a COSMY Group clearance.');
      const cooling = await tx.aggregatorApplication.findFirst({ where: { orgId: ctx.orgId, status: 'rejected', reapplyAfter: { gt: new Date() } } });
      if (cooling) throw Errors.business('REAPPLY_COOLDOWN', 'You can apply again later.', { reapply_after: cooling.reapplyAfter });
      if (!a.servicePincodes.length || !a.storageSummary || !a.declarationVersion) {
        throw Errors.business('APPLICATION_INCOMPLETE', 'Service pincodes, storage summary and the declaration are required.');
      }
      // Basis: a valid Academy certificate (Release B) or an approved founding exception (B13).
      const agg = await tx.aggregator.findUniqueOrThrow({ where: { orgId: ctx.orgId } });
      // Release B (§8.3): the applicant's own valid certificate. A certificate never approves anything by itself: approval stays a
      // separate maker-checker capability grant (§8.4 "Course completion ≠ approval").
      const certificate = req.auth ? await tx.academyCertificate.findFirst({ where: { userId: req.auth.userId, status: 'valid' }, orderBy: { issuedAt: 'desc' } }) : null;
      const exceptionAction = certificate ? null : agg.exceptionType === 'founding'
        ? await tx.adminAction.findFirst({ where: { actionType: 'aggregator.founding_exception', targetId: ctx.orgId, status: 'approved' }, orderBy: { executedAt: 'desc' } })
        : null;
      if (!certificate && !exceptionAction) throw Errors.business('CERTIFICATE_REQUIRED', 'A valid Bharat UCO Academy certificate or an approved founding exception is required.');
      const u = await this.move(tx, a, 'submit', certificate ? { submittedAt: new Date(), certificateId: certificate.id }
        : { submittedAt: new Date(), exceptionType: 'founding', exceptionAdminActionId: exceptionAction!.id }, req);
      if (agg.capabilityStatus === 'none') {
        await this.capability.record(tx, { orgId: ctx.orgId, event: 'apply', reason: 'application submitted', actor: 'system', applicationId: a.id }, req);
      }
      return appView(u);
    });
  }

  async respond(ctx: OrgContext, id: string, note: string, req: AppRequest) {
    this.requireOwnerAggregator(ctx);
    return this.prisma.$transaction(async (tx) => {
      const a = await this.lock(tx, (await this.own(ctx, id, tx)).id);
      return appView(await this.move(tx, a, 'respond', {}, req, note));
    });
  }

  async withdraw(ctx: OrgContext, id: string, req: AppRequest) {
    this.requireOwnerAggregator(ctx);
    return this.prisma.$transaction(async (tx) => {
      const a = await this.lock(tx, (await this.own(ctx, id, tx)).id);
      return appView(await this.move(tx, a, 'withdraw', {}, req));
    });
  }

  // ───────── staff single-step transitions ─────────

  async staffMove(id: string, reviewerId: string, event: 'claim' | 'request_info', note: string | undefined, req: AppRequest) {
    if (event === 'request_info' && !note) throw Errors.business('NOTE_REQUIRED', 'Say what information is needed.');
    return this.prisma.$transaction(async (tx) => {
      const a = await this.lock(tx, id);
      return appView(await this.move(tx, a, event, { reviewerId, ...(note ? { reviewNote: note } : {}) }, req, note));
    });
  }

  async reject(id: string, reviewerId: string, reasonCode: string, note: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const a = await this.lock(tx, id);
      const days = await this.settings.getInt('aggregator_reapply_cooldown_days', new Date(), tx);
      const u = await this.move(tx, a, 'reject', { reviewerId, reasonCode, reviewNote: note, decidedAt: new Date(),
        reapplyAfter: new Date(Date.now() + days * 86400_000), reapplyBlocked: reasonCode === 'fraud' }, req, `${reasonCode}: ${note}`);
      return appView(u);
    });
  }
}
