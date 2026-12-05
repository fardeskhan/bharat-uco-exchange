// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveSiteDialog, EditSiteDialog, Site, siteChanges } from '../src/components/site-dialogs';
import { statusOf, useConfirm } from '../src/components/ds';
import { dealTerms } from '../src/lib/format';

// Phase 4 gap 2 (site edit/archive) and the login page's field validation. The API contract checked here is the strict
// partial SiteBody (PATCH /orgs/:orgId/sites/:siteId: only changed fields, no nulls) and DELETE as a soft archive.

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const SITE: Site = { id: 's1', name: 'Synthetic Kitchen', address: '12 Test Road, Pune', pincode: '411001', lat: '18.520400', lng: '73.856700',
  contact_name: 'Test Contact', contact_mobile: '+919812345607' };
const vals = (over: Partial<Record<string, string>> = {}) => ({ name: SITE.name, address: SITE.address, pincode: SITE.pincode, lat: SITE.lat!, lng: SITE.lng!,
  contact_name: SITE.contact_name!, contact_mobile: SITE.contact_mobile!, ...over });

describe('siteChanges', () => {
  it('sends only the fields that changed, trimmed', () => {
    expect(siteChanges(SITE, vals({ name: '  New Name ', pincode: '411002' }))).toEqual({ body: { name: 'New Name', pincode: '411002' }, errors: {} });
  });
  it('mirrors the API rules', () => {
    const { errors } = siteChanges(SITE, vals({ name: 'A', pincode: '011001', lat: '18', contact_mobile: '9812345607' }));
    expect(errors).toEqual({ name: 'Site name must be at least 2 characters.', pincode: 'Enter a 6-digit pincode.',
      lat: 'Enter the latitude in decimal degrees, e.g. 28.6139.', contact_mobile: 'Enter the mobile as +91 followed by 10 digits.' });
  });
  it('refuses to silently drop a cleared optional value', () => {
    expect(siteChanges(SITE, vals({ contact_name: '' })).errors.contact_name).toBe('This value cannot be removed, only changed.');
    const empty = { ...SITE, lat: null, lng: null };
    expect(siteChanges(empty, vals({ lat: '18.5', lng: '' })).errors.lng).toBe('Enter both latitude and longitude, or neither.');
  });
});

describe('EditSiteDialog', () => {
  it('validates, then sends only the changes and closes on success', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async () => undefined);
    const onClose = vi.fn();
    render(<EditSiteDialog site={SITE} onClose={onClose} onSave={onSave} />);
    expect(screen.getByRole('dialog', { name: 'Edit Synthetic Kitchen' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(screen.getByText('Nothing has changed.')).toBeTruthy();
    const pin = screen.getByLabelText(/Pincode/);
    await user.clear(pin);
    await user.type(pin, '12');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(pin.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(pin);
    await user.type(pin, '3456');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onSave).toHaveBeenCalledWith(SITE, { pincode: '123456' });
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps the dialog open and shows the API refusal', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<EditSiteDialog site={SITE} onClose={onClose} onSave={async () => { throw new Error('Only the owner can manage sites.'); }} />);
    const name = screen.getByLabelText(/Site name/);
    await user.type(name, ' 2');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Only the owner can manage sites.')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('ArchiveSiteDialog', () => {
  it('explains the consequence and archives on confirm', async () => {
    const user = userEvent.setup();
    const onArchive = vi.fn(async () => undefined);
    render(<ArchiveSiteDialog site={SITE} onClose={() => undefined} onArchive={onArchive} />);
    const dialog = screen.getByRole('dialog', { name: 'Archive Synthetic Kitchen?' });
    expect(dialog.textContent).toContain('Past collections from it keep their records');
    await user.click(screen.getByRole('button', { name: 'Archive site' }));
    expect(onArchive).toHaveBeenCalledWith(SITE);
  });
});

describe('useConfirm (replaces window.confirm / window.prompt)', () => {
  function Harness({ onResult }: { onResult: (v: unknown) => void }) {
    const { confirm, askReason, dialog } = useConfirm();
    return (<>
      {dialog}
      <button onClick={async () => onResult(await confirm({ title: 'Close this listing?', confirmLabel: 'Close listing', tone: 'danger' }))}>ask</button>
      <button onClick={async () => onResult(await askReason({ title: 'Cancel this pickup?', confirmLabel: 'Cancel pickup' }))}>reason</button>
    </>);
  }

  it('resolves true on confirm and false on Cancel or Escape, returning focus', async () => {
    const user = userEvent.setup();
    const onResult = vi.fn();
    render(<Harness onResult={onResult} />);
    const ask = screen.getByRole('button', { name: 'ask' });
    await user.click(ask);
    expect(screen.getByRole('dialog', { name: 'Close this listing?' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Close listing' }));
    expect(onResult).toHaveBeenLastCalledWith(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(ask);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onResult).toHaveBeenLastCalledWith(false);
    await user.click(ask);
    await user.keyboard('{Escape}');
    expect(onResult).toHaveBeenLastCalledWith(false);
    expect(document.activeElement).toBe(ask);
  });

  it('asks for a reason, rejects a short one in place, and resolves the trimmed text or null', async () => {
    const user = userEvent.setup();
    const onResult = vi.fn();
    render(<Harness onResult={onResult} />);
    await user.click(screen.getByRole('button', { name: 'reason' }));
    const box = screen.getByLabelText(/Reason/);
    await user.type(box, 'abc');
    await user.click(screen.getByRole('button', { name: 'Cancel pickup' }));
    expect(screen.getByText('Enter at least 5 characters.')).toBeTruthy();
    expect(onResult).not.toHaveBeenCalled();
    await user.type(box, ' defg  ');
    await user.click(screen.getByRole('button', { name: 'Cancel pickup' }));
    expect(onResult).toHaveBeenLastCalledWith('abc defg');
    await user.click(screen.getByRole('button', { name: 'reason' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onResult).toHaveBeenLastCalledWith(null);
  });
});

describe('Status vocabulary', () => {
  it('listing (offer) statuses have labels and tones like every other domain', () => {
    expect(statusOf('offer', 'published')).toEqual({ label: 'Published', tone: 'success' });
    expect(statusOf('offer', 'expired')).toEqual({ label: 'Expired', tone: 'danger' });
    expect(statusOf('collection', 'cancelled').tone).toBe('neutral');
  });
});

describe('DealPass terms line (Phase 5)', () => {
  it('reads as words, not field keys, and still shows unknown terms', () => {
    expect(dealTerms({ quality: { ffa_max_pct: '5.0', moisture_max_pct: '1.0' }, delivery: { incoterm: 'ex_works' } }))
      .toBe('FFA ≤ 5.0% · Moisture ≤ 1.0% · Ex works');
    expect(dealTerms({ delivery: { pickup_window: '2 days' } })).toBe('Pickup window: 2 days');
    expect(dealTerms({})).toBe('');
  });
});

describe('Login page validation', () => {
  it('shows field errors and sends nothing for an empty or malformed sign-in', async () => {
    const user = userEvent.setup();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { default: LoginPage } = await import('../src/app/login/page');
    render(<LoginPage />);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.getByText('Business email is required.')).toBeTruthy();
    expect(screen.getByText('Password is required.')).toBeTruthy();
    expect(document.activeElement?.getAttribute('name')).toBe('email');
    await user.type(screen.getByLabelText(/Business email/), 'not-an-email');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.getByText('Enter a valid email address.')).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Forgot password?' }).getAttribute('href')).toBe('/forgot-password');
  });
});
