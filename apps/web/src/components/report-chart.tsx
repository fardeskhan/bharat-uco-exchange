'use client';
import { useMemo, useState } from 'react';

// P1 report charts (v3.2 §17 "Reports": P0 tables and CSV; P1 charts). A plain horizontal bar chart of one numeric column per row,
// drawn from the same rows as the table (no second query, no client-side recalculation of money). Amount columns in paise are shown
// in rupees. TOTAL rows are left out of the bars so they do not dwarf the others. Charts are a reading aid; the table and CSV remain
// the record.

type Row = Record<string, string | number | null>;

const isNum = (v: unknown) => v !== null && v !== '' && typeof v !== 'boolean' && !Number.isNaN(Number(v)) && /^-?\d+(\.\d+)?$/.test(String(v));
const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

export function ReportChart({ columns, rows }: { columns: string[]; rows: Row[] }) {
  const data = rows.filter((r) => !Object.values(r).some((v) => v === 'TOTAL' || v === 'TOTAL (period)'));
  const numeric = useMemo(() => columns.filter((c) => data.length > 0 && data.some((r) => isNum(r[c])) && data.every((r) => r[c] === null || isNum(r[c]))), [columns, data]);
  const labels = columns.filter((c) => !numeric.includes(c));
  const [metric, setMetric] = useState<string | null>(null);
  const m = metric && numeric.includes(metric) ? metric : numeric[0];
  if (!m || data.length < 2 || data.length > 40) return null;

  const label = (r: Row) => labels.map((c) => r[c]).filter((v) => v !== null && v !== '').slice(0, 2).join(' · ') || '—';
  const values = data.map((r) => Number(r[m] ?? 0));
  const max = Math.max(...values.map(Math.abs), 1);
  const money = m.endsWith('_paise');
  const show = (v: number) => (money ? rupees(v) : v.toLocaleString('en-IN'));
  const rowH = 26;
  const labelW = 220;
  const barW = 420;

  return (
    <div className="space-y-2 px-5 pb-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold">Chart</span>
        <select className="input" value={m} onChange={(e) => setMetric(e.target.value)} aria-label="Chart column">
          {numeric.map((c) => <option key={c} value={c}>{c.replace(/_paise$/, ' (₹)').replace(/_/g, ' ')}</option>)}
        </select>
      </div>
      <div className="overflow-x-auto">
        <svg role="img" aria-label={`${m.replace(/_/g, ' ')} by row`} width={labelW + barW + 120} height={data.length * rowH + 8}
          style={{ fontSize: 12, fontFamily: 'inherit' }}>
          {data.map((r, i) => {
            const v = values[i]!;
            const w = Math.max(1, (Math.abs(v) / max) * barW);
            const y = i * rowH + 4;
            return (
              <g key={i}>
                <text x={labelW - 8} y={y + 15} textAnchor="end" fill="var(--text, currentColor)">{label(r).slice(0, 34)}</text>
                <rect x={labelW} y={y + 3} width={w} height={rowH - 10} rx={3} fill={v < 0 ? 'var(--danger, #c0392b)' : 'var(--brand, #1a7f4b)'} opacity={0.85} />
                <text x={labelW + w + 6} y={y + 15} fill="var(--muted, #667085)">{show(v)}</text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
