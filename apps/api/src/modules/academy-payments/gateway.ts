import { Inject, Injectable } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { APP_CONFIG, AppConfig } from '../../platform/config';
import { AppError } from '../../platform/errors';

// Academy payment gateway (B21, §7.1, §8 controls). Only this module talks to a gateway (lint rule). Two implementations behind one
// interface:
//  - CaptureGateway: a local simulator with the SAME signature scheme as Razorpay (HMAC-SHA256 of "order_id|payment_id" with the
//    key secret; webhooks signed over the raw body with the webhook secret). Local and tests only (config refuses it on staging).
//  - RazorpayGateway: the Razorpay REST API with a dedicated Academy account. NOT ops-verified; live keys are refused by config.

export interface GatewayPayment { id: string; order_id: string; amount: number; currency: string; status: 'created' | 'authorized' | 'captured' | 'failed' | 'refunded';
  method: string | null; fee: number | null; tax: number | null; notes: Record<string, string> }
export interface GatewayRefund { id: string; payment_id: string; amount: number; status: 'pending' | 'processed' | 'failed' }

export abstract class AcademyGateway {
  abstract readonly name: 'capture' | 'razorpay';
  constructor(protected readonly keyId: string, protected readonly keySecret: string, protected readonly webhookSecret: string) {}
  abstract createOrder(amountPaise: bigint, receipt: string, notes: Record<string, string>): Promise<{ id: string }>;
  abstract fetchPayment(paymentId: string): Promise<GatewayPayment>;
  abstract orderPayments(orderId: string): Promise<GatewayPayment[]>;
  abstract refund(paymentId: string, amountPaise: bigint, idempotencyKey: string): Promise<GatewayRefund>;
  abstract fetchRefund(refundId: string): Promise<GatewayRefund>;

  publicKeyId(): string { return this.keyId; }

  /** §8.4: the checkout signature is HMAC-SHA256("order_id|payment_id", key_secret). Constant-time compare. */
  verifyCheckout(orderId: string, paymentId: string, signature: string): boolean {
    return safeEqualHex(createHmac('sha256', this.keySecret).update(`${orderId}|${paymentId}`).digest('hex'), signature);
  }

  /** §8 control 2: the webhook signature is HMAC-SHA256 over the RAW body with the webhook secret (never re-serialized). */
  verifyWebhook(rawBody: Buffer, signature: string): boolean {
    return safeEqualHex(createHmac('sha256', this.webhookSecret).update(rawBody).digest('hex'), signature);
  }
}

function safeEqualHex(expected: string, given: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(given)) return false;
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(given, 'hex'));
}

/** Local and test simulator. State lives in this process; the test fixtures drive it like a student's browser and the gateway. */
export class CaptureGateway extends AcademyGateway {
  readonly name = 'capture' as const;
  readonly orders = new Map<string, { amount: number; receipt: string; notes: Record<string, string> }>();
  readonly payments = new Map<string, GatewayPayment>();
  readonly refunds = new Map<string, GatewayRefund>();
  private readonly refundKeys = new Map<string, string>();

  async createOrder(amountPaise: bigint, receipt: string, notes: Record<string, string>) {
    const id = `order_${randomBytes(7).toString('hex')}`;
    this.orders.set(id, { amount: Number(amountPaise), receipt, notes });
    return { id };
  }
  async fetchPayment(paymentId: string) {
    const p = this.payments.get(paymentId);
    if (!p) throw new AppError(502, 'GATEWAY_PAYMENT_NOT_FOUND', 'The gateway does not know this payment.');
    return { ...p };
  }
  async orderPayments(orderId: string) { return [...this.payments.values()].filter((p) => p.order_id === orderId).map((p) => ({ ...p })); }
  async refund(paymentId: string, amountPaise: bigint, idempotencyKey: string) {
    const existing = this.refundKeys.get(idempotencyKey);
    if (existing) return { ...this.refunds.get(existing)! };
    const r: GatewayRefund = { id: `rfnd_${randomBytes(7).toString('hex')}`, payment_id: paymentId, amount: Number(amountPaise), status: 'pending' };
    this.refunds.set(r.id, r);
    this.refundKeys.set(idempotencyKey, r.id);
    return { ...r };
  }
  async fetchRefund(refundId: string) {
    const r = this.refunds.get(refundId);
    if (!r) throw new AppError(502, 'GATEWAY_REFUND_NOT_FOUND', 'The gateway does not know this refund.');
    return { ...r };
  }

