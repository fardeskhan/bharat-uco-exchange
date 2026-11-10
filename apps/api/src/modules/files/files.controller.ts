import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { Auth, Org, OrgPermission, Req } from '../../platform/decorators';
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
