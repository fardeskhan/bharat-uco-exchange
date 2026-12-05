// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { statusOf } from '../src/components/ds';

// Phase 6: paid Academy checkout fails closed (§8.4), and the Academy statuses join the shared status vocabulary.
// The API is mocked at the module boundary; ApiError and json stay real so the page sees the same error type it gets in production.

const push = vi.fn();
vi.mock('next/navigation', () => ({ useParams: () => ({ slug: 'synthetic-paid' }), useRouter: () => ({ push }) }));
const apiMock = vi.fn();
vi.mock('../src/lib/api', async (orig) => ({ ...(await orig<typeof import('../src/lib/api')>()), api: (...a: unknown[]) => apiMock(...a) }));
afterEach(() => { cleanup(); apiMock.mockReset(); push.mockReset(); });

const COURSE = { id: 'c1', slug: 'synthetic-paid', title: 'Synthetic paid course', summary: 'Test only', syllabus: '', price_paise: '50000',
  gst_mode: 'inclusive', wording: '', outline: [], terms: { id: 't1', version: 1, body: 'Terms', counsel_approved: true },
  refund_policy: { id: 'r1', version: 1, body: 'Refunds', counsel_approved: true } };

describe('Paid checkout fails closed', () => {
  it('shows the unavailable state, not a raw error, when the gateway is not activated', async () => {
    const { ApiError } = await import('../src/lib/api');
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/academy/courses/synthetic-paid') return COURSE;
      throw new ApiError(503, 'PAYMENTS_UNAVAILABLE', 'Paid enrolment is not open yet (the Academy payment gateway is not activated).', 'req-1');
    });
    const user = userEvent.setup();
    const { default: CoursePage } = await import('../src/app/academy/[slug]/page');
    render(<CoursePage />);
    const pay = await screen.findByRole('button', { name: 'Enrol and pay' });
    expect((pay as HTMLButtonElement).disabled).toBe(true); // no pre-ticked acceptance
    await user.click(screen.getByRole('checkbox'));
    await user.click(pay);
    const state = await screen.findByRole('status');
    expect(state.textContent).toContain('Online payment is not available');
    expect(state.textContent).toContain('Nothing has been charged');
    expect(screen.queryByText(/request req-1/)).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });

  it('a free course enrols and opens the learner page', async () => {
    apiMock.mockImplementation(async (path: string) => path === '/academy/courses/synthetic-paid' ? { ...COURSE, price_paise: '0' }
      : { enrollment_id: 'e1', status: 'active', payment: null });
    const user = userEvent.setup();
    const { default: CoursePage } = await import('../src/app/academy/[slug]/page');
    render(<CoursePage />);
    await user.click(await screen.findByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Enrol' }));
    expect(push).toHaveBeenCalledWith('/academy/learn/e1');
  });
});

describe('Academy status vocabulary', () => {
  it('enrolments and certificates have labels and tones', () => {
    expect(statusOf('enrollment', 'pending_payment')).toEqual({ label: 'Awaiting payment', tone: 'warning' });
    expect(statusOf('enrollment', 'completed').tone).toBe('success');
    expect(statusOf('certificate', 'revoked')).toEqual({ label: 'Revoked', tone: 'danger' });
  });
});
