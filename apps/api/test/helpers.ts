import { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@ucoex/database';
import { authenticator } from 'otplib';
import * as crypto from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { loadConfig } from '../src/platform/config';
import { MailService } from '../src/platform/mail.service';
import { testDbUrls, testEnv } from './env';

export interface TestCtx {
  app: INestApplication;
  mail: MailService;
  owner: PrismaClient; // schema owner: test setup only (e.g. granting staff roles, simulating time)
  appDb: PrismaClient; // restricted app role: used to prove DB-level controls
  close: () => Promise<void>;
}

export async function startApp(overrides: Record<string, string> = {}): Promise<TestCtx> {
  for (const [k, v] of Object.entries({ ...testEnv(), ...overrides })) process.env[k] = v;
  const config = loadConfig();
  const app = await createApp(config);
  await app.init();
  const { ownerUrl, appUrl } = testDbUrls();
  const owner = new PrismaClient({ datasources: { db: { url: ownerUrl } } });
  const appDb = new PrismaClient({ datasources: { db: { url: appUrl } } });
  return {
    app,
    mail: app.get(MailService),
    owner,
    appDb,
    close: async () => {
      await owner.$disconnect();
      await appDb.$disconnect();
      await app.close();
    },
  };
}

/** A fresh client IP per call keeps the per-IP auth limit from interfering between tests. */
export function ip(): string {
  return `10.${rnd(255)}.${rnd(255)}.${rnd(255)}`;
}
function rnd(n: number): number {
  return crypto.randomInt(1, n);
}

export function uniqueEmail(prefix = 'user'): string {
  return `${prefix}.${crypto.randomBytes(5).toString('hex')}@example.test`;
}

export const PASSWORD = 'correct-horse-battery-9';

export interface Session {
  userId: string;
  email: string;
  token: string;
  cookies: string[];
  csrf: string;
}

export function http(ctx: TestCtx) {
  return request(ctx.app.getHttpServer());
}

export function cookieValue(cookies: string[], name: string): string | undefined {
  const c = cookies.find((x) => x.startsWith(`${name}=`));
  return c?.split(';')[0].slice(name.length + 1);
}

export async function register(ctx: TestCtx, email = uniqueEmail(), verify = true): Promise<string> {
  const res = await http(ctx).post('/api/v1/auth/register').set('x-test-client-ip', ip())
    .send({ email, password: PASSWORD, name: 'Synthetic Tester', consents: [{ purpose: 'platform_terms', notice_version: 'test-1' }] });
  if (res.status !== 201) throw new Error(`register failed ${res.status} ${JSON.stringify(res.body)}`);
  if (verify) {
    const token = ctx.mail.lastTo(email, 'verify_email')!.data.token;
    const v = await http(ctx).post('/api/v1/auth/verify-email').set('x-test-client-ip', ip()).send({ token });
    if (v.status !== 200) throw new Error(`verify failed ${v.status}`);
  }
  return email;
}

export async function login(ctx: TestCtx, email: string, password = PASSWORD): Promise<Session> {
  const res = await http(ctx).post('/api/v1/auth/login').set('x-test-client-ip', ip()).send({ email, password });
  if (res.status !== 200 || !res.body.access_token) throw new Error(`login failed ${res.status} ${JSON.stringify(res.body)}`);
  const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
  return { userId: res.body.user.id, email, token: res.body.access_token, cookies, csrf: cookieValue(cookies, 'ucoex_csrf')! };
}

export async function newUser(ctx: TestCtx, prefix = 'user'): Promise<Session> {
  const email = await register(ctx, uniqueEmail(prefix));
  return login(ctx, email);
}

let panCounter = 0;
/** Synthetic PAN in a reserved test pattern (ZZ... prefix), never a real identifier. */
export function syntheticPan(): string {
  panCounter++;
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXY';
  const x = letters[crypto.randomInt(0, letters.length)];
  return `ZZ${x}${letters[crypto.randomInt(0, letters.length)]}P${String(panCounter + crypto.randomInt(0, 9000)).padStart(4, '0').slice(-4)}Z`;
}

export async function createOrg(ctx: TestCtx, s: Session, orgType: 'generator' | 'aggregator' | 'buyer', extra: Record<string, unknown> = {}) {
  const res = await http(ctx).post('/api/v1/orgs').set('Authorization', `Bearer ${s.token}`)
    .set('Idempotency-Key', crypto.randomUUID())
    .send({ org_type: orgType, legal_name: `Synthetic ${orgType} ${crypto.randomBytes(3).toString('hex')}`, pan: syntheticPan(),
      pincode: '431001', district: 'Chhatrapati Sambhajinagar', state: 'Maharashtra', ...extra });
  if (res.status !== 201) throw new Error(`create org failed ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { id: string };
}

export async function grantStaffRole(ctx: TestCtx, userId: string, role: string): Promise<void> {
  const r = await ctx.owner.role.findUniqueOrThrow({ where: { code: role } });
  await ctx.owner.platformStaffRole.create({ data: { userId, roleId: r.id } });
}

export async function enrolTotp(ctx: TestCtx, s: Session): Promise<string> {
  const setup = await http(ctx).post('/api/v1/auth/mfa/setup').set('Authorization', `Bearer ${s.token}`);
  const secret = setup.body.secret as string;
  const en = await http(ctx).post('/api/v1/auth/mfa/enable').set('Authorization', `Bearer ${s.token}`)
    .send({ code: authenticator.generate(secret) });
  if (en.status !== 200) throw new Error(`mfa enable failed ${en.status} ${JSON.stringify(en.body)}`);
  return secret;
}
