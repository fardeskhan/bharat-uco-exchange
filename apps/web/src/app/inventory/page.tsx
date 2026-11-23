'use client';
import { FormEvent, Suspense, useCallback, useState } from 'react';
import Link from 'next/link';
import { api, json } from '@/lib/api';
import { ClientError } from '@/lib/errors';
import { formatDate, formatDateTime, formatRupees, humanize, isZeroQty, KG_PATTERN, parseKg, parseRupees, RUPEE_PATTERN } from '@/lib/format';
import { label, LOT_STATUS } from '@/lib/labels';
import { can } from '@/lib/permissions';
import { DOCUMENT_ACCEPT, filesIn, requireFiles, uploadFiles } from '@/lib/upload';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { orgHref, useOrgSelection } from '@/lib/use-org';
import { Alerts, OrgGate, OrgPicker, PageHeader, SectionError } from '@/components/ui';

// M3 inventory (v3.2 §4.2, §10.3, §11.11, §11.12, §13.7) for aggregator owners and staff (inventory:manage): storage, lots,
// receipts of generator-confirmed collections, adjustments (≤ P-08 applied and flagged, above it sent to a COSMY checker),
// quarantine / release / close, movement history, provenance, and offers (offer:manage).

interface Storage { id: string; name: string; pincode: string; ownership: string; capacity_kg: string | null; archived_at: string | null }
interface Lot {
  id: string; lot_code: string; storage_location: string; status: string; uco_grade: string | null; qty_received: string; qty_returned_in: string;
  qty_reserved: string; qty_sold: string; qty_adjusted: string; qty_available: string; quarantined_by_kind: string | null; quarantine_reason: string | null;
  pending_adjustments?: { admin_action_id: string; status: string; payload: { direction: string; qty_kg: string } }[];
}
interface Movement { id: string; type: string; qty_kg: string; collection_record_id: string | null; reason: string | null; admin_action_id: string | null; at: string }
interface Prov { movement_id: string; type: string; qty_kg: string; generator_org: string | null; site: { name: string; pincode: string } | null; collected_at: string | null }
interface Receivable { record_id: string; qty_kg: string; site: string; generator_org: string; confirmed_at: string }
interface Offer { id: string; lot_code?: string; qty_offered: string; indicative_price_paise_per_kg: string; status: string; valid_until: string }

function text(f: FormData, k: string): string {
  return String(f.get(k) ?? '').trim();
}

