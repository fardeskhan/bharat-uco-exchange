import { Injectable } from '@nestjs/common';
import { Prisma } from '@ucoex/database';
import { AuditService } from '../../platform/audit.service';
import { CryptoService } from '../../platform/crypto.service';
import { AppError, Errors } from '../../platform/errors';
import { MailService } from '../../platform/mail.service';
import { PrismaService } from '../../platform/prisma.service';
import type { AppRequest, OrgContext } from '../../platform/request';

export const ROLE_IDS = {
  org_owner: '0195f000-0000-7000-8000-000000000101',
  org_staff: '0195f000-0000-7000-8000-000000000102',
  org_finance_staff: '0195f000-0000-7000-8000-000000000103',
  collection_agent: '0195f000-0000-7000-8000-000000000104',
} as const;

const INVITE_MS = 7 * 24 * 3600 * 1000; // invitations expire in 7 days (TM-I5, F-03)
// Legal identity fields can't change after submission; changing them needs re-verification (§13.3).
const EDITABLE_LEGAL_STATES = new Set(['draft', 'info_requested']);

export interface CreateOrgInput {
  org_type: 'generator' | 'aggregator' | 'buyer';
  subtype?: string;
  legal_name: string;
  trade_name?: string;
  pan?: string;
  gstin?: string;
  gstin_exemption_reason?: string;
  address_line1?: string;
  address_line2?: string;
  city?: string;
  pincode?: string;
  district?: string;
  state?: string;
  beneficial_owner_name?: string;
  beneficial_owner_pan?: string;
}

function isUniqueViolation(e: unknown, needle: string): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' && JSON.stringify(e.meta ?? {}).includes(needle)
    || (e instanceof Prisma.PrismaClientUnknownRequestError || e instanceof Prisma.PrismaClientKnownRequestError)
      && String((e as Error).message).includes(needle);
}

@Injectable()
export class OrgsService {
  constructor(private readonly prisma: PrismaService, private readonly crypto: CryptoService,
              private readonly audit: AuditService, private readonly mail: MailService) {}

  view(org: Awaited<ReturnType<PrismaService['organization']['findUniqueOrThrow']>>, ctx?: OrgContext) {
    return {
      id: org.id,
      org_type: org.orgType,
      subtype: org.subtype,
      legal_name: org.legalName,
      trade_name: org.tradeName,
      // ORG-02, TM-I8: the display name is the GST legal name, or the PAN/registration legal name without a GSTIN.
      display_name: org.legalName,
      gstin_exempt: !org.gstin && Boolean(org.gstinExemptionReason),
      gstin: org.gstin,
      gstin_exemption_reason: org.gstinExemptionReason,
      pan_masked: org.panEnc ? maskPan(this.crypto.decrypt(org.panEnc)) : null,
      address_line1: org.addressLine1,
      address_line2: org.addressLine2,
      city: org.city,
      pincode: org.pincode,
      district: org.district,
      state: org.state,
      status: org.status,
      verification_status: org.verificationStatus,
      is_cosmy_internal_unit: org.isCosmyInternalUnit,
      created_at: org.createdAt,
      ...(ctx ? { my_role: ctx.roleCode, my_permissions: [...ctx.permissions].sort() } : {}),
    };
  }

