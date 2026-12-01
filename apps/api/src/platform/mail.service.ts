import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, AppConfig, webBaseUrl } from './config';
import { CryptoService } from './crypto.service';
import { mailActionUrl, renderMail } from './mail-templates';
import { PrismaService, Tx } from './prisma.service';

export interface MailMessage {
  to: string;
  template: string;
  data: Record<string, string>;
}

/** Retry schedule after a transient failure (attempt n waits RETRY_DELAYS_MS[n-1]); after the last one the message fails. */
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 3 * 3600_000];
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
const CLAIM_MS = 2 * 60_000; // a claimed message that is not finished in 2 minutes can be claimed again (crash recovery)
const PROVIDER_TIMEOUT_MS = 10_000;
const SWEEP_BATCH = 50;
const CAPTURE = 'capture';
/** Templates whose link MAIL_CAPTURE_LOG_LINKS may log on staging: e-mail verification and password reset only. */
const CAPTURE_LINK_TEMPLATES = new Set(['verify_email', 'password_reset']);

/** "s***@example.com": enough to tell synthetic demo accounts apart without writing the full address to the log. */
export function maskEmail(address: string): string {
  const at = address.lastIndexOf('@');
  if (at < 1) return '***';
  return `${address[0]}***${address.slice(at)}`;
}
/** Messages a provider may deliver: everything except those queued in capture mode (provider is null until sent). */
const NOT_CAPTURED = { OR: [{ provider: null }, { provider: { not: CAPTURE } }] };

type Outcome = { kind: 'sent'; providerId: string } | { kind: 'retry'; error: string } | { kind: 'permanent'; error: string };

export interface DeliveryRun {
  attempted: number;
  sent: number;
  retrying: number;
  failed: number;
}

/**
 * E-mail delivery (v3.2 §16.9 send-notification-email, "on event, with retries").
 *
 * - MAIL_MODE=capture (local and tests): messages are rendered (so a missing template or field fails loudly) and kept in
 *   memory; nothing is delivered. Local only, the summary is logged so a developer can follow a link.
 * - MAIL_MODE=resend: each message is first recorded in `notifications` (recipient and payload encrypted), then delivered
 *   at once through the Resend HTTP API. A transient failure (network, timeout, 429, 5xx, 401/403 configuration errors)
 *   is retried on a bounded schedule by the send-notification-email job; a permanent rejection (400, 404, 422) fails the
 *   message at once. A message is marked "sent" only when Resend returns its message id. One claim per attempt (conditional
 *   update) and Resend's Idempotency-Key (the notification id) prevent duplicate delivery. The payload is cleared when the
 *   message reaches a final state. Logs carry the notification id and type, never the address, the payload or the API key.
 */
