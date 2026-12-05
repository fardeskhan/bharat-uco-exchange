// The one API client for the web app. The access token lives only in memory (never localStorage); the refresh token is an
// HttpOnly cookie the browser can't read (§16.5, TM-T6). Refresh sends the double-submit CSRF token.
//
// Every request goes through send(): it adds auth, X-Org-Id and the Idempotency-Key, and on a 401 it refreshes once and
// retries with the SAME Idempotency-Key, so a retried write can never run twice. If the refresh fails, the registered
// unauthenticated handler runs (the session layer sends the user to sign in); pages don't handle 401 themselves.
//
// NEXT_PUBLIC_API_URL is inlined at build time. Without it the client falls back to the local API only when the page itself
// is served from localhost; a deployed build without it refuses to call anything instead of silently calling localhost.
const LOCAL_API = 'http://localhost:4000/api/v1';
const CONFIGURED_API = process.env.NEXT_PUBLIC_API_URL?.replace(/\/+$/, '');

export function apiBase(hostname: string | undefined = typeof window === 'undefined' ? undefined : window.location.hostname): string {
  if (CONFIGURED_API) return CONFIGURED_API;
  if (hostname === undefined || hostname === 'localhost' || hostname === '127.0.0.1') return LOCAL_API;
  throw new ApiError(0, 'WEB_MISCONFIGURED', 'This site is not configured with its API address (NEXT_PUBLIC_API_URL). Please contact Bharat UCO Exchange support.');
}

let accessToken: string | null = null;

type Listener = () => void;
const identityListeners = new Set<Listener>();
const unauthenticatedListeners = new Set<Listener>();

/** Sets the access token after sign-in, or clears it at sign-out. Either way the signed-in identity may have changed. */
export function setAccessToken(t: string | null): void {
  accessToken = t;
  for (const l of identityListeners) l();
}

/** Called when the signed-in identity changes (sign-in, sign-out). Token refreshes keep the identity and don't fire it. */
export function onIdentityChange(l: Listener): () => void {
  identityListeners.add(l);
  return () => { identityListeners.delete(l); };
}

/** Called when a request is unauthenticated and the refresh token can't fix it (expired or revoked session). */
export function onUnauthenticated(l: Listener): () => void {
  unauthenticatedListeners.add(l);
  return () => { unauthenticatedListeners.delete(l); };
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
  const items = list.map((x) => {
    if (typeof x === 'string') return x;
    const o = x as { message?: string; path?: string };
    return o.message ? `${o.path ? `${o.path}: ` : ''}${o.message}` : JSON.stringify(x);
  });
  return ` (${items.join('; ')})`;
}

/** A fresh Idempotency-Key. Keys are per user action (see useAction), not per HTTP attempt. */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

export interface RequestOptions extends RequestInit {
  /** Sent as X-Org-Id: the organization the caller acts for (§5.1). */
  orgId?: string;
  /** Send an Idempotency-Key. Pass the action's key to keep it stable across retries; `true` makes one for this call. */
  idempotencyKey?: string | true;
  /** Older form of `idempotencyKey: true` (still used by the console and onboarding pages). */
  idempotent?: boolean;
}

function csrfCookie(): string | undefined {
  if (typeof document === 'undefined') return undefined;
  return document.cookie.split('; ').find((c) => c.startsWith('ucoex_csrf='))?.split('=')[1];
}

// One refresh at a time. The refresh token rotates on use, so when a page fires several requests that all get 401 (for example
// right after a full page load, when the in-memory access token is gone), they must share a single refresh: a second, parallel
// refresh would present the already-rotated token and fail (UAT-D1, M4 Increment 2).
// 'limited': the API rate-limited the refresh (429, shared per-IP auth bucket). The session may be perfectly valid, so the caller gets
// the API's own 429 error instead of being sent to sign in (Phase 9 finding).
type RefreshResult = { kind: 'ok' } | { kind: 'failed' } | { kind: 'limited'; body: string };
let inflight: Promise<RefreshResult> | null = null;

