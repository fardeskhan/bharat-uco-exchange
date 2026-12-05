import { afterEach, describe, expect, it, vi } from 'vitest';

// The API address: a deployed build must name its API (NEXT_PUBLIC_API_URL); only a page served from localhost may fall
// back to the local API. A misconfigured deployment fails with a clear error instead of calling localhost.

async function load(env: string | undefined) {
  vi.resetModules();
  if (env === undefined) delete process.env.NEXT_PUBLIC_API_URL;
  else process.env.NEXT_PUBLIC_API_URL = env;
  return import('../src/lib/api');
}

afterEach(() => {
  delete process.env.NEXT_PUBLIC_API_URL;
});

describe('apiBase', () => {
  it('uses NEXT_PUBLIC_API_URL when it is set (trailing slash removed)', async () => {
    const { apiBase } = await load('https://api.staging.example.in/api/v1/');
    expect(apiBase('app.example.in')).toBe('https://api.staging.example.in/api/v1');
  });

  it('falls back to the local API only on localhost', async () => {
    const { apiBase } = await load(undefined);
    expect(apiBase('localhost')).toBe('http://localhost:4000/api/v1');
    expect(apiBase('127.0.0.1')).toBe('http://localhost:4000/api/v1');
  });

  it('refuses to guess on a deployed host without configuration', async () => {
    const { apiBase } = await load(undefined);
    expect(() => apiBase('bharatucoex.vercel.app')).toThrow(/NEXT_PUBLIC_API_URL/);
  });
});
