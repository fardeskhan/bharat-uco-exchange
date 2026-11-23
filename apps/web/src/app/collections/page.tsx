'use client';
import { FormEvent, Suspense, useCallback, useState } from 'react';
import Link from 'next/link';
import { api, apiBlob, json } from '@/lib/api';
import { ClientError } from '@/lib/errors';
import { formatDateTime, humanize, KG_PATTERN, parseKg, parseRupees, RUPEE_PATTERN } from '@/lib/format';
import { COLLECTION_STATUS, label } from '@/lib/labels';
import { can } from '@/lib/permissions';
import { filesIn, PHOTO_ACCEPT, requireFiles, uploadFile } from '@/lib/upload';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { orgHref, useOrgSelection } from '@/lib/use-org';
import { Alerts, OrgGate, OrgPicker, PageHeader, SectionError } from '@/components/ui';

// M2 collections (v3.2 §4.1, §10, §13.6). One page, three views chosen by the active org and role:
// generator (request, confirm, report a problem, disposal register), aggregator (accept/decline, schedule, review,
// report a payout) and collection agent (assigned jobs only: start, weigh, photo, submit). Each action shows only with the
// permission the API requires for it (SPEC-50); the agent picker uses GET /orgs/:id/collection-agents (SPEC-51).

interface Site { id: string; name: string; pincode: string }
interface Agent { user_id: string; name: string }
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

function gps(): Promise<{ lat?: string; lng?: string; gps_accuracy_m?: number }> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve({});
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude.toFixed(6), lng: p.coords.longitude.toFixed(6), gps_accuracy_m: Math.round(p.coords.accuracy) }),
      () => resolve({}), { timeout: 8000 });
  });
}

/** The live record: the latest one that is neither superseded nor voided, by server receipt time (not list order). */
function liveRecord(records: Rec[] | undefined): Rec | undefined {
  return (records ?? []).filter((r) => r.status !== 'superseded' && r.status !== 'voided')
    .reduce<Rec | undefined>((a, r) => (!a || r.server_received_at > a.server_received_at ? r : a), undefined);
}

const text = (f: FormData, k: string) => String(f.get(k) ?? '').trim();

