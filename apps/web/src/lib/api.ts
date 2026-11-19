// Minimal API client. The access token lives only in memory (never localStorage); the refresh token is an
// HttpOnly cookie the browser can't read (§16.5, TM-T6). Refresh sends the double-submit CSRF token.
const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1';

let accessToken: string | null = null;
export function setAccessToken(t: string | null): void {
  accessToken = t;
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public requestId?: string, public details?: unknown) {
    super(message + describeDetails(details));
  }
}

/** UAT-06: show what the API says is missing (e.g. `{ missing: [...] }`) instead of a generic sentence. */
function describeDetails(details: unknown): string {
  if (!details || typeof details !== 'object') return '';
  const d = details as Record<string, unknown>;
  const list = Array.isArray(d.missing) ? d.missing : Array.isArray(d.problems) ? d.problems : Array.isArray(details) ? (details as unknown[]) : null;
  if (!list || list.length === 0) return '';
  const items = list.map((x) => (typeof x === 'string' ? x : (x as { message?: string; path?: string; code?: string }).message
    ? `${(x as { path?: string }).path ? `${(x as { path?: string }).path}: ` : ''}${(x as { message?: string }).message}` : JSON.stringify(x)));
  return ` (${items.join('; ')})`;
}

function csrfCookie(): string | undefined {
  return document.cookie.split('; ').find((c) => c.startsWith('ucoex_csrf='))?.split('=')[1];
}

async function raw(path: string, init: RequestInit & { orgId?: string; idempotent?: boolean } = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('Content-Type', 'application/json');
  if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`);
  if (init.orgId) headers.set('X-Org-Id', init.orgId);
  if (init.idempotent) headers.set('Idempotency-Key', crypto.randomUUID());
  return fetch(`${API}${path}`, { ...init, headers, credentials: 'include' });
}

// One refresh at a time. The refresh token rotates on use, so when a page fires several requests that all get 401 (for example
// right after a full page load, when the in-memory access token is gone), they must share a single refresh: a second, parallel
// refresh would present the already-rotated token and fail (UAT, M4 Increment 2).
let inflight: Promise<boolean> | null = null;

export async function refresh(): Promise<boolean> {
  if (!inflight) {
    inflight = (async () => {
      const csrf = csrfCookie();
      if (!csrf) return false;
      const res = await fetch(`${API}/auth/refresh`, { method: 'POST', credentials: 'include', headers: { 'X-CSRF-Token': csrf } });
      if (!res.ok) return false;
      setAccessToken((await res.json()).access_token);
      return true;
    })().finally(() => { inflight = null; });
  }
  return inflight;
}

/** Authenticated download (e.g. CSV exports): same auth and refresh as api(), returns the body as a Blob. */
export async function apiBlob(path: string, init: RequestInit & { orgId?: string } = {}): Promise<Blob> {
  let res = await raw(path, init);
  if (res.status === 401 && (await refresh())) res = await raw(path, init);
  if (!res.ok) {
    const e = (await res.json().catch(() => null))?.error ?? {};
    throw new ApiError(res.status, e.code ?? 'ERROR', e.message ?? 'Something went wrong.', e.request_id, e.details);
  }
  return res.blob();
}

export async function api<T>(path: string, init: RequestInit & { orgId?: string; idempotent?: boolean } = {}): Promise<T> {
  let res = await raw(path, init);
  if (res.status === 401 && !path.startsWith('/auth/') && (await refresh())) res = await raw(path, init);
  const body = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const e = body?.error ?? {};
    throw new ApiError(res.status, e.code ?? 'ERROR', e.message ?? 'Something went wrong.', e.request_id, e.details);
  }
  return body as T;
}