function Inventory() {
  const { session, orgs, org, select, loading } = useOrgSelection('inventory');
  const orgId = org?.org_id;
  const mayOffer = can(org, 'offer:manage');
  const [filter, setFilter] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const o = { orgId };

  const storageLoader = useCallback(() => api<Storage[]>('/storage-locations', { orgId }), [orgId]);
  const lotsLoader = useCallback(() => api<Lot[]>(`/lots${filter ? `?status=${filter}` : ''}`, { orgId }), [orgId, filter]);
  const receivableLoader = useCallback(() => api<Receivable[]>('/lots/receivable-records', { orgId }), [orgId]);
  const offersLoader = useCallback(() => api<Offer[]>('/offers', { orgId }), [orgId]);
  const lotLoader = useCallback(async () => {
    const [lot, movements, provenance] = await Promise.all([api<Lot>(`/lots/${openId}`, { orgId }), api<Movement[]>(`/lots/${openId}/movements`, { orgId }),
      api<Prov[]>(`/lots/${openId}/provenance`, { orgId })]);
    return { lot, movements, provenance };
  }, [orgId, openId]);

  const storage = useLoad(orgId ? storageLoader : null);
  const lots = useLoad(orgId ? lotsLoader : null);
  const receivable = useLoad(orgId ? receivableLoader : null);
  const offers = useLoad(orgId && mayOffer ? offersLoader : null);
  const open = useLoad(orgId && openId ? lotLoader : null);

  const reloadAll = useCallback(async () => {
    await Promise.all([storage.reload(), lots.reload(), receivable.reload(), offers.reload(), open.reload()]);
  }, [storage, lots, receivable, offers, open]);
  const { busy, error, notice, run, setError } = useAction(reloadAll);

  const post = <T = Record<string, unknown>,>(path: string, body: unknown = {}, idempotencyKey?: string) =>
    api<T>(path, { method: 'POST', ...o, ...json(body), idempotencyKey });

  function switchOrg(id: string) { setOpenId(null); setSelected(new Set()); select(id); }

  function fields(form: HTMLFormElement, keys: string[]) {
    const f = new FormData(form);
    const out: Record<string, string> = {};
    for (const k of keys) { const v = text(f, k); if (v) out[k] = v; }
    return out;
  }
  const resetOn = (form: HTMLFormElement) => (ok: boolean) => { if (ok) form.reset(); };

  function addStorage(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    void run('storage', () => post('/storage-locations', fields(form, ['name', 'address', 'pincode', 'capacity_kg', 'ownership'])), 'Storage location added.')
      .then(resetOn(form));
  }
  function addLot(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    void run('lot', (k) => post('/lots', fields(form, ['storage_location_id', 'lot_code', 'uco_grade']), k), 'Lot created.').then(resetOn(form));
  }
  function receiveInto(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const lotId = String(new FormData(e.currentTarget).get('lot_id'));
    void run('receive', async (k) => { await post(`/lots/${lotId}/receive`, { record_ids: [...selected] }, k); setSelected(new Set()); }, 'Received into the lot.');
  }
  function adjust(e: FormEvent<HTMLFormElement>, lotId: string) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    try { // check everything before the evidence is uploaded
      const direction = text(f, 'direction');
      const qty = parseKg(text(f, 'qty_kg'), 'adjustment');
      const reason = text(f, 'reason');
      if (reason.length < 5) throw new ClientError('Describe what happened (at least 5 characters).');
      const files = requireFiles(filesIn(form, 'evidence'), { accept: DOCUMENT_ACCEPT, what: 'evidence photo or document' });
      if (!window.confirm(`Record a ${direction} of ${qty} kg on this lot?`)) return;
      void run('adjust', async (k) => {
        const r = await post<{ applied?: boolean }>(`/lots/${lotId}/adjustments`, { direction, qty_kg: qty, reason_code: text(f, 'reason_code'), reason,
          evidence_file_ids: await uploadFiles(orgId!, 'evidence', files) }, k);
        return r;
      }, (r) => r.applied ? 'Adjustment applied (it is visible to COSMY reviewers).' : 'Above the approval threshold: sent to COSMY for approval.')
        .then(resetOn(form));
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  }
  function withReason(slot: string, path: string, done: string) {
    const reason = window.prompt('Reason (at least 5 characters)');
    if (reason === null) return;
    if (reason.trim().length < 5) { setError('The reason must be at least 5 characters.'); return; }
    void run(slot, () => post(path, { reason: reason.trim() }), done);
  }
  function addOffer(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run('offer', () => post('/offers', { lot_id: text(f, 'lot_id'), qty_offered: parseKg(text(f, 'qty_offered'), 'quantity offered'),
      min_order_kg: text(f, 'min_order_kg') || undefined, indicative_price_paise_per_kg: parseRupees(text(f, 'price'), 'price per kg'),
      delivery_terms: text(f, 'delivery_terms') || undefined, valid_until: new Date(`${f.get('valid_until')}T23:59:00+05:30`).toISOString() }),
    'Offer saved as a draft.').then(resetOn(form));
  }

  const lotList = lots.data ?? [];
  const activeLots = lotList.filter((l) => l.status === 'active' || l.status === 'depleted');
  const lot = open.data?.lot;

  return (
    <div className="space-y-6">
      <PageHeader title="Inventory">
        <OrgPicker orgs={orgs} org={org} onSelect={switchOrg} />
        {orgId && <Link className="btn" href={orgHref('/collections', orgId)}>Collections</Link>}
        <Link className="btn" href="/dashboard">Dashboard</Link>
      </PageHeader>
      <OrgGate loading={loading} error={session.error} org={org}
        empty="No aggregator organization for you to manage. Inventory is for owners and staff of verified aggregators.">
        <Alerts error={error} notice={notice} />

        <section className="card space-y-3">
          <h2 className="font-semibold">Confirmed collections waiting to be received</h2>
          <SectionError what="collections waiting to be received" error={receivable.error} />
          {receivable.data?.length === 0 ? <p className="muted text-sm">Nothing waiting. Only collections the generator has confirmed appear here.</p> : receivable.data && (
            <form onSubmit={receiveInto} className="space-y-3">
              <ul className="divide-y" style={{ borderColor: 'var(--border)' }}>
                {receivable.data.map((r) => (
                  <li key={r.record_id} className="flex items-center gap-3 py-2 text-sm">
                    <input type="checkbox" aria-label={`Select ${r.site}`} checked={selected.has(r.record_id)}
                      onChange={(e) => { const s = new Set(selected); if (e.target.checked) s.add(r.record_id); else s.delete(r.record_id); setSelected(s); }} />
                    <span><strong>{r.qty_kg} kg</strong> · {r.site} · {r.generator_org} · confirmed {formatDate(r.confirmed_at)}</span>
                  </li>))}
              </ul>
              <div className="flex flex-wrap gap-2">
                <select className="input" name="lot_id" required aria-label="Receive into lot">
                  {activeLots.map((l) => <option key={l.id} value={l.id}>{l.lot_code} ({l.storage_location})</option>)}
                </select>
                <button className="btn" disabled={busy || selected.size === 0 || activeLots.length === 0}>Receive {selected.size || ''} into lot</button>
              </div>
            </form>)}
        </section>

        <section className="card space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">Lots</h2>
            <select className="input" aria-label="Filter lots" value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="">All statuses</option>{Object.entries(LOT_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <SectionError what="lots" error={lots.error} />
          {lots.data?.length === 0 ? <p className="muted text-sm">No lots yet.</p> : lots.data && (
            <table className="w-full text-sm">
              <thead><tr className="text-left"><th>Lot</th><th>Storage</th><th>Available</th><th>Reserved</th><th>Status</th></tr></thead>
              <tbody>{lotList.map((l) => (
                <tr key={l.id}><td><button className="underline" onClick={() => setOpenId(l.id)}>{l.lot_code}</button></td><td>{l.storage_location}</td>
                  <td>{l.qty_available} kg</td><td>{l.qty_reserved} kg</td><td><span className="chip">{label(LOT_STATUS, l.status)}</span></td></tr>))}
              </tbody>
            </table>)}
          <form onSubmit={addLot} className="grid gap-3 sm:grid-cols-4">
            <select className="input" name="storage_location_id" required aria-label="Storage location">
              {(storage.data ?? []).filter((s) => !s.archived_at).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <input className="input" name="lot_code" placeholder="Lot code (optional)" aria-label="Lot code" />
            <input className="input" name="uco_grade" placeholder="Grade (optional)" aria-label="Grade" />
            <button className="btn" disabled={busy || !storage.data?.some((s) => !s.archived_at)}>New lot</button>
          </form>
        </section>

        {openId && (
          <section className="card space-y-4">
            <SectionError what="this lot" error={open.error} />
            {!lot ? <p className="muted">{open.loading ? 'Loading…' : ''}</p> : (<>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="font-semibold">{lot.lot_code} · {label(LOT_STATUS, lot.status)}</h2>
                  <p className="muted text-sm">Received {lot.qty_received} · Returned in {lot.qty_returned_in} · Reserved {lot.qty_reserved} ·
                    Sold {lot.qty_sold} · Adjusted {lot.qty_adjusted} · <strong>Available {lot.qty_available} kg</strong></p>
                  {lot.status === 'quarantined' && <p className="text-sm">Quarantined by {lot.quarantined_by_kind}: {lot.quarantine_reason}</p>}
                  {(lot.pending_adjustments ?? []).map((p) => <p key={p.admin_action_id} className="text-sm">Awaiting COSMY approval: {p.payload.direction} {p.payload.qty_kg} kg ({p.status})</p>)}
                </div>
                <button className="btn" onClick={() => setOpenId(null)}>Close</button>
              </div>
              <div className="flex flex-wrap gap-2">
                {lot.status === 'active' && <button className="btn" disabled={busy} onClick={() => withReason('quarantine', `/lots/${lot.id}/quarantine`, 'Lot quarantined.')}>Quarantine</button>}
                {lot.status === 'quarantined' && lot.quarantined_by_kind === 'aggregator' &&
                  <button className="btn" disabled={busy} onClick={() => withReason('release', `/lots/${lot.id}/release`, 'Lot released.')}>Release</button>}
                {['active', 'depleted'].includes(lot.status) && isZeroQty(lot.qty_available) && isZeroQty(lot.qty_reserved) &&
                  <button className="btn" disabled={busy} onClick={() => withReason('close', `/lots/${lot.id}/close`, 'Lot closed.')}>Close lot</button>}
              </div>
              {lot.status !== 'closed' && (
                <form onSubmit={(e) => adjust(e, lot.id)} className="grid gap-3 sm:grid-cols-3">
                  <h3 className="font-semibold sm:col-span-3">Request an adjustment</h3>
                  <select className="input" name="direction" aria-label="Direction"><option value="loss">Loss</option><option value="gain">Gain</option></select>
                  <input className="input" name="qty_kg" required pattern={KG_PATTERN} placeholder="kg" aria-label="Quantity in kg" />
                  <select className="input" name="reason_code" aria-label="Reason code">
                    <option value="leakage">Leakage</option><option value="stock_count">Stock count</option><option value="spillage">Spillage</option>
                    <option value="contamination_disposal">Contaminated oil disposed</option><option value="other">Other</option></select>
                  <input className="input sm:col-span-2" name="reason" required minLength={5} placeholder="What happened" aria-label="Reason" />
                  <input className="input" type="file" name="evidence" accept={DOCUMENT_ACCEPT} required aria-label="Evidence" />
                  <p className="muted text-xs sm:col-span-2">Small adjustments apply at once and are visible to COSMY reviewers. Larger ones (above the approval threshold) must be requested by the owner and approved by a COSMY checker.</p>
                  <button className="btn" disabled={busy}>Submit</button>
                </form>)}
              <div>
                <h3 className="font-semibold">Where this oil came from</h3>
                {open.data!.provenance.length === 0 ? <p className="muted text-sm">No receipts yet.</p> : (
                  <ul className="text-sm">{open.data!.provenance.map((p) => <li key={p.movement_id}>{p.qty_kg} kg · {p.generator_org} · {p.site?.name} ({p.site?.pincode})
                    {p.collected_at ? ` · collected ${formatDate(p.collected_at)}` : ''}</li>)}</ul>)}
              </div>
              <div>
                <h3 className="font-semibold">Movement history</h3>
                <table className="w-full text-sm"><thead><tr className="text-left"><th>When</th><th>Type</th><th>kg</th><th>Note</th></tr></thead>
                  <tbody>{open.data!.movements.map((m) => <tr key={m.id}><td>{formatDateTime(m.at)}</td><td>{humanize(m.type)}</td><td>{m.qty_kg}</td>
                    <td>{m.reason ?? (m.collection_record_id ? 'collection receipt' : '')}{m.admin_action_id ? ' · COSMY-approved' : ''}</td></tr>)}</tbody></table>
              </div>
            </>)}
          </section>)}

        {mayOffer && (
          <section className="card space-y-3">
            <h2 className="font-semibold">Offers</h2>
            <SectionError what="offers" error={offers.error} />
            {(offers.data ?? []).length > 0 && (
              <table className="w-full text-sm"><thead><tr className="text-left"><th>Lot</th><th>Quantity</th><th>Price / kg</th><th>Valid until</th><th>Status</th><th /></tr></thead>
                <tbody>{offers.data!.map((of) => (
                  <tr key={of.id}><td>{of.lot_code}</td><td>{of.qty_offered} kg</td><td>{formatRupees(of.indicative_price_paise_per_kg)}</td>
                    <td>{formatDate(of.valid_until)}</td><td>{of.status}</td>
                    <td className="space-x-2 whitespace-nowrap">
                      {['draft', 'paused'].includes(of.status) && <button className="btn" disabled={busy} onClick={() => void run(`publish-${of.id}`, () => post(`/offers/${of.id}/publish`), 'Offer published.')}>Publish</button>}
                      {of.status === 'published' && <button className="btn" disabled={busy} onClick={() => void run(`pause-${of.id}`, () => post(`/offers/${of.id}/pause`), 'Offer paused.')}>Pause</button>}
                      {of.status !== 'closed' && <button className="btn" disabled={busy} onClick={() => {
                        if (window.confirm('Close this offer? It can no longer be published.')) void run(`close-${of.id}`, () => post(`/offers/${of.id}/close`), 'Offer closed.');
                      }}>Close</button>}
                    </td></tr>))}</tbody></table>)}
            <form onSubmit={addOffer} className="grid gap-3 sm:grid-cols-3">
              <select className="input" name="lot_id" required aria-label="Lot">{lotList.filter((l) => l.status === 'active').map((l) => <option key={l.id} value={l.id}>{l.lot_code} ({l.qty_available} kg)</option>)}</select>
              <input className="input" name="qty_offered" required pattern={KG_PATTERN} placeholder="Quantity (kg)" aria-label="Quantity offered" />
              <input className="input" name="min_order_kg" pattern={KG_PATTERN} placeholder="Minimum order (kg)" aria-label="Minimum order" />
              <input className="input" name="price" required pattern={RUPEE_PATTERN} placeholder="Indicative price ₹/kg" aria-label="Price per kg" />
              <input className="input" type="date" name="valid_until" required aria-label="Valid until" />
              <input className="input" name="delivery_terms" placeholder="Delivery terms" aria-label="Delivery terms" />
              <p className="muted text-xs sm:col-span-2">An offer shows availability to verified buyers without your name or contact details. Stock is reserved only when both sides accept a DealPass.</p>
              <button className="btn" disabled={busy}>Save draft offer</button>
            </form>
          </section>)}

        <section className="card space-y-3">
          <h2 className="font-semibold">Storage locations</h2>
          <SectionError what="storage locations" error={storage.error} />
          <ul className="text-sm">{(storage.data ?? []).map((s) => (
            <li key={s.id} className="flex items-center justify-between py-1"><span>{s.name} · {s.pincode} · {s.ownership === 'own' ? 'own' : 'third party'}
              {s.capacity_kg ? ` · ${s.capacity_kg} kg` : ''}{s.archived_at ? ' · archived' : ''}</span>
              {!s.archived_at && <button className="btn" disabled={busy} onClick={() => {
                if (window.confirm(`Archive storage location ${s.name}?`)) void run(`archive-${s.id}`, () => post(`/storage-locations/${s.id}/archive`), 'Location archived.');
              }}>Archive</button>}</li>))}</ul>
          <form onSubmit={addStorage} className="grid gap-3 sm:grid-cols-3">
            <input className="input" name="name" required minLength={2} placeholder="Name" aria-label="Storage name" />
            <input className="input sm:col-span-2" name="address" required minLength={5} placeholder="Address" aria-label="Address" />
            <input className="input" name="pincode" required pattern="[1-9][0-9]{5}" placeholder="Pincode" aria-label="Pincode" />
            <input className="input" name="capacity_kg" pattern={KG_PATTERN} placeholder="Capacity (kg)" aria-label="Capacity" />
            <select className="input" name="ownership" aria-label="Ownership"><option value="own">Own</option><option value="third_party">Third party</option></select>
            <button className="btn" disabled={busy}>Add location</button>
          </form>
        </section>
      </OrgGate>
    </div>
  );
}

export default function InventoryPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Inventory /></Suspense>;
}
