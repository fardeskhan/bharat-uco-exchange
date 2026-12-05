import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { Auth, Idempotent, Public, Staff } from '../../platform/decorators';
import { Errors } from '../../platform/errors';
import type { AppRequest, AuthContext } from '../../platform/request';
import { parseBody } from '../../platform/validation';
import { AdminActionsService } from '../admin/actions/admin-actions.service';
import { AcademyPaymentsService } from './academy-payments.service';
import { SettlementImportService } from './settlement-import.service';

const VerifyBody = z.object({ gateway_order_id: z.string().min(3).max(100), gateway_payment_id: z.string().min(3).max(100),
  signature: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
const RefundBody = z.object({ transaction_id: z.string().uuid(), kind: z.enum(['full', 'partial']), amount_paise: z.string().regex(/^\d{1,12}$/),
  deduction_paise: z.string().regex(/^\d{1,12}$/).optional(), deduction_reason: z.string().trim().min(5).max(500).optional(),
  reason_code: z.enum(['before_access', 'policy', 'goodwill', 'duplicate_capture', 'mismatch', 'other']), note: z.string().trim().max(1000).optional(),
  reason: z.string().trim().min(5).max(1000) }).strict();
const ReasonBody = z.object({ reason: z.string().trim().min(5).max(1000) }).strict();
const MismatchBody = z.object({ transaction_id: z.string().uuid(), evidence: z.string().trim().min(10).max(2000), reason: z.string().trim().min(5).max(1000) }).strict();

@Controller('academy/payments')
export class AcademyPaymentsController {
  constructor(private readonly payments: AcademyPaymentsService) {}

  /** The checkout callback: signature (confirmation 1) plus a server fetch (confirmation 2). A redirect alone never activates. */
  @Post('verify') @Idempotent() @HttpCode(200)
  verify(@Auth() auth: AuthContext, @Body() body: unknown, @Req() req: AppRequest) { return this.payments.verify(auth.userId, parseBody(VerifyBody, body), req); }
}

/** Dedicated Academy webhook endpoint (§8.4): HMAC over the raw body with the webhook secret; answers fast, applies idempotently. */
@Controller('academy-payments')
export class AcademyWebhookController {
  constructor(private readonly payments: AcademyPaymentsService) {}

  @Public() @Post('webhook') @HttpCode(200)
  async webhook(@Req() req: AppRequest & { rawBody?: Buffer }, @Headers('x-razorpay-signature') sig?: string, @Headers('x-razorpay-event-id') eventId?: string) {
    if (!req.rawBody) throw Errors.validation();
    return this.payments.webhook(req.rawBody, sig, eventId);
  }
}

// Settlement-report import (§8.4 item 5, P1). JSON body, CSV text up to 100,000 characters (about a thousand lines per file; the
// API's JSON body limit is 256 KB). Larger reports are split by settlement period.
const SettlementImportBody = z.object({ filename: z.string().trim().min(1).max(200), csv: z.string().min(10).max(100_000) }).strict();

@Controller('admin/academy')
export class AdminAcademyPaymentsController {
  constructor(private readonly payments: AcademyPaymentsService, private readonly actions: AdminActionsService,
    private readonly settlements: SettlementImportService) {}

  @Post('settlements/import') @Staff('finance:payments') @HttpCode(201)
  importSettlement(@Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.settlements.import(auth.userId, parseBody(SettlementImportBody, body), req);
  }

  @Get('settlements') @Staff('finance:payments')
  settlementImports() { return this.settlements.list(); }

  @Get('settlements/:id/exceptions') @Staff('finance:payments')
  settlementExceptions(@Param('id', ParseUUIDPipe) id: string) { return this.settlements.lines(id); }

  @Get('payments') @Staff('finance:payments')
  orders(@Query('status') status?: string) {
    if (status && !['created', 'attempted', 'paid', 'failed', 'expired', 'mismatch_review'].includes(status)) throw Errors.validation();
    return this.payments.adminOrders(status);
  }

  @Post('payments/:id/reconcile') @Staff('finance:payments') @HttpCode(200)
  reconcile(@Param('id', ParseUUIDPipe) id: string) { return this.payments.reconcileOne(id); }

  @Post('payments/:id/resolve-mismatch') @Staff('finance:payments') @HttpCode(202)
  mismatch(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const b = parseBody(MismatchBody, body);
    return this.actions.propose('academy.mismatch_resolve', { order_id: id, transaction_id: b.transaction_id, evidence: b.evidence }, b.reason, auth.userId, req);
  }

  @Get('refunds') @Staff('finance:refund')
  refunds() { return this.payments.adminRefunds(); }

  @Post('refunds') @Staff('finance:refund') @HttpCode(202)
  refund(@Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const { reason, ...p } = parseBody(RefundBody, body);
    return this.actions.propose('academy.refund', p, reason, auth.userId, req);
  }

  /** failed → processing (Finance retries with the same idempotency key). */
  @Post('refunds/:id/retry') @Staff('finance:refund') @HttpCode(200)
  async retry(@Param('id', ParseUUIDPipe) id: string) { return { refund_id: id, status: await this.payments.dispatchRefund(id, 'admin') }; }

  @Post('refunds/:id/cancel') @Staff('finance:refund') @HttpCode(202)
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.actions.propose('academy.refund_cancel', { refund_id: id }, parseBody(ReasonBody, body).reason, auth.userId, req);
  }
}
