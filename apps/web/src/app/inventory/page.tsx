'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, ApiError, refresh } from '@/lib/api';

// M3 inventory (v3.2 §4.2, §10.3, §11.11, §11.12, §13.7) for aggregator owners and staff: storage, lots, receipts of
// generator-confirmed collections, adjustments (≤ P-08 applied and flagged, above it sent to a COSMY checker),
// quarantine / release / close, movement history, provenance, and offers.

interface MeOrg { org_id: string; org_type: string; legal_name: string; role: string; verification_status: string }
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

const LOT_LABEL: Record<string, string> = { active: 'Active', quarantined: 'Quarantined', depleted: 'Depleted', closed: 'Closed' };

function msg(e: unknown): string {
  return e instanceof ApiError ? `${e.message}${e.requestId ? ` (request ${e.requestId})` : ''}` : 'Something went wrong.';
}
function rupees(paise: string): string {
  const p = BigInt(paise);
  return `₹${(p / 100n).toLocaleString('en-IN')}.${(p % 100n).toString().padStart(2, '0')}`;
}

async function uploadEvidence(orgId: string, file: File): Promise<string> {
  const u = await api<{ file_id: string; upload_url: string }>('/files/upload-url', { method: 'POST', orgId,
    body: JSON.stringify({ purpose: 'evidence', mime: file.type, size_bytes: file.size }) });
  const put = await fetch(u.upload_url, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file });
  if (!put.ok) throw new Error('Upload failed');
  await api(`/files/${u.file_id}/complete`, { method: 'POST', orgId });
  return u.file_id;
}

