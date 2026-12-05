'use client';
import { FormEvent, useCallback, useState } from 'react';
import { api, saveFile } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';
import { useLoad } from '@/lib/use-load';
import { ReportChart } from './report-chart';
import { Alerts } from './ui';
import { Badge } from './ds';

// M7 staff reports and audit log (v3.2 §17, §13.12). Each report shows its financial category: facilitated deal value (B) is never
// COSMY Group revenue (M-10). CSV exports and every audit-log search are themselves audited.

interface ReportMeta { name: string; title: string; category: string; financial: boolean; available: boolean }
interface Report { name: string; title: string; category: string; columns: string[]; rows: Record<string, string | number | null>[]; notes: string[];
  generated_at: string }

interface Integrity { ok: boolean; d1_failures: unknown[]; d2_failures: unknown[]; d3_failures: unknown[] }

/** §16.9 on-demand integrity status (D1–D3 quantity-determination invariants). Read-only; the nightly job raises the flags. */
function IntegrityStatus() {
  const s = useLoad(useCallback(() => api<Integrity>('/admin/reports/integrity/status'), []));
  const d = s.data;
  const rows: [string, string, unknown[]][] = d ? [['D1', 'One determination chain per deal, no forks', d.d1_failures],
    ['D2', 'Each deal points at its current determination', d.d2_failures], ['D3', 'Commission entries match the current determination', d.d3_failures]] : [];
  return (
    <section className="card space-y-2" aria-label="Integrity checks">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Integrity checks</h2>
        <button type="button" className="btn btn-secondary btn-sm" disabled={s.loading} onClick={() => void s.reload()}>Check again</button>
      </div>
      <Alerts error={s.error} />
      {!d && !s.error && <p className="text-sm muted">Checking…</p>}
      {d && <ul className="space-y-1 text-sm">{rows.map(([code, label, fails]) => (
        <li key={code} className="flex flex-wrap items-center gap-2">
          {fails.length === 0 ? <Badge tone="success">Pass</Badge> : <Badge tone="danger">{fails.length} failing</Badge>}
          <span><strong>{code}</strong> {label}</span></li>))}</ul>}
      <p className="text-xs muted">The nightly job raises a high-severity fraud flag for each failure; nothing is corrected automatically.</p>
    </section>
  );
}

export function ReportsConsole() {
  const list = useLoad(useCallback(() => api<ReportMeta[]>('/admin/reports'), []));
  const [name, setName] = useState<string | null>(null);
  const [range, setRange] = useState<{ from: string; to: string }>({ from: '', to: '' });
  const [msg, setMsg] = useState<{ error?: string; notice?: string }>({});
  const q = `${range.from ? `from=${range.from}` : ''}${range.from && range.to ? '&' : ''}${range.to ? `to=${range.to}` : ''}`;
  const oneL = useCallback(() => api<Report>(`/admin/reports/${name}${q ? `?${q}` : ''}`), [name, q]);
  const report = useLoad(name ? oneL : null);
  const r = report.data;

  async function csv() {
    setMsg({});
    try { await saveFile(`/admin/reports/${name}.csv${q ? `?${q}` : ''}`, `${name}.csv`); setMsg({ notice: 'CSV downloaded (the export is logged).' }); }
    catch (e) { setMsg({ error: errorMessage(e) }); }
  }

  return (
    <div className="space-y-6">
      <Alerts error={msg.error ?? list.error ?? report.error} notice={msg.notice} />
      <IntegrityStatus />
      <section className="card space-y-3">
        <h2 className="font-semibold">Reports</h2>
        <div className="grid gap-2 sm:grid-cols-2">
          {(list.data ?? []).map((x) => (
            <button key={x.name} type="button" className={`btn ${name === x.name ? '' : 'btn-secondary'} btn-sm btn-wrap`} disabled={!x.available}
              title={x.available ? x.category : 'Financial reports are for Finance and Super Admins'} onClick={() => setName(x.name)}>
              {x.title}</button>))}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="flex items-center gap-1">From <input className="input" type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></label>
          <label className="flex items-center gap-1">To <input className="input" type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></label>
        </div>
      </section>
      {r && (
        <section className="card card-flush">
          <div className="flex flex-wrap items-start justify-between gap-3 p-5 pb-3">
            <div><h2 className="panel-title">{r.title}</h2><p className="text-sm"><span className="badge">{r.category}</span> <span className="muted">generated {formatDateTime(r.generated_at)}</span></p></div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={csv}>Download CSV</button>
          </div>
          {r.notes.map((n) => <p key={n} className="px-5 pb-2 text-xs muted">{n}</p>)}
          <ReportChart key={r.name} columns={r.columns} rows={r.rows} />
          <div className="overflow-x-auto"><table className="table">
            <thead><tr>{r.columns.map((c) => <th key={c}>{c.replace(/_/g, ' ')}</th>)}</tr></thead>
            <tbody>
              {r.rows.length === 0 && <tr><td colSpan={Math.max(r.columns.length, 1)} className="muted">No rows for this period.</td></tr>}
              {r.rows.map((row, i) => <tr key={i}>{r.columns.map((c) => <td key={c}>{row[c] ?? '—'}</td>)}</tr>)}
            </tbody>
          </table></div>
        </section>)}
    </div>
  );
}