  async create(userId: string, input: CreateOrgInput, req: AppRequest) {
    const panHash = input.pan ? this.crypto.identifierHash('pan', input.pan) : null;
    // The DB index exempts COSMY's own operator/internal orgs (§12). Participants never get that exemption:
    // a participant PAN matching ANY active org (including COSMY's) is a duplicate (TM-I2).
    if (panHash) {
      // TM-I10: a rejected business can't re-register before its reapply_after date (§11.2).
      const cooling = await this.prisma.organization.findFirst({ where: { panHash, verificationStatus: 'rejected', reapplyAfter: { gt: new Date() } } });
      if (cooling) throw Errors.business('REAPPLY_COOLDOWN', 'A previous application for this business was rejected. You can apply again later.',
        { reapply_after: cooling.reapplyAfter });
      const clash = await this.prisma.organization.count({
        where: { panHash, verificationStatus: { not: 'rejected' }, status: { not: 'closed' } },
      });
      if (clash > 0) throw Errors.conflict('DUPLICATE_IDENTITY', 'An organization with this PAN already exists. Contact Bharat UCO Exchange support.');
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        const org = await tx.organization.create({
          data: {
            orgType: input.org_type,
            subtype: input.subtype ?? null,
            legalName: input.legal_name,
            tradeName: input.trade_name ?? null,
            gstin: input.gstin ?? null,
            gstinExemptionReason: input.gstin_exemption_reason ?? null,
            panEnc: input.pan ? this.crypto.encrypt(input.pan) : null,
            panHash,
            addressLine1: input.address_line1 ?? null,
            addressLine2: input.address_line2 ?? null,
            city: input.city ?? null,
            pincode: input.pincode ?? null,
            district: input.district ?? null,
            state: input.state ?? null,
            beneficialOwnerName: input.beneficial_owner_name ?? null,
            beneficialOwnerPanHash: input.beneficial_owner_pan ? this.crypto.identifierHash('pan', input.beneficial_owner_pan) : null,
          },
        });
        await tx.organizationMember.create({
          data: { orgId: org.id, userId, roleId: ROLE_IDS.org_owner, status: 'active', joinedAt: new Date() },
        });
        if (input.org_type === 'generator') await tx.generator.create({ data: { orgId: org.id } });
        if (input.org_type === 'aggregator') await tx.aggregator.create({ data: { orgId: org.id } });
        if (input.org_type === 'buyer') await tx.buyer.create({ data: { orgId: org.id } });
        await this.audit.write(tx, { action: 'org.created', resourceType: 'organization', resourceId: org.id, actorOrgId: org.id,
          after: this.view(org) }, req);
        return this.view(org);
      });
    } catch (e) {
      if (isUniqueViolation(e, 'pan_hash')) {
        throw Errors.conflict('DUPLICATE_IDENTITY', 'An organization with this PAN already exists. Contact Bharat UCO Exchange support.');
      }
      if (isUniqueViolation(e, 'gstin')) {
        throw Errors.conflict('DUPLICATE_IDENTITY', 'An organization with this GSTIN already exists. Contact Bharat UCO Exchange support.');
      }
      throw e;
    }
  }

  async get(ctx: OrgContext) {
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: ctx.orgId } });
    return this.view(org, ctx);
  }

  async update(ctx: OrgContext, input: Partial<CreateOrgInput>, req: AppRequest) {
    const before = await this.prisma.organization.findUniqueOrThrow({ where: { id: ctx.orgId } });
    const legalChange = ['legal_name', 'pan', 'gstin', 'gstin_exemption_reason'].some((k) => k in input);
    if (legalChange && !EDITABLE_LEGAL_STATES.has(before.verificationStatus)) {
      throw Errors.business('LEGAL_FIELDS_LOCKED', 'Legal details can only change through re-verification.');
    }
    const data: Prisma.OrganizationUpdateInput = {};
    if (input.legal_name !== undefined) data.legalName = input.legal_name;
    if (input.trade_name !== undefined) data.tradeName = input.trade_name;
    if (input.subtype !== undefined) data.subtype = input.subtype;
    if (input.gstin !== undefined) data.gstin = input.gstin;
    if (input.gstin_exemption_reason !== undefined) data.gstinExemptionReason = input.gstin_exemption_reason;
    if (input.pan !== undefined) {
      data.panEnc = this.crypto.encrypt(input.pan);
      data.panHash = this.crypto.identifierHash('pan', input.pan);
    }
    for (const [k, col] of [['address_line1', 'addressLine1'], ['address_line2', 'addressLine2'], ['city', 'city'],
      ['pincode', 'pincode'], ['district', 'district'], ['state', 'state']] as const) {
      if (input[k] !== undefined) (data as Record<string, unknown>)[col] = input[k];
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        const after = await tx.organization.update({ where: { id: ctx.orgId }, data });
        await this.audit.write(tx, { action: 'org.updated', resourceType: 'organization', resourceId: ctx.orgId,
          before: this.view(before), after: this.view(after) }, req);
        return this.view(after, ctx);
      });
    } catch (e) {
      if (isUniqueViolation(e, 'pan_hash') || isUniqueViolation(e, 'gstin')) {
        throw Errors.conflict('DUPLICATE_IDENTITY', 'An organization with this PAN or GSTIN already exists. Contact Bharat UCO Exchange support.');
      }
      throw e;
    }
  }

  // ───────── Members (§13.3) ─────────

  async listMembers(ctx: OrgContext) {
    const rows = await this.prisma.organizationMember.findMany({
      where: { orgId: ctx.orgId, removedAt: null }, include: { user: true }, orderBy: { createdAt: 'asc' },
    });
    const roles = await this.prisma.role.findMany({ where: { id: { in: rows.map((r) => r.roleId) } } });
    const code = new Map(roles.map((r) => [r.id, r.code]));
    // user_id lets the owner pick an agent when scheduling a pickup (UAT-05); this list is owner-only (org:manage).
    return rows.map((m) => ({ id: m.id, user_id: m.userId, role: code.get(m.roleId), status: m.status,
      name: m.user?.name ?? null, email: m.user?.email ?? m.invitedEmail, joined_at: m.joinedAt, invite_expires_at: m.inviteExpiresAt }));
  }

  /**
   * SPEC-51: active collection agents of this org, for the scheduling picker. An agent is active when the membership has
   * role collection_agent, status 'active' and no removal, is linked to a user (an unaccepted invitation is not), and that
   * user account's status is 'active' (locked, suspended, closed and unverified accounts are excluded). Scheduling applies
   * the same rule (collections.service assertAgent). Only user_id and name are returned: no email, no other members.
   */
  async listCollectionAgents(ctx: OrgContext) {
    const rows = await this.prisma.organizationMember.findMany({
      where: { orgId: ctx.orgId, roleId: ROLE_IDS.collection_agent, status: 'active', removedAt: null,
        userId: { not: null }, user: { status: 'active' } },
      include: { user: { select: { id: true, name: true } } },
      orderBy: { joinedAt: 'asc' },
    });
    return rows.map((m) => ({ user_id: m.user!.id, name: m.user!.name }));
  }

  async invite(ctx: OrgContext, inviterId: string, email: string, role: Exclude<keyof typeof ROLE_IDS, 'org_owner'>, req: AppRequest) {
    if (role === 'collection_agent' && ctx.orgType !== 'aggregator') {
      throw Errors.business('ROLE_NOT_ALLOWED', 'Collection agents can only belong to aggregator organizations.');
    }
    const existing = await this.prisma.organizationMember.findFirst({
      where: { orgId: ctx.orgId, removedAt: null, OR: [{ invitedEmail: email }, { user: { email } }] },
    });
    if (existing) throw Errors.conflict('ALREADY_MEMBER', 'This person is already a member or has a pending invitation.');
    const token = this.crypto.randomToken();
    const member = await this.prisma.$transaction(async (tx) => {
      const m = await tx.organizationMember.create({
        data: { orgId: ctx.orgId, roleId: ROLE_IDS[role], status: 'invited', invitedBy: inviterId, invitedEmail: email,
          inviteTokenHash: this.crypto.sha256(token), inviteExpiresAt: new Date(Date.now() + INVITE_MS) },
      });
      await this.audit.write(tx, { action: 'org.member_invited', resourceType: 'organization_member', resourceId: m.id,
        after: { email, role } }, req);
      return m;
    });
    await this.mail.send({ to: email, template: 'org_invitation', data: { token, org_id: ctx.orgId } });
    return { id: member.id, status: member.status, role, invite_expires_at: member.inviteExpiresAt };
  }

  async acceptInvitation(userId: string, token: string, req: AppRequest) {
    const member = await this.prisma.organizationMember.findUnique({ where: { inviteTokenHash: this.crypto.sha256(token) } });
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    // An invitation is tied to one email (TM-I5).
    if (!member || member.status !== 'invited' || member.removedAt || member.invitedEmail?.toLowerCase() !== user.email.toLowerCase()) {
      throw new AppError(400, 'INVALID_INVITATION', 'This invitation is invalid.');
    }
    if (!member.inviteExpiresAt || member.inviteExpiresAt < new Date()) {
      throw Errors.business('INVITATION_EXPIRED', 'This invitation has expired. Ask the owner to invite you again.');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.organizationMember.update({ where: { id: member.id },
        data: { userId, status: 'active', joinedAt: new Date(), inviteTokenHash: null } });
      await this.audit.write(tx, { action: 'org.member_joined', resourceType: 'organization_member', resourceId: member.id,
        actorOrgId: member.orgId, before: { status: 'invited' }, after: { status: 'active' } }, req);
    });
    return { org_id: member.orgId, status: 'active' };
  }

  async removeMember(ctx: OrgContext, memberId: string, req: AppRequest) {
    const m = await this.prisma.organizationMember.findFirst({ where: { id: memberId, orgId: ctx.orgId, removedAt: null } });
    if (!m) throw Errors.notFound();
    if (m.roleId === ROLE_IDS.org_owner) {
      throw Errors.business('OWNER_CANNOT_BE_REMOVED', 'The owner can only change through the ownership transfer process.');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.organizationMember.update({ where: { id: m.id }, data: { status: 'removed', removedAt: new Date() } });
      // Removing a member revokes all their sessions immediately (TM-I5).
      if (m.userId) {
        await tx.userSession.updateMany({ where: { userId: m.userId, revokedAt: null },
          data: { revokedAt: new Date(), revokeReason: 'removed_from_org' } });
      }
      await this.audit.write(tx, { action: 'org.member_removed', resourceType: 'organization_member', resourceId: m.id,
        before: { status: m.status }, after: { status: 'removed' } }, req);
    });
    return { status: 'removed' };
  }

  // ───────── Sites (generator pickup sites, §12 sites; soft-archived, never deleted) ─────────

  siteView(s: Awaited<ReturnType<PrismaService['site']['findUniqueOrThrow']>>) {
    return { id: s.id, name: s.name, address: s.address, pincode: s.pincode, lat: s.lat?.toString() ?? null,
      lng: s.lng?.toString() ?? null, contact_name: s.contactName, contact_mobile: s.contactMobile,
      est_kg_per_week: s.estKgPerWeek?.toFixed(3) ?? null, frying_oil_per_day_band: s.fryingOilPerDayBand,
      collection_frequency: s.collectionFrequency, archived_at: s.archivedAt };
  }

  private requireGenerator(ctx: OrgContext) {
    if (ctx.orgType !== 'generator') throw Errors.business('ORG_TYPE_MISMATCH', 'Pickup sites belong to generator organizations.');
  }

  async listSites(ctx: OrgContext) {
    const rows = await this.prisma.site.findMany({ where: { orgId: ctx.orgId, archivedAt: null }, orderBy: { createdAt: 'asc' } });
    return rows.map((s) => this.siteView(s));
  }

  async createSite(ctx: OrgContext, input: SiteInput, req: AppRequest) {
    this.requireGenerator(ctx);
    return this.prisma.$transaction(async (tx) => {
      const s = await tx.site.create({ data: { orgId: ctx.orgId, ...siteData(input) } as Prisma.SiteUncheckedCreateInput });
      await this.audit.write(tx, { action: 'site.created', resourceType: 'site', resourceId: s.id, after: this.siteView(s) }, req);
      return this.siteView(s);
    });
  }

  async updateSite(ctx: OrgContext, siteId: string, input: Partial<SiteInput>, req: AppRequest) {
    const before = await this.prisma.site.findFirst({ where: { id: siteId, orgId: ctx.orgId, archivedAt: null } });
    if (!before) throw Errors.notFound();
    return this.prisma.$transaction(async (tx) => {
      const s = await tx.site.update({ where: { id: siteId }, data: siteData(input) });
      await this.audit.write(tx, { action: 'site.updated', resourceType: 'site', resourceId: s.id,
        before: this.siteView(before), after: this.siteView(s) }, req);
      return this.siteView(s);
    });
  }

  async archiveSite(ctx: OrgContext, siteId: string, req: AppRequest) {
    const before = await this.prisma.site.findFirst({ where: { id: siteId, orgId: ctx.orgId, archivedAt: null } });
    if (!before) throw Errors.notFound();
    await this.prisma.$transaction(async (tx) => {
      await tx.site.update({ where: { id: siteId }, data: { archivedAt: new Date() } });
      await this.audit.write(tx, { action: 'site.archived', resourceType: 'site', resourceId: siteId }, req);
    });
    return { status: 'archived' };
  }
}

