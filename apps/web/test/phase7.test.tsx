// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fieldProblem, useConfirm, type FormField } from '../src/components/ds';
import { actionLabel, payloadRows } from '../src/lib/admin-labels';
import { bpsOf, pctOf } from '../src/components/commission-rules';

// Phase 7: staff consoles. The browser pop-ups (window.prompt / confirm) are replaced by labelled dialog forms that validate before
// anything is sent; the remaining admin endpoints are wired. The API is mocked at the module boundary (synthetic data only).

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }), useParams: () => ({}) }));
const apiMock = vi.fn();
vi.mock('../src/lib/api', async (orig) => ({ ...(await orig<typeof import('../src/lib/api')>()), api: (...a: unknown[]) => apiMock(...a) }));
afterEach(() => { cleanup(); apiMock.mockReset(); push.mockReset(); });

describe('fieldProblem', () => {
  const f = (x: Partial<FormField>): FormField => ({ name: 'x', label: 'X', ...x });
  it('requires a value unless optional', () => {
    expect(fieldProblem(f({}), '', {})).toBe('Please fill this in.');
    expect(fieldProblem(f({ optional: true }), '', {})).toBeNull();
  });
  it('requiredIf decides on the other values', () => {
    const live = f({ requiredIf: (all) => all.kind === 'live' });
    expect(fieldProblem(live, '', { kind: 'live' })).toBe('Please fill this in.');
    expect(fieldProblem(live, '', { kind: 'test' })).toBeNull();
  });
  it('checks length, pattern, then the custom rule', () => {
    expect(fieldProblem(f({ minLength: 5 }), 'abc', {})).toBe('Enter at least 5 characters.');
    expect(fieldProblem(f({ maxLength: 2 }), 'abc', {})).toBe('Enter at most 2 characters.');
    expect(fieldProblem(f({ pattern: /^\d+$/, patternMessage: 'Digits only.' }), 'a1', {})).toBe('Digits only.');
    expect(fieldProblem(f({ check: (v) => (Number(v) > 10 ? 'At most 10.' : null) }), '11', {})).toBe('At most 10.');
    expect(fieldProblem(f({ minLength: 2, check: () => null }), 'ok', {})).toBeNull();
  });
});

function Harness({ fields }: { fields: FormField[] }) {
  const { askForm, dialog } = useConfirm();
  const [out, setOut] = useState('');
  return (<>
    <button onClick={async () => setOut(JSON.stringify(await askForm({ title: 'Synthetic form', confirmLabel: 'Save', fields })))}>Open</button>
    <output aria-label="result">{out}</output>
    {dialog}
  </>);
}

describe('askForm', () => {
  const fields: FormField[] = [{ name: 'title', label: 'Module title', maxLength: 200 }, { name: 'reason', label: 'Reason', kind: 'textarea', minLength: 5 }];
  it('blocks an invalid submit, shows the message on the field, and resolves trimmed values', async () => {
    const user = userEvent.setup();
    render(<Harness fields={fields} />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getAllByText('Please fill this in.')).toHaveLength(2);
    expect(document.activeElement).toBe(within(dialog).getByLabelText(/Module title/));
    await user.type(within(dialog).getByLabelText(/Module title/), '  Collection basics  ');
    await user.type(within(dialog).getByLabelText(/Reason/), 'abc');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText('Enter at least 5 characters.')).toBeTruthy();
    await user.type(within(dialog).getByLabelText(/Reason/), 'def');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByLabelText('result').textContent).toBe(JSON.stringify({ title: 'Collection basics', reason: 'abcdef' })));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('resolves null when cancelled', async () => {
    const user = userEvent.setup();
    render(<Harness fields={fields} />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByLabelText('result').textContent).toBe('null'));
  });
});

