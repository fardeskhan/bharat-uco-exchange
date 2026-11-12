import { Injectable, OnModuleInit } from '@nestjs/common';
import { ORG_STATUS_LIFECYCLE, PLATFORM_ROLES, transition } from '@ucoex/shared';
import { z } from 'zod';
import { AuditService } from '../../platform/audit.service';
import { Errors } from '../../platform/errors';
import { GatesService } from '../gates/gates.service';
import { MfaService } from '../identity/mfa.service';
import { MAKER_ROLES_BY_CATEGORY, SETTINGS_BY_KEY } from '../settings/registry';
import { SettingsService } from '../settings/settings.service';
import { ActionRegistry, StaleActionError } from './actions/action-registry';

const ROLE_IDS: Record<string, string> = {
  support: '0195f000-0000-7000-8000-000000000201',
  compliance: '0195f000-0000-7000-8000-000000000202',
  finance: '0195f000-0000-7000-8000-000000000203',
  academy_admin: '0195f000-0000-7000-8000-000000000204',
  super_admin: '0195f000-0000-7000-8000-000000000205',
  independent_reviewer: '0195f000-0000-7000-8000-000000000206',
  director: '0195f000-0000-7000-8000-000000000207',
};

const GrantRole = z.object({
  user_id: z.string().uuid(),
  role: z.enum(PLATFORM_ROLES),
  expires_at: z.string().datetime({ offset: true }).optional(),
}).strict();

const SettingChange = z.object({
  key: z.string().min(1),
  value: z.unknown(),
  effective_from: z.string().datetime({ offset: true }),
}).strict();

const MfaReset = z.object({ user_id: z.string().uuid() }).strict();

const OrgSuspend = z.object({ org_id: z.string().uuid(), expected_status: z.enum(ORG_STATUS_LIFECYCLE.states) }).strict();

/** Maker-checker actions available in M0 (rows of the §5.4 matrix). Later milestones register their own. */
@Injectable()
export class CoreActions implements OnModuleInit {
  constructor(private readonly registry: ActionRegistry, private readonly settings: SettingsService,
              private readonly gates: GatesService, private readonly audit: AuditService, private readonly mfa: MfaService) {}

