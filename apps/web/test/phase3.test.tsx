// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Phase 3: MFA recovery-code regeneration (gap 1) and the public site's phone menu. The API is a stubbed fetch: these tests
// check what the UI sends and how it shows each answer, against the real contract (POST /auth/mfa/recovery-codes, StepUpBody).

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
let respond: (c: Call) => Response;
const jsonRes = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  calls = [];
  vi.resetModules();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const c = { url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    return respond(c);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function loadRegen() {
  const { RegenerateRecoveryCodes } = await import('../src/components/recovery-codes');
  return RegenerateRecoveryCodes;
}

describe('Regenerate MFA recovery codes (POST /auth/mfa/recovery-codes)', () => {
  it('validates the step-up fields before calling the API', async () => {
    const user = userEvent.setup();
    const Regen = await loadRegen();
    render(<Regen />);
    await user.click(screen.getByRole('button', { name: 'Generate new recovery codes' }));
    expect(screen.getByRole('dialog', { name: 'Generate new recovery codes' })).toBeTruthy();
    await user.type(screen.getByLabelText(/Authenticator code/), '12ab');
    await user.click(screen.getByRole('button', { name: 'Generate codes' }));
    expect(calls).toHaveLength(0);
    expect(screen.getByText('Password is required.')).toBeTruthy();
    expect(screen.getByText('Enter the 6-digit code from your authenticator app.')).toBeTruthy();
  });

  it('a refused step-up shows the API message in the dialog and issues nothing', async () => {
    const user = userEvent.setup();
    respond = () => jsonRes(401, { error: { code: 'REAUTH_FAILED', message: 'The password or code is not correct.' } });
    const Regen = await loadRegen();
    render(<Regen />);
    await user.click(screen.getByRole('button', { name: 'Generate new recovery codes' }));
    await user.type(screen.getByLabelText(/Password/), 'synthetic-password');
    await user.type(screen.getByLabelText(/Authenticator code/), '123456');
    await user.click(screen.getByRole('button', { name: 'Generate codes' }));
    expect(calls[0]).toMatchObject({ method: 'POST', body: { password: 'synthetic-password', totp_code: '123456' } });
    expect(calls[0].url).toMatch(/\/auth\/mfa\/recovery-codes$/);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('The password or code is not correct.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'New recovery codes' })).toBeNull();
  });

  it('on success the new codes are shown once, with copy, download and a clear dismissal', async () => {
    const user = userEvent.setup();
    respond = () => jsonRes(200, { recovery_codes: ['AAAA-1111', 'BBBB-2222'] });
    const Regen = await loadRegen();
    render(<Regen />);
    await user.click(screen.getByRole('button', { name: 'Generate new recovery codes' }));
    await user.type(screen.getByLabelText(/Password/), 'synthetic-password');
    await user.type(screen.getByLabelText(/Authenticator code/), '654321');
    await user.click(screen.getByRole('button', { name: 'Generate codes' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    const panel = screen.getByRole('region', { name: 'New recovery codes' });
    expect(panel.textContent).toContain('AAAA-1111');
    expect(panel.textContent).toContain('will not be shown again');
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Download .txt' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'I have saved them' }));
    expect(screen.queryByText('AAAA-1111')).toBeNull();
    expect(screen.getByRole('button', { name: 'Generate new recovery codes' })).toBeTruthy();
  });
});

describe('Public site menu on phones', () => {
  it('the menu button opens the section links; choosing one or Escape closes it and returns focus', async () => {
    const user = userEvent.setup();
    const { LandingNav } = await import('../src/components/landing-nav');
    render(<LandingNav items={[['How it Works', '#how-it-works'], ['Academy', '#academy']]} actions={<a href="/login">Login</a>} />);
    expect(screen.getByRole('link', { name: 'Login' })).toBeTruthy();
    const button = screen.getByRole('button', { name: 'Menu' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    await user.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const menu = document.getElementById('landing-menu')!;
    expect([...menu.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['#how-it-works', '#academy']);
    await user.keyboard('{Escape}');
    expect(document.getElementById('landing-menu')).toBeNull();
    expect(document.activeElement).toBe(button);
    await user.click(button);
    await user.click(document.getElementById('landing-menu')!.querySelector('a')!);
    expect(document.getElementById('landing-menu')).toBeNull();
  });
});
