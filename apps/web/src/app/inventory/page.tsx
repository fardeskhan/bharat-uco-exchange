'use client';
import { FormEvent, Suspense, useCallback, useState } from 'react';
import Link from 'next/link';
import { api, json } from '@/lib/api';
import { tonnes } from '@/lib/dashboard';
import { ClientError } from '@/lib/errors';
import { formatDate, formatDateTime, humanize, isZeroQty, KG_PATTERN, parseKg } from '@/lib/format';
import { label, LOT_STATUS } from '@/lib/labels';
import { can } from '@/lib/permissions';
import { DOCUMENT_ACCEPT, filesIn, requireFiles, uploadFiles } from '@/lib/upload';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { orgHref, useOrgSelection } from '@/lib/use-org';
import { Icon } from '@/components/icons';
import { EmptyState, KpiCard } from '@/components/kit';
import { Alerts, OrgGate, OrgPicker, SectionError } from '@/components/ui';
import { Badge, StatusBadge, useConfirm } from '@/components/ds';

// M3 inventory (v3.2 §4.2, §10.3, §11.11, §11.12, §13.7) for aggregator owners and staff (inventory:manage), in the COSMY design:
// stock KPIs, lots, receipt of generator-confirmed collections, storage locations, and a lot panel with adjustments
// (≤ P-08 applied and flagged, above it sent to a COSMY checker), quarantine / release / close, provenance and movements.
// Offers are managed in My Listings.

interface Storage { id: string; name: string; pincode: string; ownership: string; capacity_kg: string | null; archived_at: string | null }
interface Lot {
  id: string; lot_code: string; storage_location: string; status: string; uco_grade: string | null; qty_received: string; qty_returned_in: string;
  qty_reserved: string; qty_sold: string; qty_adjusted: string; qty_available: string; quarantined_by_kind: string | null; quarantine_reason: string | null;
  pending_adjustments?: { admin_action_id: string; status: string; payload: { direction: string; qty_kg: string } }[];
}
interface Movement { id: string; type: string; qty_kg: string; collection_record_id: string | null; reason: string | null; admin_action_id: string | null; at: string }
interface Prov { movement_id: string; type: string; qty_kg: string; generator_org: string | null; site: { name: string; pincode: string } | null; collected_at: string | null }
interface Receivable { record_id: string; qty_kg: string; site: string; generator_org: string; confirmed_at: string }

type Tab = 'lots' | 'receive' | 'storage';
const text = (f: FormData, k: string) => String(f.get(k) ?? '').trim();

