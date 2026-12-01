import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { http, startApp, TestCtx, uniqueEmail } from './helpers';

// Deployment behind a TLS reverse proxy (infrastructure/environments/mumbai): with TRUST_PROXY_HOPS=1 the per-IP auth rate limit
// (S-12, 10/min) applies to each client's own address from X-Forwarded-For, not to the proxy's address shared by everyone.

let ctx: TestCtx;
beforeAll(async () => { ctx = await startApp({ TRUST_PROXY_HOPS: '1' }); });
afterAll(async () => { await ctx.close(); });

const login = (xff: string) => http(ctx).post('/api/v1/auth/login').set('X-Forwarded-For', xff)
  .send({ email: uniqueEmail('proxy'), password: 'whatever-123456' });

describe('Client address behind one trusted proxy', () => {
  it('different clients keep separate rate-limit buckets; one client is still limited at 10/min', async () => {
    const toBoundary = 60_000 - (Date.now() % 60_000);
    if (toBoundary < 10_000) await new Promise((r) => setTimeout(r, toBoundary + 100)); // stay inside one fixed window
    const many = await Promise.all(Array.from({ length: 12 }, (_, i) => login(`203.0.113.${10 + i}`)));
    expect(many.every((r) => r.status === 401)).toBe(true); // 12 different clients: nobody is throttled
    const one: number[] = [];
    for (let i = 0; i < 11; i++) one.push((await login('198.51.100.7')).status);
    expect(one.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(one[10]).toBe(429);
  });
});
