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
  MAIL_FROM: z.string().default('no-reply@bharatucoex.local'),
  MAIL_REPLY_TO: z.string().optional().default(''),
  RESEND_API_KEY: z.string().optional().default(''),
  RESEND_API_URL: z.string().url().default('https://api.resend.com'),
  // Private object storage (S3 API). Local: SeaweedFS in Docker. Production: the provider's Mumbai storage (B23, CORP-04).
  S3_ENDPOINT: z.string().default('http://localhost:58333'),
  S3_REGION: z.string().default('ap-south-1'),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  S3_BUCKET_PREFIX: z.string().regex(/^[a-z0-9-]{3,40}$/).default('ucoex-local'),
  S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).default('true'),
  // "Production configuration" (G-01, A-05): verification requires a counsel-confirmed checklist. Mandatory outside local/test.
  ENFORCE_COUNSEL_CONFIRMATION: z.enum(['true', 'false']).default('false'),
  RATE_LIMIT_AUTH_PER_MIN: z.coerce.number().int().positive().default(10),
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
  const parsed = schema.safeParse({ ...process.env, ...overrides });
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
  if (parsed.data.APP_ENV === 'staging' && parsed.data.ENFORCE_COUNSEL_CONFIRMATION !== 'true') {
    throw new Error('Invalid configuration: staging must enforce counsel-confirmed checklists (ENFORCE_COUNSEL_CONFIRMATION=true)');
  }
  return parsed.data;
}

export const APP_CONFIG = Symbol('APP_CONFIG');
