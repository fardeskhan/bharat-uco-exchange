import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { COMMISSION_OBLIGATION_LIFECYCLE } from '@ucoex/shared';
import { z } from 'zod';
import { Auth, Org, OrgPermission, Req, Staff } from '../../platform/decorators';
import { Errors } from '../../platform/errors';
import type { AppRequest, AuthContext, OrgContext } from '../../platform/request';
import { parseBody } from '../../platform/validation';
import { AdminActionsService } from '../admin/actions/admin-actions.service';
import { CommissionRulesService, RULE_ACTIVATE_ACTION, RulePayload } from './commission-rules.service';
import { CommissionService } from './commission.service';

const ProposeBody = RulePayload.omit({ rule_id: true }).extend({ reason: z.string().trim().min(5).max(1000) }).strict();
const RULE_STATES = ['draft', 'pending_approval', 'active', 'retired'];

// §13.12 POST/GET /admin/commission/rules. Proposing is `finance:commission`; activation is the checker's (§5.4), never a permission.
@Controller('admin/commission')
export class AdminCommissionController {
  constructor(private readonly actions: AdminActionsService, private readonly rules: CommissionRulesService) {}

  @Post('rules') @Staff('finance:commission') @HttpCode(202)
  propose(@Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const { reason, ...terms } = parseBody(ProposeBody, body);
    return this.actions.propose(RULE_ACTIVATE_ACTION, terms, reason, auth.userId, req);
  }

  @Get('rules') @Staff()
  list(@Query('status') status: string | undefined, @Req() req: AppRequest) {
    if (!req.staff!.roles.some((r) => r === 'finance' || r === 'super_admin')) throw Errors.forbidden();
    if (status && !RULE_STATES.includes(status)) throw Errors.validation();
    return this.rules.list(status);
  }
}

// §13.11 GET /commission/obligations: the obligor org's own obligations (owner / finance staff hold commission:read).
@Controller('commission')
export class CommissionController {
  constructor(private readonly commission: CommissionService) {}

  @Get('obligations') @OrgPermission('commission:read')
  obligations(@Org() org: OrgContext, @Query('status') status?: string) {
    if (status && !(COMMISSION_OBLIGATION_LIFECYCLE.states as readonly string[]).includes(status)) throw Errors.validation();
    return this.commission.obligationsFor(org.orgId, status);
  }
}
