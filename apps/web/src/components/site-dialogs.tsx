'use client';
import { FormEvent, useEffect, useState } from 'react';
import { errorMessage } from '@/lib/errors';
import { rules, validate } from '@/lib/validation';
import { ConfirmDialog, Dialog, Field } from '@/components/ds';

// Generator pickup sites: edit (PATCH /orgs/:orgId/sites/:siteId) and archive (DELETE, a soft archive: the site leaves the list
// and new pickups, while past collections keep their record). Gap 2 of the frontend audit.
//
// The API's site body is a strict partial update with no nulls, so an optional value (location, contact) can be changed but not
// removed. The form says so rather than pretending a cleared field was saved.

export interface Site { id: string; name: string; address: string; pincode: string; lat: string | null; lng: string | null;
  contact_name: string | null; contact_mobile: string | null }

type Key = 'name' | 'address' | 'pincode' | 'lat' | 'lng' | 'contact_name' | 'contact_mobile';
type Errors = Partial<Record<Key, string>>;

const COORD = /^-?\d{1,3}\.\d{1,6}$/; // the API's format: decimal degrees with 1–6 decimals
const SPEC = {
  name: [rules.required('Site name'), rules.minLength(2, 'Site name'), rules.maxLength(120, 'Site name')],
  address: [rules.required('Address'), rules.minLength(5, 'Address'), rules.maxLength(400, 'Address')],
  pincode: [rules.required('Pincode'), rules.pattern(/^[1-9]\d{5}$/, 'Enter a 6-digit pincode.')],
  lat: [rules.pattern(COORD, 'Enter the latitude in decimal degrees, e.g. 28.6139.')],
  lng: [rules.pattern(COORD, 'Enter the longitude in decimal degrees, e.g. 77.2090.')],
  contact_name: [rules.maxLength(120, 'Contact name')],
  contact_mobile: [rules.pattern(/^\+91[6-9]\d{9}$/, 'Enter the mobile as +91 followed by 10 digits.')],
};
const OPTIONAL: Key[] = ['lat', 'lng', 'contact_name', 'contact_mobile'];

/** The fields that changed, or field errors. An optional field that had a value cannot be emptied (the API keeps it). */
export function siteChanges(site: Site, values: Record<Key, string>): { body: Partial<Record<Key, string>>; errors: Errors } {
  const v = Object.fromEntries(Object.entries(values).map(([k, x]) => [k, x.trim()])) as Record<Key, string>;
  const errors: Errors = validate(v, SPEC);
  if (Boolean(v.lat) !== Boolean(v.lng) && !errors.lat && !errors.lng) errors[v.lat ? 'lng' : 'lat'] = 'Enter both latitude and longitude, or neither.';
  for (const k of OPTIONAL) if (!v[k] && site[k] && !errors[k]) errors[k] = 'This value cannot be removed, only changed.';
  const body: Partial<Record<Key, string>> = {};
  for (const k of Object.keys(SPEC) as Key[]) if (v[k] && v[k] !== (site[k] ?? '')) body[k] = v[k];
  return { body, errors };
}

export function EditSiteDialog({ site, onClose, onSave }: {
  site: Site | null;
  onClose: () => void;
  /** Sends the changed fields; throws the API error on failure. */
  onSave: (site: Site, body: Partial<Record<Key, string>>) => Promise<void>;
}) {
  const [errors, setErrors] = useState<Errors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setErrors({}); setError(null); setBusy(false); }, [site]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!site) return;
    const f = new FormData(e.currentTarget);
    const values = Object.fromEntries((Object.keys(SPEC) as Key[]).map((k) => [k, String(f.get(k) ?? '')])) as Record<Key, string>;
    const { body, errors: errs } = siteChanges(site, values);
    setErrors(errs);
    setError(null);
    const first = (Object.keys(SPEC) as Key[]).find((k) => errs[k]);
    if (first) { e.currentTarget.querySelector<HTMLElement>(`[name="${first}"]`)?.focus(); return; }
    if (Object.keys(body).length === 0) { setError('Nothing has changed.'); return; }
    setBusy(true);
    try { await onSave(site, body); onClose(); }
    catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  }

  const input = (k: Key, extra: Record<string, unknown> = {}) => (p: object) =>
    <input className="input" name={k} defaultValue={site?.[k] ?? ''} {...extra} {...p} />;

  return (
    <Dialog open={site !== null} onClose={onClose} busy={busy} size="lg" title={`Edit ${site?.name ?? 'site'}`}
      description="Changes apply to future pickups. Past collections keep the details they were recorded with.">
      {site && (
        <form onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2" aria-label="Edit site">
          <Field label="Site name" required error={errors.name}>{input('name', { maxLength: 120 })}</Field>
          <Field label="Pincode" required error={errors.pincode}>{input('pincode', { inputMode: 'numeric', maxLength: 6 })}</Field>
          <Field label="Address" required error={errors.address} className="sm:col-span-2">{input('address', { maxLength: 400 })}</Field>
          <Field label="Latitude" error={errors.lat}>{input('lat', { inputMode: 'decimal' })}</Field>
          <Field label="Longitude" error={errors.lng}>{input('lng', { inputMode: 'decimal' })}</Field>
          <Field label="Contact name" error={errors.contact_name}>{input('contact_name', { maxLength: 120 })}</Field>
          <Field label="Contact mobile" error={errors.contact_mobile} hint="+91 followed by 10 digits.">{input('contact_mobile', { inputMode: 'tel', maxLength: 13 })}</Field>
          {error && <p className="ds-field-error sm:col-span-2" role="alert">{error}</p>}
          <div className="flex justify-end gap-2 sm:col-span-2">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
            <button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
          </div>
        </form>)}
    </Dialog>
  );
}

export function ArchiveSiteDialog({ site, onClose, onArchive }: { site: Site | null; onClose: () => void; onArchive: (site: Site) => Promise<void> }) {
  return (
    <ConfirmDialog open={site !== null} onClose={onClose} tone="danger" confirmLabel="Archive site" title={`Archive ${site?.name ?? 'site'}?`}
      description="The site is removed from your list and can no longer be chosen for new pickups. Past collections from it keep their records. Archiving cannot be undone here; add the site again if you need it later."
      onConfirm={async () => {
        if (!site) return;
        try { await onArchive(site); } catch (e) { throw new Error(errorMessage(e)); }
      }} />
  );
}
