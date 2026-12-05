import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { DISPUTE_LIFECYCLE } from '@ucoex/shared';
import { z } from 'zod';
import { Auth, Idempotent, Org, OrgPermission, Req, Staff } from '../../platform/decorators';
import { Errors } from '../../platform/errors';
import type { AppRequest, AuthContext, OrgContext } from '../../platform/request';
import { parseBody } from '../../platform/validation';
import { AdminActionsService } from '../admin/actions/admin-actions.service';
import { DisputesService } from './disputes.service';

const uuid = z.string().uuid();
const files = z.array(uuid).max(20).default([]);
const OpenBody = z.object({ subject_type: z.enum(['deal', 'commission']), subject_id: uuid, category: z.string().max(40),
  description: z.string().trim().min(10).max(4000), evidence_file_ids: files }).strict();
const EvidenceBody = z.object({ comment: z.string().trim().min(1).max(4000).optional(), evidence_file_ids: files }).strict();
const ReasonBody = z.object({ reason: z.string().trim().min(5).max(1000) }).strict();
const AppealBody = z.object({ grounds: z.string().trim().min(10).max(4000), evidence_file_ids: files }).strict();
const InfoBody = z.object({ org_id: uuid, message: z.string().trim().min(5).max(4000) }).strict();
const NoticeBody = z.object({ proposed_treatment: z.enum(['same_lot', 'cross_lot', 'collection_loss']), notice: z.string().trim().min(5).max(4000) }).strict();
const NoteBody = z.object({ note: z.string().trim().min(1).max(4000) }).strict();
const ProposeBody = z.object({ reason: z.string().trim().min(5).max(1000) }).passthrough();

const STATES = DISPUTE_LIFECYCLE.states as readonly string[];

// Â§13.10 participant disputes. Visibility: the parties to the subject only (others get 404, SPEC-03); staff internal notes are never shown.
@Controller('disputes')
export class DisputesController {
  constructor(private readonly disputes: DisputesService) {}

  @Post() @OrgPermission(null) @Idempotent()
  open(@Org() org: OrgContext, @Auth() auth: AuthContext, @Body() body: unknown, @Req() req: AppRequest) {
    return this.disputes.open(org, auth.userId, parseBody(OpenBody, body), req);
  }

  @Get() @OrgPermission(null)
  list(@Org() org: OrgContext, @Query('status') status?: string) {
    if (status && !STATES.includes(status)) throw Errors.validation();
    return this.disputes.listMine(org, status);
  }

  @Get(':id') @OrgPermission(null)
  get(@Param('id', ParseUUIDPipe) id: string, @Org() org: OrgContext) {
    return this.disputes.getMine(org, id);
  }

  @Post(':id/evidence') @OrgPermission(null) @HttpCode(200)
  evidence(@Param('id', ParseUUIDPipe) id: string, @Org() org: OrgContext, @Auth() auth: AuthContext, @Body() body: unknown, @Req() req: AppRequest) {
    return this.disputes.addEvidence(org, auth.userId, id, parseBody(EvidenceBody, body), req);
  }

  @Post(':id/withdraw') @OrgPermission(null) @HttpCode(200)
  withdraw(@Param('id', ParseUUIDPipe) id: string, @Org() org: OrgContext, @Body() body: unknown, @Req() req: AppRequest) {
    return this.disputes.withdraw(org, id, parseBody(ReasonBody, body).reason, req);
  }

  @Post(':id/appeal') @OrgPermission(null) @Idempotent() @HttpCode(200)
  appeal(@Param('id', ParseUUIDPipe) id: string, @Org() org: OrgContext, @Auth() auth: AuthContext, @Body() body: unknown, @Req() req: AppRequest) {
    return this.disputes.appeal(org, auth.userId, id, parseBody(AppealBody, body), req);
  }
}

// Â§13.12 staff dispute console. Claim, info requests, notices and notes are single-step with audit (Â§5.4); a resolution and an appeal
// decision are proposals that execute only on approval.
@Controller('admin/disputes')
export class AdminDisputesController {
  constructor(private readonly disputes: DisputesService, private readonly actions: AdminActionsService) {}

  @Get() @Staff('dispute:resolve')
  list(@Query('status') status?: string, @Query('subject_type') subjectType?: string) {
    if (status && !STATES.includes(status)) throw Errors.validation();
    if (subjectType && !['deal', 'collection', 'settlement', 'commission'].includes(subjectType)) throw Errors.validation();
    return this.disputes.adminList({ status, subject_type: subjectType });
  }

  @Get(':id') @Staff('dispute:resolve')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.disputes.adminGet(id);
  }

  @Post(':id/claim') @Staff('dispute:resolve') @HttpCode(200)
  claim(@Param('id', ParseUUIDPipe) id: string, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.disputes.claim(auth.userId, id, req);
  }

  @Post(':id/request-info') @Staff('dispute:resolve') @HttpCode(200)
  requestInfo(@Param('id', ParseUUIDPipe) id: string, @Auth() auth: AuthContext, @Body() body: unknown, @Req() req: AppRequest) {
    return this.disputes.requestInfo(auth.userId, id, parseBody(InfoBody, body), req);
  }

  @Post(':id/aggregator-notice') @Staff('dispute:resolve') @HttpCode(200)
  notice(@Param('id', ParseUUIDPipe) id: string, @Auth() auth: AuthContext, @Body() body: unknown, @Req() req: AppRequest) {
    return this.disputes.aggregatorNotice(auth.userId, id, parseBody(NoticeBody, body), req);
  }

  @Post(':id/notes') @Staff('dispute:resolve') @HttpCode(200)
  note(@Param('id', ParseUUIDPipe) id: string, @Auth() auth: AuthContext, @Body() body: unknown, @Req() req: AppRequest) {
    return this.disputes.internalNote(auth.userId, id, parseBody(NoteBody, body).note, req);
  }

  /** {outcome, rationale, evidence_refs[], effects{}, reason} â†’ 202 admin action (dispute.resolve). */
  @Post(':id/propose') @Staff('dispute:resolve') @HttpCode(202)
  propose(@Param('id', ParseUUIDPipe) id: string, @Auth() auth: AuthContext, @Body() body: unknown, @Req() req: AppRequest) {
    const { reason, ...p } = parseBody(ProposeBody, body);
    return this.actions.propose('dispute.resolve', { ...p, dispute_id: id }, reason, auth.userId, req);
  }

  /** {decision, outcome?, rationale, evidence_refs[], effects{}, reason} â†’ 202 admin action (dispute.appeal_decide). */
  @Post(':id/appeal-decision') @Staff('dispute:appeal:decide') @HttpCode(202)
  appealDecision(@Param('id', ParseUUIDPipe) id: string, @Auth() auth: AuthContext, @Body() body: unknown, @Req() req: AppRequest) {
    const { reason, ...p } = parseBody(ProposeBody, body);
    return this.actions.propose('dispute.appeal_decide', { ...p, dispute_id: id }, reason, auth.userId, req);
  }
}
