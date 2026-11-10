import { Body, Controller, Get, HttpCode, Injectable, Param, Post, Query } from '@nestjs/common';
import type { Prisma } from '@ucoex/database';
import { z } from 'zod';
import { AuditService } from '../../platform/audit.service';
import { Auth, Req, Staff } from '../../platform/decorators';
import { Errors } from '../../platform/errors';
import { PrismaService, Tx } from '../../platform/prisma.service';
import type { AppRequest, AuthContext } from '../../platform/request';
import { parseBody, zUuid } from '../../platform/validation';

export interface FlagInput {
  ruleCode: string;
  severity: 'low' | 'medium' | 'high';
  resourceType: string;
  resourceId: string | null;
  orgId: string | null;
  details?: Record<string, unknown>;
}

/**
 * Fraud flags (v3.2 §10.2, §12): information for reviewers, never automatic decisions.
 * Raising is idempotent per (rule, resource) while a flag is open.
 */
@Injectable()
export class FraudFlagsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async raise(tx: Tx, f: FlagInput, req?: AppRequest): Promise<string> {
    const open = await tx.fraudFlag.findFirst({ where: { ruleCode: f.ruleCode, resourceType: f.resourceType, resourceId: f.resourceId, status: 'open' } });
    if (open) return open.id;
    const row = await tx.fraudFlag.create({ data: { ruleCode: f.ruleCode, severity: f.severity, resourceType: f.resourceType,
      resourceId: f.resourceId, orgId: f.orgId, details: (f.details ?? {}) as Prisma.InputJsonValue } });
    await this.audit.write(tx, { action: 'fraud_flag.raised', resourceType: 'fraud_flag', resourceId: row.id,
      after: { rule_code: f.ruleCode, severity: f.severity, resource_type: f.resourceType, resource_id: f.resourceId } }, req);
    return row.id;
  }

  async openFor(orgId: string, ruleCodes: string[], db: Tx | PrismaService = this.prisma) {
    return db.fraudFlag.findMany({ where: { orgId, status: 'open', ruleCode: { in: ruleCodes } } });
  }

  async list(status?: string) {
    const rows = await this.prisma.fraudFlag.findMany({ where: status ? { status } : {}, orderBy: { createdAt: 'desc' }, take: 200 });
    return rows.map((r) => ({ id: r.id, rule_code: r.ruleCode, severity: r.severity, resource_type: r.resourceType, resource_id: r.resourceId,
      org_id: r.orgId, details: r.details, status: r.status, handled_by: r.handledBy, handled_at: r.handledAt, note: r.note, created_at: r.createdAt }));
  }

  async handle(id: string, decision: 'dismissed' | 'actioned', note: string, userId: string, req?: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const f = await tx.fraudFlag.findUnique({ where: { id } });
      if (!f) throw Errors.notFound();
      if (f.status !== 'open') throw Errors.conflict('INVALID_STATE_TRANSITION', 'This flag has already been handled.');
      await tx.fraudFlag.update({ where: { id }, data: { status: decision, handledBy: userId, handledAt: new Date(), note } });
      await this.audit.write(tx, { action: `fraud_flag.${decision}`, resourceType: 'fraud_flag', resourceId: id, reason: note }, req);
      return { id, status: decision };
    });
  }
}

const HandleBody = z.object({ decision: z.enum(['dismissed', 'actioned']), note: z.string().trim().min(5).max(1000) }).strict();

// §13.12 GET/POST /admin/fraud-flags (compliance:fraud).
@Controller('admin/fraud-flags')
export class FraudFlagsController {
  constructor(private readonly flags: FraudFlagsService) {}

  @Get() @Staff('compliance:fraud')
  list(@Query('status') status?: string) {
    if (status && !['open', 'dismissed', 'actioned'].includes(status)) throw Errors.validation();
    return this.flags.list(status);
  }

  @Post(':id/action') @Staff('compliance:fraud') @HttpCode(200)
  handle(@Param('id') id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    const b = parseBody(HandleBody, body);
    return this.flags.handle(id, b.decision, b.note, auth.userId, req);
  }
}
