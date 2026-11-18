import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Auth, Idempotent, Org, OrgPermission, Req, Staff } from '../../platform/decorators';
import { Errors } from '../../platform/errors';
import { PrismaService } from '../../platform/prisma.service';
import type { AppRequest, AuthContext, OrgContext } from '../../platform/request';
import { parseBody, zUuid } from '../../platform/validation';
import { AdminActionsService } from '../admin/actions/admin-actions.service';
import { OrgsService } from './orgs.service';
import { VerificationService } from './verification.service';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const DocBody = z.object({ file_id: zUuid, doc_type: z.string().regex(/^[a-z0-9_]{2,60}$/), doc_number: z.string().trim().max(60).optional(),
  issued_on: isoDate.optional(), expires_on: isoDate.optional() }).strict();
const AgreementBody = z.object({ version: z.string().min(1).max(40) }).strict();

// ───────────── Participant side (§13.3) ─────────────
@Controller('orgs')
export class OrgVerificationController {
  constructor(private readonly verification: VerificationService) {}

  @Get(':orgId/verification-checklist') @OrgPermission(null)
  async checklist(@Org() org: OrgContext) {
    const c = await this.verification.activeChecklist(org.orgType);
    return { version: c.version, counsel_confirmed: Boolean(c.counselConfirmedAt), items: c.items,
      agreement: await this.verification.agreementStatus(org) };
  }

  @Get(':orgId/documents') @OrgPermission('org:manage')
  documents(@Org() org: OrgContext) {
    return this.verification.listDocuments(org.orgId);
  }

  @Post(':orgId/documents') @OrgPermission('org:manage') @Idempotent() @HttpCode(201)
  register(@Body() body: unknown, @Org() org: OrgContext, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.verification.registerDocument(org, auth.userId, parseBody(DocBody, body), req);
  }

  @Post(':orgId/agreement') @OrgPermission('org:manage') @HttpCode(200)
  agreement(@Body() body: unknown, @Org() org: OrgContext, @Req() req: AppRequest) {
    return this.verification.acceptAgreement(org, parseBody(AgreementBody, body).version, req);
  }

  @Post(':orgId/submit-verification') @OrgPermission('org:manage') @HttpCode(200)
  submit(@Org() org: OrgContext, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.verification.submit(org, auth.userId, req);
  }
}

// ───────────── Compliance side (§13.12) ─────────────
const Reason = z.string().trim().min(5).max(1000);
const DecisionBody = z.object({
  decision: z.enum(['verified', 'rejected', 'info_requested']),
  checklist: z.array(z.object({ code: z.string().max(40), result: z.enum(['pass', 'fail', 'na']), evidence_file_id: zUuid.optional(),
    note: z.string().max(500).optional() }).strict()).max(40).optional(),
  reason_code: z.enum(['documents_invalid', 'identity_mismatch', 'ineligible', 'duplicate', 'fraud', 'other']).optional(),
  note: z.string().trim().max(1000).optional(),
}).strict();
const ChecklistBody = z.object({ org_type: z.string(), items: z.array(z.unknown()), counsel_ref: z.string(), reason: Reason }).strict();
const InternalBody = z.object({ value: z.boolean(), corp01_evidence_ref: z.string(), reason: Reason }).strict();

@Controller('admin')
export class AdminVerificationController {
  constructor(private readonly verification: VerificationService, private readonly actions: AdminActionsService,
              private readonly prisma: PrismaService, private readonly orgs: OrgsService) {}

  @Get('orgs') @Staff('ops:read')
  async list(@Query('verification_status') vs?: string, @Query('org_type') type?: string) {
    const rows = await this.prisma.organization.findMany({ where: { ...(vs ? { verificationStatus: vs } : {}), ...(type ? { orgType: type } : {}) },
      orderBy: { updatedAt: 'desc' }, take: 200 });
    return rows.map((o) => this.orgs.view(o));
  }

  @Get('orgs/:id') @Staff('ops:read')
  async detail(@Param('id') id: string) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    const org = await this.prisma.organization.findUnique({ where: { id } });
    if (!org) throw Errors.notFound();
    const [documents, decisions, flags] = await Promise.all([
      this.verification.listDocuments(id),
      this.prisma.organizationVerification.findMany({ where: { orgId: id }, orderBy: { decidedAt: 'desc' } }),
      this.prisma.fraudFlag.findMany({ where: { orgId: id }, orderBy: { createdAt: 'desc' } }),
    ]);
    return { org: this.orgs.view(org), documents, decisions, fraud_flags: flags };
  }

  @Post('orgs/:id/verification') @Staff('verify:org') @HttpCode(200)
  decide(@Param('id') id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    return this.verification.decide(id, auth.userId, parseBody(DecisionBody, body), req);
  }

  @Post('orgs/:id/revoke-verification') @Staff('verify:org') @HttpCode(202)
  revoke(@Param('id') id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    return this.actions.propose('org.revoke_verification', { org_id: id }, parseBody(z.object({ reason: Reason }).strict(), body).reason, auth.userId, req);
  }

  @Post('orgs/:id/internal-unit') @Staff() @HttpCode(202)
  internalUnit(@Param('id') id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    const b = parseBody(InternalBody, body);
    return this.actions.propose('org.set_internal_unit', { org_id: id, value: b.value, corp01_evidence_ref: b.corp01_evidence_ref }, b.reason, auth.userId, req);
  }

  @Get('settings/verification-checklists') @Staff('ops:read')
  async checklists() {
    const rows = await this.prisma.verificationChecklist.findMany({ orderBy: [{ orgType: 'asc' }, { version: 'desc' }] });
    return rows.map((c) => ({ id: c.id, org_type: c.orgType, version: c.version, status: c.status, counsel_confirmed_at: c.counselConfirmedAt,
      counsel_ref: c.counselRef, items: c.items, note: c.note }));
  }

  @Post('settings/verification-checklists') @Staff('compliance:manage') @HttpCode(202)
  newChecklist(@Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const b = parseBody(ChecklistBody, body);
    return this.actions.propose('checklist.activate', { org_type: b.org_type, items: b.items, counsel_ref: b.counsel_ref }, b.reason, auth.userId, req);
  }
}
