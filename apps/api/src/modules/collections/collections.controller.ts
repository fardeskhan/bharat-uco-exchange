import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Auth, Idempotent, Org, OrgPermission, Req, Staff } from '../../platform/decorators';
import { Errors } from '../../platform/errors';
import type { AppRequest, AuthContext, OrgContext } from '../../platform/request';
import { parseBody, zUuid } from '../../platform/validation';
import { CollectionsService } from './collections.service';

const zQty = z.string().regex(/^\d{1,11}(\.\d{1,3})?$/, 'Quantity: up to 3 decimals');
const zReason = z.string().trim().min(5).max(1000);
const zIso = z.string().datetime({ offset: true });

const CreateBody = z.object({
  site_id: zUuid, est_qty: zQty, unit: z.enum(['kg', 'l']), uco_type: z.string().trim().min(2).max(60),
  preferred_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), window: z.string().trim().max(60).optional(),
  instructions: z.string().trim().max(1000).optional(),
}).strict();
const ReasonBody = z.object({ reason: zReason }).strict();
const NoteBody = z.object({ note: zReason }).strict();
const ScheduleBody = z.object({ slot_start: zIso, slot_end: zIso, agent_user_id: zUuid, vehicle_no: z.string().trim().max(20).optional() }).strict();
const RouteBody = z.object({ aggregator_org_id: zUuid, reason: zReason }).strict();
const RecordShape = {
  qty: zQty, unit: z.enum(['kg', 'l']), density_source: z.enum(['default_setting', 'measured']).optional(),
  density: z.string().regex(/^\d\.\d{3}$/).optional(), density_ref: z.string().trim().max(200).optional(),
  measurement_method: z.enum(['platform_scale', 'hanging_scale', 'weighbridge']), scale_ref: z.string().trim().max(100).optional(),
  scale_stamping_ref: z.string().trim().max(100).optional(), quality: z.record(z.string(), z.unknown()).optional(),
  contamination: z.boolean().optional(), lat: z.string().regex(/^-?\d{1,2}\.\d{1,6}$/).optional(),
  lng: z.string().regex(/^-?\d{1,3}\.\d{1,6}$/).optional(), gps_accuracy_m: z.number().int().min(0).max(100000).optional(),
  client_submitted_at: zIso.optional(),
  evidence: z.array(z.object({ file_id: zUuid, kind: z.enum(['scale_photo', 'container', 'weighbridge', 'signature']) }).strict()).min(1).max(10),
};
const RecordBody = z.object(RecordShape).strict();
const SupersedeBody = z.object({ ...RecordShape, reason: zReason }).strict();
const DisputeBody = z.object({ description: zReason, evidence_file_ids: z.array(zUuid).max(10).optional() }).strict();

function id(v: string): string {
  if (!zUuid.safeParse(v).success) throw Errors.notFound();
  return v;
}

function idemKey(req: AppRequest): string {
  return String(req.headers['idempotency-key']);
}

// §13.6 Collections (org-scoped via X-Org-Id; cross-org → 404).
@Controller('collections')
export class CollectionsController {
  constructor(private readonly svc: CollectionsService) {}

  @Post() @OrgPermission('collection:request') @Idempotent() @HttpCode(201)
  create(@Org() org: OrgContext, @Auth() auth: AuthContext, @Body() body: unknown, @Req() req: AppRequest) {
    return this.svc.create(org, auth.userId, parseBody(CreateBody, body), req);
  }

  @Get() @OrgPermission(null)
  list(@Org() org: OrgContext, @Auth() auth: AuthContext, @Query('status') status?: string) {
    return this.svc.list(org, auth.userId, status);
  }

  @Get(':id') @OrgPermission(null)
  get(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') cid: string) {
    return this.svc.get(org, auth.userId, id(cid));
  }

  @Post(':id/accept') @OrgPermission('collection:manage') @HttpCode(200)
  accept(@Org() org: OrgContext, @Param('id') cid: string, @Req() req: AppRequest) {
    return this.svc.accept(org, id(cid), req);
  }