interface AuditRow { id: string; occurred_at: string; actor_user_id: string | null; actor_platform_role: string | null; action: string; resource_type: string;
  resource_id: string | null; reason: string | null; request_id: string | null }

export function AuditConsole() {
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  const [filters, setFilters] = useState('');
  const [msg, setMsg] = useState<{ error?: string; notice?: string }>({});

  function search(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const params = new URLSearchParams();
    for (const k of ['actor_user_id', 'resource_type', 'resource_id', 'action', 'from', 'to']) { const v = String(f.get(k) ?? '').trim(); if (v) params.set(k, v); }
    setFilters(params.toString());
    setMsg({});
    api<AuditRow[]>(`/admin/audit-logs?${params}`).then(setRows, (err) => setMsg({ error: errorMessage(err) }));
  }

  return (
    <div className="space-y-6">
      <form className="card space-y-3" onSubmit={search}>
        <h2 className="font-semibold">Audit log</h2>
        <p className="text-xs muted">Read-only. Every search and export is itself recorded in the audit log.</p>
        <div className="grid gap-2 sm:grid-cols-3">
          <input className="input" name="resource_type" placeholder="Resource type (e.g. deal)" aria-label="Resource type" />
          <input className="input" name="resource_id" placeholder="Resource id" aria-label="Resource id" />
          <input className="input" name="action" placeholder="Action prefix (e.g. dispute.)" aria-label="Action" />
          <input className="input" name="actor_user_id" placeholder="Actor user id" aria-label="Actor user id" />
          <input className="input" name="from" type="date" aria-label="From" />
          <input className="input" name="to" type="date" aria-label="To" />
        </div>
        <div className="flex gap-2">
          <button className="btn">Search</button>
          {rows && <button type="button" className="btn btn-secondary" onClick={() => saveFile(`/admin/audit-logs/export.csv?${filters}`, 'audit-log.csv')
            .then(() => setMsg({ notice: 'Exported (logged).' }), (err) => setMsg({ error: errorMessage(err) }))}>Export CSV</button>}
        </div>
      </form>
      <Alerts error={msg.error} notice={msg.notice} />
      {rows && (
        <section className="card card-flush"><div className="overflow-x-auto"><table className="table">
          <thead><tr><th>When</th><th>Action</th><th>Resource</th><th>Actor</th><th>Reason</th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={5} className="muted">No entries.</td></tr>}
            {rows.map((x) => (
              <tr key={x.id}><td>{formatDateTime(x.occurred_at)}</td><td>{x.action}</td><td>{x.resource_type} {x.resource_id?.slice(0, 8)}</td>
                <td>{x.actor_platform_role ?? (x.actor_user_id ? x.actor_user_id.slice(0, 8) : 'system')}</td><td className="text-sm">{x.reason ?? ''}</td></tr>))}
          </tbody>
        </table></div></section>)}
    </div>
  );
}
