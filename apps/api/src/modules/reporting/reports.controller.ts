import { Controller, Get, Header, Param, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { Auth, Staff } from '../../platform/decorators';
import { AuditService } from '../../platform/audit.service';
import { Errors } from '../../platform/errors';
import { PrismaService } from '../../platform/prisma.service';
import type { AppRequest, AuthContext } from '../../platform/request';
import { IntegrityService } from './integrity.service';
import { REPORTS, ReportsService, toCsv } from './reports.service';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const uuid = z.string().uuid();
const dates = (from?: string, to?: string) => {
  if ((from && !isoDate.safeParse(from).success) || (to && !isoDate.safeParse(to).success)) throw Errors.validation({ from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' });
  return { from, to };
};

// §13.12 GET /admin/reports/{name}(.csv) — `reports:read`; financial reports also need Finance or Super Admin.
@Controller('admin/reports')
export class AdminReportsController {
  constructor(private readonly reports: ReportsService, private readonly integrity: IntegrityService) {}

  @Get() @Staff('reports:read')
  list(@Req() req: AppRequest) {
    const roles = req.staff!.roles;
    return Object.entries(REPORTS).map(([name, d]) => ({ name, title: d.title, category: d.category, financial: d.financial,
      available: !d.financial || roles.some((r) => r === 'finance' || r === 'super_admin') }));
  }

  /** On-demand integrity status (R1–R5, D1–D3); the nightly job raises the flags. */
  @Get('integrity/status') @Staff('reports:read')
  async integrityStatus() {
    const d = await this.integrity.determinationChecks();
    return { d1_failures: d.d1, d2_failures: d.d2, d3_failures: d.d3, ok: d.d1.length + d.d2.length + d.d3.length === 0 };
  }

  @Get(':name.csv') @Staff('reports:read') @Header('Content-Type', 'text/csv; charset=utf-8')
  async csv(@Param('name') name: string, @Req() req: AppRequest, @Auth() auth: AuthContext, @Query('from') from?: string, @Query('to') to?: string) {
    this.reports.assertAllowed(name, req.staff!.roles);
    return this.reports.csv(name, dates(from, to), auth.userId, req);
  }

  @Get(':name') @Staff('reports:read')
  get(@Param('name') name: string, @Req() req: AppRequest, @Query('from') from?: string, @Query('to') to?: string) {
    this.reports.assertAllowed(name, req.staff!.roles);
    return this.reports.run(name, dates(from, to));
  }
}

// §13.12 GET /admin/audit-logs — `audit:read` (Super Admin, Compliance). Read-only; every search and export is itself audited (§17).
@Controller('admin/audit-logs')
export class AdminAuditController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private async search(q: Record<string, string | undefined>) {
    const { from, to } = dates(q.from, q.to);
    if (q.actor_user_id && !uuid.safeParse(q.actor_user_id).success) throw Errors.validation({ actor_user_id: 'uuid' });
    const limit = Math.min(Math.max(Number(q.limit ?? 100) || 100, 1), 500);
    const rows = await this.prisma.auditLog.findMany({ where: {
      ...(q.actor_user_id ? { actorUserId: q.actor_user_id } : {}), ...(q.resource_type ? { resourceType: q.resource_type } : {}),
      ...(q.resource_id ? { resourceId: q.resource_id } : {}), ...(q.action ? { action: { startsWith: q.action } } : {}),
      ...(from || to ? { occurredAt: { ...(from ? { gte: new Date(`${from}T00:00:00+05:30`) } : {}), ...(to ? { lte: new Date(`${to}T23:59:59.999+05:30`) } : {}) } } : {}) },
      orderBy: { occurredAt: 'desc' }, take: limit });
    return rows.map((r) => ({ id: r.id, occurred_at: r.occurredAt, actor_user_id: r.actorUserId, actor_platform_role: r.actorPlatformRole, actor_org_id: r.actorOrgId,
      action: r.action, resource_type: r.resourceType, resource_id: r.resourceId, reason: r.reason, request_id: r.requestId, maker_checker_id: r.makerCheckerId,
      before: r.before, after: r.after }));
  }

  @Get() @Staff('audit:read')
  async list(@Query() q: Record<string, string | undefined>, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const rows = await this.search(q);
    await this.audit.write(this.prisma, { action: 'audit.searched', resourceType: 'audit_log', resourceId: null, actorUserId: auth.userId,
      after: { filters: Object.fromEntries(Object.entries(q).filter(([k]) => k !== 'limit')), results: rows.length } }, req);
    return rows;
  }

  @Get('export.csv') @Staff('audit:read') @Header('Content-Type', 'text/csv; charset=utf-8')
  async export(@Query() q: Record<string, string | undefined>, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const rows = await this.search({ ...q, limit: '500' });
    await this.audit.write(this.prisma, { action: 'audit.exported', resourceType: 'audit_log', resourceId: null, actorUserId: auth.userId,
      after: { filters: q, rows: rows.length } }, req);
    const columns = ['occurred_at', 'actor_user_id', 'actor_platform_role', 'actor_org_id', 'action', 'resource_type', 'resource_id', 'reason', 'request_id', 'maker_checker_id'];
    return toCsv({ title: 'Audit log export', category: 'Operations', generated_at: new Date().toISOString(), notes: ['Before/after values are omitted from the export.'],
      columns, rows: rows.map((r) => Object.fromEntries(columns.map((c) => [c, (r as Record<string, unknown>)[c] instanceof Date
        ? ((r as Record<string, unknown>)[c] as Date).toISOString() : ((r as Record<string, unknown>)[c] as string | null)]))) });
  }
}
