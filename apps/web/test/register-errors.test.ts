import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/lib/api';
import { registerError } from '../src/lib/register-errors';

// Where the registration page shows a failure: the API's own message, next to the field it concerns, never a generic sentence.

const MOBILE_MSG = 'This mobile number is already registered. Please use a different mobile number or sign in to your existing account.';

describe('registerError', () => {
  it('a mobile number already registered is shown next to the mobile field, with the API message', () => {
    const r = registerError(new ApiError(409, 'MOBILE_ALREADY_EXISTS', MOBILE_MSG, 'req-9'));
    expect(r).toEqual({ field: 'mobile', message: MOBILE_MSG });
    expect(r.message).not.toMatch(/Something went wrong/);
  });

  it('another conflict or validation error is a form-level message with the request id for support', () => {
    expect(registerError(new ApiError(409, 'SOMETHING_ELSE', 'Not possible right now.', 'req-1')))
      .toEqual({ field: null, message: 'Not possible right now. (request req-1)' });
    expect(registerError(new ApiError(400, 'VALIDATION_FAILED', 'Check the highlighted fields.')))
      .toEqual({ field: null, message: 'Check the highlighted fields.' });
  });

  it('a network failure says so instead of "Something went wrong"', () => {
    expect(registerError(new TypeError('Failed to fetch')))
      .toEqual({ field: null, message: 'Could not reach the server. Check your connection and try again.' });
  });
});

describe('registration request outcomes (API client against a stubbed fetch)', () => {
  let respond: () => Response;
  beforeEach(() => {
    vi.stubGlobal('document', { cookie: '' });
    vi.stubGlobal('fetch', vi.fn(async () => respond()));
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  const register = async () => {
    vi.resetModules();
    const { api, json } = await import('../src/lib/api');
    const { registerError: map } = await import('../src/lib/register-errors');
    return api<{ message: string }>('/auth/register', { method: 'POST', ...json({ email: 'demo@example.test' }) })
      .then((r) => ({ ok: r.message }), (e) => ({ error: map(e) }));
  };

  it('409 MOBILE_ALREADY_EXISTS from the API → the mobile message beside the mobile field', async () => {
    respond = () => new Response(JSON.stringify({ error: { code: 'MOBILE_ALREADY_EXISTS', message: MOBILE_MSG, request_id: 'r1' } }),
      { status: 409, headers: { 'Content-Type': 'application/json' } });
    expect(await register()).toEqual({ error: { field: 'mobile', message: MOBILE_MSG } });
  });

  it('an email that is already registered is not an error: the generic answer moves the page to "Check your email"', async () => {
    const generic = 'If this email can be used, we have sent a verification link to it.';
    respond = () => new Response(JSON.stringify({ message: generic }), { status: 201, headers: { 'Content-Type': 'application/json' } });
    expect(await register()).toEqual({ ok: generic });
  });
});
