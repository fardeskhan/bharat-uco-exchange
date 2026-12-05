// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Badge, Breadcrumbs, ConfirmDialog, DataTable, Dialog, Field, Page, StatusBadge, Tabs, ToastProvider, TOAST_MS, statusOf, useToast } from '@/components/ds';
import { hasErrors, rules, validate } from '@/lib/validation';

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('Status vocabulary', () => {
  it('maps API statuses to one label and tone everywhere', () => {
    expect(statusOf('invoice', 'paid')).toEqual({ label: 'Paid', tone: 'success' });
    expect(statusOf('invoice', 'issued').tone).toBe('warning');
    expect(statusOf('deal', 'rejected').tone).toBe('danger');
    expect(statusOf('document', 'uploaded')).toEqual({ label: 'Uploaded — awaiting review', tone: 'info' });
  });
  it('shows an unknown status as text in the neutral tone instead of hiding it', () => {
    expect(statusOf('deal', 'some_new_state')).toEqual({ label: 'some new state', tone: 'neutral' });
  });
  it('StatusBadge renders the label with its tone; nothing for an empty status', () => {
    const { container } = render(<><StatusBadge domain="payment" status="verified" /><StatusBadge domain="payment" status={null} /><Badge tone="danger">overdue</Badge></>);
    expect(screen.getByText('Verified').getAttribute('data-tone')).toBe('success');
    expect(screen.getByText('overdue').getAttribute('data-tone')).toBe('danger');
    expect(container.querySelectorAll('.ds-badge')).toHaveLength(2);
  });
});

interface Row { id: string; name: string; amount: string }
const columns = [
  { key: 'name', header: 'Name', cell: (r: Row) => r.name },
  { key: 'amount', header: 'Amount', cell: (r: Row) => r.amount, align: 'right' as const },
  { key: 'act', header: '', srHeader: 'Actions', cell: () => <button type="button">Open</button> },
];

describe('DataTable', () => {
  it('first load: skeleton rows, aria-busy and an accessible loading text', () => {
    const { container } = render(<DataTable caption="Invoices" columns={columns} rows={undefined} rowKey={(r) => r.id} loading />);
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(container.querySelectorAll('.ds-skeleton').length).toBeGreaterThan(0);
    expect(screen.getByText('Loading…')).toBeTruthy();
  });
  it('rows: caption, scoped headers, right-aligned numbers, hidden header for the action column', () => {
    render(<DataTable caption="Invoices" columns={columns} rows={[{ id: 'a', name: 'INV-1', amount: '₹1,000.00' }]} rowKey={(r) => r.id} />);
    const table = screen.getByRole('table', { name: 'Invoices' });
    expect(within(table).getAllByRole('columnheader').map((h) => h.getAttribute('scope'))).toEqual(['col', 'col', 'col']);
    expect(screen.getByText('₹1,000.00').className).toContain('num');
    expect(screen.getByText('Actions').className).toBe('sr-only');
  });
  it('empty: an explanation instead of a blank grid', () => {
    render(<DataTable caption="Invoices" columns={columns} rows={[]} rowKey={(r) => r.id} empty={{ title: 'No invoices yet', body: 'Issued invoices appear here.' }} />);
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByText('No invoices yet')).toBeTruthy();
    expect(screen.getByText('Issued invoices appear here.')).toBeTruthy();
  });
  it('error: the API message inside the table as an alert, existing rows kept', () => {
    render(<DataTable caption="Invoices" columns={columns} rows={[{ id: 'a', name: 'INV-1', amount: '1' }]} rowKey={(r) => r.id} error="Could not load invoices." />);
    expect(screen.getByRole('alert').textContent).toBe('Could not load invoices.');
    expect(screen.getByText('INV-1')).toBeTruthy();
  });
});

describe('Field and validation', () => {
  it('links label, hint and error to the control', () => {
    render(<Field label="Mobile number" hint="10 digits" error="Enter a 10-digit Indian mobile number." required>{(p) => <input className="input" {...p} />}</Field>);
    const input = screen.getByLabelText(/Mobile number/);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-required')).toBe('true');
    const described = (input.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent);
    expect(described).toEqual(['10 digits', 'Enter a 10-digit Indian mobile number.']);
    expect(screen.getByRole('alert').textContent).toBe('Enter a 10-digit Indian mobile number.');
  });
  it('a valid field carries no error wiring', () => {
    render(<Field label="Name">{(p) => <input {...p} />}</Field>);
    const input = screen.getByLabelText('Name');
    expect(input.hasAttribute('aria-invalid')).toBe(false);
    expect(input.hasAttribute('aria-describedby')).toBe(false);
  });
  it('rules: first failing rule per field', () => {
    const errors = validate({ name: '', email: 'not-an-email', mobile: '+91 98765 43210', password: 'short' },
      { name: [rules.required('Full name')], email: [rules.required('Email'), rules.email()], mobile: [rules.indianMobile()],
        password: [rules.required('Password'), rules.minLength(10, 'Password')] });
    expect(errors).toEqual({ name: 'Full name is required.', email: 'Enter a valid email address.', password: 'Password must be at least 10 characters.' });
    expect(hasErrors(errors)).toBe(true);
    expect(validate({ mobile: '5876543210' }, { mobile: [rules.indianMobile()] })).toEqual({ mobile: 'Enter a 10-digit Indian mobile number.' });
    expect(hasErrors(validate({ mobile: '' }, { mobile: [rules.indianMobile()] }))).toBe(false);
  });
});

