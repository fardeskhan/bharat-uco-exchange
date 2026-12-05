import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';

// Environment guard (planning/architecture.md §7): production is refused until an approved change adds it,
// because CORP-04 (provider verification) and G2 are not met.
const ALLOWED_ENVS = ['local', 'test', 'staging'] as const;

const schema = z.object({
  APP_ENV: z.enum(ALLOWED_ENVS, {
    error: () => `APP_ENV must be one of ${ALLOWED_ENVS.join(', ')} (production is not authorised: G2 not met)`,
  }),
  API_PORT: z.coerce.number().int().default(4000),
  WEB_ORIGIN: z.string().default('http://localhost:3000'),
  DATABASE_URL: z.string().min(1),
  FIELD_ENCRYPTION_KEY: z.string().min(40, 'FIELD_ENCRYPTION_KEY must be 32 random bytes, base64'),
  IDENTIFIER_HASH_PEPPER: z.string().min(40, 'IDENTIFIER_HASH_PEPPER must be 32 random bytes, base64'),
  JWT_PRIVATE_KEY_PEM: z.string().optional().default(''),
  JWT_PUBLIC_KEY_PEM: z.string().optional().default(''),
  // E-mail: "capture" keeps messages in memory (local and tests; nothing is delivered). "resend" delivers through the Resend
  // HTTP API via the notifications outbox. "smtp" was accepted before but never had a transport (messages were silently
  // dropped), so it is refused with an explicit message instead of pretending to deliver.
  MAIL_MODE: z.enum(['capture', 'resend'], {
    error: () => 'MAIL_MODE must be capture or resend ("smtp" has no transport and is not supported)',
  }).default('capture'),
  // Staging demo aid (explicit opt-in): with MAIL_MODE=capture and APP_ENV=staging, the e-mail verification and password-reset
  // links are written to the server log, because a capture-mode staging deployment delivers no e-mail. Refused in every other
  // environment (production above all) and with any other mail mode. Nothing else from a captured message is logged.
  MAIL_CAPTURE_LOG_LINKS: z.enum(['true', 'false'], { error: () => 'MAIL_CAPTURE_LOG_LINKS must be true or false' }).default('false'),
  MAIL_FROM: z.string().default('no-reply@bharatucoex.local'),
  MAIL_REPLY_TO: z.string().optional().default(''),
  RESEND_API_KEY: z.string().optional().default(''),
  RESEND_API_URL: z.string().url().default('https://api.resend.com'),
  // Mobile OTP (P1 brought forward; TM-I4, TM-T11). "capture": codes are kept in memory (local and tests only; elsewhere the
  // OTP endpoints answer 503 because nothing would be delivered). "msg91": SMS through MSG91's Flow API with a DLT-approved
  // template. Credentials stay on the API.
  SMS_MODE: z.enum(['capture', 'msg91']).default('capture'),
  MSG91_AUTH_KEY: z.string().optional().default(''),
  MSG91_TEMPLATE_ID: z.string().optional().default(''),
  MSG91_OTP_VAR: z.string().regex(/^[A-Za-z0-9_]{1,30}$/).default('otp'),
  MSG91_API_URL: z.string().url().default('https://control.msg91.com/api/v5/flow'),
  OTP_TTL_SECONDS: z.coerce.number().int().min(60).max(900).default(300),
  OTP_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
  OTP_RESEND_COOLDOWN_SECONDS: z.coerce.number().int().min(30).max(600).default(60),
  OTP_MAX_PER_NUMBER_PER_HOUR: z.coerce.number().int().min(1).max(20).default(5),
  OTP_MAX_PER_NUMBER_PER_DAY: z.coerce.number().int().min(1).max(50).default(10),
  OTP_MAX_PER_IP_PER_HOUR: z.coerce.number().int().min(1).max(200).default(20),
  OTP_CAPTCHA_AFTER: z.coerce.number().int().min(0).max(10).default(2), // TM-T11: CAPTCHA after 2 attempts
  // Cloudflare Turnstile (TM-T11 CAPTCHA). Without the secret, requests past OTP_CAPTCHA_AFTER are refused (fail closed).
  TURNSTILE_SECRET_KEY: z.string().optional().default(''),
  TURNSTILE_VERIFY_URL: z.string().url().default('https://challenges.cloudflare.com/turnstile/v0/siteverify'),
  // Private object storage (S3 API). Local: SeaweedFS in Docker. Production: the provider's Mumbai storage (B23, CORP-04).
  S3_ENDPOINT: z.string().default('http://localhost:58333'),
  S3_REGION: z.string().default('ap-south-1'),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  S3_BUCKET_PREFIX: z.string().regex(/^[a-z0-9-]{3,40}$/).default('ucoex-local'),
  S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).default('true'),
  // "Production configuration" (G-01, A-05): verification requires a counsel-confirmed checklist. Mandatory outside local/test.
  ENFORCE_COUNSEL_CONFIRMATION: z.enum(['true', 'false']).default('false'),
  // Release B Academy payments (B21, §7.1). "off": paid checkout is refused (free courses still enrol). "capture": a local gateway
  // simulator with real HMAC signatures (local and tests only). "razorpay": the Razorpay API with a dedicated Academy account; live
  // keys are refused until B21 merchant activation and G3 (live use is BLOCKED).
  ACADEMY_GATEWAY_MODE: z.enum(['off', 'capture', 'razorpay']).default('off'),
  ACADEMY_GATEWAY_KEY_ID: z.string().optional().default(''),
  ACADEMY_GATEWAY_KEY_SECRET: z.string().optional().default(''),
  ACADEMY_GATEWAY_WEBHOOK_SECRET: z.string().optional().default(''),
  RAZORPAY_API_URL: z.string().url().default('https://api.razorpay.com/v1'),
  // Academy checkout requires counsel-approved course terms and refund policy (§8.4, G3-L1). Only local and test may bypass it.
  ACADEMY_ALLOW_UNAPPROVED_TERMS: z.enum(['true', 'false']).default('false'),
  // Reverse proxies in front of the API (TLS proxy, load balancer). 0 = the socket address is the client (local, tests). Behind one
  // proxy set 1, so rate limits and audit use the client's address from X-Forwarded-For and not the proxy's (all clients would
  // otherwise share one rate-limit bucket). Never more than the real number of hops: extra hops let clients spoof their address.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(3).default(0),
  RATE_LIMIT_AUTH_PER_MIN: z.coerce.number().int().positive().default(10),
  // D6 (5 Dec 2026): session renewal (POST /auth/refresh) has its own bucket, so page loads and tabs behind one office IP don't use up
  // the sign-in limit (and the other way round). Also limited per session family, so one stolen cookie can't renew without bound.
  RATE_LIMIT_REFRESH_PER_MIN: z.coerce.number().int().positive().default(30),
  RATE_LIMIT_REFRESH_PER_SESSION_PER_MIN: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_USER_PER_MIN: z.coerce.number().int().positive().default(300),
});

