import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Auth, Idempotent, Org, OrgPermission, Req, Staff } from '../../platform/decorators';
import { AppError, Errors } from '../../platform/errors';
import { PrismaService } from '../../platform/prisma.service';
import type { AppRequest, AuthContext, OrgContext } from '../../platform/request';
import { parseBody, zPincode, zUuid } from '../../platform/validation';
import { AdminActionsService } from '../admin/actions/admin-actions.service';
import { ApplicationsService, appView } from './applications.service';
import { CapabilityService } from './capability.service';

const Reason = z.string().trim().min(5).max(1000);
const AppBody = z.object({
  service_pincodes: z.array(zPincode).min(1).max(200),
  storage_summary: z.string().trim().min(5).max(2000),
  vehicles: z.array(z.object({ registration_no: z.string().trim().min(4).max(20), capacity_kg: z.number().int().positive().optional() }).strict()).max(50).optional(),
  declaration_version: z.string().trim().min(1).max(40),
}).strict();

// ───────────── Participant (§13.5). Org-scoped via X-Org-Id; owner only. ─────────────
@Controller('aggregator-applications')
export class ApplicationsController {
  constructor(private readonly apps: ApplicationsService) {}

  @Get() @OrgPermission('org:manage')
  list(@Org() org: OrgContext) {
    return this.apps.list(org);
  }

  @Post() @OrgPermission('org:manage') @Idempotent() @HttpCode(201)
  create(@Body() body: unknown, @Org() org: OrgContext, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.apps.create(org, auth.userId, parseBody(AppBody, body), req);
  }

  @Patch(':id') @OrgPermission('org:manage')
  update(@Param('id') id: string, @Body() body: unknown, @Org() org: OrgContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    return this.apps.update(org, id, parseBody(AppBody.partial(), body), req);
  }

  @Post(':id/submit') @OrgPermission('org:manage') @HttpCode(200)
  submit(@Param('id') id: string, @Org() org: OrgContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    return this.apps.submit(org, id, req);
  }

  @Post(':id/respond') @OrgPermission('org:manage') @HttpCode(200)
  respond(@Param('id') id: string, @Body() body: unknown, @Org() org: OrgContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    return this.apps.respond(org, id, parseBody(z.object({ note: Reason }).strict(), body).note, req);
  }

  @Post(':id/withdraw') @OrgPermission('org:manage') @HttpCode(200)
  withdraw(@Param('id') id: string, @Org() org: OrgContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    return this.apps.withdraw(org, id, req);
  }
}

// ───────────── Compliance (§13.12). ─────────────
const RejectBody = z.object({ reason_code: z.enum(['incomplete', 'ineligible', 'site_unsuitable', 'fraud', 'other']), note: Reason }).strict();

@Controller('admin')
export class AdminOnboardingController {
  constructor(private readonly apps: ApplicationsService, private readonly actions: AdminActionsService,
              private readonly capability: CapabilityService, private readonly prisma: PrismaService) {}

  @Get('aggregator-applications') @Staff('aggregator:review')
  async list(@Query('status') status?: string) {
    const rows = await this.prisma.aggregatorApplication.findMany({ where: status ? { status } : {}, orderBy: { createdAt: 'desc' }, take: 200 });
    return rows.map(appView);
  }

  @Post('aggregator-applications/:id/claim') @Staff('aggregator:review') @HttpCode(200)
  claim(@Param('id') id: string, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    return this.apps.staffMove(id, auth.userId, 'claim', undefined, req);
  }

  @Post('aggregator-applications/:id/request-info') @Staff('aggregator:review') @HttpCode(200)
  requestInfo(@Param('id') id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    return this.apps.staffMove(id, auth.userId, 'request_info', parseBody(z.object({ note: Reason }).strict(), body).note, req);
  }

  /** under_review → approval_pending, and the maker-checker action whose approval grants the capability. */
  @Post('aggregator-applications/:id/recommend-approve') @Staff('aggregator:review') @HttpCode(202)
  async recommend(@Param('id') id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    const reason = parseBody(z.object({ reason: Reason }).strict(), body).reason;
    await this.prisma.$transaction(async (tx) => {
      const a = await this.apps.lock(tx, id);
      await this.apps.move(tx, a, 'recommend', { reviewerId: auth.userId }, req, reason);
    });
    try {
      return await this.actions.propose('aggregator.approve', { application_id: id }, reason, auth.userId, req);
    } catch (e) {
      // Keep state consistent if the proposal itself is refused (e.g. maker not eligible).
      await this.prisma.$transaction(async (tx) => {
        const a = await this.apps.lock(tx, id);
        if (a.status === 'approval_pending') await this.apps.move(tx, a, 'return', {}, req, 'proposal refused');
      });
      throw e;
    }
  }