function Inventory() {
  const { session, orgs, org, select, loading } = useOrgSelection('inventory');
  const orgId = org?.org_id;
  const [tab, setTab] = useState<Tab>('lots');
  const [filter, setFilter] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const o = { orgId };

  const storageL = useCallback(() => api<Storage[]>('/storage-locations', { orgId }), [orgId]);
  const lotsL = useCallback(() => api<Lot[]>(`/lots${filter ? `?status=${filter}` : ''}`, { orgId }), [orgId, filter]);
  const activeL = useCallback(() => api<Lot[]>('/lots?status=active', { orgId }), [orgId]);
  const receivableL = useCallback(() => api<Receivable[]>('/lots/receivable-records', { orgId }), [orgId]);
  const lotL = useCallback(async () => {
    const [lot, movements, provenance] = await Promise.all([api<Lot>(`/lots/${openId}`, { orgId }), api<Movement[]>(`/lots/${openId}/movements`, { orgId }),
      api<Prov[]>(`/lots/${openId}/provenance`, { orgId })]);
    return { lot, movements, provenance };
  }, [orgId, openId]);
  const storage = useLoad(orgId ? storageL : null);
  const lots = useLoad(orgId ? lotsL : null);
  const active = useLoad(orgId ? activeL : null);
  const receivable = useLoad(orgId ? receivableL : null);
  const open = useLoad(orgId && openId ? lotL : null);

  const reloadAll = useCallback(async () => {
    await Promise.all([storage.reload(), lots.reload(), active.reload(), receivable.reload(), open.reload()]);
  }, [storage, lots, active, receivable, open]);
  const { busy, error, notice, run, setError } = useAction(reloadAll);
  const { confirm, askReason, dialog: confirmDialog } = useConfirm();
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
  async function adjust(e: FormEvent<HTMLFormElement>, lotId: string) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    try { // check everything before the evidence is uploaded
      const direction = text(f, 'direction');
      const qty = parseKg(text(f, 'qty_kg'), 'adjustment');
      const reason = text(f, 'reason');
      if (reason.length < 5) throw new ClientError('Describe what happened (at least 5 characters).');
      const files = requireFiles(filesIn(form, 'evidence'), { accept: DOCUMENT_ACCEPT, what: 'evidence photo or document' });
      if (!(await confirm({ title: `Record a ${direction} of ${qty} kg on this lot?`, confirmLabel: 'Record adjustment',
        description: 'Adjustments above the approval threshold go to COSMY Group for approval before they apply.' }))) return;
      void run('adjust', async (k) => post<{ applied?: boolean }>(`/lots/${lotId}/adjustments`, { direction, qty_kg: qty, reason_code: text(f, 'reason_code'), reason,
        evidence_file_ids: await uploadFiles(orgId!, 'evidence', files) }, k),
      (r) => r.applied ? 'Adjustment applied (it is visible to COSMY Group reviewers).' : 'Above the approval threshold: sent to COSMY Group for approval.').then(resetOn(form));
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  }
  const REASON_TITLES: Record<string, [string, string, 'primary' | 'danger']> = { quarantine: ['Quarantine this lot?', 'Quarantine lot', 'danger'],
    release: ['Release this lot from quarantine?', 'Release lot', 'primary'], close: ['Close this lot?', 'Close lot', 'primary'] };
  async function withReason(slot: string, path: string, done: string) {
    const [title, confirmLabel, tone] = REASON_TITLES[slot] ?? ['Give a reason', 'Continue', 'primary'];
    const reason = await askReason({ title, confirmLabel, tone });
    if (reason) void run(slot, () => post(path, { reason }), done);
  }

  const lotList = lots.data ?? [];
  const activeLots = (active.data ?? []);
  const receivingLots = lotList.filter((l) => l.status === 'active' || l.status === 'depleted');
  const lot = open.data?.lot;
  const liveStorage = (storage.data ?? []).filter((s) => !s.archived_at);

  return (
    <div>
      {confirmDialog}
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div><h1 className="text-[26px] font-bold">Inventory</h1><p className="mt-1 text-[15px] muted">Your UCO stock, lots and storage</p></div>
        <div className="flex flex-wrap items-center gap-2">
          <OrgPicker orgs={orgs} org={org} onSelect={switchOrg} />
          {orgId && can(org, 'offer:manage') && <Link className="btn btn-secondary h-10" href={orgHref('/listings', orgId)}><Icon name="listings" size={17} />My Listings</Link>}
          {orgId && <button type="button" className="btn h-10" onClick={() => setTab('lots')}><Icon name="plus" size={17} />New lot</button>}
        </div>
      </div>
      <OrgGate loading={loading} error={session.error} org={org} empty="No aggregator organization for you to manage. Inventory is for owners and staff of verified aggregators.">
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard icon="droplet" tone="green" label="Available UCO" loading={active.loading && !active.data}
              value={active.error ? '—' : <>{tonnes(activeLots.map((l) => l.qty_available))} <span className="text-lg font-semibold">tonnes</span></>} sub={`${activeLots.length} active lots`} />
            <KpiCard icon="handshake" tone="amber" label="Reserved for deals" loading={active.loading && !active.data}
              value={active.error ? '—' : <>{tonnes(activeLots.map((l) => l.qty_reserved))} <span className="text-lg font-semibold">tonnes</span></>} sub="released only by dispatch or cancellation" />
            <KpiCard icon="truck" tone="blue" label="Awaiting receipt" loading={receivable.loading && !receivable.data} value={receivable.error ? '—' : receivable.data?.length ?? 0}
              sub={receivable.data?.length ? `${tonnes(receivable.data.map((r) => r.qty_kg))} tonnes confirmed` : 'generator-confirmed collections'} />
            <KpiCard icon="box" tone="violet" label="Storage locations" loading={storage.loading && !storage.data} value={storage.error ? '—' : liveStorage.length} />
          </div>
          <Alerts error={error} notice={notice} />

          <section className="card card-flush">
            <div className="tabs border-b p-3" role="tablist" style={{ borderColor: 'var(--border)' }}>
              {([['lots', 'Lots'], ['receive', `Receive collections${receivable.data?.length ? ` (${receivable.data.length})` : ''}`], ['storage', 'Storage locations']] as [Tab, string][]).map(([t, l]) => (
                <button key={t} type="button" role="tab" className="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{l}</button>))}
            </div>

            {tab === 'lots' && (<>
              <div className="flex flex-wrap items-end justify-between gap-3 p-4">
                <form onSubmit={addLot} className="flex flex-1 flex-wrap items-end gap-2">
                  <label className="text-xs font-semibold muted">Storage<select className="input mt-1 min-w-[180px]" name="storage_location_id" required>
                    {liveStorage.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
                  <label className="text-xs font-semibold muted">Lot code<input className="input mt-1 w-[160px]" name="lot_code" placeholder="auto" /></label>
                  <label className="text-xs font-semibold muted">Grade<input className="input mt-1 w-[100px]" name="uco_grade" placeholder="A" /></label>
                  <button className="btn" disabled={busy || liveStorage.length === 0}><Icon name="plus" size={16} />Create lot</button>
                </form>
                <label className="text-xs font-semibold muted">Status<select className="input mt-1" value={filter} onChange={(e) => setFilter(e.target.value)}>
                  <option value="">All statuses</option>{Object.entries(LOT_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
              </div>
              <SectionError what="lots" error={lots.error} />
              <div className="overflow-x-auto"><table className="table">
                <thead><tr><th>Lot</th><th>Grade</th><th>Storage</th><th>Available</th><th>Reserved</th><th>Received</th><th>Status</th><th /></tr></thead>
                <tbody>
                  {lots.loading && !lots.data && <tr><td colSpan={8} className="muted">Loading…</td></tr>}
                  {lots.data?.length === 0 && <tr><td colSpan={8} className="muted">No lots yet. Create one, then receive confirmed collections into it.</td></tr>}
                  {lotList.map((l) => (
                    <tr key={l.id} style={l.id === openId ? { background: 'var(--brand-soft)' } : undefined}>
                      <td className="font-semibold">{l.lot_code}</td><td>{l.uco_grade ?? '—'}</td><td>{l.storage_location}</td>
                      <td className="font-semibold">{l.qty_available} kg</td><td>{l.qty_reserved} kg</td><td>{l.qty_received} kg</td>
                      <td><StatusBadge domain="lot" status={l.status} /></td>
                      <td><button className="btn btn-secondary btn-sm" onClick={() => setOpenId(l.id === openId ? null : l.id)}>{l.id === openId ? 'Hide' : 'Details'}</button></td>
                    </tr>))}
                </tbody>
              </table></div>
            </>)}

            {tab === 'receive' && (
              <div className="p-4">
                <SectionError what="collections waiting to be received" error={receivable.error} />
                {receivable.data?.length === 0 ? <EmptyState icon="truck" title="Nothing waiting">Only collections the generator has confirmed appear here.</EmptyState> : receivable.data && (
                  <form onSubmit={receiveInto} className="space-y-4">
                    <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}><table className="table">
                      <thead><tr><th><input type="checkbox" aria-label="Select all" checked={selected.size === receivable.data.length}
                        onChange={(e) => setSelected(e.target.checked ? new Set(receivable.data!.map((r) => r.record_id)) : new Set())} /></th>
                        <th>Quantity</th><th>Site</th><th>Generator</th><th>Confirmed</th></tr></thead>
                      <tbody>{receivable.data.map((r) => (
                        <tr key={r.record_id}><td><input type="checkbox" aria-label={`Select ${r.site}`} checked={selected.has(r.record_id)}
                          onChange={(e) => { const s = new Set(selected); if (e.target.checked) s.add(r.record_id); else s.delete(r.record_id); setSelected(s); }} /></td>
                          <td className="font-semibold">{r.qty_kg} kg</td><td>{r.site}</td><td>{r.generator_org}</td><td>{formatDate(r.confirmed_at)}</td></tr>))}</tbody>
                    </table></div>
                    <div className="flex flex-wrap items-end gap-2">
                      <label className="text-xs font-semibold muted">Receive into lot<select className="input mt-1 min-w-[240px]" name="lot_id" required>
                        {receivingLots.map((l) => <option key={l.id} value={l.id}>{l.lot_code} ({l.storage_location})</option>)}</select></label>
                      <button className="btn" disabled={busy || selected.size === 0 || receivingLots.length === 0}>Receive {selected.size || ''} into lot</button>
                    </div>
                  </form>)}
              </div>)}

            {tab === 'storage' && (
              <div className="space-y-4 p-4">
                <SectionError what="storage locations" error={storage.error} />
                <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}><table className="table">
                  <thead><tr><th>Name</th><th>Pincode</th><th>Ownership</th><th>Capacity</th><th>Status</th><th /></tr></thead>
                  <tbody>
                    {storage.data?.length === 0 && <tr><td colSpan={6} className="muted">No storage locations yet.</td></tr>}
                    {(storage.data ?? []).map((s) => (
                      <tr key={s.id}><td className="font-semibold">{s.name}</td><td>{s.pincode}</td><td>{s.ownership === 'own' ? 'Own' : 'Third party'}</td>
                        <td>{s.capacity_kg ? `${s.capacity_kg} kg` : '—'}</td><td>{s.archived_at ? <Badge>Archived</Badge> : <Badge tone="success">Active</Badge>}</td>
                        <td>{!s.archived_at && <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => {
                          void confirm({ title: `Archive storage location ${s.name}?`, confirmLabel: 'Archive location', tone: 'danger' })
                            .then((yes) => yes && run(`archive-${s.id}`, () => post(`/storage-locations/${s.id}/archive`), 'Location archived.'));
                        }}>Archive</button>}</td></tr>))}
                  </tbody>
                </table></div>
                <form onSubmit={addStorage} className="grid gap-3 rounded-xl border p-4 sm:grid-cols-3" style={{ borderColor: 'var(--border)' }}>
                  <p className="font-semibold sm:col-span-3">Add a storage location</p>
                  <input className="input" name="name" required minLength={2} placeholder="Name" aria-label="Storage name" />
                  <input className="input sm:col-span-2" name="address" required minLength={5} placeholder="Address" aria-label="Address" />
                  <input className="input" name="pincode" required pattern="[1-9][0-9]{5}" placeholder="Pincode" aria-label="Pincode" />
                  <input className="input" name="capacity_kg" pattern={KG_PATTERN} placeholder="Capacity (kg)" aria-label="Capacity" />
                  <select className="input" name="ownership" aria-label="Ownership"><option value="own">Own</option><option value="third_party">Third party</option></select>
                  <button className="btn sm:col-span-3 sm:justify-self-start" disabled={busy}><Icon name="plus" size={16} />Add location</button>
                </form>
              </div>)}
          </section>

          {openId && (
            <section className="card space-y-5">
              <SectionError what="this lot" error={open.error} />
              {!lot ? <p className="muted">{open.loading ? 'Loading…' : ''}</p> : (<>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div><h2 className="text-xl font-bold">{lot.lot_code} <StatusBadge domain="lot" status={lot.status} className="ml-2 align-middle" /></h2>
                    <p className="muted">{lot.storage_location}{lot.uco_grade ? ` · Grade ${lot.uco_grade}` : ''}</p></div>
                  <div className="flex flex-wrap gap-2">
                    {lot.status === 'active' && <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => withReason('quarantine', `/lots/${lot.id}/quarantine`, 'Lot quarantined.')}>Quarantine</button>}
                    {lot.status === 'quarantined' && lot.quarantined_by_kind === 'aggregator' &&
                      <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => withReason('release', `/lots/${lot.id}/release`, 'Lot released.')}>Release</button>}
                    {['active', 'depleted'].includes(lot.status) && isZeroQty(lot.qty_available) && isZeroQty(lot.qty_reserved) &&
                      <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => withReason('close', `/lots/${lot.id}/close`, 'Lot closed.')}>Close lot</button>}
                    <button className="btn btn-secondary btn-sm" onClick={() => setOpenId(null)}>Close panel</button>
                  </div>
                </div>
                <dl className="grid gap-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
                  {[['Received', lot.qty_received], ['Returned in', lot.qty_returned_in], ['Reserved', lot.qty_reserved], ['Sold', lot.qty_sold], ['Adjusted', lot.qty_adjusted], ['Available', lot.qty_available]]
                    .map(([k, v]) => <div key={k} className="rounded-lg p-3" style={{ background: k === 'Available' ? 'var(--brand-soft)' : 'var(--surface-2)' }}><dt className="muted">{k}</dt><dd className="text-base font-bold">{v} kg</dd></div>)}
                </dl>
                {lot.status === 'quarantined' && <p className="rounded-lg p-3 text-sm" style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}>Quarantined by {lot.quarantined_by_kind}: {lot.quarantine_reason}</p>}
                {(lot.pending_adjustments ?? []).map((p) => <p key={p.admin_action_id} className="rounded-lg p-3 text-sm" style={{ background: 'var(--warning-soft)', color: 'var(--warning)' }}>Awaiting COSMY Group approval: {p.payload.direction} {p.payload.qty_kg} kg ({p.status})</p>)}
                {lot.status !== 'closed' && (
                  <form onSubmit={(e) => adjust(e, lot.id)} className="grid gap-3 rounded-xl border p-4 sm:grid-cols-3" style={{ borderColor: 'var(--border)' }}>
                    <p className="font-semibold sm:col-span-3">Request an adjustment</p>
                    <select className="input" name="direction" aria-label="Direction"><option value="loss">Loss</option><option value="gain">Gain</option></select>
                    <input className="input" name="qty_kg" required pattern={KG_PATTERN} placeholder="Quantity (kg)" aria-label="Quantity in kg" />
                    <select className="input" name="reason_code" aria-label="Reason code">
                      <option value="leakage">Leakage</option><option value="stock_count">Stock count</option><option value="spillage">Spillage</option>
                      <option value="contamination_disposal">Contaminated oil disposed</option><option value="other">Other</option></select>
                    <input className="input sm:col-span-2" name="reason" required minLength={5} placeholder="What happened" aria-label="Reason" />
                    <input className="input" type="file" name="evidence" accept={DOCUMENT_ACCEPT} required aria-label="Evidence" />
                    <p className="text-xs muted sm:col-span-2">Small adjustments apply at once and are visible to COSMY Group reviewers. Larger ones (above the approval threshold) must be requested by the owner and approved by a COSMY Group checker.</p>
                    <button className="btn sm:justify-self-end" disabled={busy}>Submit adjustment</button>
                  </form>)}
                <div className="grid gap-6 lg:grid-cols-2">
                  <div>
                    <h3 className="mb-2 font-semibold">Where this oil came from</h3>
                    {open.data!.provenance.length === 0 ? <p className="text-sm muted">No receipts yet.</p> : (
                      <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}><table className="table">
                        <thead><tr><th>Quantity</th><th>Generator</th><th>Site</th><th>Collected</th></tr></thead>
                        <tbody>{open.data!.provenance.map((p) => <tr key={p.movement_id}><td className="font-semibold">{p.qty_kg} kg</td><td>{p.generator_org}</td>
                          <td>{p.site?.name} ({p.site?.pincode})</td><td>{formatDate(p.collected_at)}</td></tr>)}</tbody></table></div>)}
                  </div>
                  <div>
                    <h3 className="mb-2 font-semibold">Movement history</h3>
                    <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}><table className="table">
                      <thead><tr><th>When</th><th>Type</th><th>kg</th><th>Note</th></tr></thead>
                      <tbody>{open.data!.movements.map((m) => <tr key={m.id}><td>{formatDateTime(m.at)}</td><td className="capitalize">{humanize(m.type)}</td><td>{m.qty_kg}</td>
                        <td>{m.reason ?? (m.collection_record_id ? 'collection receipt' : '')}{m.admin_action_id ? ' · approved by COSMY Group' : ''}</td></tr>)}</tbody></table></div>
                  </div>
                </div>
              </>)}
            </section>)}
        </div>
      </OrgGate>
    </div>
  );
}

export default function InventoryPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Inventory /></Suspense>;
}
