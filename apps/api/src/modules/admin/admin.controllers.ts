import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ORG_STATUS_LIFECYCLE, transition } from '@ucoex/shared';
import { z } from 'zod';
import { AuditService } from '../../platform/audit.service';
import { Auth, Req, Staff } from '../../platform/decorators';
import { AppError, Errors } from '../../platform/errors';
import { PrismaService } from '../../platform/prisma.service';
import type { AppRequest, AuthContext } from '../../platform/request';
import { parseBody, zUuid } from '../../platform/validation';
import { ReauthService } from '../identity/reauth.service';
import { GATE_ITEMS, Gate, GatesService } from '../gates/gates.service';
import { SettingsService } from '../settings/settings.service';
import { AdminActionsService } from './actions/admin-actions.service';

const Reason = z.string().trim().min(5).max(1000);
const ApproveBody = z.object({ password: z.string().min(1).max(200), totp_code: z.string().regex(/^\d{6}$/) }).strict();
// SVC-09 (§13.12 "approve · /reject — Checker decision (2FA re-authentication)"): a rejection is a checker decision too.
const RejectBody = z.object({ reason: Reason, password: z.string().min(1).max(200), totp_code: z.string().regex(/^\d{6}$/) }).strict();

// ───────────── Maker-checker inbox and decisions (§13.12) ─────────────
@Controller('admin/actions')
export class AdminActionsController {
  constructor(private readonly actions: AdminActionsService) {}

  @Get() @Staff()
  list(@Query('mine_to_approve') mine: string | undefined, @Query('status') status: string | undefined, @Query('mine') own: string | undefined,
    @Auth() auth: AuthContext, @Req() req: AppRequest) {
    if (own === 'true') return this.actions.mine(auth.userId);
    if (status) {
      // Escalated and external-review queue: Super Admin and Independent Reviewer only.
      if (!req.staff!.roles.some((r) => r === 'super_admin' || r === 'independent_reviewer')) throw Errors.forbidden();
      const allowed = ['pending', 'escalated', 'external_review_required', 'approved', 'rejected', 'expired', 'stale'];
      const statuses = status.split(',').filter((s) => allowed.includes(s));
      if (req.staff!.roles.includes('super_admin')) return this.actions.queue(statuses);
      return this.actions.inbox(auth.userId); // IR sees only what it's asked to decide
    }
    if (mine !== undefined && mine !== 'true') throw Errors.validation();
    return this.actions.inbox(auth.userId);
  }

  @Get(':id') @Staff()
  get(@Param('id') id: string, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    return this.actions.getVisible(id, auth.userId, req.staff!.roles);
  }

  @Post(':id/approve') @Staff() @HttpCode(200)
  approve(@Param('id') id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    return this.actions.approve(id, auth.userId, parseBody(ApproveBody, body), req);
  }

  @Post(':id/reject') @Staff() @HttpCode(200)
  reject(@Param('id') id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    const b = parseBody(RejectBody, body);
    return this.actions.reject(id, auth.userId, b.reason, { password: b.password, totp_code: b.totp_code }, req);
  }
}

// ───────────── Staff roles and conflicts (§5.5, §13.12) ─────────────
const GrantBody = z.object({ role: z.string(), expires_at: z.string().datetime({ offset: true }).optional(), reason: Reason }).strict();
const ConflictBody = z.object({ org_id: zUuid, kind: z.enum(['membership', 'family', 'financial', 'other']), note: z.string().max(1000).optional(),
  user_id: zUuid.optional() }).strict();

@Controller('admin/staff')
export class AdminStaffController {
  constructor(private readonly actions: AdminActionsService, private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  @Post(':userId/roles') @Staff('staff:manage') @HttpCode(202)
  grant(@Param('userId') userId: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(userId).success) throw Errors.notFound();
    const b = parseBody(GrantBody, body);
    return this.actions.propose('staff.grant_role', { user_id: userId, role: b.role, ...(b.expires_at ? { expires_at: b.expires_at } : {}) },
      b.reason, auth.userId, req);
  }

  /** IMPL-28 / SPEC-33: propose a staff 2FA reset (maker-checker). */
  @Post(':userId/reset-mfa') @Staff('staff:manage') @HttpCode(202)
  resetMfa(@Param('userId') userId: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    if (!zUuid.safeParse(userId).success) throw Errors.notFound();
    const b = parseBody(z.object({ reason: Reason }).strict(), body);
    return this.actions.propose('staff.reset_mfa', { user_id: userId }, b.reason, auth.userId, req);
  }

  @Get('conflicts') @Staff()
  async conflicts(@Auth() auth: AuthContext, @Req() req: AppRequest) {
    const all = req.staff!.roles.includes('super_admin');
    const rows = await this.prisma.staffConflict.findMany({ where: all ? {} : { userId: auth.userId }, orderBy: { declaredAt: 'desc' } });
    return rows.map((c) => ({ id: c.id, user_id: c.userId, org_id: c.orgId, kind: c.kind, declared_at: c.declaredAt, ended_at: c.endedAt,
      declared_by: c.declaredBy, note: c.note }));
  }

