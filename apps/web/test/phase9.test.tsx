// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Phase 9 (responsive, accessibility, performance) regressions. Synthetic data only; the API is stubbed at fetch.

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Token refresh across tabs', () => {
  it('two tabs refreshing at once take turns under one Web Lock, and the second presents the rotated cookie', async () => {
    // A minimal Web Locks: requests for the same name run one after another.
    let tail: Promise<unknown> = Promise.resolve();
    const names: string[] = [];
    const locks = { request: (name: string, fn: () => Promise<unknown>) => { names.push(name); const run = tail.then(fn); tail = run.catch(() => undefined); return run; } };
    vi.stubGlobal('navigator', { ...navigator, locks });
    // The browser cookie jar both tabs share: each refresh rotates the CSRF cookie (and the refresh cookie with it).
    let csrf = 'csrf-1';
    Object.defineProperty(document, 'cookie', { configurable: true, get: () => `ucoex_csrf=${csrf}` });
    const seen: string[] = [];
    let open = 0;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit = {}) => {
      const presented = new Headers(init.headers).get('X-CSRF-Token')!;
      seen.push(presented);
      expect(++open).toBe(1); // never two refreshes in flight
      await new Promise((r) => setTimeout(r, 5));
      open--;
      if (presented !== csrf) return new Response('{"error":{"code":"SESSION_REVOKED"}}', { status: 401 });
      csrf = `csrf-${Number(csrf.split('-')[1]) + 1}`;
      return new Response(JSON.stringify({ access_token: `t-${csrf}` }), { status: 200 });
    }));
    vi.resetModules();
    const tabA = await import('../src/lib/api');
    vi.resetModules();
    const tabB = await import('../src/lib/api'); // a separate module instance: its own in-page de-duplication, like another tab
    expect(await Promise.all([tabA.refresh(), tabB.refresh()])).toEqual([true, true]);
    expect(seen).toEqual(['csrf-1', 'csrf-2']);
    expect(names).toEqual(['ucoex-auth-refresh', 'ucoex-auth-refresh']);
  });
});

describe('Rate-limited refresh', () => {
  it('a 429 on refresh keeps the user signed in and surfaces the API error instead of sending them to sign in', async () => {
    vi.stubGlobal('navigator', { ...navigator, locks: undefined });
    Object.defineProperty(document, 'cookie', { configurable: true, get: () => 'ucoex_csrf=csrf-1' });
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(url);
      if (url.endsWith('/auth/refresh')) return new Response('{"error":{"code":"RATE_LIMITED","message":"Too many requests."}}', { status: 429 });
      return new Response('{"error":{"code":"UNAUTHENTICATED"}}', { status: 401 });
    }));
    vi.resetModules();
    const client = await import('../src/lib/api');
    const signedOut = vi.fn();
    client.onUnauthenticated(signedOut);
    const err = await client.api('/me').catch((e) => e);
    expect(err).toBeInstanceOf(client.ApiError);
    expect(err.status).toBe(429);
    expect(err.code).toBe('RATE_LIMITED');
    expect(signedOut).not.toHaveBeenCalled();
    expect(calls.filter((u) => u.endsWith('/me'))).toHaveLength(1); // no retry without a new token
  });

  it('a refused refresh (401) still sends the user to sign in', async () => {
    vi.stubGlobal('navigator', { ...navigator, locks: undefined });
    Object.defineProperty(document, 'cookie', { configurable: true, get: () => 'ucoex_csrf=csrf-1' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":{"code":"SESSION_REVOKED"}}', { status: 401 })));
    vi.resetModules();
    const client = await import('../src/lib/api');
    const signedOut = vi.fn();
    client.onUnauthenticated(signedOut);
    await client.api('/me').catch(() => undefined);
    expect(signedOut).toHaveBeenCalledTimes(1);
  });
});
describe('Landmarks', () => {
  it('the landing page puts its content in a main landmark', async () => {
    vi.doMock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
    const { default: Landing } = await import('../src/app/page');
    render(<Landing />);
    expect(screen.getByRole('main')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
  });
});