function DialogHarness({ busy = false }: { busy?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open dialog</button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Record payment" description="Amounts in rupees." busy={busy}
        footer={<><button type="button" onClick={() => setOpen(false)}>Cancel</button><button type="button">Save</button></>}>
        <input aria-label="Amount" />
      </Dialog>
    </>
  );
}

describe('Dialog', () => {
  it('opens labelled and modal, moves focus inside, traps Tab, closes on Escape and returns focus', async () => {
    const user = userEvent.setup();
    render(<DialogHarness />);
    const opener = screen.getByRole('button', { name: 'Open dialog' });
    await user.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'Record payment' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-describedby') && document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent).toBe('Amounts in rupees.');
    expect(document.activeElement).toBe(screen.getByLabelText('Amount'));
    await user.tab(); await user.tab(); await user.tab();
    expect(document.activeElement).toBe(screen.getByLabelText('Amount'));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
  it('while busy, Escape does not close it', async () => {
    const user = userEvent.setup();
    render(<DialogHarness busy />);
    await user.click(screen.getByRole('button', { name: 'Open dialog' }));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});

describe('ConfirmDialog', () => {
  it('stays open with the API error when the action fails, closes when it succeeds', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    let fail = true;
    const onConfirm = vi.fn(async () => { if (fail) throw new Error('This invoice was already paid.'); });
    render(<ConfirmDialog open onClose={onClose} onConfirm={onConfirm} title="Cancel invoice?" confirmLabel="Cancel invoice" tone="danger" />);
    await user.click(screen.getByRole('button', { name: 'Cancel invoice' }));
    expect(screen.getByRole('alert').textContent).toBe('This invoice was already paid.');
    expect(onClose).not.toHaveBeenCalled();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Cancel invoice' }));
    expect(onConfirm).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it('typeToConfirm keeps the action disabled until the word is typed', async () => {
    const user = userEvent.setup();
    render(<ConfirmDialog open onClose={() => undefined} onConfirm={() => undefined} title="Revoke verification?" confirmLabel="Revoke" typeToConfirm="REVOKE" />);
    const confirm = screen.getByRole('button', { name: 'Revoke' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await user.type(screen.getByRole('textbox'), 'REVOKE');
    expect(confirm.disabled).toBe(false);
  });
});

function TabsHarness() {
  const [v, setV] = useState<'a' | 'b' | 'c'>('a');
  return <Tabs label="Billing view" value={v} onChange={setV} items={[{ key: 'a', label: 'Obligations' }, { key: 'b', label: 'Invoices', count: 2 }, { key: 'c', label: 'Payments' }]}>Panel {v}</Tabs>;
}

describe('Tabs', () => {
  it('one tab stop, arrow keys / Home / End change the tab, the panel is labelled by the selected tab', async () => {
    const user = userEvent.setup();
    render(<TabsHarness />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);
    tabs[0].focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: /Invoices/ }).getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: /Invoices/ }));
    expect(screen.getByRole('tabpanel', { name: /Invoices/ }).textContent).toBe('Panel b');
    await user.keyboard('{End}');
    expect(screen.getByRole('tabpanel').textContent).toBe('Panel c');
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tabpanel').textContent).toBe('Panel a');
    await user.click(screen.getByRole('tab', { name: /Payments/ }));
    expect(screen.getByRole('tabpanel').textContent).toBe('Panel c');
  });
});

function ToastHarness() {
  const t = useToast();
  return <><button type="button" onClick={() => t.success('Invoice downloaded.')}>ok</button><button type="button" onClick={() => t.error('Download failed.')}>fail</button></>;
}

describe('Toasts', () => {
  it('success is polite and leaves on its own; errors are assertive and stay until dismissed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<ToastProvider><ToastHarness /></ToastProvider>);
    await user.click(screen.getByRole('button', { name: 'ok' }));
    await user.click(screen.getByRole('button', { name: 'fail' }));
    expect(screen.getByRole('status').textContent).toContain('Invoice downloaded.');
    expect(screen.getByRole('alert').textContent).toContain('Download failed.');
    act(() => { vi.advanceTimersByTime(TOAST_MS + 50); });
    expect(screen.getByRole('status').textContent).not.toContain('Invoice downloaded.');
    expect(screen.getByRole('alert').textContent).toContain('Download failed.');
    await user.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(screen.getByRole('alert').textContent).toBe('');
  });
  it('useToast outside a provider is a no-op, not a crash', async () => {
    const user = userEvent.setup();
    render(<ToastHarness />);
    await user.click(screen.getByRole('button', { name: 'ok' }));
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('Page frame', () => {
  it('breadcrumbs mark the current page; the page has one h1 with its description and actions', () => {
    render(<Page title="Commission & Billing" description="COSMY Group commission on your DealPasses" breadcrumbs={[{ label: 'Dashboard', href: '/dashboard' }, { label: 'Billing' }]}
      actions={<button type="button">Export</button>}><p>content</p></Page>);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Commission & Billing');
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toBeTruthy();
    expect(screen.getByText('Billing').getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Dashboard' }).getAttribute('href')).toBe('/dashboard');
    expect(screen.getByRole('button', { name: 'Export' })).toBeTruthy();
  });
  it('Breadcrumbs alone: earlier crumbs are links, the last is not', () => {
    render(<Breadcrumbs items={[{ label: 'Admin', href: '/admin' }, { label: 'Finance', href: '/admin?tab=finance' }, { label: 'Invoice INV-1' }]} />);
    expect(screen.getAllByRole('link').map((a) => a.textContent)).toEqual(['Admin', 'Finance']);
  });
});