async function refreshOnce(): Promise<RefreshResult> {
  const csrf = csrfCookie(); // read inside the lock: the previous holder may have rotated it
  if (!csrf) return { kind: 'failed' };
  const res = await fetch(`${apiBase()}/auth/refresh`, { method: 'POST', credentials: 'include', headers: { 'X-CSRF-Token': csrf } });
  if (res.status === 429) return { kind: 'limited', body: await res.text() };
  if (!res.ok) return { kind: 'failed' };
  accessToken = (await res.json()).access_token; // same identity: no identity-change event
  return { kind: 'ok' };
}

// The same applies across tabs (Phase 9 finding): two tabs loading at once each refreshed with the same cookie, the API rotated it for
// one and answered 401 SESSION_REVOKED to the other, which was sent to sign in although the session was fine. A Web Lock serialises
// refreshes across every tab and document of this origin; inside the lock the browser sends the current cookie. Browsers without
// Web Locks (and jsdom in tests) keep the per-page behaviour.
function refreshResult(): Promise<RefreshResult> {
  if (!inflight) {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    const run: Promise<RefreshResult> = locks ? locks.request('ucoex-auth-refresh', refreshOnce).then((r) => r) : refreshOnce();
    inflight = run
      .catch((): RefreshResult => ({ kind: 'failed' })).finally(() => { inflight = null; });
  }
  return inflight;
}

export async function refresh(): Promise<boolean> {
  return (await refreshResult()).kind === 'ok';
}

async function send(path: string, init: RequestOptions): Promise<Response> {
  const { orgId, idempotencyKey, idempotent, ...rest } = init;
  // Fixed once per call, so the retry after a refresh reuses it (the API replays instead of running the write twice).
  const key = idempotencyKey === true || (idempotent && !idempotencyKey) ? newIdempotencyKey() : idempotencyKey || undefined;
  const attempt = () => {
    const headers = new Headers(rest.headers);
    if (rest.body !== undefined && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`);
    if (orgId) headers.set('X-Org-Id', orgId);
    if (key) headers.set('Idempotency-Key', key);
    return fetch(`${apiBase()}${path}`, { ...rest, headers, credentials: 'include' });
  };
  let res = await attempt();
  if (res.status === 401 && !path.startsWith('/auth/')) {
    const r = await refreshResult();
    if (r.kind === 'limited') return new Response(r.body, { status: 429, headers: { 'Content-Type': 'application/json' } });
    if (r.kind === 'ok') res = await attempt();
    if (res.status === 401) for (const l of unauthenticatedListeners) l();
  }
  return res;
}

function toError(res: Response, body: unknown): ApiError {
  const e = ((body as { error?: Record<string, unknown> } | null)?.error ?? {}) as { code?: string; message?: string; request_id?: string; details?: unknown };
  return new ApiError(res.status, e.code ?? 'ERROR', e.message ?? 'Something went wrong.', e.request_id, e.details);
}

export async function api<T>(path: string, init: RequestOptions = {}): Promise<T> {
  const res = await send(path, init);
  const body = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw toError(res, body);
  return body as T;
}

/** JSON body helper for writes: api(path, { method: 'POST', ...json(body) }). */
export function json(body: unknown): { body: string } {
  return { body: JSON.stringify(body ?? {}) };
}

/** Authenticated download (e.g. CSV exports): same auth and refresh as api(), returns the body as a Blob. */
export async function apiBlob(path: string, init: RequestOptions = {}): Promise<Blob> {
  const res = await send(path, init);
  if (!res.ok) throw toError(res, await res.json().catch(() => null));
  return res.blob();
}

/** Downloads an authenticated file (PDF, CSV) to the user's device under `filename`. */
export async function saveFile(path: string, filename: string, init: RequestOptions = {}): Promise<void> {
  const url = URL.createObjectURL(await apiBlob(path, init));
  try {
    Object.assign(document.createElement('a'), { href: url, download: filename }).click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