  @Post(':id/decline') @OrgPermission('collection:manage') @HttpCode(200)
  decline(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') cid: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.svc.decline(org, auth.userId, id(cid), parseBody(ReasonBody, body).reason, req);
  }

  @Post(':id/schedule') @OrgPermission('collection:manage') @HttpCode(200)
  schedule(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') cid: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.svc.schedule(org, auth.userId, id(cid), parseBody(ScheduleBody, body), req);
  }

  @Post(':id/reassign') @OrgPermission('collection:manage') @HttpCode(200)
  reassign(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') cid: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.svc.schedule(org, auth.userId, id(cid), parseBody(ScheduleBody, body), req, true);
  }

  @Post(':id/start') @OrgPermission('collection:execute') @HttpCode(200)
  start(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') cid: string, @Req() req: AppRequest) {
    return this.svc.start(org, auth.userId, id(cid), req);
  }

  @Post(':id/no-show') @OrgPermission('collection:execute') @HttpCode(200)
  noShow(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') cid: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.svc.noShow(org, auth.userId, id(cid), parseBody(NoteBody, body).note, req);
  }

  @Post(':id/cancel') @OrgPermission(null) @HttpCode(200)
  cancel(@Org() org: OrgContext, @Param('id') cid: string, @Body() body: unknown, @Req() req: AppRequest) {
    if (!org.permissions.has('collection:request') && !org.permissions.has('collection:manage')) throw Errors.forbidden();
    return this.svc.cancel(org, id(cid), parseBody(ReasonBody, body).reason, req);
  }

  @Post(':id/records') @OrgPermission('collection:execute') @Idempotent() @HttpCode(201)
  record(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') cid: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.svc.submitRecord(org, auth.userId, id(cid), idemKey(req), parseBody(RecordBody, body), req);
  }

  @Post(':id/records/:rid/aggregator-confirm') @OrgPermission('collection:manage') @HttpCode(200)
  aggConfirm(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') cid: string, @Param('rid') rid: string, @Req() req: AppRequest) {
    return this.svc.aggregatorConfirm(org, auth.userId, id(cid), id(rid), req);
  }

  @Post(':id/records/:rid/supersede') @OrgPermission('collection:manage') @Idempotent() @HttpCode(201)
  supersede(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') cid: string, @Param('rid') rid: string, @Body() body: unknown,
    @Req() req: AppRequest) {
    return this.svc.supersede(org, auth.userId, id(cid), id(rid), idemKey(req), parseBody(SupersedeBody, body), req);
  }

  @Post(':id/records/:rid/confirm') @OrgPermission('collection:confirm') @HttpCode(200)
  confirm(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') cid: string, @Param('rid') rid: string, @Req() req: AppRequest) {
    return this.svc.generatorConfirm(org, auth.userId, id(cid), id(rid), req);
  }

  @Post(':id/records/:rid/dispute') @OrgPermission('collection:confirm') @HttpCode(201)
  dispute(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') cid: string, @Param('rid') rid: string, @Body() body: unknown,
    @Req() req: AppRequest) {
    return this.svc.dispute(org, auth.userId, id(cid), id(rid), parseBody(DisputeBody, body), req);
  }
}

// §13.6 disposal register (generator owner).
@Controller('orgs')
export class CollectionExportsController {
  constructor(private readonly svc: CollectionsService) {}

  @Get(':orgId/exports/uco-disposal.csv') @OrgPermission('org:manage') @Header('Content-Type', 'text/csv; charset=utf-8')
  disposal(@Org() org: OrgContext) {
    return this.svc.disposalCsv(org);
  }
}

// §13.12 admin collections.
@Controller('admin/collections')
export class AdminCollectionsController {
  constructor(private readonly svc: CollectionsService) {}

  @Get() @Staff('ops:read')
  list(@Query('status') status?: string) {
    return this.svc.adminList(status);
  }

  @Post(':id/route') @Staff('collection:route') @HttpCode(200)
  route(@Auth() auth: AuthContext, @Param('id') cid: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(RouteBody, body);
    return this.svc.adminRoute(auth.userId, id(cid), b.aggregator_org_id, b.reason, req);
  }
}
