import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import { Auth, Idempotent, Org, OrgPermission, Req } from '../../platform/decorators';
import type { AppRequest, AuthContext, OrgContext } from '../../platform/request';
import { parseBody, zEmail, zGstin, zMobile, zPan, zPincode } from '../../platform/validation';
import { OrgsService } from './orgs.service';

const kg = z.string().regex(/^\d{1,11}(\.\d{1,3})?$/, 'Quantity in kg with at most 3 decimals');
const coord = z.string().regex(/^-?\d{1,3}\.\d{1,6}$/);

const OrgFields = {
  subtype: z.string().trim().max(64).optional(),
  legal_name: z.string().trim().min(2).max(200),
  trade_name: z.string().trim().max(200).optional(),
  pan: zPan.optional(),
  gstin: zGstin.optional(),
  gstin_exemption_reason: z.string().trim().min(5).max(500).optional(),
  address_line1: z.string().trim().max(200).optional(),
  address_line2: z.string().trim().max(200).optional(),
  city: z.string().trim().max(100).optional(),
  pincode: zPincode.optional(),
  district: z.string().trim().max(100).optional(),
  state: z.string().trim().max(100).optional(),
};

// operator orgs are created only by migration/maker-checker, never through the API.
const CreateOrgBody = z.object({
  org_type: z.enum(['generator', 'aggregator', 'buyer']),
  ...OrgFields,
  beneficial_owner_name: z.string().trim().max(200).optional(),
  beneficial_owner_pan: zPan.optional(),
}).strict();
const UpdateOrgBody = z.object({ ...OrgFields, legal_name: OrgFields.legal_name.optional() }).strict();
const InviteBody = z.object({ email: zEmail, role: z.enum(['org_staff', 'org_finance_staff', 'collection_agent']) }).strict();
const AcceptBody = z.object({ token: z.string().min(10).max(200) }).strict();
const SiteBody = z.object({
  name: z.string().trim().min(2).max(120),
  address: z.string().trim().min(5).max(400),
  pincode: zPincode,
  lat: coord.optional(),
  lng: coord.optional(),
  contact_name: z.string().trim().max(120).optional(),
  contact_mobile: zMobile.optional(),
  est_kg_per_week: kg.optional(),
  frying_oil_per_day_band: z.enum(['<=50', '>50']).optional(),
  collection_frequency: z.string().trim().max(60).optional(),
}).strict();

// v3.2 §13.3. Every org route is org-scoped through X-Org-Id (policy guard); other orgs' IDs return 404.
@Controller('orgs')
export class OrgsController {
  constructor(private readonly orgs: OrgsService) {}

  @Post() @Idempotent() @HttpCode(201)
  create(@Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.orgs.create(auth.userId, parseBody(CreateOrgBody, body), req);
  }

  @Post('invitations/accept') @HttpCode(200)
  accept(@Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.orgs.acceptInvitation(auth.userId, parseBody(AcceptBody, body).token, req);
  }

  @Get(':orgId') @OrgPermission(null)
  get(@Org() org: OrgContext) {
    return this.orgs.get(org);
  }

  @Patch(':orgId') @OrgPermission('org:manage')
  update(@Body() body: unknown, @Org() org: OrgContext, @Req() req: AppRequest) {
    return this.orgs.update(org, parseBody(UpdateOrgBody, body), req);
  }

  @Get(':orgId/members') @OrgPermission('org:manage')
  members(@Org() org: OrgContext) {
    return this.orgs.listMembers(org);
  }

  // SPEC-51: the agent picker for scheduling. Narrower than /members (no email, no other roles), so staff with
  // collection:manage can use it while /members stays owner-only.
  @Get(':orgId/collection-agents') @OrgPermission('collection:manage')
  collectionAgents(@Org() org: OrgContext) {
    return this.orgs.listCollectionAgents(org);
  }

  @Post(':orgId/members') @OrgPermission('org:manage') @HttpCode(201)
  invite(@Body() body: unknown, @Org() org: OrgContext, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const b = parseBody(InviteBody, body);
    return this.orgs.invite(org, auth.userId, b.email, b.role, req);
  }

  @Delete(':orgId/members/:memberId') @OrgPermission('org:manage') @HttpCode(200)
  removeMember(@Param('memberId') memberId: string, @Org() org: OrgContext, @Req() req: AppRequest) {
    return this.orgs.removeMember(org, memberId, req);
  }

  @Get(':orgId/sites') @OrgPermission(null)
  sites(@Org() org: OrgContext) {
    return this.orgs.listSites(org);
  }

  @Post(':orgId/sites') @OrgPermission('org:manage') @HttpCode(201)
  createSite(@Body() body: unknown, @Org() org: OrgContext, @Req() req: AppRequest) {
    return this.orgs.createSite(org, parseBody(SiteBody, body), req);
  }

  @Patch(':orgId/sites/:siteId') @OrgPermission('org:manage')
  updateSite(@Param('siteId') siteId: string, @Body() body: unknown, @Org() org: OrgContext, @Req() req: AppRequest) {
    return this.orgs.updateSite(org, siteId, parseBody(SiteBody.partial(), body), req);
  }

  @Delete(':orgId/sites/:siteId') @OrgPermission('org:manage') @HttpCode(200)
  archiveSite(@Param('siteId') siteId: string, @Org() org: OrgContext, @Req() req: AppRequest) {
    return this.orgs.archiveSite(org, siteId, req);
  }
}
