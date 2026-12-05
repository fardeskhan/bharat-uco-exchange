'use client';
import { useCallback, useState } from 'react';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { formatDate, formatRupees, parseRupees, sentenceCase } from '@/lib/format';
import { useLoad } from '@/lib/use-load';
import { Alerts } from './ui';
import { Badge, useConfirm, type FormField } from './ds';

// §13.12 POST/GET /admin/commission/rules. Finance proposes a rule (or a new version that supersedes an active one); it becomes active only when
// a checker approves it in Approvals (§5.4). A live rule needs the commercial and CA validation references; test-only rules are refused by the
// server outside local and test environments. Deal-scoped rules are not available in this release, so they are not offered.

export interface Rule { id: string; status: string; side: string; scope: string; org_id: string | null; basis: string; rate_bps: number;
  min_paise: string | null; max_paise: string | null; gst_rate_bps: number | null; sac_code: string | null; effective_from: string; effective_to: string | null;
  test_only: boolean; commercial_validation_ref: string | null; ca_validation_ref: string | null; supersedes_rule_id: string | null; created_at: string }

const RULE_TONE: Record<string, 'success' | 'warning' | 'neutral' | 'info'> = { active: 'success', pending_approval: 'warning', draft: 'neutral', retired: 'neutral' };
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const live = (all: Record<string, string>) => all.kind === 'live';
const PCT = { inputMode: 'decimal', pattern: /^\d{1,3}(\.\d{1,2})?$/, patternMessage: 'Enter a percentage, e.g. 1.5.',
  check: (v: string) => (Number(v) > 100 ? 'At most 100%.' : null) } as const;
const RUPEES = { inputMode: 'decimal', pattern: /^\d+(\.\d{1,2})?$/, patternMessage: 'Enter rupees, e.g. 250 or 250.50.' } as const;
const istDate = (offsetDays = 0) => new Date(Date.now() + 5.5 * 3600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);
/** Basis points as a percentage without trailing zeros: 150 → "1.5%". */
export const pctOf = (bps: number) => `${(bps / 100).toFixed(2).replace(/\.?0+$/, '')}%`;
/** A percentage typed by a person ("1.5") as basis points (150). */
export const bpsOf = (pct: string) => Math.round(Number(pct) * 100);

