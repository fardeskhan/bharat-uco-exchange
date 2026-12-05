import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from './config';

export interface SmsMessage {
  to: string; // E.164, +91 only (zMobile)
  code: string;
  purpose: 'login' | 'verify_mobile';
}

export type SmsResult = { status: 'captured' } | { status: 'sent'; requestId: string } | { status: 'failed'; error: string };

const PROVIDER_TIMEOUT_MS = 10_000;

/**
 * SMS delivery for one-time codes.
 * - capture (local and tests): the message is kept in memory; locally the code is logged so a developer can sign in. Nothing
 *   is delivered, so the OTP service refuses capture mode outside local and test.
 * - msg91: MSG91 Flow API (POST {template_id, recipients:[{mobiles, <var>: code}]}, header authkey). The template must be the
 *   DLT-approved OTP template (TRAI); the sender id is attached to that template in MSG91. "sent" means MSG91 accepted the
 *   request and returned its request id, not that the handset received it. A rejection or timeout is "failed"; there is no
 *   automatic retry (a code is short-lived; the user can ask again after the cooldown).
 * Logs never contain the code (except local capture), the number or the auth key.
 */
@Injectable()
export class SmsService {
  private readonly log = new Logger('Sms');
  readonly captured: SmsMessage[] = [];

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  /** False when codes would not reach anyone (capture mode outside local and tests). */
  canDeliver(): boolean {
    return this.config.SMS_MODE === 'msg91' || this.config.APP_ENV === 'local' || this.config.APP_ENV === 'test';
  }

  async send(msg: SmsMessage): Promise<SmsResult> {
    if (this.config.SMS_MODE === 'capture') {
      this.captured.push(msg);
      if (this.config.APP_ENV === 'local') this.log.log(`[capture] to=${msg.to} purpose=${msg.purpose} code=${msg.code}`);
      return { status: 'captured' };
    }
    const body = {
      template_id: this.config.MSG91_TEMPLATE_ID,
      short_url: '0',
      recipients: [{ mobiles: msg.to.replace(/^\+/, ''), [this.config.MSG91_OTP_VAR]: msg.code }],
    };
    let res: Response;
    try {
      res = await fetch(this.config.MSG91_API_URL, {
        method: 'POST',
        headers: { authkey: this.config.MSG91_AUTH_KEY, 'Content-Type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      });
    } catch (e) {
      return this.failed((e as Error).name === 'TimeoutError' ? 'provider_timeout' : 'network_error', msg.purpose);
    }
    let json: { type?: unknown; message?: unknown } = {};
    try {
      json = (await res.json()) as typeof json;
    } catch {
      json = {};
    }
    if (res.ok && json.type === 'success' && typeof json.message === 'string' && json.message.length > 0 && json.message.length <= 100) {
      this.log.log(JSON.stringify({ event: 'sms.sent', purpose: msg.purpose, provider: 'msg91', request_id: json.message }));
      return { status: 'sent', requestId: json.message };
    }
    // Only the status and the response type are kept: the provider's message can echo the number.
    const type = typeof json.type === 'string' ? json.type.replace(/[^a-z_]/gi, '').slice(0, 20) : '';
    return this.failed(`http_${res.status}${type ? `:${type}` : ''}`, msg.purpose);
  }

  private failed(error: string, purpose: string): SmsResult {
    this.log.error(JSON.stringify({ event: 'sms.failed', purpose, provider: 'msg91', error }));
    return { status: 'failed', error };
  }
}