export default function Inventory() {
  const router = useRouter();
  const [orgs, setOrgs] = useState<MeOrg[]>([]);
  const [org, setOrg] = useState<MeOrg | null>(null);
  const [storage, setStorage] = useState<Storage[]>([]);
  const [lots, setLots] = useState<Lot[]>([]);
  const [filter, setFilter] = useState('');
  const [receivable, setReceivable] = useState<Receivable[]>([]);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [open, setOpen] = useState<{ lot: Lot; movements: Movement[]; provenance: Prov[] } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const me = await api<{ organizations: MeOrg[] }>('/me');
        const aggs = me.organizations.filter((o) => o.org_type === 'aggregator' && o.role !== 'collection_agent');
        setOrgs(aggs);
        const wanted = new URLSearchParams(window.location.search).get('org');
        setOrg(aggs.find((o) => o.org_id === wanted) ?? aggs[0] ?? null);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401 && !(await refresh())) router.push('/login');
        else setError(msg(e));
      }
    })();
  }, [router]);

  const load = useCallback(async () => {
    if (!org) return;
    try {
      const o = { orgId: org.org_id };
      const [s, l, r, of] = await Promise.all([api<Storage[]>('/storage-locations', o), api<Lot[]>(`/lots${filter ? `?status=${filter}` : ''}`, o),
        api<Receivable[]>('/lots/receivable-records', o), api<Offer[]>('/offers', o).catch(() => [])]);
      setStorage(s); setLots(l); setReceivable(r); setOffers(of);
    } catch (e) {
      setError(msg(e));
    }
  }, [org, filter]);
  useEffect(() => { void load(); }, [load]);

  async function openLot(id: string) {
    if (!org) return;
    try {
      const o = { orgId: org.org_id };
      const [lot, movements, provenance] = await Promise.all([api<Lot>(`/lots/${id}`, o), api<Movement[]>(`/lots/${id}/movements`, o),
        api<Prov[]>(`/lots/${id}/provenance`, o)]);
      setOpen({ lot, movements, provenance });
    } catch (e) {
      setError(msg(e));
    }
  }

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true); setError(null); setNotice(null);
    try {
      const r = await fn();
      setNotice(typeof r === 'string' ? r : done);
      await load();
      if (open) await openLot(open.lot.id);
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(false);
    }
  }
  const post = (path: string, body: unknown = {}, idempotent = false) =>
    api<Record<string, unknown>>(path, { method: 'POST', orgId: org!.org_id, body: JSON.stringify(body), idempotent });

  function fields(e: FormEvent<HTMLFormElement>, keys: string[]) {
    const f = new FormData(e.currentTarget);
    const out: Record<string, string> = {};
    for (const k of keys) { const v = String(f.get(k) ?? '').trim(); if (v) out[k] = v; }
    return out;
  }

  function addStorage(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body = fields(e, ['name', 'address', 'pincode', 'capacity_kg', 'ownership']);
    const form = e.currentTarget;
    void act(async () => { await post('/storage-locations', body); form.reset(); }, 'Storage location added.');
  }
  function addLot(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body = fields(e, ['storage_location_id', 'lot_code', 'uco_grade']);
    const form = e.currentTarget;
    void act(async () => { await post('/lots', body, true); form.reset(); }, 'Lot created.');
  }
  function receiveInto(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const lotId = String(new FormData(e.currentTarget).get('lot_id'));
    void act(async () => { await post(`/lots/${lotId}/receive`, { record_ids: [...selected] }, true); setSelected(new Set()); }, 'Received into the lot.');
  }
  function adjust(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const file = f.get('evidence') as File | null;
    if (!file || file.size === 0) { setError('Attach evidence (photo or document).'); return; }
    void act(async () => {
      const fid = await uploadEvidence(org!.org_id, file);
      const r = await post(`/lots/${open!.lot.id}/adjustments`, { direction: String(f.get('direction')), qty_kg: String(f.get('qty_kg')).trim(),
        reason_code: String(f.get('reason_code')), reason: String(f.get('reason')).trim(), evidence_file_ids: [fid] }, true);
      return r.applied ? 'Adjustment applied (it is visible to COSMY reviewers).' : 'Above the approval threshold: sent to COSMY for approval.';
    }, '');
  }
  function withReason(path: string, done: string) {
    const reason = window.prompt('Reason (at least 5 characters)');
    if (reason) void act(() => post(path, { reason }), done);
  }
  function addOffer(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const price = String(f.get('price')).trim();
    if (!/^\d+(\.\d{1,2})?$/.test(price)) { setError('Enter the price per kg in rupees, e.g. 46 or 46.50.'); return; }
    const [r, p = ''] = price.split('.');
    const body = { lot_id: String(f.get('lot_id')), qty_offered: String(f.get('qty_offered')).trim(),
      min_order_kg: String(f.get('min_order_kg') ?? '').trim() || undefined, indicative_price_paise_per_kg: String(BigInt(r) * 100n + BigInt(p.padEnd(2, '0') || '0')),
      delivery_terms: String(f.get('delivery_terms') ?? '').trim() || undefined,
      valid_until: new Date(`${f.get('valid_until')}T23:59:00+05:30`).toISOString() };
    const form = e.currentTarget;
    void act(async () => { await post('/offers', body); form.reset(); }, 'Offer saved as a draft.');
  }

  if (!org) return <p className="muted">{error ?? 'No aggregator organization to manage. Inventory is for aggregator owners and staff.'}</p>;
  const activeLots = lots.filter((l) => l.status === 'active' || l.status === 'depleted');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold">Inventory</h1>
        <div className="flex items-center gap-2">
          <select className="input" aria-label="Organization" value={org.org_id} onChange={(e) => { setOpen(null); setOrg(orgs.find((o) => o.org_id === e.target.value) ?? null); }}>
            {orgs.map((o) => <option key={o.org_id} value={o.org_id}>{o.legal_name}</option>)}
          </select>
          <Link className="btn" href="/dashboard">Dashboard</Link>
        </div>
      </div>
      {error && <p className="card error" role="alert">{error}</p>}
      {notice && <p className="card" role="status">{notice}</p>}

      <section className="card space-y-3">
        <h2 className="font-semibold">Confirmed collections waiting to be received</h2>
        {receivable.length === 0 ? <p className="muted text-sm">Nothing waiting. Only collections the generator has confirmed appear here.</p> : (
          <form onSubmit={receiveInto} className="space-y-3">
            <ul className="divide-y" style={{ borderColor: 'var(--border)' }}>
              {receivable.map((r) => (
                <li key={r.record_id} className="flex items-center gap-3 py-2 text-sm">
                  <input type="checkbox" aria-label={`Select ${r.site}`} checked={selected.has(r.record_id)}
                    onChange={(e) => { const s = new Set(selected); if (e.target.checked) s.add(r.record_id); else s.delete(r.record_id); setSelected(s); }} />
                  <span><strong>{r.qty_kg} kg</strong> · {r.site} · {r.generator_org} · confirmed {new Date(r.confirmed_at).toLocaleDateString('en-IN')}</span>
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
            <option value="">All statuses</option>{Object.entries(LOT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        {lots.length === 0 ? <p className="muted text-sm">No lots yet.</p> : (
          <table className="w-full text-sm">
            <thead><tr className="text-left"><th>Lot</th><th>Storage</th><th>Available</th><th>Reserved</th><th>Status</th></tr></thead>
            <tbody>{lots.map((l) => (
              <tr key={l.id}><td><button className="underline" onClick={() => openLot(l.id)}>{l.lot_code}</button></td><td>{l.storage_location}</td>
                <td>{l.qty_available} kg</td><td>{l.qty_reserved} kg</td><td><span className="chip">{LOT_LABEL[l.status] ?? l.status}</span></td></tr>))}
            </tbody>
          </table>)}
        <form onSubmit={addLot} className="grid gap-3 sm:grid-cols-4">
          <select className="input" name="storage_location_id" required aria-label="Storage location">
            {storage.filter((s) => !s.archived_at).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <input className="input" name="lot_code" placeholder="Lot code (optional)" aria-label="Lot code" />
          <input className="input" name="uco_grade" placeholder="Grade (optional)" aria-label="Grade" />
          <button className="btn" disabled={busy || storage.length === 0}>New lot</button>
        </form>
      </section>

      {open && (
        <section className="card space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-semibold">{open.lot.lot_code} · {LOT_LABEL[open.lot.status]}</h2>
              <p className="muted text-sm">Received {open.lot.qty_received} · Returned in {open.lot.qty_returned_in} · Reserved {open.lot.qty_reserved} ·
                Sold {open.lot.qty_sold} · Adjusted {open.lot.qty_adjusted} · <strong>Available {open.lot.qty_available} kg</strong></p>
              {open.lot.status === 'quarantined' && <p className="text-sm">Quarantined by {open.lot.quarantined_by_kind}: {open.lot.quarantine_reason}</p>}
              {(open.lot.pending_adjustments ?? []).map((p) => <p key={p.admin_action_id} className="text-sm">Awaiting COSMY approval: {p.payload.direction} {p.payload.qty_kg} kg ({p.status})</p>)}
            </div>
            <button className="btn" onClick={() => setOpen(null)}>Close</button>
          </div>
          <div className="flex flex-wrap gap-2">
            {open.lot.status === 'active' && <button className="btn" disabled={busy} onClick={() => withReason(`/lots/${open.lot.id}/quarantine`, 'Lot quarantined.')}>Quarantine</button>}
            {open.lot.status === 'quarantined' && open.lot.quarantined_by_kind === 'aggregator' &&
              <button className="btn" disabled={busy} onClick={() => withReason(`/lots/${open.lot.id}/release`, 'Lot released.')}>Release</button>}
            {['active', 'depleted'].includes(open.lot.status) && open.lot.qty_available === '0.000' && open.lot.qty_reserved === '0.000' &&
              <button className="btn" disabled={busy} onClick={() => withReason(`/lots/${open.lot.id}/close`, 'Lot closed.')}>Close lot</button>}
          </div>
          {open.lot.status !== 'closed' && (
            <form onSubmit={adjust} className="grid gap-3 sm:grid-cols-3">
              <h3 className="font-semibold sm:col-span-3">Request an adjustment</h3>
              <select className="input" name="direction" aria-label="Direction"><option value="loss">Loss</option><option value="gain">Gain</option></select>
              <input className="input" name="qty_kg" required pattern="\d+(\.\d{1,3})?" placeholder="kg" aria-label="Quantity in kg" />
              <select className="input" name="reason_code" aria-label="Reason code">
                <option value="leakage">Leakage</option><option value="stock_count">Stock count</option><option value="spillage">Spillage</option>
                <option value="contamination_disposal">Contaminated oil disposed</option><option value="other">Other</option></select>
              <input className="input sm:col-span-2" name="reason" required minLength={5} placeholder="What happened" aria-label="Reason" />
              <input className="input" type="file" name="evidence" accept="image/jpeg,image/png,image/webp,application/pdf" required aria-label="Evidence" />
              <p className="muted text-xs sm:col-span-2">Small adjustments apply at once and are visible to COSMY reviewers. Larger ones (above the approval threshold) need the owner to request them and a COSMY checker to approve.</p>
              <button className="btn" disabled={busy}>Submit</button>
            </form>)}
          <div>
            <h3 className="font-semibold">Where this oil came from</h3>
            {open.provenance.length === 0 ? <p className="muted text-sm">No receipts yet.</p> : (
              <ul className="text-sm">{open.provenance.map((p) => <li key={p.movement_id}>{p.qty_kg} kg · {p.generator_org} · {p.site?.name} ({p.site?.pincode})
                {p.collected_at ? ` · collected ${new Date(p.collected_at).toLocaleDateString('en-IN')}` : ''}</li>)}</ul>)}
          </div>
          <div>
            <h3 className="font-semibold">Movement history</h3>
            <table className="w-full text-sm"><thead><tr className="text-left"><th>When</th><th>Type</th><th>kg</th><th>Note</th></tr></thead>
              <tbody>{open.movements.map((m) => <tr key={m.id}><td>{new Date(m.at).toLocaleString('en-IN')}</td><td>{m.type.replace('_', ' ')}</td><td>{m.qty_kg}</td>
                <td>{m.reason ?? (m.collection_record_id ? 'collection receipt' : '')}{m.admin_action_id ? ' · COSMY-approved' : ''}</td></tr>)}</tbody></table>
          </div>
        </section>)}

      <section className="card space-y-3">
        <h2 className="font-semibold">Offers</h2>
        {offers.length > 0 && (
          <table className="w-full text-sm"><thead><tr className="text-left"><th>Lot</th><th>Quantity</th><th>Price / kg</th><th>Valid until</th><th>Status</th><th /></tr></thead>
            <tbody>{offers.map((o) => (
              <tr key={o.id}><td>{o.lot_code}</td><td>{o.qty_offered} kg</td><td>{rupees(o.indicative_price_paise_per_kg)}</td>
                <td>{new Date(o.valid_until).toLocaleDateString('en-IN')}</td><td>{o.status}</td>
                <td className="space-x-2 whitespace-nowrap">
                  {['draft', 'paused'].includes(o.status) && <button className="btn" disabled={busy} onClick={() => act(() => post(`/offers/${o.id}/publish`), 'Offer published.')}>Publish</button>}
                  {o.status === 'published' && <button className="btn" disabled={busy} onClick={() => act(() => post(`/offers/${o.id}/pause`), 'Offer paused.')}>Pause</button>}
                  {o.status !== 'closed' && <button className="btn" disabled={busy} onClick={() => act(() => post(`/offers/${o.id}/close`), 'Offer closed.')}>Close</button>}
                </td></tr>))}</tbody></table>)}
        <form onSubmit={addOffer} className="grid gap-3 sm:grid-cols-3">
          <select className="input" name="lot_id" required aria-label="Lot">{lots.filter((l) => l.status === 'active').map((l) => <option key={l.id} value={l.id}>{l.lot_code} ({l.qty_available} kg)</option>)}</select>
          <input className="input" name="qty_offered" required pattern="\d+(\.\d{1,3})?" placeholder="Quantity (kg)" aria-label="Quantity offered" />
          <input className="input" name="min_order_kg" pattern="\d+(\.\d{1,3})?" placeholder="Minimum order (kg)" aria-label="Minimum order" />
          <input className="input" name="price" required placeholder="Indicative price ₹/kg" aria-label="Price per kg" />
          <input className="input" type="date" name="valid_until" required aria-label="Valid until" />
          <input className="input" name="delivery_terms" placeholder="Delivery terms" aria-label="Delivery terms" />
          <p className="muted text-xs sm:col-span-2">An offer shows availability to verified buyers without your name or contact details. Stock is reserved only when both sides accept a DealPass.</p>
          <button className="btn" disabled={busy}>Save draft offer</button>
        </form>
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">Storage locations</h2>
        <ul className="text-sm">{storage.map((s) => (
          <li key={s.id} className="flex items-center justify-between py-1"><span>{s.name} · {s.pincode} · {s.ownership === 'own' ? 'own' : 'third party'}
            {s.capacity_kg ? ` · ${s.capacity_kg} kg` : ''}{s.archived_at ? ' · archived' : ''}</span>
            {!s.archived_at && <button className="btn" disabled={busy} onClick={() => act(() => post(`/storage-locations/${s.id}/archive`), 'Location archived.')}>Archive</button>}</li>))}</ul>
        <form onSubmit={addStorage} className="grid gap-3 sm:grid-cols-3">
          <input className="input" name="name" required minLength={2} placeholder="Name" aria-label="Storage name" />
          <input className="input sm:col-span-2" name="address" required minLength={5} placeholder="Address" aria-label="Address" />
          <input className="input" name="pincode" required pattern="[1-9][0-9]{5}" placeholder="Pincode" aria-label="Pincode" />
          <input className="input" name="capacity_kg" pattern="\d+(\.\d{1,3})?" placeholder="Capacity (kg)" aria-label="Capacity" />
          <select className="input" name="ownership" aria-label="Ownership"><option value="own">Own</option><option value="third_party">Third party</option></select>
          <button className="btn" disabled={busy}>Add location</button>
        </form>
      </section>
    </div>
  );
}
