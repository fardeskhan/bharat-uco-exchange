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
import { Icon } from '@/components/icons';
import { EmptyState, KpiCard, Step, Timeline } from '@/components/kit';
import { Alerts, OrgGate, OrgPicker, SectionError } from '@/components/ui';
import { Badge, StatusBadge, useConfirm } from '@/components/ds';

// M2 collections (v3.2 §4.1, §10, §13.6) in the COSMY design. One page, three views chosen by the active org and role:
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

type Filter = 'all' | 'active' | 'confirm' | 'done';
const FILTERS: Record<Filter, { label: string; match: (s: string) => boolean }> = {
  all: { label: 'All', match: () => true },
  active: { label: 'In progress', match: (s) => ['requested', 'accepted', 'scheduled', 'in_progress', 'no_show'].includes(s) },
  confirm: { label: 'Awaiting confirmation', match: (s) => s === 'collected' },
  done: { label: 'Completed', match: (s) => ['confirmed', 'disputed', 'cancelled', 'voided'].includes(s) },
};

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

/** Pickup status → timeline (§11.10); cancelled / no-show / disputed stop the line where they happened. */
function pickupSteps(status: string): Step[] {
  const order = ['requested', 'accepted', 'scheduled', 'in_progress', 'collected', 'confirmed'];
  const labels = ['Requested', 'Accepted', 'Scheduled', 'In progress', 'Collected', 'Confirmed'];
  const at = status === 'disputed' ? 5 : status === 'no_show' ? 2 : order.indexOf(status);
  return labels.map((l, i) => ({ label: l, state: status === 'confirmed' || i < at ? 'done' : i === at ? 'current' : 'todo' }));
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
  const [filter, setFilter] = useState<Filter>('all');
  const [requesting, setRequesting] = useState(false);

  const rowsL = useCallback(() => api<Col[]>('/collections', { orgId }), [orgId]);
  const sitesL = useCallback(() => api<Site[]>(`/orgs/${orgId}/sites`, { orgId }), [orgId]);
  const agentsL = useCallback(() => api<Agent[]>(`/orgs/${orgId}/collection-agents`, { orgId }), [orgId]);
  const openL = useCallback(() => api<Col>(`/collections/${openId}`, { orgId }), [orgId, openId]);
  const rows = useLoad(orgId ? rowsL : null);
  const sites = useLoad(orgId && view === 'generator' && mayRequest ? sitesL : null);
  const agents = useLoad(orgId && view === 'aggregator' && mayManage ? agentsL : null);
  const open = useLoad(orgId && openId ? openL : null);

  const reloadAll = useCallback(async () => { await Promise.all([rows.reload(), open.reload()]); }, [rows, open]);
  const { busy, error, notice, run, setError } = useAction(reloadAll);
  const { confirm, askReason, dialog: confirmDialog } = useConfirm();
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
    void run('request', (k) => post('/collections', body, k), 'Pickup requested.').then((ok) => { if (ok) { form.reset(); setRequesting(false); } });
  }
  function schedule(e: FormEvent<HTMLFormElement>, c: Col, reassign: boolean) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const date = text(f, 'date');
    const body = { agent_user_id: text(f, 'agent_user_id'), vehicle_no: text(f, 'vehicle_no') || undefined,
      slot_start: new Date(`${date}T${f.get('from')}:00+05:30`).toISOString(), slot_end: new Date(`${date}T${f.get('to')}:00+05:30`).toISOString() };
    void run('schedule', () => post(`/collections/${c.id}/${reassign ? 'reassign' : 'schedule'}`, body), reassign ? 'Agent reassigned.' : 'Pickup scheduled.');
  }
  async function submitRecord(e: FormEvent<HTMLFormElement>, c: Col) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    try { // everything is checked before the photo is uploaded
      const qty = parseKg(text(f, 'qty'), 'weighed quantity');
      const [photo] = requireFiles(filesIn(form, 'photo'), { accept: PHOTO_ACCEPT, what: 'scale photo' });
      if (!(await confirm({ title: `Submit ${qty} ${text(f, 'unit') === 'l' ? 'litres' : 'kg'}?`, confirmLabel: 'Submit record',
        description: 'The generator will be asked to confirm it.' }))) return;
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
  async function correctRecord(e: FormEvent<HTMLFormElement>, c: Col, rid: string) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    try {
      const qty = parseKg(text(f, 'qty'), 'corrected quantity');
      const reason = text(f, 'reason');
      if (reason.length < 5) throw new ClientError('Give the reason for the correction (at least 5 characters).');
      const [photo] = requireFiles(filesIn(form, 'photo'), { accept: PHOTO_ACCEPT, what: 'scale photo for the corrected record' });
      if (!(await confirm({ title: `Replace the record with ${qty}?`, confirmLabel: 'Replace record',
        description: 'The original stays on file as superseded, and the generator must confirm the new figure.' }))) return;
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
  async function dispute(c: Col, rid: string) {
    const description = await askReason({ title: 'Report a problem with this collection', label: 'What is wrong?', confirmLabel: 'Report problem', tone: 'danger',
      description: 'COSMY Group reviews the report. The record stays as it is until then.' });
    if (description) void run('dispute', () => post(`/collections/${c.id}/records/${rid}/dispute`, { description }), 'Problem reported. COSMY Group will review it.');
  }
  const REASON_TITLES: Record<string, [string, string]> = { decline: ['Decline this pickup request?', 'Decline request'],
    cancel: ['Cancel this pickup?', 'Cancel pickup'], 'no-show': ['Mark this pickup as a no-show?', 'Mark no-show'] };
  async function withReason(slot: string, path: string, done: string, key: 'reason' | 'note' = 'reason') {
    const [title, confirmLabel] = REASON_TITLES[slot] ?? ['Give a reason', 'Continue'];
    const v = await askReason({ title, confirmLabel, tone: 'danger', label: key === 'note' ? 'Note' : 'Reason' });
    if (v) void run(slot, () => post(path, { [key]: v }), done);
  }
  async function downloadRegister() {
    try {
      const url = URL.createObjectURL(await apiBlob(`/orgs/${orgId}/exports/uco-disposal.csv`, { orgId }));
      Object.assign(document.createElement('a'), { href: url, download: 'uco-disposal.csv' }).click();
      URL.revokeObjectURL(url);
    } catch (err) { fail(err); }
  }

  const all = rows.data ?? [];
  const list = all.filter((c) => FILTERS[filter].match(c.status));
  const count = (...s: string[]) => all.filter((c) => s.includes(c.status)).length;
  const c = open.data;
  const current = liveRecord(c?.records);
  const agentList = agents.data ?? [];

  return (
    <div>
      {confirmDialog}
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div><h1 className="text-[26px] font-bold">{view === 'agent' ? 'My Pickups' : 'Collections'}</h1>
          <p className="mt-1 text-[15px] muted">{view === 'agent' ? 'Pickups assigned to you' : view === 'generator' ? 'Used cooking oil pickups from your sites' : 'Pickup requests, scheduling and collection records'}</p></div>
        <div className="flex flex-wrap items-center gap-2">
          <OrgPicker orgs={orgs} org={org} onSelect={switchOrg} showRole />
          {view === 'generator' && can(org, 'org:manage') && <button type="button" className="btn btn-secondary h-10" onClick={() => void downloadRegister()}><Icon name="file" size={17} />Disposal register (CSV)</button>}
          {view === 'aggregator' && orgId && can(org, 'inventory:manage') && <Link className="btn btn-secondary h-10" href={orgHref('/inventory', orgId)}><Icon name="box" size={17} />Inventory</Link>}
          {view === 'generator' && mayRequest && <button type="button" className="btn h-10" onClick={() => setRequesting(!requesting)}><Icon name="plus" size={17} />Request pickup</button>}
        </div>
      </div>
      <OrgGate loading={loading} error={session.error} org={org}
        empty="None of your organizations takes part in collections. Collections are for verified generators and aggregators (owners, staff and collection agents).">
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard icon="clock" tone="blue" label={view === 'agent' ? 'Scheduled' : 'Requested'} loading={rows.loading && !rows.data} value={view === 'agent' ? count('scheduled') : count('requested', 'accepted')} />
            <KpiCard icon="truck" tone="amber" label={view === 'agent' ? 'In progress' : 'Scheduled'} loading={rows.loading && !rows.data} value={view === 'agent' ? count('in_progress') : count('scheduled', 'in_progress')} />
            <KpiCard icon="file" tone="violet" label="Awaiting confirmation" loading={rows.loading && !rows.data} value={count('collected')}
              sub={all.some((x) => x.confirmation_overdue) ? 'some are overdue' : undefined} trend={all.some((x) => x.confirmation_overdue) ? 'down' : undefined} />
            <KpiCard icon="check" tone="green" label="Confirmed" loading={rows.loading && !rows.data} value={count('confirmed')} />
          </div>
          <Alerts error={error} notice={notice} />

          {requesting && view === 'generator' && mayRequest && (
            <form onSubmit={requestPickup} className="card grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div className="flex items-center justify-between sm:col-span-2 lg:col-span-3"><h2 className="panel-title">Request a pickup</h2>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRequesting(false)}>Cancel</button></div>
              <SectionError what="sites" error={sites.error} />
              <div><label className="label" htmlFor="site_id">Site</label>
                <select className="input" id="site_id" name="site_id" required>{(sites.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name} ({s.pincode})</option>)}</select></div>
              <div className="grid grid-cols-[1fr_100px] gap-2">
                <div><label className="label" htmlFor="est_qty">Estimated quantity</label><input className="input" id="est_qty" name="est_qty" required pattern={KG_PATTERN} /></div>
                <div><label className="label" htmlFor="unit">Unit</label><select className="input" id="unit" name="unit"><option value="kg">kg</option><option value="l">litres</option></select></div>
              </div>
              <div><label className="label" htmlFor="uco_type">Oil type</label><input className="input" id="uco_type" name="uco_type" required defaultValue="used_cooking_oil" /></div>
              <div><label className="label" htmlFor="preferred_date">Preferred date</label><input className="input" type="date" id="preferred_date" name="preferred_date" required /></div>
              <div><label className="label" htmlFor="window">Time window</label><input className="input" id="window" name="window" placeholder="10:00-12:00" /></div>
              <div><label className="label" htmlFor="instructions">Instructions</label><input className="input" id="instructions" name="instructions" /></div>
              <div className="flex flex-wrap items-center gap-3 sm:col-span-2 lg:col-span-3">
                <button className="btn" disabled={busy || !sites.data?.length}>Request pickup</button>
                {sites.data?.length === 0 && <span className="text-sm muted">Add a site on the organization page first.</span>}
              </div>
            </form>)}

          <section className="card card-flush">
            <div className="tabs border-b p-3" role="tablist" style={{ borderColor: 'var(--border)' }}>
              {(Object.keys(FILTERS) as Filter[]).map((f) => (
                <button key={f} type="button" role="tab" className="tab" aria-selected={filter === f} onClick={() => setFilter(f)}>
                  {FILTERS[f].label} <span className="ml-1 opacity-70">{all.filter((x) => FILTERS[f].match(x.status)).length}</span></button>))}
            </div>
            <SectionError what="pickups" error={rows.error} />
            {rows.data && list.length === 0 ? <EmptyState icon="truck" title="Nothing here yet">{view === 'generator' && mayRequest ? 'Request a pickup to get started.' : 'New pickups appear here.'}</EmptyState> : (
              <div className="overflow-x-auto"><table className="table">
                <thead><tr><th>Site</th><th>Date</th><th>Estimated</th><th>Status</th><th /></tr></thead>
                <tbody>
                  {rows.loading && !rows.data && <tr><td colSpan={5} className="muted">Loading…</td></tr>}
                  {list.map((r) => (
                    <tr key={r.id} style={r.id === openId ? { background: 'var(--brand-soft)' } : undefined}>
                      <td className="font-semibold">{r.site?.name ?? 'Site'}</td>
                      <td>{r.preferred_date.slice(0, 10)}{r.window ? ` · ${r.window}` : ''}</td>
                      <td>{r.est_qty_kg ? `${r.est_qty_kg} kg` : '—'}</td>
                      <td className="space-x-1"><StatusBadge domain="collection" status={r.status} />
                        {r.confirmation_overdue && <Badge tone="danger">Confirmation overdue</Badge>}</td>
                      <td><button className="btn btn-secondary btn-sm" onClick={() => setOpenId(r.id === openId ? null : r.id)}>{r.id === openId ? 'Hide' : 'Open'}</button></td>
                    </tr>))}
                </tbody>
              </table></div>)}
          </section>

          {openId && (
            <section className="card space-y-5">
              <SectionError what="this pickup" error={open.error} />
              {!c ? <p className="muted">{open.loading ? 'Loading…' : ''}</p> : (<>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-xl font-bold">{c.site?.name} <StatusBadge domain="collection" status={c.status} className="ml-2 align-middle" /></h2>
                    <p className="muted">{c.site?.address}, {c.site?.pincode}{c.site?.contact_name ? ` · ${c.site.contact_name}` : ''}{c.site?.contact_mobile ? ` ${c.site.contact_mobile}` : ''}</p>
                    {c.assignment && <p className="text-sm muted">Scheduled {formatDateTime(c.assignment.scheduled_start)} – {new Date(c.assignment.scheduled_end).toLocaleTimeString('en-IN')}</p>}
                    {c.claim_window_ends_at && c.status === 'confirmed' && <p className="text-sm muted">Problems can be reported until {formatDateTime(c.claim_window_ends_at)}.</p>}
                  </div>
                  <button className="btn btn-secondary btn-sm" onClick={() => setOpenId(null)}>Close panel</button>
                </div>
                {!['cancelled', 'voided'].includes(c.status) && <Timeline steps={pickupSteps(c.status)} />}

                {(c.records ?? []).length > 0 && (
                  <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}><table className="table">
                    <thead><tr><th>Record</th><th>Quantity</th><th>Method</th><th>Status</th><th /></tr></thead>
                    <tbody>{c.records!.map((r) => (
                      <tr key={r.id}>
                        <td>{formatDateTime(r.server_received_at)}{r.supersedes_id ? ' (correction)' : ''}</td>
                        <td className="font-semibold">{r.qty_kg} kg{r.qty_l ? <span className="font-normal muted"> ({r.qty_l} L, {r.density_source === 'measured' ? 'measured' : 'default'} density)</span> : ''}</td>
                        <td className="capitalize">{humanize(r.measurement_method)}</td>
                        <td>{label(COLLECTION_STATUS, r.status)}{r.status === 'pending_confirmation' && !r.aggregator_reviewed ? <span className="muted"> · awaiting aggregator review</span> : ''}</td>
                        <td className="space-x-2 whitespace-nowrap">
                          {view === 'generator' && mayConfirm && r.status === 'pending_confirmation' && r.aggregator_reviewed && (
                            <button className="btn btn-sm" disabled={busy} onClick={async () => {
                              if (await confirm({ title: `Confirm ${r.qty_kg} kg collected?`, confirmLabel: 'Confirm collection',
                                description: 'This cannot be undone. Problems can still be reported during the claim window.' })) {
                                void run('confirm', () => post(`/collections/${c.id}/records/${r.id}/confirm`), 'Collection confirmed.');
                              }
                            }}>Confirm</button>)}
                          {view === 'generator' && mayConfirm && (r.status === 'pending_confirmation' || (r.status === 'confirmed' && c.status === 'confirmed')) && (
                            <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => dispute(c, r.id)}>Report a problem</button>)}
                          {view === 'aggregator' && mayManage && r.status === 'pending_confirmation' && !r.aggregator_reviewed && (
                            <button className="btn btn-sm" disabled={busy} onClick={() => void run('review', () => post(`/collections/${c.id}/records/${r.id}/aggregator-confirm`), 'Record reviewed.')}>Mark reviewed</button>)}
                          {view === 'aggregator' && mayConfirm && r.status === 'confirmed' && c.status === 'confirmed' && (
                            <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => dispute(c, r.id)}>Report a problem</button>)}
                        </td>
                      </tr>))}</tbody>
                  </table></div>)}

                {view === 'aggregator' && (
                  <div className="space-y-4">
                    {mayManage && c.status === 'requested' && (
                      <div className="flex flex-wrap gap-2">
                        <button className="btn" disabled={busy} onClick={() => void run('accept', () => post(`/collections/${c.id}/accept`), 'Pickup accepted.')}>Accept request</button>
                        <button className="btn btn-danger" disabled={busy} onClick={() => withReason('decline', `/collections/${c.id}/decline`, 'Declined. COSMY Group will reroute it.')}>Decline</button>
                      </div>)}
                    {mayManage && ['accepted', 'no_show', 'scheduled'].includes(c.status) && (
                      <form onSubmit={(e) => schedule(e, c, c.status === 'scheduled')} className="grid gap-3 rounded-xl border p-4 sm:grid-cols-5" style={{ borderColor: 'var(--border)' }}>
                        <p className="font-semibold sm:col-span-5">{c.status === 'scheduled' ? 'Reassign the pickup' : 'Schedule the pickup'}</p>
                        <div><label className="label" htmlFor="date">Date</label><input className="input" type="date" id="date" name="date" required /></div>
                        <div><label className="label" htmlFor="from">From</label><input className="input" type="time" id="from" name="from" required /></div>
                        <div><label className="label" htmlFor="to">To</label><input className="input" type="time" id="to" name="to" required /></div>
                        <div><label className="label" htmlFor="agent_user_id">Agent</label>
                          <select className="input" id="agent_user_id" name="agent_user_id" required defaultValue={c.assignment?.agent_user_id}>
                            {agentList.map((a) => <option key={a.user_id} value={a.user_id}>{a.name}</option>)}</select></div>
                        <div><label className="label" htmlFor="vehicle_no">Vehicle</label><input className="input" id="vehicle_no" name="vehicle_no" /></div>
                        <SectionError what="collection agents" error={agents.error} />
                        {agents.data?.length === 0 && <p className="text-sm muted sm:col-span-5">No active collection agents. The owner can invite one from the organization page.</p>}
                        <div className="sm:col-span-5"><button className="btn" disabled={busy || agentList.length === 0}>{c.status === 'scheduled' ? 'Reassign' : 'Schedule'}</button></div>
                      </form>)}
                    {mayManage && current && c.status === 'collected' && current.status === 'pending_confirmation' && (
                      <form onSubmit={(e) => correctRecord(e, c, current.id)} className="grid gap-3 rounded-xl border p-4 sm:grid-cols-5" style={{ borderColor: 'var(--border)' }}>
                        <p className="font-semibold sm:col-span-5">Correct the record</p>
                        <p className="text-xs muted sm:col-span-5">Correct it before the generator confirms. The original is kept and shown as superseded.</p>
                        <div><label className="label" htmlFor="cqty">Correct quantity</label><input className="input" id="cqty" name="qty" required pattern={KG_PATTERN} /></div>
                        <div><label className="label" htmlFor="cunit">Unit</label><select className="input" id="cunit" name="unit"><option value="kg">kg</option><option value="l">litres</option></select></div>
                        <div><label className="label" htmlFor="cmethod">Scale</label><select className="input" id="cmethod" name="measurement_method">
                          <option value="platform_scale">Platform scale</option><option value="hanging_scale">Hanging scale</option><option value="weighbridge">Weighbridge</option></select></div>
                        <div><label className="label" htmlFor="creason">Reason</label><input className="input" id="creason" name="reason" required minLength={5} /></div>
                        <div><label className="label" htmlFor="cphoto">Scale photo</label><input className="input" type="file" id="cphoto" name="photo" accept={PHOTO_ACCEPT} required /></div>
                        <div className="sm:col-span-5"><button className="btn" disabled={busy}>Save correction</button></div>
                      </form>)}
                    {mayReport && current && ['collected', 'confirmed', 'disputed'].includes(c.status) && (
                      <form onSubmit={(e) => reportPayout(e, c, current.id)} className="grid gap-3 rounded-xl border p-4 sm:grid-cols-5" style={{ borderColor: 'var(--border)' }}>
                        <p className="font-semibold sm:col-span-5">Report the payout to the generator</p>
                        <p className="text-xs muted sm:col-span-5">Paid outside the platform. Reported by the parties; COSMY Group does not process, hold or verify these funds.</p>
                        <div><label className="label" htmlFor="amount">Amount (₹)</label><input className="input" id="amount" name="amount" required pattern={RUPEE_PATTERN} /></div>
                        <div><label className="label" htmlFor="method">Method</label><select className="input" id="method" name="method">
                          {['UPI', 'NEFT', 'RTGS', 'IMPS', 'cheque', 'cash', 'other'].map((m) => <option key={m}>{m}</option>)}</select></div>
                        <div><label className="label" htmlFor="reference_no">Reference</label><input className="input" id="reference_no" name="reference_no" /></div>
                        <div><label className="label" htmlFor="settled_on">Paid on</label><input className="input" type="date" id="settled_on" name="settled_on" required /></div>
                        <div className="self-end"><button className="btn btn-block" disabled={busy}>Report payout</button></div>
                      </form>)}
                    {mayManage && ['requested', 'accepted', 'scheduled'].includes(c.status) && (
                      <button className="btn btn-danger" disabled={busy} onClick={() => withReason('cancel', `/collections/${c.id}/cancel`, 'Pickup cancelled.')}>Cancel pickup</button>)}
                  </div>)}

                {view === 'generator' && mayRequest && ['requested', 'accepted', 'scheduled'].includes(c.status) && (
                  <button className="btn btn-danger" disabled={busy} onClick={() => withReason('cancel', `/collections/${c.id}/cancel`, 'Pickup cancelled.')}>Cancel pickup</button>)}

                {view === 'agent' && mayExecute && (
                  <div className="space-y-4">
                    <div className="flex flex-wrap gap-2">
                      {c.status === 'scheduled' && <button className="btn" disabled={busy} onClick={() => void run('start', () => post(`/collections/${c.id}/start`), 'Pickup started.')}>Start pickup</button>}
                      {['scheduled', 'in_progress'].includes(c.status) && (
                        <button className="btn btn-danger" disabled={busy} onClick={() => withReason('no-show', `/collections/${c.id}/no-show`, 'Marked as no-show.', 'note')}>Nobody available (no-show)</button>)}
                    </div>
                    {c.status === 'in_progress' && (
                      <form onSubmit={(e) => submitRecord(e, c)} className="grid gap-3 rounded-xl border p-4 sm:grid-cols-2" style={{ borderColor: 'var(--border)' }}>
                        <p className="font-semibold sm:col-span-2">Record the collection</p>
                        <div className="grid grid-cols-[1fr_100px] gap-2">
                          <div><label className="label" htmlFor="qty">Weighed quantity</label><input className="input" id="qty" name="qty" required pattern={KG_PATTERN} inputMode="decimal" /></div>
                          <div><label className="label" htmlFor="unit2">Unit</label><select className="input" id="unit2" name="unit"><option value="kg">kg</option><option value="l">litres</option></select></div>
                        </div>
                        <div><label className="label" htmlFor="measurement_method">Scale</label><select className="input" id="measurement_method" name="measurement_method">
                          <option value="platform_scale">Platform scale</option><option value="hanging_scale">Hanging scale</option><option value="weighbridge">Weighbridge</option></select></div>
                        <div><label className="label" htmlFor="scale_ref">Scale ID</label><input className="input" id="scale_ref" name="scale_ref" /></div>
                        <div><label className="label" htmlFor="water">Visible water</label><select className="input" id="water" name="water">
                          <option value="none">None</option><option value="some">Some</option><option value="heavy">Heavy</option></select></div>
                        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" name="contamination" /> Food debris or other contamination</label>
                        <div className="sm:col-span-2"><label className="label" htmlFor="photo">Photo of the scale display (required)</label>
                          <input className="input" type="file" id="photo" name="photo" accept={PHOTO_ACCEPT} capture="environment" required /></div>
                        <p className="text-xs muted sm:col-span-2">Your location is attached if you allow it. The generator must confirm this record; it is never confirmed automatically.</p>
                        <div className="sm:col-span-2"><button className="btn btn-block" disabled={busy}>{busy ? 'Submitting…' : 'Submit record'}</button></div>
                      </form>)}
                  </div>)}
              </>)}
            </section>)}
        </div>
      </OrgGate>
    </div>
  );
}

export default function CollectionsPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Collections /></Suspense>;
}
