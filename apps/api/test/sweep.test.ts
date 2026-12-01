import * as crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bearer, createOrg, http, newUser, startApp, TestCtx } from './helpers';

// Automated authorization sweep over EVERY registered route (S-01, S-04, TM-T1). New routes are covered automatically:
// a route that is accidentally public, cross-tenant-readable, or open to participants on /admin fails this suite.

let ctx: TestCtx;
interface RouteDef { method: string; path: string }
let routes: RouteDef[] = [];

const EXPECTED_PUBLIC = new Set([
  'POST /api/v1/auth/register',
  'POST /api/v1/auth/verify-email',
  'POST /api/v1/auth/login',
  'POST /api/v1/auth/mfa/verify',
  'POST /api/v1/auth/refresh',
  'POST /api/v1/auth/password/forgot',
  'POST /api/v1/auth/password/reset',
  'GET /api/v1/auth/health',
  'POST /api/v1/auth/otp/request', // mobile OTP sign-in: generic answer, per-number/IP limits, CAPTCHA (TM-T11)
  'POST /api/v1/auth/otp/verify',
  'GET /api/v1/health', // liveness
  'GET /api/v1/health/ready', // readiness: database check, no secrets
  'GET /api/v1/academy/courses', // Release B public catalogue (§13.4): published courses only
  'GET /api/v1/academy/courses/:slug',
  'GET /api/v1/public/certificates/verify/:code', // §8.2: name, course, date, status only; 30/min/IP
  'POST /api/v1/academy-payments/webhook', // §8.4: gateway webhook, HMAC over the raw body with the webhook secret
]);

function collectRoutes(): RouteDef[] {
  const express = ctx.app.getHttpAdapter().getInstance() as { router?: { stack: unknown[] }; _router?: { stack: unknown[] } };
  const stack = (express.router ?? express._router)!.stack as { route?: { path: string; methods: Record<string, boolean> } }[];
  const out: RouteDef[] = [];
  for (const layer of stack) {
    if (!layer.route) continue;
    for (const m of Object.keys(layer.route.methods)) out.push({ method: m.toUpperCase(), path: layer.route.path });
  }
  return out;
}

function fill(path: string, orgId: string): string {
  return path.replace(':orgId', orgId).replace(/:[a-zA-Z]+/g, () => crypto.randomUUID());
}

function call(method: string, url: string) {
  const agent = http(ctx);
  switch (method) {
    case 'GET': return agent.get(url);
    case 'POST': return agent.post(url).send({});
    case 'PATCH': return agent.patch(url).send({});
    case 'PUT': return agent.put(url).send({});
    case 'DELETE': return agent.delete(url);
    default: throw new Error(method);
  }
}

beforeAll(async () => {
  ctx = await startApp({ RATE_LIMIT_AUTH_PER_MIN: '10000' });
  routes = collectRoutes();
});
afterAll(async () => { await ctx.close(); });

describe('Authorization sweep over every API route', () => {
  it('discovers the full route table', () => {
    expect(routes.length).toBeGreaterThan(30);
  });

  it('every route except the documented public auth endpoints requires authentication (401 without a token)', async () => {
    const open: string[] = [];
    for (const r of routes) {
      const res = await call(r.method, fill(r.path, crypto.randomUUID())).set('x-test-client-ip', `172.16.${crypto.randomInt(1, 250)}.${crypto.randomInt(1, 250)}`);
      if (res.status !== 401) open.push(`${r.method} ${r.path}`);
    }
    // No route outside the documented public list may answer without authentication.
    expect(open.filter((r) => !EXPECTED_PUBLIC.has(r))).toEqual([]);
    // Every documented public route except refresh answered; refresh is public but needs its HttpOnly cookie (→ 401 without it).
    expect([...EXPECTED_PUBLIC].filter((r) => !open.includes(r))).toEqual(['POST /api/v1/auth/refresh']);
  });

  it('S-01: every org-scoped route returns 404 to a member of another org (path or header pointing at the victim)', async () => {
    const victim = await newUser(ctx, 'victim');
    const attacker = await newUser(ctx, 'attacker');
    const orgA = await createOrg(ctx, victim, 'aggregator');
    const orgB = await createOrg(ctx, attacker, 'aggregator');
    // Participant org-scoped routes. /admin routes that take an :orgId are staff-only and covered by S-04 below.
    const scoped = routes.filter((r) => r.path.includes(':orgId') && !r.path.startsWith('/api/v1/admin'));
    expect(scoped.length).toBeGreaterThan(5);
    const leaks: string[] = [];
    for (const r of scoped) {
      for (const header of [orgA.id, orgB.id]) {
        const res = await call(r.method, fill(r.path, orgA.id)).set(bearer(attacker)).set('X-Org-Id', header)
          .set('Idempotency-Key', crypto.randomUUID());
        if (res.status !== 404) leaks.push(`${r.method} ${r.path} [X-Org-Id=${header === orgA.id ? 'victim' : 'own'}] → ${res.status}`);
      }
    }
    expect(leaks).toEqual([]);
  });

  it('org-scoped routes without an :orgId path param still refuse a foreign X-Org-Id (404)', async () => {
    const victim = await newUser(ctx, 'victim2');
    const attacker = await newUser(ctx, 'attacker2');
    const orgA = await createOrg(ctx, victim, 'generator');
    const headerScoped = routes.filter((r) => ['/api/v1/files', '/api/v1/aggregator-applications', '/api/v1/collections', '/api/v1/settlements',
      '/api/v1/lots', '/api/v1/storage-locations', '/api/v1/offers', '/api/v1/marketplace', '/api/v1/deals', '/api/v1/commission']
      .some((p) => r.path.startsWith(p)));
    expect(headerScoped.filter((r) => r.path.startsWith('/api/v1/collections')).length).toBeGreaterThan(10);
    expect(headerScoped.length).toBeGreaterThan(0);
    for (const r of headerScoped) {
      const res = await call(r.method, fill(r.path, orgA.id)).set(bearer(attacker)).set('X-Org-Id', orgA.id);
      expect(res.status, `${r.method} ${r.path}`).toBe(404);
    }
  });

  it('S-04: every /admin route refuses an authenticated participant (403)', async () => {
    const participant = await newUser(ctx, 'participant');
    const admin = routes.filter((r) => r.path.startsWith('/api/v1/admin'));
    expect(admin.length).toBeGreaterThan(10);
    const open: string[] = [];
    for (const r of admin) {
      const res = await call(r.method, fill(r.path, crypto.randomUUID())).set(bearer(participant));
      if (res.status !== 403) open.push(`${r.method} ${r.path} → ${res.status}`);
    }
    expect(open).toEqual([]);
  });
});
