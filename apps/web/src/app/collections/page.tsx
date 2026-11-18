'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, apiBlob, ApiError, refresh } from '@/lib/api';

// M2 collections (v3.2 §4.1, §10, §13.6). One page, three views chosen by the active org and role:
// generator (request, confirm, report a problem, disposal register), aggregator (accept/decline, schedule, review,
// report a payout) and collection agent (assigned jobs only: start, weigh, photo, submit).

interface MeOrg { org_id: string; org_type: string; legal_name: string; role: string; verification_status: string }
interface Site { id: string; name: string; pincode: string }
interface Rec {
  id: string; status: string; qty_kg: string; qty_l: string | null; density_source: string | null; measurement_method: string;
  aggregator_reviewed: boolean; supersedes_id: string | null; server_received_at: string;
}
interface Col {
  id: string; status: string; preferred_date: string; window: string | null; uco_type: string; est_qty?: string; unit?: string;
  est_qty_kg?: string; aggregator_org_id?: string | null; claim_window_ends_at?: string | null; confirmation_overdue: boolean;
  site?: { name: string; address: string; pincode: string; contact_name: string | null; contact_mobile: string | null };
  assignment?: { agent_user_id: string; scheduled_start: string; scheduled_end: string } | null; records?: Rec[];
}

const LABEL: Record<string, string> = {
  requested: 'Requested', accepted: 'Accepted', scheduled: 'Scheduled', in_progress: 'In progress', collected: 'Awaiting confirmation',
  confirmed: 'Confirmed', disputed: 'Disputed', voided: 'Voided', cancelled: 'Cancelled', no_show: 'No-show',
  pending_confirmation: 'Pending confirmation', superseded: 'Superseded',
};

function msg(e: unknown): string {
  return e instanceof ApiError ? `${e.message}${e.requestId ? ` (request ${e.requestId})` : ''}` : 'Something went wrong.';
}

async function uploadPhoto(orgId: string, file: File): Promise<string> {
  const u = await api<{ file_id: string; upload_url: string }>('/files/upload-url', { method: 'POST', orgId,
    body: JSON.stringify({ purpose: 'evidence', mime: file.type, size_bytes: file.size }) });
  const put = await fetch(u.upload_url, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file });
  if (!put.ok) throw new Error('Upload failed');
  await api(`/files/${u.file_id}/complete`, { method: 'POST', orgId });
  return u.file_id;
}

function gps(): Promise<{ lat?: string; lng?: string; gps_accuracy_m?: number }> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve({});
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude.toFixed(6), lng: p.coords.longitude.toFixed(6), gps_accuracy_m: Math.round(p.coords.accuracy) }),
      () => resolve({}), { timeout: 8000 });
  });
}