describe('labels', () => {
  it('names maker-checker actions and payloads in words', () => {
    expect(actionLabel('commission.write_off_reverse')).toBe('Commission: write off reverse');
    expect(actionLabel('org.revoke_verification')).toBe('Org: revoke verification');
    const rows = payloadRows({ org_id: '01a1f2eb-58a4-7bd2-b703-90f9cdc53fb8', amount_paise: '12500', value: true, note: null });
    expect(rows).toEqual([['Org id', '01a1f2eb…'], ['Amount (paise)', '12500'], ['Value', 'true']]);
  });
  it('converts rates between percent and basis points', () => {
    expect(pctOf(150)).toBe('1.5%');
    expect(pctOf(200)).toBe('2%');
    expect(pctOf(1825)).toBe('18.25%');
    expect(bpsOf('1.5')).toBe(150);
    expect(bpsOf('18.25')).toBe(1825);
  });
});

describe('Commission rules (gap 5)', () => {
  it('a live rule needs both validation references; a test rule is proposed without them', async () => {
    const posts: unknown[] = [];
    apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      if (init?.method === 'POST') { posts.push({ path, body: JSON.parse(init.body!) }); return { id: 'a1', status: 'pending' }; }
      return [];
    });
    const user = userEvent.setup();
    const { CommissionRules } = await import('../src/components/commission-rules');
    render(<CommissionRules orgs={[['o1', 'Synthetic Buyer Pvt Ltd']]} />);
    expect(await screen.findByText(/No commission rules yet/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Propose a rule…' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Rate/), '1.5');
    await user.type(within(dialog).getByLabelText(/^Reason/), 'Synthetic local rule for testing');
    await user.click(within(dialog).getByRole('button', { name: 'Propose rule' }));
    expect(within(dialog).getAllByText('Please fill this in.')).toHaveLength(2); // live: commercial + CA references
    expect(posts).toHaveLength(0);
    await user.selectOptions(within(dialog).getByLabelText(/^Kind/), 'test');
    await user.click(within(dialog).getByRole('button', { name: 'Propose rule' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    const { path, body } = posts[0] as { path: string; body: Record<string, unknown> };
    expect(path).toBe('/admin/commission/rules');
    expect(body).toMatchObject({ side: 'seller', scope: 'default', org_id: null, rate_bps: 150, gst_rate_bps: 1800, test_only: true,
      commercial_validation_ref: null, ca_validation_ref: null, supersedes_rule_id: null, reason: 'Synthetic local rule for testing' });
    expect(String(body.effective_from)).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00\+05:30$/);
    expect(await screen.findByText(/becomes active when a checker approves it/)).toBeTruthy();
  });
});

describe('Finance reversals (gap 6)', () => {
  it('lists an applied payment from the staff invoice view and proposes reversing it', async () => {
    const posts: { path: string; body: Record<string, unknown> }[] = [];
    const INVOICE = { id: 'i1', org_id: 'o1', status: 'partially_paid', number: '2026-27/00001', invoice_date: '2026-12-01', due_date: '2026-12-31', overdue: false,
      total_paise: '118000', outstanding_paise: '18000', external_ref: 'SYN-1', lines: [{ id: 'l1', obligation_id: 'ob1', deal_code: 'DP-SYNTH01', side: 'seller',
        kind: 'primary', status: 'active', amount_paise: '100000', gst_paise: '18000', outstanding_paise: '18000',
        allocations: [{ id: 'al1', kind: 'apply', payment_id: 'p1', amount_paise: '100000', at: '2026-12-02T10:00:00Z', reversed: false },
          { id: 'al0', kind: 'apply', payment_id: 'p1', amount_paise: '500', at: '2026-12-01T10:00:00Z', reversed: true }], writeoffs: [] }] };
    apiMock.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      if (init?.method === 'POST') { posts.push({ path, body: JSON.parse(init.body ?? '{}') }); return {}; }
      if (path === '/admin/commission/invoices') return [INVOICE];
      if (path === '/admin/commission/payments') return [{ id: 'p1', payer_org_id: 'o1', amount_paise: '100000', received_on: '2026-12-02', method: 'neft',
        bank_reference: 'UTRSYNTH01', status: 'verified', unallocated_paise: '0', recorded_by: 'u2' }];
      if (path === '/admin/commission/reconciliation') return { ok: true, obligations: 0, r1_failures: [], r2_failures: [], r3_failures: [], r5_failures: [], r4: { difference: '0' } };
      return [];
    });
    const user = userEvent.setup();
    const { FinanceConsole } = await import('../src/components/finance-console');
    render(<FinanceConsole userId="u1" />);
    await user.click(within(screen.getByRole('group', { name: 'Finance view' })).getByRole('button', { name: 'Invoices' }));
    const section = (await screen.findByText('Applied payments and write-offs')).closest('section')!;
    await waitFor(() => expect(within(section).getByText('UTRSYNTH01')).toBeTruthy());
    expect(within(section).getAllByRole('button', { name: 'Reverse…' })).toHaveLength(1); // the already-reversed allocation is not offered
    await user.click(within(section).getByRole('button', { name: 'Reverse…' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Reversal reason/), 'Applied to the wrong line');
    await user.click(within(dialog).getByRole('button', { name: 'Propose reversal' }));
    await waitFor(() => expect(posts).toEqual([{ path: '/admin/commission/allocations/al1/reverse', body: { reason: 'Applied to the wrong line' } }]));
  });
});

describe('Admin console', () => {
  const ACTION = { id: 'act-1', action_type: 'org.revoke_verification', target_type: 'organization', target_id: null, reason: 'Synthetic reason',
    status: 'pending', maker_id: 'u2', payload: { org_id: '01a1f2eb-58a4-7bd2-b703-90f9cdc53fb8' }, awaiting_director: false };
  function staffApi(posts: { path: string; body: Record<string, unknown> }[]) {
    return async (path: string, init?: { method?: string; body?: string }) => {
      if (init?.method === 'POST') { posts.push({ path, body: JSON.parse(init.body ?? '{}') }); return {}; }
      if (path === '/me') return { id: 'u1', name: 'Synthetic Staff', platform_roles: ['compliance'], session_mfa_verified: true };
      if (path === '/admin/me') return { user_id: 'u1', roles: ['compliance'], permissions: ['ops:read', 'verify:org'] };
      if (path === '/admin/actions') return [ACTION];
      return [];
    };
  }
  it('takes roles from /admin/me and shows a readable approval payload', async () => {
    apiMock.mockImplementation(staffApi([]));
    const user = userEvent.setup();
    const { default: Admin } = await import('../src/app/admin/page');
    render(<Admin />);
    expect(await screen.findByText(/Synthetic Staff \(Compliance\)/)).toBeTruthy();
    expect(apiMock).toHaveBeenCalledWith('/admin/me');
    await user.click(screen.getByRole('tab', { name: 'Approvals' }));
    expect(await screen.findByText('Org: revoke verification')).toBeTruthy();
    expect(screen.getByText('01a1f2eb…')).toBeTruthy();
    expect(screen.queryByText(/"org_id"/)).toBeNull(); // no raw JSON
  });
  it('rejecting an approval asks for the reason in a dialog and sends the password and code read from the form', async () => {
    const posts: { path: string; body: Record<string, unknown> }[] = [];
    apiMock.mockImplementation(staffApi(posts));
    const prompt = vi.spyOn(window, 'prompt');
    const user = userEvent.setup();
    const { default: Admin } = await import('../src/app/admin/page');
    render(<Admin />);
    await user.click(await screen.findByRole('tab', { name: 'Approvals' }));
    await screen.findByText('Org: revoke verification');
    await user.type(screen.getByLabelText('Password'), 'synthetic-pass');
    await user.type(screen.getByLabelText('Authenticator code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Reject' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Rejection reason/), 'Evidence is missing');
    await user.click(within(dialog).getByRole('button', { name: 'Reject action' }));
    await waitFor(() => expect(posts).toEqual([{ path: '/admin/actions/act-1/reject',
      body: { reason: 'Evidence is missing', password: 'synthetic-pass', totp_code: '123456' } }]));
    expect(prompt).not.toHaveBeenCalled();
  });
});
