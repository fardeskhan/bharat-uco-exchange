import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from './config';

const VERIFY_TIMEOUT_MS = 5_000;

/**
 * Cloudflare Turnstile server-side check (TM-T11: a CAPTCHA after 2 OTP attempts). Fails closed: no secret configured, a
 * network error or an unexpected answer all count as "not passed". The token is single-use at Cloudflare.
 */
@Injectable()
export class CaptchaService {
  private readonly log = new Logger('Captcha');

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  configured(): boolean {
    return this.config.TURNSTILE_SECRET_KEY.length > 0;
  }

  async verify(token: string | undefined, ip: string): Promise<boolean> {
    if (!this.configured() || !token || token.length > 2048) return false;
    const form = new URLSearchParams({ secret: this.config.TURNSTILE_SECRET_KEY, response: token, remoteip: ip });
    try {
      const res = await fetch(this.config.TURNSTILE_VERIFY_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS) });
      const json = (await res.json()) as { success?: unknown };
      return res.ok && json.success === true;
    } catch (e) {
      this.log.warn(JSON.stringify({ event: 'captcha.verify_error', error: (e as Error).name }));
      return false;
    }
  }
}