  // ── simulator controls (tests and local demos only) ──
  /** The student pays: returns what the hosted checkout gives the browser, signed with the key secret. */
  pay(orderId: string, opts: { amount?: number; currency?: string; status?: GatewayPayment['status']; notes?: Record<string, string> } = {}) {
    const o = this.orders.get(orderId);
    if (!o) throw new Error('unknown order');
    const id = `pay_${randomBytes(7).toString('hex')}`;
    this.payments.set(id, { id, order_id: orderId, amount: opts.amount ?? o.amount, currency: opts.currency ?? 'INR', status: opts.status ?? 'captured',
      method: 'upi', fee: Math.round((opts.amount ?? o.amount) * 0.02), tax: Math.round((opts.amount ?? o.amount) * 0.0036), notes: opts.notes ?? o.notes });
    return { razorpay_order_id: orderId, razorpay_payment_id: id, razorpay_signature: createHmac('sha256', this.keySecret).update(`${orderId}|${id}`).digest('hex') };
  }
  settleRefund(refundId: string, status: 'processed' | 'failed') {
    const r = this.refunds.get(refundId);
    if (r) r.status = status;
  }
  /** A gateway webhook body and its signature (the same scheme Razorpay uses). */
  webhook(event: string, payload: Record<string, unknown>, eventId = `evt_${randomBytes(7).toString('hex')}`) {
    const body = Buffer.from(JSON.stringify({ entity: 'event', event, payload, created_at: Math.floor(Date.now() / 1000) }));
    return { body, eventId, signature: createHmac('sha256', this.webhookSecret).update(body).digest('hex') };
  }
}

/** Razorpay REST (https://razorpay.com/docs/api). Built to the documented contract; NOT verified against the live service. */
export class RazorpayGateway extends AcademyGateway {
  readonly name = 'razorpay' as const;
  constructor(keyId: string, keySecret: string, webhookSecret: string, private readonly baseUrl: string) { super(keyId, keySecret, webhookSecret); }

  private async call<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, { method, headers: { Authorization: `Basic ${Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64')}`,
      'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10_000) })
      .catch(() => { throw new AppError(502, 'GATEWAY_UNAVAILABLE', 'The payment gateway could not be reached.'); });
    if (!res.ok) throw new AppError(502, 'GATEWAY_ERROR', `The payment gateway refused the request (${res.status}).`);
    return (await res.json()) as T;
  }
  async createOrder(amountPaise: bigint, receipt: string, notes: Record<string, string>) {
    return this.call<{ id: string }>('POST', '/orders', { amount: Number(amountPaise), currency: 'INR', receipt, notes });
  }
  async fetchPayment(paymentId: string) { return this.call<GatewayPayment>('GET', `/payments/${encodeURIComponent(paymentId)}`); }
  async orderPayments(orderId: string) {
    return (await this.call<{ items: GatewayPayment[] }>('GET', `/orders/${encodeURIComponent(orderId)}/payments`)).items;
  }
  async refund(paymentId: string, amountPaise: bigint, idempotencyKey: string) {
    // The refund id is the idempotency key (§8 control 6), sent as the receipt and the Idempotency header.
    return this.call<GatewayRefund>('POST', `/payments/${encodeURIComponent(paymentId)}/refund`, { amount: Number(amountPaise), receipt: idempotencyKey,
      speed: 'normal' }, { 'X-Razorpay-Idempotency': idempotencyKey });
  }
  async fetchRefund(refundId: string) { return this.call<GatewayRefund>('GET', `/refunds/${encodeURIComponent(refundId)}`); }
}

/** The configured gateway, or null when paid checkout is off (B21 not activated). */
@Injectable()
export class AcademyGatewayProvider {
  readonly gateway: AcademyGateway | null;
  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    const { ACADEMY_GATEWAY_MODE: mode, ACADEMY_GATEWAY_KEY_ID: id, ACADEMY_GATEWAY_KEY_SECRET: secret, ACADEMY_GATEWAY_WEBHOOK_SECRET: hook } = config;
    this.gateway = mode === 'capture' ? new CaptureGateway(id, secret, hook)
      : mode === 'razorpay' ? new RazorpayGateway(id, secret, hook, config.RAZORPAY_API_URL) : null;
  }
  require(): AcademyGateway {
    if (!this.gateway) throw new AppError(503, 'PAYMENTS_UNAVAILABLE', 'Paid enrolment is not open yet (the Academy payment gateway is not activated).');
    return this.gateway;
  }
}
