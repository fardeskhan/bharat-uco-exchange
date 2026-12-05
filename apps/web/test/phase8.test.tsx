// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Phase 8 (integration): found in the browser smoke test — a Super Admin saw Aggregator applications, Fraud flags and Disputes tabs that the
// API refuses for that role. Tabs now follow the live permissions from GET /admin/me. Synthetic data only; the API is mocked at the boundary.

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), useParams: () => ({}) }));
const apiMock = vi.fn();
vi.mock('../src/lib/api', async (orig) => ({ ...(await orig<typeof import('../src/lib/api')>()), api: (...a: unknown[]) => apiMock(...a) }));
afterEach(() => { cleanup(); apiMock.mockReset(); });

function staff(roles: string[], permissions: string[]) {
  return async (path: string) => {
    if (path === '/me') return { id: 'u1', name: 'Synthetic Staff', platform_roles: roles, session_mfa_verified: true };
    if (path === '/admin/me') return { user_id: 'u1', roles, permissions };
    return [];
  };
}
const tabs = async () => (await screen.findAllByRole('tab')).map((t) => t.textContent);

describe('Admin console tabs follow permissions', () => {
  it('a Super Admin without review, fraud or dispute permissions sees no tab the API would refuse, and starts on Approvals', async () => {
    apiMock.mockImplementation(staff(['super_admin'], ['ops:read', 'reports:read', 'audit:read', 'finance:commission']));
    const { default: Admin } = await import('../src/app/admin/page');
    render(<Admin />);
    expect(await tabs()).toEqual(['KYC & Verification', 'Approvals', 'Dispatch queue', 'Lots', 'Finance', 'Reports', 'Audit log']);
  });
  it('without ops:read the console opens on Approvals instead of a refused queue', async () => {
    const base = staff(['finance'], ['finance:commission']);
    const { ApiError } = await import('../src/lib/api');
    // The API refuses the organisation list without ops:read; the KPI row shows '—' for it, and no page-level refusal may appear.
    apiMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/admin/orgs')) throw new ApiError(403, 'FORBIDDEN', 'You are not allowed to perform this action.', 'req-p8');
      return base(path);
    });
    const { default: Admin } = await import('../src/app/admin/page');
    render(<Admin />);
    expect(await tabs()).toEqual(['Approvals', 'Finance', 'Academy']);
    expect(screen.getByRole('tab', { name: 'Approvals' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(await screen.findByText(/Nothing for you to decide/)).toBeTruthy();
  });
  it('Compliance with every console permission sees the full set', async () => {
    apiMock.mockImplementation(staff(['compliance'], ['ops:read', 'aggregator:review', 'compliance:fraud', 'dispute:resolve', 'reports:read', 'audit:read']));
    const { default: Admin } = await import('../src/app/admin/page');
    render(<Admin />);
    expect(await tabs()).toEqual(['KYC & Verification', 'Aggregator applications', 'Approvals', 'Dispatch queue', 'Lots', 'Fraud flags', 'Disputes',
      'Reports', 'Audit log', 'Academy']);
  });
});