  @Post('aggregator-applications/:id/reject') @Staff('aggregator:review') @HttpCode(200)
  reject(@Param('id') id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    const b = parseBody(RejectBody, body);
    return this.apps.reject(id, auth.userId, b.reason_code, b.note, req);
  }

  @Post('aggregator-applications/:id/clear-reapply-block') @Staff('aggregator:review') @HttpCode(202)
  clearBlock(@Param('id') id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    return this.actions.propose('aggapp.clear_reapply_block', { application_id: id }, parseBody(z.object({ reason: Reason }).strict(), body).reason, auth.userId, req);
  }

  @Post('aggregators/:orgId/exception') @Staff('aggregator:review') @HttpCode(202)
  exception(@Param('orgId') orgId: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(orgId).success) throw Errors.notFound();
    return this.actions.propose('aggregator.founding_exception', { org_id: orgId }, parseBody(z.object({ reason: Reason }).strict(), body).reason, auth.userId, req);
  }

  @Get('aggregators/:orgId/capability') @Staff('ops:read')
  async capabilityHistory(@Param('orgId') orgId: string) {
    if (!zUuid.safeParse(orgId).success) throw Errors.notFound();
    const agg = await this.prisma.aggregator.findUnique({ where: { orgId } });
    if (!agg) throw Errors.notFound();
    return { capability_status: agg.capabilityStatus, exception_type: agg.exceptionType, certificate_due_by: agg.certificateDueBy,
      history: await this.capability.history(orgId) };
  }

  // Restrict: single step with a reason. Reinstate from restricted: single step. Suspend, revoke, reinstate from suspended: maker-checker.
  @Post('aggregators/:orgId/:op') @Staff('aggregator:review') @HttpCode(200)
  async capabilityOp(@Param('orgId') orgId: string, @Param('op') op: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response) {
    if (!zUuid.safeParse(orgId).success) throw Errors.notFound();
    if (!['restrict', 'suspend', 'reinstate', 'revoke'].includes(op)) throw Errors.notFound();
    const reason = parseBody(z.object({ reason: Reason }).strict(), body).reason;
    const agg = await this.prisma.aggregator.findUnique({ where: { orgId } });
    if (!agg) throw Errors.notFound();
    if (op === 'restrict' || (op === 'reinstate' && agg.capabilityStatus === 'restricted')) {
      if (op === 'reinstate') {
        const last = await this.prisma.orgCapabilityGrant.findFirst({ where: { orgId, action: 'restrict' }, orderBy: { at: 'desc' } });
        // B13: a founding partner restricted for a missing certificate is reinstated only with a valid certificate (Release B).
        if (last?.reason === 'founding_certificate_missing') {
          throw new AppError(422, 'CERTIFICATE_REQUIRED', 'Reinstating this founding partner needs a valid Academy certificate.');
        }
      }
      return this.prisma.$transaction(async (tx) => ({
        org_id: orgId,
        capability_status: await this.capability.record(tx, { orgId, event: op as 'restrict' | 'reinstate', reason, actor: 'staff', makerId: auth.userId }, req),
      }));
    }
    res.status(202); // maker-checker: the effect runs on approval
    return this.actions.propose(`aggregator.capability_${op}`, { org_id: orgId }, reason, auth.userId, req);
  }
}

/** Daily B13 job: restrict founding partners whose certificate deadline passed without a valid certificate (FND-02). */
@Injectable()
export class FoundingCertificateJob {
  constructor(private readonly prisma: PrismaService, private readonly capability: CapabilityService) {}

  async run(now: Date = new Date()): Promise<number> {
    const due = await this.prisma.aggregator.findMany({
      where: { exceptionType: 'founding', certificateDueBy: { lt: now }, capabilityStatus: 'approved' },
    });
    let restricted = 0;
    for (const agg of due) {
      // Academy certificates arrive in Release B; until then no founding partner can hold a valid one.
      await this.prisma.$transaction(async (tx) => {
        await this.capability.record(tx, { orgId: agg.orgId, event: 'restrict', reason: 'founding_certificate_missing', actor: 'system' });
      });
      restricted++;
    }
    return restricted;
  }
}