export interface SiteInput {
  name: string;
  address: string;
  pincode: string;
  lat?: string;
  lng?: string;
  contact_name?: string;
  contact_mobile?: string;
  est_kg_per_week?: string;
  frying_oil_per_day_band?: '<=50' | '>50';
  collection_frequency?: string;
}

function siteData(input: Partial<SiteInput>): Prisma.SiteUpdateInput {
  const d: Prisma.SiteUpdateInput = {};
  if (input.name !== undefined) d.name = input.name;
  if (input.address !== undefined) d.address = input.address;
  if (input.pincode !== undefined) d.pincode = input.pincode;
  if (input.lat !== undefined) d.lat = new Prisma.Decimal(input.lat);
  if (input.lng !== undefined) d.lng = new Prisma.Decimal(input.lng);
  if (input.contact_name !== undefined) d.contactName = input.contact_name;
  if (input.contact_mobile !== undefined) d.contactMobile = input.contact_mobile;
  if (input.est_kg_per_week !== undefined) d.estKgPerWeek = new Prisma.Decimal(input.est_kg_per_week);
  if (input.frying_oil_per_day_band !== undefined) d.fryingOilPerDayBand = input.frying_oil_per_day_band;
  if (input.collection_frequency !== undefined) d.collectionFrequency = input.collection_frequency;
  return d;
}

function maskPan(pan: string): string {
  return `${'•'.repeat(5)}${pan.slice(5, 9)}${pan.slice(9)}`;
}