export type AppConfig = z.infer<typeof schema>;

/** "Name <local@domain>" or "local@domain". */
const MAIL_FROM_RE = /^(?:[^<>@\r\n]{1,80} <[^<>@\s]+@[^<>@\s]+\.[A-Za-z]{2,}>|[^<>@\s]+@[^<>@\s]+\.[A-Za-z]{2,})$/;

/** The public web origin used in e-mail links: the first entry of WEB_ORIGIN, without a trailing slash. */
export function webBaseUrl(config: Pick<AppConfig, 'WEB_ORIGIN'>): string {
  return config.WEB_ORIGIN.split(',')[0]!.trim().replace(/\/+$/, '');
}

function loadDotEnv(): void {
  const candidates = [path.resolve(process.cwd(), '.env'), path.resolve(__dirname, '../../../../.env')];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
    }
    return;
  }
}

export function loadConfig(overrides: Partial<Record<keyof AppConfig, string>> = {}): AppConfig {
  loadDotEnv();
  const raw: Record<string, string | undefined> = { ...process.env, ...overrides };
  // Checked before the schema so the refusal names this setting even if production is ever added to ALLOWED_ENVS.
  if (raw['MAIL_CAPTURE_LOG_LINKS'] === 'true' && raw['APP_ENV'] === 'production') {
    throw new Error('Invalid configuration: MAIL_CAPTURE_LOG_LINKS is refused in production (it writes sign-in links to the log)');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${msg}`);
  }
  if ((parsed.data.APP_ENV === 'staging') && (!parsed.data.JWT_PRIVATE_KEY_PEM || !parsed.data.JWT_PUBLIC_KEY_PEM)) {
    throw new Error('Invalid configuration: staging requires JWT keys from the secret manager');
  }
  if (parsed.data.MAIL_MODE === 'resend') {
    if (!/^re_[A-Za-z0-9_]{8,}$/.test(parsed.data.RESEND_API_KEY)) {
      throw new Error('Invalid configuration: MAIL_MODE=resend requires RESEND_API_KEY (from the secret manager, never the web app)');
    }
    if (!MAIL_FROM_RE.test(parsed.data.MAIL_FROM) || /\.(local|test|invalid|example)>?$/i.test(parsed.data.MAIL_FROM)) {
      throw new Error('Invalid configuration: MAIL_MODE=resend requires MAIL_FROM on a domain verified in Resend, e.g. "Bharat UCO Exchange <no-reply@mail.example.in>"');
    }
    if (parsed.data.APP_ENV !== 'test' && !parsed.data.RESEND_API_URL.startsWith('https://')) {
      throw new Error('Invalid configuration: RESEND_API_URL must use https outside tests');
    }
  }
  if (parsed.data.SMS_MODE === 'msg91') {
    if (parsed.data.MSG91_AUTH_KEY.length < 10 || !/^[A-Za-z0-9]{10,40}$/.test(parsed.data.MSG91_TEMPLATE_ID)) {
      throw new Error('Invalid configuration: SMS_MODE=msg91 requires MSG91_AUTH_KEY and MSG91_TEMPLATE_ID (a DLT-approved OTP template)');
    }
    if (parsed.data.APP_ENV !== 'test' && !parsed.data.MSG91_API_URL.startsWith('https://')) {
      throw new Error('Invalid configuration: MSG91_API_URL must use https outside tests');
    }
  }
  if (parsed.data.APP_ENV !== 'test' && !parsed.data.TURNSTILE_VERIFY_URL.startsWith('https://')) {
    throw new Error('Invalid configuration: TURNSTILE_VERIFY_URL must use https outside tests');
  }
  const g = parsed.data;
  if (g.MAIL_CAPTURE_LOG_LINKS === 'true' && (g.APP_ENV !== 'staging' || g.MAIL_MODE !== 'capture')) {
    throw new Error('Invalid configuration: MAIL_CAPTURE_LOG_LINKS=true is allowed only with APP_ENV=staging and MAIL_MODE=capture');
  }
  if (g.ACADEMY_GATEWAY_MODE === 'capture' && g.APP_ENV === 'staging') {
    throw new Error('Invalid configuration: ACADEMY_GATEWAY_MODE=capture is a simulator for local and tests only');
  }
  if (g.ACADEMY_GATEWAY_MODE !== 'off' && (g.ACADEMY_GATEWAY_KEY_SECRET.length < 16 || g.ACADEMY_GATEWAY_WEBHOOK_SECRET.length < 16 || !g.ACADEMY_GATEWAY_KEY_ID)) {
    throw new Error('Invalid configuration: an Academy gateway needs ACADEMY_GATEWAY_KEY_ID, ACADEMY_GATEWAY_KEY_SECRET and ACADEMY_GATEWAY_WEBHOOK_SECRET (dedicated Academy account)');
  }
  if (g.ACADEMY_GATEWAY_MODE === 'razorpay') {
    if (/^rzp_live_/.test(g.ACADEMY_GATEWAY_KEY_ID)) {
      throw new Error('Invalid configuration: live Razorpay keys are refused — B21 merchant activation and G3 are not complete (live use is BLOCKED)');
    }
    if (!g.RAZORPAY_API_URL.startsWith('https://')) throw new Error('Invalid configuration: RAZORPAY_API_URL must use https');
  }
  if (g.ACADEMY_ALLOW_UNAPPROVED_TERMS === 'true' && g.APP_ENV === 'staging') {
    throw new Error('Invalid configuration: staging may not bypass counsel-approved Academy terms (ACADEMY_ALLOW_UNAPPROVED_TERMS)');
  }
  if (parsed.data.APP_ENV === 'staging' && parsed.data.ENFORCE_COUNSEL_CONFIRMATION !== 'true') {
    throw new Error('Invalid configuration: staging must enforce counsel-confirmed checklists (ENFORCE_COUNSEL_CONFIRMATION=true)');
  }
  return parsed.data;
}

export const APP_CONFIG = Symbol('APP_CONFIG');
