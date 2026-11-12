import { Inject, Injectable } from '@nestjs/common';
import type { Organization, Prisma } from '@ucoex/database';
import { InvalidTransitionError, ORG_VERIFICATION_LIFECYCLE, transition } from '@ucoex/shared';
import { AuditService } from '../../platform/audit.service';
import { APP_CONFIG, AppConfig } from '../../platform/config';
import { AppError, Errors } from '../../platform/errors';
import { MailService } from '../../platform/mail.service';
import { PrismaService, Tx } from '../../platform/prisma.service';
import type { AppRequest, OrgContext } from '../../platform/request';
import { EligibilityService } from '../admin/actions/eligibility.service';
import { FraudFlagsService } from '../compliance/fraud-flags.service';
import { SettingsService } from '../settings/settings.service';

export interface ChecklistItem {
  code: string;
  label: string;
  doc_type: string | null;
  required: 'always' | 'if_gstin' | 'optional';
  portal_check: boolean;
}

export interface ChecklistResult {
  code: string;
  result: 'pass' | 'fail' | 'na';
  evidence_file_id?: string;
  note?: string;
}

const CURRENT_DOC = ['uploaded', 'accepted'];
type VState = (typeof ORG_VERIFICATION_LIFECYCLE.states)[number];

function lc(from: string, event: string) {
  try {
    return transition(ORG_VERIFICATION_LIFECYCLE, from as VState, event as never);
  } catch (e) {
    if (e instanceof InvalidTransitionError) throw new AppError(409, 'INVALID_STATE_TRANSITION', e.message);
    throw e;
  }
}

