import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { Auth, Org, OrgPermission, Req, Staff } from '../../platform/decorators';
import { Errors } from '../../platform/errors';
import type { AppRequest, AuthContext, OrgContext } from '../../platform/request';
import { parseBody, zUuid } from '../../platform/validation';
import { FilesService } from './files.service';

const UploadBody = z.object({ purpose: z.enum(['kyc', 'evidence']), mime: z.string().max(100), size_bytes: z.number().int().positive() }).strict();

// v3.2 §13.3: POST /files/upload-url, GET /files/{id}/download-url. POST /files/{id}/complete is IMPL-08.
// All org-scoped through X-Org-Id; another org's file is 404.
@Controller('files')
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @Post('upload-url') @OrgPermission(null) @HttpCode(201)
  upload(@Body() body: unknown, @Org() org: OrgContext, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.files.createUploadUrl(org, auth.userId, parseBody(UploadBody, body), req);
  }

  @Post(':id/complete') @OrgPermission(null) @HttpCode(200)
  complete(@Param('id') id: string, @Org() org: OrgContext, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    return this.files.complete(org, auth.userId, id, req);
  }

  @Get(':id/download-url') @OrgPermission(null)
  download(@Param('id') id: string, @Org() org: OrgContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    return this.files.downloadUrl(org, id, req);
  }
}

const StaffUploadBody = z.object({ mime: z.string().max(100), size_bytes: z.number().int().positive() }).strict();
const ViewBody = z.object({ reason_code: z.enum(['verification_review', 'dispute_review', 'fraud_investigation', 'support_request', 'audit']),
  note: z.string().trim().max(500).optional() }).strict();

// Staff file access (IMPL-14): portal-check evidence upload for a reviewed org; document view with a logged reason.
@Controller('admin')
export class AdminFilesController {
  constructor(private readonly files: FilesService) {}

  @Post('orgs/:id/evidence/upload-url') @Staff('verify:org') @HttpCode(201)
  upload(@Param('id') id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    return this.files.staffUploadUrl(id, auth.userId, parseBody(StaffUploadBody, body), req);
  }

  @Post('files/:id/complete') @Staff('verify:org') @HttpCode(200)
  complete(@Param('id') id: string, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    return this.files.staffComplete(id, auth.userId, req);
  }

  /** Finance: evidence of a received commission payment, uploaded before the payment is recorded (§9.9). */
  @Post('commission/payment-evidence/upload-url') @Staff('finance:payments') @HttpCode(201)
  financeUpload(@Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const b = parseBody(StaffUploadBody.extend({ payer_org_id: zUuid }).strict(), body);
    return this.files.financeEvidenceUploadUrl(b.payer_org_id, auth.userId, { mime: b.mime, size_bytes: b.size_bytes }, req);
  }

  @Post('commission/payment-evidence/:id/complete') @Staff('finance:payments') @HttpCode(200)
  financeComplete(@Param('id') id: string, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    return this.files.financeEvidenceComplete(id, auth.userId, req);
  }

  @Post('files/:id/view') @Staff('ops:read') @HttpCode(200)
  view(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    const b = parseBody(ViewBody, body);
    return this.files.staffDownloadUrl(id, b.reason_code, b.note, req);
  }
}
