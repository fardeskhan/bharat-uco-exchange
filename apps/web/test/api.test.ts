import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The API client's auth and idempotency behaviour, against a stubbed fetch. Each test loads a fresh copy of the module
// (its token and in-flight refresh are module state).

type Call = { url: string; method: string; headers: Headers };
let calls: Call[];
let script: ((c: Call) => Response)[];

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

async function load() {
  vi.resetModules();
  return import('../src/lib/api');
}

beforeEach(() => {
  calls = [];
  script = [];
  vi.stubGlobal('document', { cookie: 'ucoex_csrf=csrf-token' });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const c = { url, method: init.method ?? 'GET', headers: new Headers(init.headers) };
    calls.push(c);
    const next = script.shift();
    if (!next) throw new Error(`unexpected fetch ${c.method} ${url}`);
    return next(c);
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('api client', () => {
  it('refreshes once on 401 and retries the write with the SAME Idempotency-Key', async () => {
    const { api } = await load();
    script = [
      () => jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Sign in' } }),
      () => jsonResponse(200, { access_token: 'fresh' }),
      () => jsonResponse(201, { deal_id: 'd1' }),
    ];
    const r = await api<{ deal_id: string }>('/deals', { method: 'POST', orgId: 'org-1', idempotencyKey: true, body: '{}' });
    expect(r.deal_id).toBe('d1');
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual(['POST /api/v1/deals', 'POST /api/v1/auth/refresh', 'POST /api/v1/deals']);
    const [first, refresh, retry] = calls;
    expect(first.headers.get('Idempotency-Key')).toBeTruthy();
    expect(retry.headers.get('Idempotency-Key')).toBe(first.headers.get('Idempotency-Key'));
    expect(refresh.headers.get('X-CSRF-Token')).toBe('csrf-token');
    expect(retry.headers.get('Authorization')).toBe('Bearer fresh');
    expect(retry.headers.get('X-Org-Id')).toBe('org-1');
  });

  it('uses the action key it is given, unchanged', async () => {
    const { api } = await load();
    script = [() => jsonResponse(200, {})];
    await api('/x', { method: 'POST', idempotencyKey: 'action-key-123' });
    expect(calls[0].headers.get('Idempotency-Key')).toBe('action-key-123');
  });

  it('sends no Idempotency-Key unless asked', async () => {
    const { api } = await load();
    script = [() => jsonResponse(200, [])];
    await api('/deals', { orgId: 'o' });
    expect(calls[0].headers.has('Idempotency-Key')).toBe(false);
  });

  it('parallel 401s share a single refresh (the refresh token rotates on use)', async () => {
    const { api } = await load();
    let refreshes = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
      const h = new Headers(init.headers);
      if (url.endsWith('/auth/refresh')) { refreshes++; await new Promise((r) => setTimeout(r, 5)); return jsonResponse(200, { access_token: 'fresh' }); }
      return h.get('Authorization') === 'Bearer fresh' ? jsonResponse(200, { ok: url }) : jsonResponse(401, { error: { code: 'UNAUTHENTICATED' } });
    }));
    const results = await Promise.all(['/a', '/b', '/c'].map((p) => api<{ ok: string }>(p)));
    expect(results).toHaveLength(3);
    expect(refreshes).toBe(1);
  });

  it('notifies the session when the refresh fails, and throws the 401', async () => {
    const { api, onUnauthenticated, ApiError } = await load();
    const seen = vi.fn();
    onUnauthenticated(seen);
    script = [() => jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Sign in' } }), () => jsonResponse(401, {})];
    await expect(api('/me')).rejects.toBeInstanceOf(ApiError);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('never refreshes for /auth/ calls (a wrong password is not an expired session)', async () => {
    const { api, onUnauthenticated } = await load();
    const seen = vi.fn();
    onUnauthenticated(seen);
    script = [() => jsonResponse(401, { error: { code: 'INVALID_CREDENTIALS', message: 'Wrong email or password.' } })];
    await expect(api('/auth/login', { method: 'POST', body: '{}' })).rejects.toThrow('Wrong email or password.');
    expect(calls).toHaveLength(1);
    expect(seen).not.toHaveBeenCalled();
  });

  it('sign-in and sign-out change the identity; a token refresh does not', async () => {
    const { api, setAccessToken, onIdentityChange } = await load();
    const changed = vi.fn();
    onIdentityChange(changed);
    setAccessToken('t1');
    setAccessToken(null);
    expect(changed).toHaveBeenCalledTimes(2);
    script = [() => jsonResponse(401, {}), () => jsonResponse(200, { access_token: 'fresh' }), () => jsonResponse(200, {})];
    await api('/me');
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('turns an API error body into ApiError with code, request id and details', async () => {
    const { api, ApiError } = await load();
    script = [() => jsonResponse(422, { error: { code: 'AGENT_NOT_ELIGIBLE', message: 'Not eligible.', request_id: 'req-1', details: { missing: ['agent'] } } })];
    const err = await api('/x').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe('AGENT_NOT_ELIGIBLE');
    expect(err.requestId).toBe('req-1');
    expect(err.message).toBe('Not eligible. (agent)');
  });
});