export default function Collections() {
  const router = useRouter();
  const [orgs, setOrgs] = useState<MeOrg[]>([]);
  const [org, setOrg] = useState<MeOrg | null>(null);
  const [rows, setRows] = useState<Col[]>([]);
  const [open, setOpen] = useState<Col | null>(null);
  const [sites, setSites] = useState<Site[]>([]);
  const [agents, setAgents] = useState<{ user_id: string; name: string | null; email: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const view = org?.role === 'collection_agent' ? 'agent' : org?.org_type === 'generator' ? 'generator' : org?.org_type === 'aggregator' ? 'aggregator' : null;

  useEffect(() => {
    (async () => {
      try {
        const me = await api<{ organizations: MeOrg[] }>('/me');
        setOrgs(me.organizations);
        const wanted = new URLSearchParams(window.location.search).get('org');
        setOrg(me.organizations.find((o) => o.org_id === wanted) ?? me.organizations[0] ?? null);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401 && !(await refresh())) router.push('/login');
        else setError(msg(e));
      }
    })();
  }, [router]);

  const load = useCallback(async () => {
    if (!org) return;
    try {
      setRows(await api<Col[]>('/collections', { orgId: org.org_id }));
      if (org.org_type === 'generator' && org.role !== 'collection_agent') setSites(await api<Site[]>(`/orgs/${org.org_id}/sites`, { orgId: org.org_id }));
      if (org.org_type === 'aggregator' && org.role === 'org_owner') {
        const m = await api<{ user_id: string | null; role: string; status: string; name: string | null; email: string }[]>(`/orgs/${org.org_id}/members`, { orgId: org.org_id });
        setAgents(m.filter((x) => x.role === 'collection_agent' && x.status === 'active' && x.user_id) as { user_id: string; name: string | null; email: string }[]);
      }
    } catch (e) {
      setError(msg(e));
    }
  }, [org]);
  useEffect(() => { void load(); }, [load]);

  async function openRow(id: string) {
    if (!org) return;
    try { setOpen(await api<Col>(`/collections/${id}`, { orgId: org.org_id })); } catch (e) { setError(msg(e)); }
  }

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true); setError(null); setNotice(null);
    try {
      await fn();
      setNotice(done);
      await load();
      if (open) await openRow(open.id);
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(false);
    }
  }

  const post = (path: string, body: unknown = {}, idempotent = false) =>
    api(path, { method: 'POST', orgId: org!.org_id, body: JSON.stringify(body), idempotent });

  function requestPickup(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body: Record<string, string> = {};
    for (const k of ['site_id', 'est_qty', 'unit', 'uco_type', 'preferred_date', 'window', 'instructions']) {
      const v = String(f.get(k) ?? '').trim();
      if (v) body[k] = v;
    }
    const form = e.currentTarget;
    void act(async () => { await post('/collections', body, true); form.reset(); }, 'Pickup requested.');
  }

  function schedule(e: FormEvent<HTMLFormElement>, reassign: boolean) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const date = String(f.get('date'));
    const body = { agent_user_id: String(f.get('agent_user_id')).trim(), vehicle_no: String(f.get('vehicle_no') ?? '').trim() || undefined,
      slot_start: new Date(`${date}T${f.get('from')}:00+05:30`).toISOString(), slot_end: new Date(`${date}T${f.get('to')}:00+05:30`).toISOString() };
    void act(() => post(`/collections/${open!.id}/${reassign ? 'reassign' : 'schedule'}`, body), reassign ? 'Agent reassigned.' : 'Pickup scheduled.');
  }

  function submitRecord(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const photo = f.get('photo') as File | null;
    if (!photo || photo.size === 0) { setError('A scale photo is required.'); return; }
    void act(async () => {
      const fileId = await uploadPhoto(org!.org_id, photo);
      const where = await gps();
      await post(`/collections/${open!.id}/records`, {
        qty: String(f.get('qty')).trim(), unit: String(f.get('unit')), measurement_method: String(f.get('measurement_method')),
        scale_ref: String(f.get('scale_ref') ?? '').trim() || undefined, contamination: f.get('contamination') === 'on',
        quality: { water: String(f.get('water')) }, client_submitted_at: new Date().toISOString(), ...where,
        evidence: [{ file_id: fileId, kind: 'scale_photo' }],
      }, true);
    }, 'Collection recorded. The generator will be asked to confirm.');
  }

  /** §10.4 ordinary correction (UAT-16): aggregator owner, only while the record awaits the generator. */
  function correctRecord(e: FormEvent<HTMLFormElement>, rid: string) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const photo = f.get('photo') as File | null;
    if (!photo || photo.size === 0) { setError('A scale photo is required for the corrected record.'); return; }
    void act(async () => {
      const fileId = await uploadPhoto(org!.org_id, photo);
      await post(`/collections/${open!.id}/records/${rid}/supersede`, { qty: String(f.get('qty')).trim(), unit: String(f.get('unit')),
        measurement_method: String(f.get('measurement_method')), reason: String(f.get('reason')).trim(), evidence: [{ file_id: fileId, kind: 'scale_photo' }] }, true);
    }, 'Corrected record saved. The original stays on file; the generator must confirm the new figure.');
  }

  function reportPayout(e: FormEvent<HTMLFormElement>, rid: string) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const rupees = String(f.get('amount')).trim();
    if (!/^\d+(\.\d{1,2})?$/.test(rupees)) { setError('Enter the amount in rupees, e.g. 2250 or 2250.50.'); return; }
    const [r, p = ''] = rupees.split('.');
    const amount_paise = String(BigInt(r) * 100n + BigInt(p.padEnd(2, '0') || '0'));
    void act(() => post(`/collections/${open!.id}/records/${rid}/settlements`, { amount_paise, method: String(f.get('method')),
      reference_no: String(f.get('reference_no') ?? '').trim() || undefined, settled_on: String(f.get('settled_on')) }, true), 'Payout reported.');
  }

  function dispute(rid: string) {
    const description = window.prompt('What is wrong with this collection? (at least 5 characters)');
    if (!description) return;
    void act(() => post(`/collections/${open!.id}/records/${rid}/dispute`, { description }), 'Problem reported. COSMY will review it.');
  }

  function withReason(path: string, done: string, key: 'reason' | 'note' = 'reason') {
    const v = window.prompt('Reason (at least 5 characters)');
    if (!v) return;
    void act(() => post(path, { [key]: v }), done);
  }

  const current = open?.records?.filter((r) => r.status !== 'superseded' && r.status !== 'voided').at(-1);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold">Collections</h1>
        <div className="flex items-center gap-2">
          <label className="label sr-only" htmlFor="org">Organization</label>
          <select id="org" className="input" value={org?.org_id ?? ''} onChange={(e) => { setOpen(null); setOrg(orgs.find((o) => o.org_id === e.target.value) ?? null); }}>
            {orgs.map((o) => <option key={o.org_id} value={o.org_id}>{o.legal_name} · {o.org_type} · {o.role.replace('org_', '')}</option>)}
          </select>
          <Link className="btn" href="/dashboard">Dashboard</Link>
        </div>
      </div>

      {error && <p className="card error" role="alert">{error}</p>}
      {notice && <p className="card" role="status">{notice}</p>}
      {org && org.verification_status !== 'verified' && <p className="card muted">This organization must be verified by COSMY before it can take part in collections.</p>}

      {view === 'generator' && org?.role !== 'collection_agent' && (
        <form onSubmit={requestPickup} className="card grid gap-4 sm:grid-cols-2">
          <h2 className="font-semibold sm:col-span-2">Request a pickup</h2>
          <div><label className="label" htmlFor="site_id">Site</label>
            <select className="input" id="site_id" name="site_id" required>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.pincode})</option>)}
            </select></div>
          <div className="grid grid-cols-2 gap-2">
            <div><label className="label" htmlFor="est_qty">Estimated quantity</label><input className="input" id="est_qty" name="est_qty" required pattern="\d+(\.\d{1,3})?" /></div>
            <div><label className="label" htmlFor="unit">Unit</label><select className="input" id="unit" name="unit"><option value="kg">kg</option><option value="l">litres</option></select></div>
          </div>
          <div><label className="label" htmlFor="uco_type">Oil type</label><input className="input" id="uco_type" name="uco_type" required defaultValue="used_cooking_oil" /></div>
          <div><label className="label" htmlFor="preferred_date">Preferred date</label><input className="input" type="date" id="preferred_date" name="preferred_date" required /></div>
          <div><label className="label" htmlFor="window">Time window</label><input className="input" id="window" name="window" placeholder="10:00-12:00" /></div>
          <div><label className="label" htmlFor="instructions">Instructions</label><input className="input" id="instructions" name="instructions" /></div>
          <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
            <button className="btn" disabled={busy || sites.length === 0}>Request pickup</button>
            {sites.length === 0 && <span className="muted text-sm">Add a site to your organization first.</span>}
            <a className="text-sm underline" href="#" onClick={async (e) => {
              e.preventDefault();
              try {
                if (!org) return;
                const url = URL.createObjectURL(await apiBlob(`/orgs/${org.org_id}/exports/uco-disposal.csv`, { orgId: org.org_id }));
                Object.assign(document.createElement('a'), { href: url, download: 'uco-disposal.csv' }).click();
                URL.revokeObjectURL(url);
              } catch (err) { setError(msg(err)); }
            }}>Download UCO disposal register (CSV)</a>
          </div>
        </form>
      )}

      <section className="card">
        <h2 className="font-semibold">{view === 'agent' ? 'Your assigned pickups' : 'Pickups'}</h2>
        {rows.length === 0 ? <p className="muted mt-2 text-sm">Nothing here yet.</p> : (
          <ul className="mt-3 divide-y" style={{ borderColor: 'var(--border)' }}>
            {rows.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <button className="text-left underline-offset-2 hover:underline" onClick={() => openRow(c.id)}>
                  <strong>{c.site?.name ?? 'Site'}</strong> <span className="muted text-sm">· {c.preferred_date.slice(0, 10)}{c.window ? ` ${c.window}` : ''}
                  {c.est_qty_kg ? ` · est. ${c.est_qty_kg} kg` : ''}</span>
                </button>
                <span className="flex gap-2">
                  {c.confirmation_overdue && <span className="chip">Confirmation overdue</span>}
                  <span className="chip">{LABEL[c.status] ?? c.status}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {open && org && (
        <section className="card space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-semibold">{open.site?.name} · {LABEL[open.status] ?? open.status}</h2>
              <p className="muted text-sm">{open.site?.address}, {open.site?.pincode}
                {open.site?.contact_name ? ` · ${open.site.contact_name}` : ''}{open.site?.contact_mobile ? ` ${open.site.contact_mobile}` : ''}</p>
              {open.assignment && <p className="muted text-sm">Scheduled {new Date(open.assignment.scheduled_start).toLocaleString('en-IN')}
                – {new Date(open.assignment.scheduled_end).toLocaleTimeString('en-IN')}</p>}
              {open.claim_window_ends_at && open.status === 'confirmed' &&
                <p className="muted text-sm">Problems can be reported until {new Date(open.claim_window_ends_at).toLocaleString('en-IN')}.</p>}
            </div>
            <button className="btn" onClick={() => setOpen(null)}>Close</button>
          </div>

          {(open.records ?? []).length > 0 && (
            <table className="w-full text-sm">
              <thead><tr className="text-left"><th>Record</th><th>Quantity</th><th>Method</th><th>Status</th><th /></tr></thead>
              <tbody>
                {open.records!.map((r) => (
                  <tr key={r.id} className="align-top">
                    <td>{new Date(r.server_received_at).toLocaleString('en-IN')}{r.supersedes_id ? ' (correction)' : ''}</td>
                    <td>{r.qty_kg} kg{r.qty_l ? ` (${r.qty_l} L, ${r.density_source === 'measured' ? 'measured' : 'default'} density)` : ''}</td>
                    <td>{r.measurement_method.replace('_', ' ')}</td>
                    <td>{LABEL[r.status] ?? r.status}{r.status === 'pending_confirmation' && !r.aggregator_reviewed ? ' · awaiting aggregator review' : ''}</td>
                    <td className="space-x-2 whitespace-nowrap">
                      {view === 'generator' && r.status === 'pending_confirmation' && r.aggregator_reviewed && (
                        <button className="btn" disabled={busy} onClick={() => act(() => post(`/collections/${open.id}/records/${r.id}/confirm`), 'Collection confirmed.')}>Confirm</button>)}
                      {view === 'generator' && (r.status === 'pending_confirmation' || (r.status === 'confirmed' && open.status === 'confirmed')) && (
                        <button className="btn" disabled={busy} onClick={() => dispute(r.id)}>Report a problem</button>)}
                      {view === 'aggregator' && r.status === 'pending_confirmation' && !r.aggregator_reviewed && (
                        <button className="btn" disabled={busy} onClick={() => act(() => post(`/collections/${open.id}/records/${r.id}/aggregator-confirm`), 'Record reviewed.')}>Mark reviewed</button>)}
                      {view === 'aggregator' && org.role === 'org_owner' && r.status === 'confirmed' && open.status === 'confirmed' && (
                        <button className="btn" disabled={busy} onClick={() => dispute(r.id)}>Report a problem</button>)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {view === 'aggregator' && (
            <div className="space-y-3">
              {open.status === 'requested' && (
                <div className="flex gap-2">
                  <button className="btn" disabled={busy} onClick={() => act(() => post(`/collections/${open.id}/accept`), 'Pickup accepted.')}>Accept</button>
                  <button className="btn" disabled={busy} onClick={() => withReason(`/collections/${open.id}/decline`, 'Declined. COSMY will reroute it.')}>Decline</button>
                </div>)}
              {['accepted', 'no_show', 'scheduled'].includes(open.status) && (
                <form onSubmit={(e) => schedule(e, open.status === 'scheduled')} className="grid gap-3 sm:grid-cols-5">
                  <div><label className="label" htmlFor="date">Date</label><input className="input" type="date" id="date" name="date" required /></div>
                  <div><label className="label" htmlFor="from">From</label><input className="input" type="time" id="from" name="from" required /></div>
                  <div><label className="label" htmlFor="to">To</label><input className="input" type="time" id="to" name="to" required /></div>
                  <div><label className="label" htmlFor="agent_user_id">Agent</label>
                    {agents.length > 0 ? (
                      <select className="input" id="agent_user_id" name="agent_user_id" required>
                        {agents.map((a) => <option key={a.user_id} value={a.user_id}>{a.name ?? a.email}</option>)}
                      </select>) : <input className="input" id="agent_user_id" name="agent_user_id" required placeholder="Agent user ID" />}</div>
                  <div><label className="label" htmlFor="vehicle_no">Vehicle</label><input className="input" id="vehicle_no" name="vehicle_no" /></div>
                  <div className="sm:col-span-5"><button className="btn" disabled={busy}>{open.status === 'scheduled' ? 'Reassign' : 'Schedule'}</button></div>
                </form>)}
              {current && org.role === 'org_owner' && open.status === 'collected' && current.status === 'pending_confirmation' && (
                <form onSubmit={(e) => correctRecord(e, current.id)} className="grid gap-3 sm:grid-cols-5">
                  <p className="muted text-xs sm:col-span-5">Correct the record before the generator confirms it. The original is kept and shown as superseded.</p>
                  <div><label className="label" htmlFor="cqty">Correct quantity</label><input className="input" id="cqty" name="qty" required pattern="\d+(\.\d{1,3})?" /></div>
                  <div><label className="label" htmlFor="cunit">Unit</label><select className="input" id="cunit" name="unit"><option value="kg">kg</option><option value="l">litres</option></select></div>
                  <div><label className="label" htmlFor="cmethod">Scale</label><select className="input" id="cmethod" name="measurement_method">
                    <option value="platform_scale">Platform scale</option><option value="hanging_scale">Hanging scale</option><option value="weighbridge">Weighbridge</option></select></div>
                  <div><label className="label" htmlFor="creason">Reason</label><input className="input" id="creason" name="reason" required minLength={5} /></div>
                  <div><label className="label" htmlFor="cphoto">Scale photo</label><input className="input" type="file" id="cphoto" name="photo" accept="image/jpeg,image/png,image/webp" required /></div>
                  <div className="sm:col-span-5"><button className="btn" disabled={busy}>Save correction</button></div>
                </form>)}
              {current && ['collected', 'confirmed', 'disputed'].includes(open.status) && (
                <form onSubmit={(e) => reportPayout(e, current.id)} className="grid gap-3 sm:grid-cols-5">
                  <p className="muted text-xs sm:col-span-5">Payout to the generator, paid outside the platform. Reported by the parties; COSMY does not process, hold or verify these funds.</p>
                  <div><label className="label" htmlFor="amount">Amount (₹)</label><input className="input" id="amount" name="amount" required /></div>
                  <div><label className="label" htmlFor="method">Method</label><select className="input" id="method" name="method">
                    {['UPI', 'NEFT', 'RTGS', 'IMPS', 'cheque', 'cash', 'other'].map((m) => <option key={m}>{m}</option>)}</select></div>
                  <div><label className="label" htmlFor="reference_no">Reference</label><input className="input" id="reference_no" name="reference_no" /></div>
                  <div><label className="label" htmlFor="settled_on">Paid on</label><input className="input" type="date" id="settled_on" name="settled_on" required /></div>
                  <div className="self-end"><button className="btn" disabled={busy}>Report payout</button></div>
                </form>)}
              {['requested', 'accepted', 'scheduled'].includes(open.status) && (
                <button className="btn" disabled={busy} onClick={() => withReason(`/collections/${open.id}/cancel`, 'Pickup cancelled.')}>Cancel pickup</button>)}
            </div>
          )}

          {view === 'generator' && ['requested', 'accepted', 'scheduled'].includes(open.status) && (
            <button className="btn" disabled={busy} onClick={() => withReason(`/collections/${open.id}/cancel`, 'Pickup cancelled.')}>Cancel pickup</button>)}

          {view === 'agent' && (
            <div className="space-y-3">
              {open.status === 'scheduled' && (
                <button className="btn" disabled={busy} onClick={() => act(() => post(`/collections/${open.id}/start`), 'Pickup started.')}>Start pickup</button>)}
              {['scheduled', 'in_progress'].includes(open.status) && (
                <button className="btn" disabled={busy} onClick={() => withReason(`/collections/${open.id}/no-show`, 'Marked as no-show.', 'note')}>Nobody available (no-show)</button>)}
              {open.status === 'in_progress' && (
                <form onSubmit={submitRecord} className="grid gap-3 sm:grid-cols-2">
                  <h3 className="font-semibold sm:col-span-2">Record the collection</h3>
                  <div className="grid grid-cols-2 gap-2">
                    <div><label className="label" htmlFor="qty">Weighed quantity</label><input className="input" id="qty" name="qty" required pattern="\d+(\.\d{1,3})?" inputMode="decimal" /></div>
                    <div><label className="label" htmlFor="unit2">Unit</label><select className="input" id="unit2" name="unit"><option value="kg">kg</option><option value="l">litres</option></select></div>
                  </div>
                  <div><label className="label" htmlFor="measurement_method">Scale</label><select className="input" id="measurement_method" name="measurement_method">
                    <option value="platform_scale">Platform scale</option><option value="hanging_scale">Hanging scale</option><option value="weighbridge">Weighbridge</option></select></div>
                  <div><label className="label" htmlFor="scale_ref">Scale ID</label><input className="input" id="scale_ref" name="scale_ref" /></div>
                  <div><label className="label" htmlFor="water">Visible water</label><select className="input" id="water" name="water">
                    <option value="none">None</option><option value="some">Some</option><option value="heavy">Heavy</option></select></div>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="contamination" /> Food debris or other contamination</label>
                  <div className="sm:col-span-2"><label className="label" htmlFor="photo">Photo of the scale display (required)</label>
                    <input className="input" type="file" id="photo" name="photo" accept="image/jpeg,image/png,image/webp" capture="environment" required /></div>
                  <p className="muted text-xs sm:col-span-2">Your location is attached if you allow it. The generator must confirm this record; it is never confirmed automatically.</p>
                  <div className="sm:col-span-2"><button className="btn" disabled={busy}>{busy ? 'Submitting…' : 'Submit record'}</button></div>
                </form>)}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