export function CommissionRules({ orgs }: { orgs: [string, string][] }) {
  const rules = useLoad(useCallback(() => api<Rule[]>('/admin/commission/rules'), []));
  const [msg, setMsg] = useState<{ error?: string; notice?: string }>({});
  const { askForm, dialog } = useConfirm();
  const orgName = new Map(orgs);

  async function propose(base?: Rule) {
    const fields: FormField[] = [
      ...(base ? [] : [
        { name: 'side', label: 'Side', kind: 'select', defaultValue: 'seller', options: [{ value: 'seller', label: 'Seller pays' }, { value: 'buyer', label: 'Buyer pays' }] },
        { name: 'scope', label: 'Applies to', kind: 'select', defaultValue: 'default',
          options: [{ value: 'default', label: 'Every organization (default)' }, ...(orgs.length ? [{ value: 'org', label: 'One organization' }] : [])] },
        ...(orgs.length ? [{ name: 'org', label: 'Organization (for one organization only)', kind: 'select', defaultValue: orgs[0][0],
          options: orgs.map(([id, n]) => ({ value: id, label: n })) } as FormField] : []),
      ] as FormField[]),
      { name: 'rate', label: 'Rate (% of deal value)', ...PCT, defaultValue: base ? String(base.rate_bps / 100) : undefined },
      { name: 'min', label: 'Minimum per obligation (₹)', ...RUPEES, optional: true, defaultValue: base?.min_paise ? String(Number(base.min_paise) / 100) : undefined },
      { name: 'max', label: 'Maximum per obligation (₹)', ...RUPEES, optional: true, defaultValue: base?.max_paise ? String(Number(base.max_paise) / 100) : undefined,
        check: (v, all) => (all.min && Number(v) < Number(all.min) ? 'Must be at least the minimum.' : null) },
      { name: 'gst', label: 'GST rate (%)', ...PCT, optional: true, defaultValue: base?.gst_rate_bps != null ? String(base.gst_rate_bps / 100) : '18',
        hint: 'As validated by the CA.' },
      { name: 'sac', label: 'SAC code', optional: true, pattern: /^\d{4,8}$/, patternMessage: 'Enter 4 to 8 digits.', defaultValue: base?.sac_code ?? undefined },
      { name: 'from', label: 'Effective from', kind: 'date', defaultValue: istDate(1), pattern: ISO_DATE, patternMessage: 'Choose a date.',
        check: (v) => (v < istDate() ? 'A rule cannot take effect in the past.' : base && v <= base.effective_from.slice(0, 10) ? 'Must be after the version it replaces.' : null) },
      { name: 'to', label: 'Effective to', kind: 'date', optional: true, pattern: ISO_DATE, patternMessage: 'Choose a date.',
        check: (v, all) => (v <= all.from ? 'Must be after the start date.' : null) },
      { name: 'kind', label: 'Kind', kind: 'select', defaultValue: base?.test_only ? 'test' : 'live', options: [
        { value: 'live', label: 'Live (needs both validation references)' }, { value: 'test', label: 'Test only (local and test environments)' }] },
      { name: 'commercial', label: 'Commercial validation reference', minLength: 3, maxLength: 200, requiredIf: live, hint: 'Required for a live rule.' },
      { name: 'ca', label: 'CA validation reference', minLength: 3, maxLength: 200, requiredIf: live, hint: 'Required for a live rule.' },
      { name: 'reason', label: 'Reason', kind: 'textarea', minLength: 5, maxLength: 1000 },
    ];
    const v = await askForm({ title: base ? 'Propose a new version of this rule' : 'Propose a commission rule', confirmLabel: 'Propose rule',
      description: base ? `${sentenceCase(base.side)} · ${base.scope === 'org' ? orgName.get(base.org_id ?? '') ?? 'one organization' : 'default'} · now ${pctOf(base.rate_bps)}`
        : 'It becomes active only when a checker approves it in Approvals.', fields });
    if (!v) return;
    const scope = base ? base.scope : v.scope;
    const body = {
      side: base ? base.side : v.side, scope, org_id: scope === 'org' ? (base ? base.org_id : v.org) : null, rate_bps: bpsOf(v.rate),
      min_paise: v.min ? parseRupees(v.min) : null, max_paise: v.max ? parseRupees(v.max) : null, gst_rate_bps: v.gst ? bpsOf(v.gst) : null,
      sac_code: v.sac || null, effective_from: `${v.from}T00:00:00+05:30`, effective_to: v.to ? `${v.to}T00:00:00+05:30` : null, test_only: v.kind === 'test',
      commercial_validation_ref: v.commercial || null, ca_validation_ref: v.ca || null, supersedes_rule_id: base?.id ?? null, reason: v.reason,
    };
    setMsg({});
    try {
      await api('/admin/commission/rules', { method: 'POST', body: JSON.stringify(body) });
      setMsg({ notice: 'Proposed — it becomes active when a checker approves it in Approvals.' });
      await rules.reload();
    } catch (e) { setMsg({ error: errorMessage(e) }); }
  }

  return (
    <section className="card card-flush">
      {dialog}
      <div className="flex flex-wrap items-start justify-between gap-3 p-5 pb-3">
        <div><h2 className="panel-title">Commission rules</h2>
          <p className="text-xs muted">An organization rule beats the default. Rules never take effect in the past; a change is a new version that supersedes the active one.</p></div>
        <button className="btn btn-sm" onClick={() => void propose()}>Propose a rule…</button>
      </div>
      <div className="px-5"><Alerts error={msg.error ?? rules.error} notice={msg.notice} /></div>
      <div className="ds-table-wrap"><table className="table">
        <thead><tr><th>Side</th><th>Applies to</th><th>Rate</th><th>Min / max</th><th>GST</th><th>Effective</th><th>Status</th><th className="relative"><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>
          {rules.data && rules.data.length === 0 && <tr><td colSpan={8} className="muted">No commission rules yet. Commission cannot accrue until one is active.</td></tr>}
          {(rules.data ?? []).map((r) => (
            <tr key={r.id}>
              <td>{sentenceCase(r.side)}</td>
              <td>{r.scope === 'org' ? orgName.get(r.org_id ?? '') ?? 'One organization' : 'Default'}</td>
              <td>{pctOf(r.rate_bps)}</td>
              <td className="text-sm">{r.min_paise ? formatRupees(r.min_paise) : '—'} / {r.max_paise ? formatRupees(r.max_paise) : '—'}</td>
              <td className="text-sm">{r.gst_rate_bps != null ? pctOf(r.gst_rate_bps) : '—'}{r.sac_code && <div className="text-xs muted">SAC {r.sac_code}</div>}</td>
              <td className="text-sm">{formatDate(r.effective_from)} – {r.effective_to ? formatDate(r.effective_to) : 'open'}</td>
              <td><Badge tone={RULE_TONE[r.status] ?? 'neutral'}>{sentenceCase(r.status)}</Badge>{r.test_only && <Badge tone="info" className="ml-1">Test only</Badge>}</td>
              <td>{r.status === 'active' && <button className="btn btn-secondary btn-sm" onClick={() => void propose(r)}>New version…</button>}</td>
            </tr>))}
        </tbody>
      </table></div>
    </section>
  );
}