  onModuleInit(): void {
    // IMPL-28 / SPEC-33 (provisional, mirrors the staff role-grant row of §5.4): a staff member who lost their authenticator
    // and recovery codes is reset by maker-checker. Maker Super Admin; checker a different Super Admin or Independent
    // Reviewer; the target can never approve their own reset. Clears the factor, revokes recovery codes and every session;
    // the person must enrol again before using /admin.
    this.registry.register<z.infer<typeof MfaReset>>({
      type: 'staff.reset_mfa',
      targetType: 'user',
      description: "Reset a staff member's two-factor authentication",
      makerRoles: () => ['super_admin'],
      checkerRoles: ['super_admin', 'independent_reviewer'],
      parse: (p) => MfaReset.parse(p),
      targetId: (p) => p.user_id,
      partyOrgIds: async () => [],
      excludedUserIds: (p) => [p.user_id],
      validate: async (p, tx) => {
        const u = await tx.user.findUnique({ where: { id: p.user_id } });
        if (!u?.totpEnabledAt) throw Errors.business('MFA_NOT_ENABLED', 'This user has no two-factor authentication to reset.');
      },
      execute: async (ctx, p) => {
        const u = await ctx.tx.user.findUnique({ where: { id: p.user_id } });
        if (!u?.totpEnabledAt) throw new StaleActionError('Two-factor authentication was already reset.');
        await this.mfa.reset(ctx.tx, p.user_id);
        await this.audit.write(ctx.tx, { action: 'user.mfa_reset', resourceType: 'user', resourceId: p.user_id,
          reason: ctx.action.reason, makerCheckerId: ctx.action.id }, ctx.req);
        return { user_id: p.user_id, mfa_enabled: false, sessions_revoked: true };
      },
    });

    // §5.4 "Platform staff role grant (including a temporary Independent Reviewer)":
    // maker Super Admin; checker a different Super Admin or Independent Reviewer; excluded: the grantee and the maker.
    this.registry.register<z.infer<typeof GrantRole>>({
      type: 'staff.grant_role',
      targetType: 'user',
      description: 'Grant a platform staff role',
      makerRoles: () => ['super_admin'],
      checkerRoles: ['super_admin', 'independent_reviewer'],
      parse: (p) => GrantRole.parse(p),
      targetId: (p) => p.user_id,
      partyOrgIds: async () => [],
      excludedUserIds: (p) => [p.user_id],
      validate: async (p, tx) => {
        const u = await tx.user.findUnique({ where: { id: p.user_id } });
        if (!u || u.status !== 'active') throw Errors.business('USER_NOT_ACTIVE', 'Roles can only be granted to active, email-verified users.');
        if (p.expires_at && new Date(p.expires_at) <= new Date()) throw Errors.business('INVALID_EXPIRY', 'expires_at must be in the future.');
        const existing = await tx.platformStaffRole.count({ where: { userId: p.user_id, roleId: ROLE_IDS[p.role], revokedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] } });
        if (existing) throw Errors.conflict('ALREADY_GRANTED', 'This user already holds this role.');
      },
      execute: async (ctx, p) => {
        const existing = await ctx.tx.platformStaffRole.count({ where: { userId: p.user_id, roleId: ROLE_IDS[p.role], revokedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] } });
        if (existing) throw new StaleActionError('The user already holds this role.');
        const g = await ctx.tx.platformStaffRole.create({ data: { userId: p.user_id, roleId: ROLE_IDS[p.role], grantedBy: ctx.action.makerId,
          approvedBy: ctx.checkerId, adminActionId: ctx.action.id, expiresAt: p.expires_at ? new Date(p.expires_at) : null } });
        await this.audit.write(ctx.tx, { action: 'staff.role_granted', resourceType: 'user', resourceId: p.user_id,
          after: { role: p.role, expires_at: p.expires_at ?? null }, makerCheckerId: ctx.action.id }, ctx.req);
        return { grant_id: g.id };
      },
    });

    // §5.4 "Sensitive setting change": maker Super Admin, Finance (financial keys) or Compliance (operational keys);
    // checker a different Super Admin or Independent Reviewer. Values never rewrite history (effective_from ≥ now).
    this.registry.register<z.infer<typeof SettingChange>>({
      type: 'setting.change',
      targetType: 'system_setting',
      description: 'Change a versioned setting',
      makerRoles: (p) => MAKER_ROLES_BY_CATEGORY[SETTINGS_BY_KEY.get(p.key)?.category ?? 'platform'],
      checkerRoles: ['super_admin', 'independent_reviewer'],
      parse: (p) => SettingChange.parse(p),
      targetId: (p) => p.key,
      partyOrgIds: async () => [],
      validate: async (p, tx) => {
        this.settings.validate(p.key, p.value);
        if (new Date(p.effective_from).getTime() < Date.now() - 60_000) {
          throw Errors.business('EFFECTIVE_FROM_IN_PAST', 'A setting change cannot take effect in the past.');
        }
        await this.gates.assertGoLiveAllowed(p.key, p.value, tx);
      },
      execute: async (ctx, p) => {
        await this.gates.assertGoLiveAllowed(p.key, p.value, ctx.tx);
        const requested = new Date(p.effective_from);
        const effectiveFrom = requested.getTime() < Date.now() ? new Date() : requested; // approval after the date: from now
        const version = await this.settings.applyVersion(ctx.tx, { key: p.key, value: p.value, effectiveFrom,
          reason: ctx.action.reason, makerId: ctx.action.makerId, checkerId: ctx.checkerId, adminActionId: ctx.action.id }, ctx.req);
        return { key: p.key, version, effective_from: effectiveFrom };
      },
    });

    // §5.4 "Org operating suspension": maker Compliance; checker Super Admin or Independent Reviewer;
    // excluded: members of the org (incl. past 12 months), declared conflicts, the maker.
    this.registry.register<z.infer<typeof OrgSuspend>>({
      type: 'org.suspend',
      targetType: 'organization',
      description: 'Suspend an organization (operating status)',
      makerRoles: () => ['compliance'],
      checkerRoles: ['super_admin', 'independent_reviewer'],
      parse: (p) => OrgSuspend.parse(p),
      targetId: (p) => p.org_id,
      partyOrgIds: async (p) => [p.org_id],
      validate: async (p, tx) => {
        const org = await tx.organization.findUnique({ where: { id: p.org_id } });
        if (!org) throw Errors.notFound();
        if (org.status !== p.expected_status) throw Errors.conflict('VERSION_CONFLICT', 'The organization status has changed.');
        transition(ORG_STATUS_LIFECYCLE, org.status as never, 'suspend' as never);
      },
      execute: async (ctx, p) => {
        await ctx.tx.$queryRaw`SELECT id FROM organizations WHERE id = ${p.org_id}::uuid FOR UPDATE`;
        const org = await ctx.tx.organization.findUniqueOrThrow({ where: { id: p.org_id } });
        if (org.status !== p.expected_status) throw new StaleActionError(`Organization status is now ${org.status}, not ${p.expected_status}.`);
        const { to, audit } = transition(ORG_STATUS_LIFECYCLE, org.status as never, 'suspend' as never);
        await ctx.tx.organization.update({ where: { id: p.org_id }, data: { status: to } });
        await this.audit.write(ctx.tx, { action: audit, resourceType: 'organization', resourceId: p.org_id,
          before: { status: org.status }, after: { status: to }, reason: ctx.action.reason, makerCheckerId: ctx.action.id }, ctx.req);
        return { org_id: p.org_id, status: to };
      },
    });
  }
}