  // Any staff member declares their own conflicts; only a Super Admin declares one for someone else (§13.12).
  @Post('conflicts') @Staff() @HttpCode(201)
  async declare(@Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const b = parseBody(ConflictBody, body);
    const target = b.user_id ?? auth.userId;
    if (target !== auth.userId && !req.staff!.roles.includes('super_admin')) throw Errors.forbidden();
    if (!(await this.prisma.organization.count({ where: { id: b.org_id } }))) throw Errors.notFound();
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.staffConflict.create({ data: { userId: target, orgId: b.org_id, kind: b.kind, note: b.note ?? null, declaredBy: auth.userId } });
      await this.audit.write(tx, { action: 'staff.conflict_declared', resourceType: 'staff_conflict', resourceId: c.id,
        after: { user_id: target, org_id: b.org_id, kind: b.kind } }, req);
      return { id: c.id };
    });
  }

  @Post('conflicts/:id/end') @Staff() @HttpCode(200)
  async end(@Param('id') id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const reason = parseBody(z.object({ reason: Reason }).strict(), body).reason;
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    const c = await this.prisma.staffConflict.findUnique({ where: { id } });
    if (!c || c.endedAt) throw Errors.notFound();
    if (c.userId !== auth.userId && !req.staff!.roles.includes('super_admin')) throw Errors.notFound();
    await this.prisma.$transaction(async (tx) => {
      await tx.staffConflict.update({ where: { id }, data: { endedAt: new Date() } });
      await this.audit.write(tx, { action: 'staff.conflict_ended', resourceType: 'staff_conflict', resourceId: id, reason }, req);
    });
    return { status: 'ended' };
  }
}

// ───────────── Settings (§3.3, §13.12) ─────────────
const SettingBody = z.object({ key: z.string().min(1).max(80), value: z.unknown(), effective_from: z.string().datetime({ offset: true }).optional(),
  reason: Reason }).strict();

@Controller('admin/settings')
export class AdminSettingsController {
  constructor(private readonly settings: SettingsService, private readonly actions: AdminActionsService) {}

  @Get() @Staff('settings:manage')
  list() {
    return this.settings.list();
  }

  @Get(':key/history') @Staff('settings:manage')
  history(@Param('key') key: string) {
    return this.settings.history(key);
  }

  // Every key is sensitive (B and P values, flags): the change is an admin action with a different checker.
  @Post() @Staff('settings:manage') @HttpCode(202)
  propose(@Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const b = parseBody(SettingBody, body);
    if (b.value === undefined) throw Errors.validation([{ path: 'value', message: 'Required' }]);
    return this.actions.propose('setting.change', { key: b.key, value: b.value, effective_from: b.effective_from ?? new Date().toISOString() },
      b.reason, auth.userId, req);
  }
}

// ───────────── Organization operating status (§11.2, §13.12) ─────────────
@Controller('admin/orgs')
export class AdminOrgsController {
  constructor(private readonly actions: AdminActionsService, private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  @Post(':id/suspend') @Staff('org:suspend') @HttpCode(202)
  async suspend(@Param('id') id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const reason = parseBody(z.object({ reason: Reason }).strict(), body).reason;
    const org = zUuid.safeParse(id).success ? await this.prisma.organization.findUnique({ where: { id } }) : null;
    if (!org) throw Errors.notFound();
    return this.actions.propose('org.suspend', { org_id: id, expected_status: org.status }, reason, auth.userId, req);
  }

  // Restrict and reinstate are single-step actions with a reason (§5.4 "Single-step actions").
  @Post(':id/restrict') @Staff('org:suspend') @HttpCode(200)
  restrict(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.singleStep(id, 'restrict', body, req);
  }

  @Post(':id/reinstate') @Staff('org:suspend') @HttpCode(200)
  reinstate(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.singleStep(id, 'reinstate', body, req);
  }

  private async singleStep(id: string, event: 'restrict' | 'reinstate', body: unknown, req: AppRequest) {
    const reason = parseBody(z.object({ reason: Reason }).strict(), body).reason;
    if (!zUuid.safeParse(id).success) throw Errors.notFound();
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${id}::uuid FOR UPDATE`;
      const org = await tx.organization.findUnique({ where: { id } });
      if (!org) throw Errors.notFound();
      let t: { to: string; audit: string };
      try {
        t = transition(ORG_STATUS_LIFECYCLE, org.status as never, event as never);
      } catch (e) {
        await this.audit.write(tx, { action: 'org_status.transition_rejected', resourceType: 'organization', resourceId: id,
          before: { status: org.status }, reason: event }, req);
        throw new AppError(409, 'INVALID_STATE_TRANSITION', (e as Error).message);
      }
      await tx.organization.update({ where: { id }, data: { status: t.to } });
      await this.audit.write(tx, { action: t.audit, resourceType: 'organization', resourceId: id, before: { status: org.status },
        after: { status: t.to }, reason }, req);
      return { org_id: id, status: t.to };
    });
  }
}

// ───────────── Release gates (§3.5, §13.12) ─────────────
const SignoffBody = z.object({
  checklist: z.array(z.object({ code: z.string().max(40), status: z.literal('met'), evidence_ref: z.string().trim().min(3).max(500),
    note: z.string().max(1000).optional() }).strict()).min(1).max(40),
  evidence_refs: z.array(z.string().trim().min(3).max(500)).max(50).default([]),
  password: z.string().min(1).max(200),
  totp_code: z.string().regex(/^\d{6}$/),
}).strict();

@Controller('admin/release-gates')
export class AdminGatesController {
  constructor(private readonly gates: GatesService, private readonly reauth: ReauthService) {}

  @Get() @Staff()
  list() {
    return this.gates.list();
  }

  // Records COSMY's sign-off (Super Admin, with step-up re-authentication). The evidence itself stays with COSMY.
  @Post(':gate/signoff') @Staff() @HttpCode(201)
  async signoff(@Param('gate') gate: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    if (!(gate in GATE_ITEMS)) throw Errors.notFound();
    if (!req.staff!.roles.includes('super_admin')) throw Errors.forbidden();
    const b = parseBody(SignoffBody, body);
    await this.reauth.verify(auth.userId, b.password, b.totp_code, req);
    return this.gates.signoff(gate as Gate, b.checklist, b.evidence_refs, auth.userId, req);
  }
}