/** Organization verification (v3.2 §4.1, §11.2, §13.3, §13.12; B14/B15; TM-I1–I10). */
@Injectable()
export class VerificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly flags: FraudFlagsService,
    private readonly eligibility: EligibilityService,
    private readonly mail: MailService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async activeChecklist(orgType: string, db: Tx | PrismaService = this.prisma) {
    const c = await db.verificationChecklist.findFirst({ where: { orgType, status: 'active' } });
    if (!c) throw Errors.business('NO_ACTIVE_CHECKLIST', `There is no active verification checklist for ${orgType} organizations.`);
    return { ...c, items: c.items as unknown as ChecklistItem[] };
  }

  // ───────── documents (§13.3 POST /orgs/{id}/documents) ─────────

  async registerDocument(ctx: OrgContext, userId: string, input: { file_id: string; doc_type: string; doc_number?: string;
    issued_on?: string; expires_on?: string }, req: AppRequest) {
    if (ctx.orgType === 'operator') throw Errors.forbidden();
    const checklist = await this.activeChecklist(ctx.orgType);
    if (!checklist.items.some((i) => i.doc_type === input.doc_type)) {
      throw Errors.business('UNKNOWN_DOC_TYPE', 'This document type is not part of the verification checklist for your organization type.');
    }
    const file = await this.prisma.file.findFirst({ where: { id: input.file_id, orgId: ctx.orgId, purpose: 'kyc' } });
    if (!file) throw Errors.notFound();
    if (file.uploadStatus !== 'verified') throw Errors.business('FILE_NOT_VERIFIED', 'Complete the upload before registering the document.');
    if (await this.prisma.document.count({ where: { fileId: file.id } })) throw Errors.conflict('FILE_ALREADY_USED', 'This file is already registered as a document.');
    if (input.expires_on && input.issued_on && input.expires_on < input.issued_on) throw Errors.business('INVALID_DATES', 'Expiry is before issue date.');

    return this.prisma.$transaction(async (tx) => {
      const prev = await tx.document.findFirst({ where: { orgId: ctx.orgId, docType: input.doc_type, status: { in: CURRENT_DOC } } });
      if (prev) await tx.document.update({ where: { id: prev.id }, data: { status: 'superseded' } });
      const d = await tx.document.create({ data: { orgId: ctx.orgId, docType: input.doc_type, fileId: file.id, docNumber: input.doc_number ?? null,
        issuedOn: input.issued_on ? new Date(input.issued_on) : null, expiresOn: input.expires_on ? new Date(input.expires_on) : null,
        uploadedBy: userId, supersedesId: prev?.id ?? null } });
      await this.audit.write(tx, { action: 'document.registered', resourceType: 'document', resourceId: d.id,
        after: { doc_type: d.docType, file_id: d.fileId, supersedes_id: d.supersedesId, expires_on: d.expiresOn } }, req);
      return this.docView(d);
    });
  }

  async listDocuments(orgId: string) {
    const rows = await this.prisma.document.findMany({ where: { orgId }, orderBy: { createdAt: 'desc' } });
    return rows.map((d) => this.docView(d));
  }

  docView(d: Awaited<ReturnType<PrismaService['document']['findFirstOrThrow']>>) {
    return { id: d.id, doc_type: d.docType, file_id: d.fileId, doc_number: d.docNumber, issued_on: d.issuedOn, expires_on: d.expiresOn,
      status: d.status, review_note: d.reviewNote, supersedes_id: d.supersedesId, created_at: d.createdAt };
  }

  // ───────── agreement (§4.1: versioned participant agreement accepted before submission) ─────────

  /** What the owner must accept (§4.1) and what was accepted — UAT defect UAT-03: the version was not discoverable. */
  async agreementStatus(ctx: OrgContext) {
    const current = await this.settings.get<string>('participant_agreement_version');
    const where = { where: { orgId: ctx.orgId } };
    const row = ctx.orgType === 'generator' ? await this.prisma.generator.findUnique(where)
      : ctx.orgType === 'aggregator' ? await this.prisma.aggregator.findUnique(where)
        : ctx.orgType === 'buyer' ? await this.prisma.buyer.findUnique(where) : null;
    return { current_version: current, accepted_version: row?.agreementVersion ?? null, accepted_at: row?.agreementAcceptedAt ?? null,
      accepted_current: row?.agreementVersion === current };
  }

  async acceptAgreement(ctx: OrgContext, version: string, req: AppRequest) {
    if (ctx.roleCode !== 'org_owner') throw Errors.forbidden('Only the organization owner can accept the agreement.');
    const current = await this.settings.get<string>('participant_agreement_version');
    if (version !== current) throw Errors.business('AGREEMENT_OUTDATED', 'Accept the current version of the agreement.', { current });
    const data = { agreementVersion: version, agreementAcceptedAt: new Date() };
    await this.prisma.$transaction(async (tx) => {
      if (ctx.orgType === 'generator') await tx.generator.update({ where: { orgId: ctx.orgId }, data });
      else if (ctx.orgType === 'aggregator') await tx.aggregator.update({ where: { orgId: ctx.orgId }, data });
      else if (ctx.orgType === 'buyer') await tx.buyer.update({ where: { orgId: ctx.orgId }, data });
      else throw Errors.forbidden();
      await this.audit.write(tx, { action: 'org.agreement_accepted', resourceType: 'organization', resourceId: ctx.orgId, after: { version } }, req);
    });
    return { version, accepted_at: data.agreementAcceptedAt };
  }

  private async agreementVersion(tx: Tx, org: Organization): Promise<string | null> {
    if (org.orgType === 'generator') return (await tx.generator.findUnique({ where: { orgId: org.id } }))?.agreementVersion ?? null;
    if (org.orgType === 'aggregator') return (await tx.aggregator.findUnique({ where: { orgId: org.id } }))?.agreementVersion ?? null;
    if (org.orgType === 'buyer') return (await tx.buyer.findUnique({ where: { orgId: org.id } }))?.agreementVersion ?? null;
    return null;
  }

  // ───────── submit (§11.2 draft/info_requested/expired → pending_review) ─────────

  async submit(ctx: OrgContext, userId: string, req: AppRequest) {
    if (ctx.roleCode !== 'org_owner') throw Errors.forbidden('Only the organization owner can submit for verification.');
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${ctx.orgId}::uuid FOR UPDATE`;
      const org = await tx.organization.findUniqueOrThrow({ where: { id: ctx.orgId } });
      if (org.status !== 'active') throw Errors.business('ORG_NOT_ACTIVE', 'This organization is not active.');
      const t = lc(org.verificationStatus, org.verificationStatus === 'draft' ? 'submit' : 'resubmit');
      const checklist = await this.activeChecklist(org.orgType, tx);

      const missing: string[] = [];
      if (!org.gstin && !org.gstinExemptionReason) missing.push('gstin_or_exemption_reason');
      if (!org.panHash) missing.push('pan');
      const currentAgreement = await this.settings.get<string>('participant_agreement_version', new Date(), tx);
      if ((await this.agreementVersion(tx, org)) !== currentAgreement) missing.push('agreement');
      for (const item of checklist.items) {
        if (!item.doc_type) continue;
        const needed = item.required === 'always' || (item.required === 'if_gstin' && org.gstin);
        if (!needed) continue;
        const doc = await tx.document.findFirst({ where: { orgId: org.id, docType: item.doc_type, status: { in: CURRENT_DOC } } });
        if (!doc) missing.push(item.doc_type);
      }
      if (missing.length) throw Errors.business('VERIFICATION_INCOMPLETE', 'Some required information or documents are missing.', { missing });

      await tx.organization.update({ where: { id: org.id }, data: { verificationStatus: t.to, verificationChecklistVersion: String(checklist.version) } });
      const flagged = await this.duplicateIdentityScan(tx, org, userId, req);
      await this.audit.write(tx, { action: t.audit, resourceType: 'organization', resourceId: org.id,
        before: { verification_status: org.verificationStatus }, after: { verification_status: t.to, checklist_version: checklist.version,
          duplicate_flags: flagged } }, req);
      return { verification_status: t.to, checklist_version: checklist.version, duplicate_identity_flags: flagged };
    });
  }

  /**
   * TM-I2, TM-I10: the same PAN, GSTIN, owner email or owner mobile as ANY other org (including rejected, suspended
   * or closed ones) raises a flag for the reviewer. It doesn't block submission; it blocks verification until handled.
   */
  private async duplicateIdentityScan(tx: Tx, org: Organization, ownerUserId: string, req: AppRequest): Promise<number> {
    const matches: { kind: string; org_id: string }[] = [];
    const others = await tx.organization.findMany({
      where: { id: { not: org.id }, OR: [
        ...(org.panHash ? [{ panHash: org.panHash }] : []),
        ...(org.gstin ? [{ gstin: org.gstin }] : []),
        ...(org.beneficialOwnerPanHash ? [{ beneficialOwnerPanHash: org.beneficialOwnerPanHash }] : []),
      ] },
    });
    for (const o of others) {
      if (org.panHash && o.panHash === org.panHash) matches.push({ kind: 'pan', org_id: o.id });
      if (org.gstin && o.gstin === org.gstin) matches.push({ kind: 'gstin', org_id: o.id });
      if (org.beneficialOwnerPanHash && o.beneficialOwnerPanHash === org.beneficialOwnerPanHash) matches.push({ kind: 'beneficial_owner_pan', org_id: o.id });
    }
    const owner = await tx.user.findUniqueOrThrow({ where: { id: ownerUserId } });
    const sameContact = await tx.organizationMember.findMany({
      where: { orgId: { not: org.id }, roleId: '0195f000-0000-7000-8000-000000000101', user: { OR: [{ email: owner.email },
        ...(owner.mobileE164 ? [{ mobileE164: owner.mobileE164 }] : [])] }, userId: { not: owner.id } },
    });
    for (const m of sameContact) matches.push({ kind: 'owner_contact', org_id: m.orgId });
    if (matches.length === 0) return 0;
    await this.flags.raise(tx, { ruleCode: 'duplicate_identity', severity: 'high', resourceType: 'organization', resourceId: org.id,
      orgId: org.id, details: { matches } }, req);
    return matches.length;
  }

  // ───────── Compliance decision (§11.2: single step, reason, checklist with evidence) ─────────

  async decide(orgId: string, reviewerId: string, input: { decision: 'verified' | 'rejected' | 'info_requested'; checklist?: ChecklistResult[];
    reason_code?: string; note?: string }, req: AppRequest) {
    // §5.4 "Org verification decision": excluded if a member of the org or with a declared conflict.
    if ((await this.eligibility.conflicted([reviewerId], [orgId])).has(reviewerId)) {
      throw new AppError(403, 'CONFLICT_OF_INTEREST', 'You have a conflict of interest with this organization.');
    }
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${orgId}::uuid FOR UPDATE`;
      const org = await tx.organization.findUnique({ where: { id: orgId } });
      if (!org) throw Errors.notFound();
      const event = input.decision === 'verified' ? 'verify' : input.decision === 'rejected' ? 'reject' : 'request_info';
      const t = lc(org.verificationStatus, event);
      const checklist = await this.activeChecklist(org.orgType, tx);
      const data: Prisma.OrganizationUpdateInput = { verificationStatus: t.to };

      if (input.decision === 'verified') {
        if (this.config.ENFORCE_COUNSEL_CONFIRMATION === 'true' && !checklist.counselConfirmedAt) {
          throw Errors.business('CHECKLIST_NOT_CONFIRMED', 'The active checklist is not counsel-confirmed (B14/B15). Production verification is blocked.');
        }
        await this.assertChecklistComplete(tx, org, checklist.items, input.checklist ?? []);
        const open = await this.flags.openFor(org.id, ['duplicate_identity'], tx);
        if (open.length) throw Errors.business('UNRESOLVED_FLAGS', 'Resolve the duplicate-identity flags before verifying.', { flags: open.map((f) => f.id) });
        await tx.document.updateMany({ where: { orgId: org.id, status: 'uploaded' }, data: { status: 'accepted', reviewedBy: reviewerId, reviewedAt: new Date() } });
      } else if (input.decision === 'rejected') {
        if (!input.reason_code) throw Errors.business('REASON_REQUIRED', 'A reason code is required to reject.');
        // SPEC-17: org rejections use the P-16 cooldown pending a dedicated setting.
        const days = await this.settings.getInt('aggregator_reapply_cooldown_days', new Date(), tx);
        data.reapplyAfter = new Date(Date.now() + days * 86400_000);
      } else if (!input.note) {
        throw Errors.business('NOTE_REQUIRED', 'Say what information is needed.');
      }

      await tx.organization.update({ where: { id: org.id }, data });
      await tx.organizationVerification.create({ data: { orgId: org.id, decision: input.decision, checklistVersion: checklist.version,
        checklist: (input.checklist ?? []) as unknown as Prisma.InputJsonValue, reasonCode: input.reason_code ?? null, note: input.note ?? null,
        reviewerId } });
      await this.audit.write(tx, { action: t.audit, resourceType: 'organization', resourceId: org.id,
        before: { verification_status: org.verificationStatus }, after: { verification_status: t.to, checklist_version: checklist.version },
        reason: input.reason_code ?? input.note ?? null }, req);
      return { org, to: t.to };
    });
    await this.notifyOwner(orgId, `org_${input.decision}`, { note: input.note ?? '', reason_code: input.reason_code ?? '' });
    return { org_id: orgId, verification_status: result.to };
  }

  private async assertChecklistComplete(tx: Tx, org: Organization, items: ChecklistItem[], results: ChecklistResult[]) {
    const byCode = new Map(results.map((r) => [r.code, r]));
    const problems: string[] = [];
    for (const item of items) {
      const r = byCode.get(item.code);
      const needed = item.required === 'always' || (item.required === 'if_gstin' && Boolean(org.gstin));
      if (needed && r?.result !== 'pass') { problems.push(`${item.code}: must pass`); continue; }
      if (!needed && r && r.result === 'fail') { problems.push(`${item.code}: failed`); continue; }
      if (r?.result === 'pass' && item.portal_check) {
        const f = r.evidence_file_id ? await tx.file.findFirst({ where: { id: r.evidence_file_id, orgId: org.id, uploadStatus: 'verified' } }) : null;
        if (!f) problems.push(`${item.code}: portal-check evidence required`);
      }
    }
    const unknown = results.filter((r) => !items.some((i) => i.code === r.code)).map((r) => r.code);
    if (unknown.length) problems.push(`unknown items: ${unknown.join(', ')}`);
    if (problems.length) throw Errors.business('CHECKLIST_INCOMPLETE', 'The verification checklist is incomplete.', { problems });
  }

  // ───────── revoke (maker-checker effect) and expiry (daily job) ─────────

  async executeRevoke(tx: Tx, orgId: string, adminActionId: string, reviewerId: string, reason: string, req?: AppRequest) {
    await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${orgId}::uuid FOR UPDATE`;
    const org = await tx.organization.findUniqueOrThrow({ where: { id: orgId } });
    const t = lc(org.verificationStatus, 'revoke');
    await tx.organization.update({ where: { id: orgId }, data: { verificationStatus: t.to } });
    await tx.organizationVerification.create({ data: { orgId, decision: 'revoked', reasonCode: 'revoked', note: reason, reviewerId, adminActionId } });
    await this.audit.write(tx, { action: t.audit, resourceType: 'organization', resourceId: orgId, before: { verification_status: org.verificationStatus },
      after: { verification_status: t.to }, reason, makerCheckerId: adminActionId }, req);
  }

  /** §11.2 verified → expired when a required document is past its expiry date (daily job). */
  async runDocumentExpiry(today: Date = new Date()): Promise<number> {
    const day = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
    const expiredDocs = await this.prisma.document.findMany({ where: { status: { in: CURRENT_DOC }, expiresOn: { lt: day } } });
    let orgsExpired = 0;
    for (const d of expiredDocs) {
      const changed = await this.prisma.$transaction(async (tx) => {
        await tx.document.update({ where: { id: d.id }, data: { status: 'expired' } });
        await this.audit.write(tx, { action: 'document.expired', resourceType: 'document', resourceId: d.id, after: { expires_on: d.expiresOn } });
        await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${d.orgId}::uuid FOR UPDATE`;
        const org = await tx.organization.findUniqueOrThrow({ where: { id: d.orgId } });
        if (org.verificationStatus !== 'verified') return false;
        const checklist = await this.activeChecklist(org.orgType, tx);
        const item = checklist.items.find((i) => i.doc_type === d.docType);
        const required = item && (item.required === 'always' || (item.required === 'if_gstin' && org.gstin));
        if (!required) return false;
        const t = lc(org.verificationStatus, 'expire');
        await tx.organization.update({ where: { id: org.id }, data: { verificationStatus: t.to } });
        await tx.organizationVerification.create({ data: { orgId: org.id, decision: 'expired', reasonCode: 'document_expired', note: d.docType } });
        await this.audit.write(tx, { action: t.audit, resourceType: 'organization', resourceId: org.id,
          before: { verification_status: 'verified' }, after: { verification_status: t.to }, reason: `${d.docType} expired` });
        return true;
      });
      if (changed) {
        orgsExpired++;
        await this.notifyOwner(d.orgId, 'org_verification_expired', { doc_type: d.docType });
      }
    }
    return orgsExpired;
  }

  private async notifyOwner(orgId: string, template: string, data: Record<string, string>) {
    const owner = await this.prisma.organizationMember.findFirst({ where: { orgId, roleId: '0195f000-0000-7000-8000-000000000101', removedAt: null },
      include: { user: true } });
    if (owner?.user) await this.mail.send({ to: owner.user.email, template, data: { org_id: orgId, ...data } });
  }
}