@Injectable()
export class MailService {
  private readonly log = new Logger('Mail');
  readonly captured: MailMessage[] = [];

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  async send(msg: MailMessage): Promise<void> {
    const base = webBaseUrl(this.config);
    renderMail(msg.template, msg.data, base); // validates the template and its data in every mode
    if (this.config.MAIL_MODE === 'capture') {
      this.captured.push(msg);
      if (this.config.APP_ENV === 'local') {
        // Local only: show the link so a developer can complete the flow without a mail provider.
        this.log.log(`[capture] to=${msg.to} template=${msg.template} data=${JSON.stringify(msg.data)}`);
      } else if (this.config.APP_ENV === 'staging' && this.config.MAIL_CAPTURE_LOG_LINKS === 'true'
        && CAPTURE_LINK_TEMPLATES.has(msg.template)) {
        // Staging demo aid (explicit opt-in, refused elsewhere by loadConfig): only the verification / reset link, with a
        // masked address. The single-use token, its expiry and the verification flow are unchanged.
        const link = mailActionUrl(msg.template, msg.data, base);
        if (link) this.log.warn(`[capture-link] template=${msg.template} to=${maskEmail(msg.to)} link=${link}`);
      }
      return;
    }
    const to = msg.to.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email: to }, select: { id: true } });
    // One clock for scheduling: the due time is stamped from the API's clock (not the database default), because the
    // claim compares it with the API's clock; a database clock a few milliseconds ahead would skip the first attempt.
    const now = new Date();
    const row = await this.prisma.notification.create({
      data: {
        userId: user?.id ?? null, type: msg.template, channel: 'email',
        recipientEnc: this.crypto.encrypt(to), recipientHash: this.crypto.sha256(`email:${to}`),
        payloadEnc: this.crypto.encrypt(JSON.stringify(msg.data)), status: 'queued', nextAttemptAt: now, createdAt: now,
      },
      select: { id: true },
    });
    // Deliver on the event; a failure here never fails the business action (the job retries transient failures).
    try {
      await this.deliver(row.id, now);
    } catch (e) {
      this.log.error(JSON.stringify({ event: 'mail.deliver_error', notification_id: row.id, error: (e as Error).name }));
    }
  }

  /**
   * Transactional outbox: the message is recorded inside the caller's transaction (so it exists only if the business change
   * commits) and delivered by the send-notification-email job with the same retries. In MAIL_MODE=capture the job marks it
   * `captured` and keeps it in memory; nothing is delivered. Returns the notification id.
   */
  async enqueue(tx: Tx, msg: MailMessage): Promise<string> {
    renderMail(msg.template, msg.data, webBaseUrl(this.config)); // a bad template or missing field fails the business change, loudly
    const to = msg.to.trim().toLowerCase();
    const user = await tx.user.findUnique({ where: { email: to }, select: { id: true } });
    const now = new Date();
    const row = await tx.notification.create({
      data: { userId: user?.id ?? null, type: msg.template, channel: 'email', recipientEnc: this.crypto.encrypt(to),
        recipientHash: this.crypto.sha256(`email:${to}`), payloadEnc: this.crypto.encrypt(JSON.stringify(msg.data)), status: 'queued',
        nextAttemptAt: now, createdAt: now,
        // A message queued in capture mode is marked so: it is never delivered later by a provider, even if the mode changes.
        ...(this.config.MAIL_MODE === 'capture' ? { provider: CAPTURE } : {}) },
      select: { id: true },
    });
    return row.id;
  }

  /** Test helper (capture mode): the latest captured message to an address for a template. */
  lastTo(to: string, template: string): MailMessage | undefined {
    return [...this.captured].reverse().find((m) => m.to === to && m.template === template);
  }

  /** Worker job send-notification-email: deliver due messages and recover stale claims. */
  async runDelivery(now: Date = new Date()): Promise<DeliveryRun> {
    const run: DeliveryRun = { attempted: 0, sent: 0, retrying: 0, failed: 0 };
    if (this.config.MAIL_MODE === 'capture') {
      // Queued outbox messages in capture mode: rendered, kept in memory, and closed as `captured` — never delivered.
      const pending = { channel: 'email', provider: CAPTURE, OR: [{ status: 'queued', nextAttemptAt: { lte: now } }, { status: 'sending', lockedUntil: { lt: now } }] };
      const due = await this.prisma.notification.findMany({ where: pending, take: SWEEP_BATCH });
      for (const n of due) {
        const claim = await this.prisma.notification.updateMany({ where: { id: n.id, ...pending },
          data: { status: 'sending', attempts: { increment: 1 }, lockedUntil: new Date(now.getTime() + CLAIM_MS) } });
        if (claim.count !== 1) continue;
        try {
          const data = JSON.parse(this.crypto.decrypt(n.payloadEnc!)) as Record<string, string>;
          const to = this.crypto.decrypt(n.recipientEnc);
          renderMail(n.type, data, webBaseUrl(this.config));
          this.captured.push({ to, template: n.type, data });
          await this.prisma.notification.update({ where: { id: n.id }, data: { status: 'captured', payloadEnc: null, lockedUntil: null } });
          run.attempted++;
        } catch {
          await this.prisma.notification.update({ where: { id: n.id }, data: { status: 'failed', failedAt: new Date(), payloadEnc: null, lastError: 'render_failed' } });
          this.log.error(JSON.stringify({ event: 'mail.failed', notification_id: n.id, type: n.type, error: 'render_failed' }));
          run.failed++;
        }
      }
      return run;
    }
    if (this.config.MAIL_MODE !== 'resend') return run;
    const due = await this.prisma.notification.findMany({
      where: { channel: 'email', AND: [NOT_CAPTURED], OR: [{ status: 'queued', nextAttemptAt: { lte: now } }, { status: 'sending', lockedUntil: { lt: now } }] },
      orderBy: { nextAttemptAt: 'asc' }, take: SWEEP_BATCH, select: { id: true },
    });
    for (const { id } of due) {
      const r = await this.deliver(id, now);
      if (r === null) continue;
      run.attempted++;
      run[r]++;
    }
    return run;
  }

  /** One delivery attempt. Returns null when another process holds the message or it is not due. */
  async deliver(id: string, now: Date = new Date()): Promise<'sent' | 'retrying' | 'failed' | null> {
    const claim = await this.prisma.notification.updateMany({
      where: { id, AND: [NOT_CAPTURED], OR: [{ status: 'queued', nextAttemptAt: { lte: now } }, { status: 'sending', lockedUntil: { lt: now } }] },
      data: { status: 'sending', attempts: { increment: 1 }, lockedUntil: new Date(now.getTime() + CLAIM_MS) },
    });
    if (claim.count !== 1) return null;
    const n = await this.prisma.notification.findUniqueOrThrow({ where: { id } });

    let outcome: Outcome;
    if (!n.payloadEnc) {
      outcome = { kind: 'permanent', error: 'payload_missing' };
    } else {
      let prepared: { to: string; mail: ReturnType<typeof renderMail> } | null;
      try {
        const data = JSON.parse(this.crypto.decrypt(n.payloadEnc)) as Record<string, string>;
        prepared = { to: this.crypto.decrypt(n.recipientEnc), mail: renderMail(n.type, data, webBaseUrl(this.config)) };
      } catch {
        prepared = null;
      }
      outcome = prepared ? await this.postToResend(n.id, n.type, prepared.to, prepared.mail) : { kind: 'permanent', error: 'render_failed' };
    }

    const at = new Date();
    if (outcome.kind === 'sent') {
      await this.prisma.notification.update({ where: { id }, data: { status: 'sent', sentAt: at, provider: 'resend',
        providerMessageId: outcome.providerId, payloadEnc: null, lockedUntil: null, lastError: null } });
      this.log.log(JSON.stringify({ event: 'mail.sent', notification_id: id, type: n.type, attempt: n.attempts, provider_message_id: outcome.providerId }));
      return 'sent';
    }
    if (outcome.kind === 'retry' && n.attempts < MAX_ATTEMPTS) {
      const wait = RETRY_DELAYS_MS[n.attempts - 1]!;
      await this.prisma.notification.update({ where: { id }, data: { status: 'queued', nextAttemptAt: new Date(at.getTime() + wait),
        lockedUntil: null, lastError: outcome.error } });
      this.log.warn(JSON.stringify({ event: 'mail.retry_scheduled', notification_id: id, type: n.type, attempt: n.attempts, error: outcome.error, retry_in_s: wait / 1000 }));
      return 'retrying';
    }
    const error = outcome.kind === 'retry' ? `${outcome.error};attempts_exhausted` : outcome.error;
    await this.prisma.notification.update({ where: { id }, data: { status: 'failed', failedAt: at, payloadEnc: null, lockedUntil: null, lastError: error.slice(0, 300) } });
    this.log.error(JSON.stringify({ event: 'mail.failed', notification_id: id, type: n.type, attempt: n.attempts, error }));
    return 'failed';
  }

  private async postToResend(id: string, type: string, to: string, mail: { subject: string; html: string; text: string }): Promise<Outcome> {
    const body: Record<string, unknown> = { from: this.config.MAIL_FROM, to: [to], subject: mail.subject, html: mail.html, text: mail.text,
      tags: [{ name: 'type', value: type }] };
    if (this.config.MAIL_REPLY_TO) body['reply_to'] = this.config.MAIL_REPLY_TO;
    let res: Response;
    try {
      res = await fetch(`${this.config.RESEND_API_URL.replace(/\/+$/, '')}/emails`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.config.RESEND_API_KEY}`, 'Content-Type': 'application/json',
          'Idempotency-Key': `notification-${id}`, 'User-Agent': 'bharat-uco-exchange-api' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      });
    } catch (e) {
      return { kind: 'retry', error: (e as Error).name === 'TimeoutError' ? 'provider_timeout' : 'network_error' };
    }
    let json: { id?: unknown; name?: unknown } = {};
    try {
      json = (await res.json()) as typeof json;
    } catch {
      json = {};
    }
    // Only the provider's error name is kept (never its message, which can echo the address).
    const name = typeof json.name === 'string' ? json.name.replace(/[^a-z0-9_]/gi, '').slice(0, 60) : '';
    const error = `http_${res.status}${name ? `:${name}` : ''}`;
    if (res.ok) {
      return typeof json.id === 'string' && json.id.length > 0 && json.id.length <= 200
        ? { kind: 'sent', providerId: json.id }
        : { kind: 'retry', error: 'provider_response_without_id' };
    }
    if (res.status === 429 || res.status >= 500 || res.status === 401 || res.status === 403 || res.status === 409) return { kind: 'retry', error };
    return { kind: 'permanent', error };
  }
}