function Collections() {
  const { session, orgs, org, select, loading } = useOrgSelection('collections');
  const orgId = org?.org_id;
  const view = org?.role === 'collection_agent' ? 'agent' : org?.org_type === 'generator' ? 'generator' : org?.org_type === 'aggregator' ? 'aggregator' : null;
  const mayRequest = can(org, 'collection:request');
  const mayConfirm = can(org, 'collection:confirm');
  const mayManage = can(org, 'collection:manage');
  const mayExecute = can(org, 'collection:execute');
  const mayReport = can(org, 'settlement:report');
  const [openId, setOpenId] = useState<string | null>(null);

  const rowsLoader = useCallback(() => api<Col[]>('/collections', { orgId }), [orgId]);
  const sitesLoader = useCallback(() => api<Site[]>(`/orgs/${orgId}/sites`, { orgId }), [orgId]);
  const agentsLoader = useCallback(() => api<Agent[]>(`/orgs/${orgId}/collection-agents`, { orgId }), [orgId]);
  const openLoader = useCallback(() => api<Col>(`/collections/${openId}`, { orgId }), [orgId, openId]);
  const rows = useLoad(orgId ? rowsLoader : null);
  const sites = useLoad(orgId && view === 'generator' && mayRequest ? sitesLoader : null);
  const agents = useLoad(orgId && view === 'aggregator' && mayManage ? agentsLoader : null);
  const open = useLoad(orgId && openId ? openLoader : null);

  const reloadAll = useCallback(async () => { await Promise.all([rows.reload(), open.reload()]); }, [rows, open]);
  const { busy, error, notice, run, setError } = useAction(reloadAll);

  const post = (path: string, body: unknown = {}, idempotencyKey?: string) => api(path, { method: 'POST', orgId, ...json(body), idempotencyKey });
  const resetOn = (form: HTMLFormElement) => (ok: boolean) => { if (ok) form.reset(); };
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));

  function switchOrg(id: string) { setOpenId(null); select(id); }

  function requestPickup(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const body: Record<string, string> = {};
    for (const k of ['site_id', 'est_qty', 'unit', 'uco_type', 'preferred_date', 'window', 'instructions']) { const v = text(f, k); if (v) body[k] = v; }
    void run('request', (k) => post('/collections', body, k), 'Pickup requested.').then(resetOn(form));
  }

  function schedule(e: FormEvent<HTMLFormElement>, c: Col, reassign: boolean) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const date = text(f, 'date');
    const body = { agent_user_id: text(f, 'agent_user_id'), vehicle_no: text(f, 'vehicle_no') || undefined,
      slot_start: new Date(`${date}T${f.get('from')}:00+05:30`).toISOString(), slot_end: new Date(`${date}T${f.get('to')}:00+05:30`).toISOString() };
    void run('schedule', () => post(`/collections/${c.id}/${reassign ? 'reassign' : 'schedule'}`, body), reassign ? 'Agent reassigned.' : 'Pickup scheduled.');
  }

  function submitRecord(e: FormEvent<HTMLFormElement>, c: Col) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    try { // everything is checked before the photo is uploaded
      const qty = parseKg(text(f, 'qty'), 'weighed quantity');
      const [photo] = requireFiles(filesIn(form, 'photo'), { accept: PHOTO_ACCEPT, what: 'scale photo' });
      if (!window.confirm(`Submit ${qty} ${text(f, 'unit') === 'l' ? 'litres' : 'kg'}? The generator will be asked to confirm it.`)) return;
      void run('record', async (k) => {
        const fileId = await uploadFile(orgId!, 'evidence', photo);
        const where = await gps();
        await post(`/collections/${c.id}/records`, {
          qty, unit: text(f, 'unit'), measurement_method: text(f, 'measurement_method'), scale_ref: text(f, 'scale_ref') || undefined,
          contamination: f.get('contamination') === 'on', quality: { water: text(f, 'water') }, client_submitted_at: new Date().toISOString(), ...where,
          evidence: [{ file_id: fileId, kind: 'scale_photo' }],
        }, k);
      }, 'Collection recorded. The generator will be asked to confirm.');
    } catch (err) { fail(err); }
  }

  /** §10.4 ordinary correction (UAT-16): only while the record awaits the generator. */
  function correctRecord(e: FormEvent<HTMLFormElement>, c: Col, rid: string) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    try {
      const qty = parseKg(text(f, 'qty'), 'corrected quantity');
      const reason = text(f, 'reason');
      if (reason.length < 5) throw new ClientError('Give the reason for the correction (at least 5 characters).');
      const [photo] = requireFiles(filesIn(form, 'photo'), { accept: PHOTO_ACCEPT, what: 'scale photo for the corrected record' });
      if (!window.confirm(`Replace the record with ${qty}? The original stays on file as superseded.`)) return;
      void run('correct', async (k) => {
        const fileId = await uploadFile(orgId!, 'evidence', photo);
        await post(`/collections/${c.id}/records/${rid}/supersede`, { qty, unit: text(f, 'unit'), measurement_method: text(f, 'measurement_method'), reason,
          evidence: [{ file_id: fileId, kind: 'scale_photo' }] }, k);
      }, 'Corrected record saved. The original stays on file; the generator must confirm the new figure.');
    } catch (err) { fail(err); }
  }

  function reportPayout(e: FormEvent<HTMLFormElement>, c: Col, rid: string) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run('payout', (k) => post(`/collections/${c.id}/records/${rid}/settlements`, { amount_paise: parseRupees(text(f, 'amount')), method: text(f, 'method'),
      reference_no: text(f, 'reference_no') || undefined, settled_on: text(f, 'settled_on') }, k), 'Payout reported.').then(resetOn(form));
  }

  /** Asks for a reason; null when cancelled. Too-short reasons are reported, not silently dropped. */
  function askReason(question: string): string | null {
    const v = window.prompt(question);
    if (v === null) return null;
    if (v.trim().length < 5) { setError('The reason must be at least 5 characters.'); return null; }
    return v.trim();
  }
  function dispute(c: Col, rid: string) {
    const description = askReason('What is wrong with this collection? (at least 5 characters)');
    if (description) void run('dispute', () => post(`/collections/${c.id}/records/${rid}/dispute`, { description }), 'Problem reported. COSMY will review it.');
  }
  function withReason(slot: string, path: string, done: string, key: 'reason' | 'note' = 'reason') {
    const v = askReason('Reason (at least 5 characters)');
    if (v) void run(slot, () => post(path, { [key]: v }), done);
  }

  async function downloadRegister() {
    try {
      const url = URL.createObjectURL(await apiBlob(`/orgs/${orgId}/exports/uco-disposal.csv`, { orgId }));
      Object.assign(document.createElement('a'), { href: url, download: 'uco-disposal.csv' }).click();
      URL.revokeObjectURL(url);
    } catch (err) { fail(err); }
  }

  const c = open.data;
  const current = liveRecord(c?.records);
  const agentList = agents.data ?? [];

  return (
    <div className="space-y-6">
      <PageHeader title="Collections">
        <OrgPicker orgs={orgs} org={org} onSelect={switchOrg} showRole />
        {orgId && org?.org_type === 'aggregator' && can(org, 'inventory:manage') && <Link className="btn" href={orgHref('/inventory', orgId)}>Inventory</Link>}
        <Link className="btn" href="/dashboard">Dashboard</Link>
      </PageHeader>
      <OrgGate loading={loading} error={session.error} org={org}
        empty="None of your organizations takes part in collections. Collections are for verified generators and aggregators (owners, staff and collection agents).">
        <Alerts error={error} notice={notice} />

        {view === 'generator' && (mayRequest || can(org, 'org:manage')) && (
          <section className="card space-y-4">
            {mayRequest && (
              <form onSubmit={requestPickup} className="grid gap-4 sm:grid-cols-2">
                <h2 className="font-semibold sm:col-span-2">Request a pickup</h2>
                <SectionError what="sites" error={sites.error} />
                <div><label className="label" htmlFor="site_id">Site</label>
                  <select className="input" id="site_id" name="site_id" required>
                    {(sites.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name} ({s.pincode})</option>)}
                  </select></div>
                <div className="grid grid-cols-2 gap-2">
                  <div><label className="label" htmlFor="est_qty">Estimated quantity</label><input className="input" id="est_qty" name="est_qty" required pattern={KG_PATTERN} /></div>
                  <div><label className="label" htmlFor="unit">Unit</label><select className="input" id="unit" name="unit"><option value="kg">kg</option><option value="l">litres</option></select></div>
                </div>
                <div><label className="label" htmlFor="uco_type">Oil type</label><input className="input" id="uco_type" name="uco_type" required defaultValue="used_cooking_oil" /></div>
                <div><label className="label" htmlFor="preferred_date">Preferred date</label><input className="input" type="date" id="preferred_date" name="preferred_date" required /></div>
                <div><label className="label" htmlFor="window">Time window</label><input className="input" id="window" name="window" placeholder="10:00-12:00" /></div>
                <div><label className="label" htmlFor="instructions">Instructions</label><input className="input" id="instructions" name="instructions" /></div>
                <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
                  <button className="btn" disabled={busy || !sites.data?.length}>Request pickup</button>
                  {sites.data?.length === 0 && <span className="muted text-sm">Add a site to your organization first.</span>}
                </div>
              </form>)}
            {can(org, 'org:manage') && (
              <button type="button" className="text-sm underline" onClick={() => void downloadRegister()}>Download UCO disposal register (CSV)</button>)}
          </section>
        )}

        <section className="card">
          <h2 className="font-semibold">{view === 'agent' ? 'Your assigned pickups' : 'Pickups'}</h2>
          <SectionError what="pickups" error={rows.error} />
          {rows.data?.length === 0 ? <p className="muted mt-2 text-sm">Nothing here yet.</p> : (
            <ul className="mt-3 divide-y" style={{ borderColor: 'var(--border)' }}>
              {(rows.data ?? []).map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                  <button className="text-left underline-offset-2 hover:underline" onClick={() => setOpenId(r.id)}>
                    <strong>{r.site?.name ?? 'Site'}</strong> <span className="muted text-sm">· {r.preferred_date.slice(0, 10)}{r.window ? ` ${r.window}` : ''}
                    {r.est_qty_kg ? ` · est. ${r.est_qty_kg} kg` : ''}</span>
                  </button>
                  <span className="flex gap-2">
                    {r.confirmation_overdue && <span className="chip">Confirmation overdue</span>}
                    <span className="chip">{label(COLLECTION_STATUS, r.status)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {openId && (
          <section className="card space-y-4">
            <SectionError what="this pickup" error={open.error} />
            {!c ? <p className="muted">{open.loading ? 'Loading…' : ''}</p> : (<>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="font-semibold">{c.site?.name} · {label(COLLECTION_STATUS, c.status)}</h2>
                  <p className="muted text-sm">{c.site?.address}, {c.site?.pincode}
                    {c.site?.contact_name ? ` · ${c.site.contact_name}` : ''}{c.site?.contact_mobile ? ` ${c.site.contact_mobile}` : ''}</p>
                  {c.assignment && <p className="muted text-sm">Scheduled {formatDateTime(c.assignment.scheduled_start)}
                    – {new Date(c.assignment.scheduled_end).toLocaleTimeString('en-IN')}</p>}
                  {c.claim_window_ends_at && c.status === 'confirmed' &&
                    <p className="muted text-sm">Problems can be reported until {formatDateTime(c.claim_window_ends_at)}.</p>}
                </div>
                <button className="btn" onClick={() => setOpenId(null)}>Close</button>
              </div>

              {(c.records ?? []).length > 0 && (
                <table className="w-full text-sm">
                  <thead><tr className="text-left"><th>Record</th><th>Quantity</th><th>Method</th><th>Status</th><th /></tr></thead>
                  <tbody>
                    {c.records!.map((r) => (
                      <tr key={r.id} className="align-top">
                        <td>{formatDateTime(r.server_received_at)}{r.supersedes_id ? ' (correction)' : ''}</td>
                        <td>{r.qty_kg} kg{r.qty_l ? ` (${r.qty_l} L, ${r.density_source === 'measured' ? 'measured' : 'default'} density)` : ''}</td>
                        <td>{humanize(r.measurement_method)}</td>
                        <td>{label(COLLECTION_STATUS, r.status)}{r.status === 'pending_confirmation' && !r.aggregator_reviewed ? ' · awaiting aggregator review' : ''}</td>
                        <td className="space-x-2 whitespace-nowrap">
                          {view === 'generator' && mayConfirm && r.status === 'pending_confirmation' && r.aggregator_reviewed && (
                            <button className="btn" disabled={busy} onClick={() => {
                              if (window.confirm(`Confirm that ${r.qty_kg} kg was collected? This cannot be undone; problems can be reported during the claim window.`)) {
                                void run('confirm', () => post(`/collections/${c.id}/records/${r.id}/confirm`), 'Collection confirmed.');
                              }
                            }}>Confirm</button>)}
                          {view === 'generator' && mayConfirm && (r.status === 'pending_confirmation' || (r.status === 'confirmed' && c.status === 'confirmed')) && (
                            <button className="btn" disabled={busy} onClick={() => dispute(c, r.id)}>Report a problem</button>)}
                          {view === 'aggregator' && mayManage && r.status === 'pending_confirmation' && !r.aggregator_reviewed && (
                            <button className="btn" disabled={busy} onClick={() => void run('review', () => post(`/collections/${c.id}/records/${r.id}/aggregator-confirm`), 'Record reviewed.')}>Mark reviewed</button>)}
                          {view === 'aggregator' && mayConfirm && r.status === 'confirmed' && c.status === 'confirmed' && (
                            <button className="btn" disabled={busy} onClick={() => dispute(c, r.id)}>Report a problem</button>)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {view === 'aggregator' && (
                <div className="space-y-3">
                  {mayManage && c.status === 'requested' && (
                    <div className="flex gap-2">
                      <button className="btn" disabled={busy} onClick={() => void run('accept', () => post(`/collections/${c.id}/accept`), 'Pickup accepted.')}>Accept</button>
                      <button className="btn" disabled={busy} onClick={() => withReason('decline', `/collections/${c.id}/decline`, 'Declined. COSMY will reroute it.')}>Decline</button>
                    </div>)}
                  {mayManage && ['accepted', 'no_show', 'scheduled'].includes(c.status) && (
                    <form onSubmit={(e) => schedule(e, c, c.status === 'scheduled')} className="grid gap-3 sm:grid-cols-5">
                      <div><label className="label" htmlFor="date">Date</label><input className="input" type="date" id="date" name="date" required /></div>
                      <div><label className="label" htmlFor="from">From</label><input className="input" type="time" id="from" name="from" required /></div>
                      <div><label className="label" htmlFor="to">To</label><input className="input" type="time" id="to" name="to" required /></div>
                      <div><label className="label" htmlFor="agent_user_id">Agent</label>
                        <select className="input" id="agent_user_id" name="agent_user_id" required defaultValue={c.assignment?.agent_user_id}>
                          {agentList.map((a) => <option key={a.user_id} value={a.user_id}>{a.name}</option>)}
                        </select></div>
                      <div><label className="label" htmlFor="vehicle_no">Vehicle</label><input className="input" id="vehicle_no" name="vehicle_no" /></div>
                      <SectionError what="collection agents" error={agents.error} />
                      {agents.data?.length === 0 && <p className="muted text-sm sm:col-span-5">No active collection agents. The owner can invite one from the organization page.</p>}
                      <div className="sm:col-span-5"><button className="btn" disabled={busy || agentList.length === 0}>{c.status === 'scheduled' ? 'Reassign' : 'Schedule'}</button></div>
                    </form>)}
                  {mayManage && current && c.status === 'collected' && current.status === 'pending_confirmation' && (
                    <form onSubmit={(e) => correctRecord(e, c, current.id)} className="grid gap-3 sm:grid-cols-5">
                      <p className="muted text-xs sm:col-span-5">Correct the record before the generator confirms it. The original is kept and shown as superseded.</p>
                      <div><label className="label" htmlFor="cqty">Correct quantity</label><input className="input" id="cqty" name="qty" required pattern={KG_PATTERN} /></div>
                      <div><label className="label" htmlFor="cunit">Unit</label><select className="input" id="cunit" name="unit"><option value="kg">kg</option><option value="l">litres</option></select></div>
                      <div><label className="label" htmlFor="cmethod">Scale</label><select className="input" id="cmethod" name="measurement_method">
                        <option value="platform_scale">Platform scale</option><option value="hanging_scale">Hanging scale</option><option value="weighbridge">Weighbridge</option></select></div>
                      <div><label className="label" htmlFor="creason">Reason</label><input className="input" id="creason" name="reason" required minLength={5} /></div>
                      <div><label className="label" htmlFor="cphoto">Scale photo</label><input className="input" type="file" id="cphoto" name="photo" accept={PHOTO_ACCEPT} required /></div>
                      <div className="sm:col-span-5"><button className="btn" disabled={busy}>Save correction</button></div>
                    </form>)}
                  {mayReport && current && ['collected', 'confirmed', 'disputed'].includes(c.status) && (
                    <form onSubmit={(e) => reportPayout(e, c, current.id)} className="grid gap-3 sm:grid-cols-5">
                      <p className="muted text-xs sm:col-span-5">Payout to the generator, paid outside the platform. Reported by the parties; COSMY does not process, hold or verify these funds.</p>
                      <div><label className="label" htmlFor="amount">Amount (₹)</label><input className="input" id="amount" name="amount" required pattern={RUPEE_PATTERN} /></div>
                      <div><label className="label" htmlFor="method">Method</label><select className="input" id="method" name="method">
                        {['UPI', 'NEFT', 'RTGS', 'IMPS', 'cheque', 'cash', 'other'].map((m) => <option key={m}>{m}</option>)}</select></div>
                      <div><label className="label" htmlFor="reference_no">Reference</label><input className="input" id="reference_no" name="reference_no" /></div>
                      <div><label className="label" htmlFor="settled_on">Paid on</label><input className="input" type="date" id="settled_on" name="settled_on" required /></div>
                      <div className="self-end"><button className="btn" disabled={busy}>Report payout</button></div>
                    </form>)}
                  {mayManage && ['requested', 'accepted', 'scheduled'].includes(c.status) && (
                    <button className="btn" disabled={busy} onClick={() => withReason('cancel', `/collections/${c.id}/cancel`, 'Pickup cancelled.')}>Cancel pickup</button>)}
                </div>
              )}

              {view === 'generator' && mayRequest && ['requested', 'accepted', 'scheduled'].includes(c.status) && (
                <button className="btn" disabled={busy} onClick={() => withReason('cancel', `/collections/${c.id}/cancel`, 'Pickup cancelled.')}>Cancel pickup</button>)}

              {view === 'agent' && mayExecute && (
                <div className="space-y-3">
                  {c.status === 'scheduled' && (
                    <button className="btn" disabled={busy} onClick={() => void run('start', () => post(`/collections/${c.id}/start`), 'Pickup started.')}>Start pickup</button>)}
                  {['scheduled', 'in_progress'].includes(c.status) && (
                    <button className="btn" disabled={busy} onClick={() => withReason('no-show', `/collections/${c.id}/no-show`, 'Marked as no-show.', 'note')}>Nobody available (no-show)</button>)}
                  {c.status === 'in_progress' && (
                    <form onSubmit={(e) => submitRecord(e, c)} className="grid gap-3 sm:grid-cols-2">
                      <h3 className="font-semibold sm:col-span-2">Record the collection</h3>
                      <div className="grid grid-cols-2 gap-2">
                        <div><label className="label" htmlFor="qty">Weighed quantity</label><input className="input" id="qty" name="qty" required pattern={KG_PATTERN} inputMode="decimal" /></div>
                        <div><label className="label" htmlFor="unit2">Unit</label><select className="input" id="unit2" name="unit"><option value="kg">kg</option><option value="l">litres</option></select></div>
                      </div>
                      <div><label className="label" htmlFor="measurement_method">Scale</label><select className="input" id="measurement_method" name="measurement_method">
                        <option value="platform_scale">Platform scale</option><option value="hanging_scale">Hanging scale</option><option value="weighbridge">Weighbridge</option></select></div>
                      <div><label className="label" htmlFor="scale_ref">Scale ID</label><input className="input" id="scale_ref" name="scale_ref" /></div>
                      <div><label className="label" htmlFor="water">Visible water</label><select className="input" id="water" name="water">
                        <option value="none">None</option><option value="some">Some</option><option value="heavy">Heavy</option></select></div>
                      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="contamination" /> Food debris or other contamination</label>
                      <div className="sm:col-span-2"><label className="label" htmlFor="photo">Photo of the scale display (required)</label>
                        <input className="input" type="file" id="photo" name="photo" accept={PHOTO_ACCEPT} capture="environment" required /></div>
                      <p className="muted text-xs sm:col-span-2">Your location is attached if you allow it. The generator must confirm this record; it is never confirmed automatically.</p>
                      <div className="sm:col-span-2"><button className="btn" disabled={busy}>{busy ? 'Submitting…' : 'Submit record'}</button></div>
                    </form>)}
                </div>
              )}
            </>)}
          </section>
        )}
      </OrgGate>
    </div>
  );
}

export default function CollectionsPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Collections /></Suspense>;
}
