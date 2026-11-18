import { Body, Controller, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Auth, Idempotent, Org, OrgPermission, Req, Staff } from '../../platform/decorators';
import { Errors } from '../../platform/errors';
import type { AppRequest, AuthContext, OrgContext } from '../../platform/request';
import { parseBody, zPincode, zUuid } from '../../platform/validation';
import { InventoryService } from './inventory.service';

const zKg = z.string().regex(/^\d{1,11}(\.\d{1,3})?$/, 'kg with at most 3 decimals');
const zReason = z.string().trim().min(5).max(1000);
const StorageBody = z.object({ name: z.string().trim().min(2).max(120), address: z.string().trim().min(5).max(400), pincode: zPincode,
  capacity_kg: zKg.optional(), ownership: z.enum(['own', 'third_party']) }).strict();
const LotBody = z.object({ lot_code: z.string().trim().regex(/^[A-Za-z0-9-_]{3,40}$/).optional(), storage_location_id: zUuid,
  uco_grade: z.string().trim().max(40).optional(), quality: z.record(z.string(), z.unknown()).optional() }).strict();
const ReceiveBody = z.object({ record_ids: z.array(zUuid).min(1).max(50) }).strict();
const AdjustBody = z.object({ direction: z.enum(['loss', 'gain']), qty_kg: zKg, reason_code: z.string().regex(/^[a-z_]{3,40}$/),
  reason: zReason, evidence_file_ids: z.array(zUuid).min(1).max(10) }).strict();
const ReasonBody = z.object({ reason: zReason }).strict();

function id(v: string): string {
  if (!zUuid.safeParse(v).success) throw Errors.notFound();
  return v;
}

// §13.7 storage locations (aggregator `inventory:manage`).
@Controller('storage-locations')
export class StorageController {
  constructor(private readonly svc: InventoryService) {}

  @Post() @OrgPermission('inventory:manage') @HttpCode(201)
  create(@Org() org: OrgContext, @Body() body: unknown, @Req() req: AppRequest) {
    return this.svc.createStorage(org, parseBody(StorageBody, body), req);
  }

  @Get() @OrgPermission('inventory:manage')
  list(@Org() org: OrgContext) {
    return this.svc.listStorage(org);
  }

  @Post(':id/archive') @OrgPermission('inventory:manage') @HttpCode(200)
  archive(@Org() org: OrgContext, @Param('id') sid: string, @Req() req: AppRequest) {
    return this.svc.archiveStorage(org, id(sid), req);
  }
}

// §13.7 lots, receipts, adjustments, §11.11 status.
@Controller('lots')
export class LotsController {
  constructor(private readonly svc: InventoryService) {}

  @Post() @OrgPermission('inventory:manage') @Idempotent() @HttpCode(201)
  create(@Org() org: OrgContext, @Auth() auth: AuthContext, @Body() body: unknown, @Req() req: AppRequest) {
    return this.svc.createLot(org, auth.userId, parseBody(LotBody, body), req);
  }

  @Get() @OrgPermission('inventory:manage')
  list(@Org() org: OrgContext, @Query('status') status?: string, @Query('storage_location_id') sl?: string, @Query('q') q?: string) {
    if (status && !['active', 'quarantined', 'depleted', 'closed'].includes(status)) throw Errors.validation();
    if (sl && !zUuid.safeParse(sl).success) throw Errors.validation();
    return this.svc.listLots(org, { status, storage_location_id: sl, q: q?.slice(0, 40) });
  }

  @Get('receivable-records') @OrgPermission('inventory:manage')
  receivable(@Org() org: OrgContext) {
    return this.svc.receivableRecords(org);
  }

  @Get(':id') @OrgPermission('inventory:manage')
  get(@Org() org: OrgContext, @Param('id') lid: string) {
    return this.svc.getLot(org, id(lid));
  }

  @Get(':id/movements') @OrgPermission('inventory:manage')
  movements(@Org() org: OrgContext, @Param('id') lid: string) {
    return this.svc.movements(org, id(lid));
  }

  @Get(':id/provenance') @OrgPermission('inventory:manage')
  provenance(@Org() org: OrgContext, @Param('id') lid: string) {
    return this.svc.provenance(org, id(lid));
  }

  @Post(':id/receive') @OrgPermission('inventory:manage') @Idempotent() @HttpCode(201)
  receive(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') lid: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.svc.receive(org, auth.userId, id(lid), parseBody(ReceiveBody, body).record_ids, req);
  }

  /** ≤ P-08 → 201 applied (flagged); above → 202 {admin_action_id} for a Compliance / Super Admin checker. */
  @Post(':id/adjustments') @OrgPermission('inventory:manage') @Idempotent()
  async adjust(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') lid: string, @Body() body: unknown, @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response) {
    const r = await this.svc.adjust(org, auth.userId, id(lid), parseBody(AdjustBody, body), req);
    res.status(r.status);
    return r.body;
  }

  @Post(':id/quarantine') @OrgPermission('inventory:manage') @HttpCode(200)
  quarantine(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') lid: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.svc.quarantine({ kind: 'aggregator', userId: auth.userId, ctx: org }, id(lid), parseBody(ReasonBody, body).reason, req);
  }

  @Post(':id/release') @OrgPermission('inventory:manage') @HttpCode(200)
  release(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') lid: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.svc.release({ kind: 'aggregator', userId: auth.userId, ctx: org }, id(lid), parseBody(ReasonBody, body).reason, req);
  }

  @Post(':id/close') @OrgPermission('inventory:manage') @HttpCode(200)
  close(@Org() org: OrgContext, @Auth() auth: AuthContext, @Param('id') lid: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.svc.close({ kind: 'aggregator', userId: auth.userId, ctx: org }, id(lid), parseBody(ReasonBody, body).reason, req);
  }
}

// §13.12 admin lots (+ SPEC-31 close of a quarantined lot) and the mass-balance view.
@Controller('admin')
export class AdminInventoryController {
  constructor(private readonly svc: InventoryService) {}

  @Get('lots') @Staff('ops:read')
  list(@Query('status') status?: string, @Query('org_id') orgId?: string) {
    if (orgId && !zUuid.safeParse(orgId).success) throw Errors.validation();
    return this.svc.adminList({ status, org_id: orgId });
  }

  @Post('lots/:id/quarantine') @Staff('inventory:quarantine') @HttpCode(200)
  quarantine(@Auth() auth: AuthContext, @Param('id') lid: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.svc.quarantine({ kind: 'compliance', userId: auth.userId }, id(lid), parseBody(ReasonBody, body).reason, req);
  }

  @Post('lots/:id/release') @Staff('inventory:quarantine') @HttpCode(200)
  release(@Auth() auth: AuthContext, @Param('id') lid: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.svc.release({ kind: 'compliance', userId: auth.userId }, id(lid), parseBody(ReasonBody, body).reason, req);
  }

  @Post('lots/:id/close') @Staff('inventory:quarantine') @HttpCode(200)
  close(@Auth() auth: AuthContext, @Param('id') lid: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.svc.close({ kind: 'compliance', userId: auth.userId }, id(lid), parseBody(ReasonBody, body).reason, req);
  }

  @Get('inventory/mass-balance') @Staff('ops:read')
  async massBalance() {
    const v = await this.svc.massBalanceViolations();
    return { violations: v };
  }
}
