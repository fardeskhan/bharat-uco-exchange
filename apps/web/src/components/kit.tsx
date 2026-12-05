'use client';
import { ReactNode, useMemo, useState } from 'react';
import { Icon, IconName } from './icons';

// Reusable COSMY components (UX-1): KPI cards, line chart, status timeline, segmented control, empty state.

type Tone = 'green' | 'blue' | 'amber' | 'violet' | 'red';
const TONE: Record<Tone, { bg: string; fg: string }> = {
  green: { bg: 'var(--brand-soft)', fg: 'var(--brand)' },
  blue: { bg: 'var(--info-soft)', fg: 'var(--info)' },
  amber: { bg: 'var(--warning-soft)', fg: 'var(--warning)' },
  violet: { bg: 'var(--violet-soft)', fg: 'var(--violet)' },
  red: { bg: 'var(--danger-soft)', fg: 'var(--danger)' },
};

export function IconTile({ icon, tone = 'green', size = 48 }: { icon: IconName; tone?: Tone; size?: number }) {
  return (
    <span className="inline-flex shrink-0 items-center justify-center rounded-full" style={{ width: size, height: size, background: TONE[tone].bg, color: TONE[tone].fg }}>
      <Icon name={icon} size={Math.round(size * 0.5)} />
    </span>
  );
}

/** A KPI: icon, label, value and a secondary line (a trend when there is a real one to show). */
export function KpiCard({ icon, tone, label, value, sub, trend, loading }: { icon: IconName; tone: Tone; label: string; value: ReactNode;
  sub?: ReactNode; trend?: 'up' | 'down' | 'dot'; loading?: boolean }) {
  return (
    <div className="card flex items-start gap-4 p-5">
      <IconTile icon={icon} tone={tone} />
      <div className="min-w-0">
        <p className="text-sm font-medium" style={{ color: 'var(--text-2)' }}>{label}</p>
        <p className="mt-0.5 text-[26px] font-bold leading-tight tracking-tight">{loading ? <span className="muted text-base">…</span> : value}</p>
        {sub && (
          <p className="mt-1 flex items-center gap-1 text-[13px]" style={{ color: trend === 'up' || trend === 'dot' ? 'var(--brand)' : trend === 'down' ? 'var(--danger)' : 'var(--muted)' }}>
            {trend === 'up' && <Icon name="arrowUp" size={14} />}{trend === 'down' && <Icon name="arrowDown" size={14} />}
            {trend === 'dot' && <span className="inline-block h-2 w-2 rounded-full" style={{ background: 'var(--brand)' }} />}{sub}
          </p>)}
      </div>
    </div>
  );
}

export function Segmented<T extends string>({ options, value, onChange, label }: { options: readonly T[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((o) => <button key={o} type="button" aria-pressed={o === value} onClick={() => onChange(o)}>{o}</button>)}
    </div>
  );
}

export function EmptyState({ icon = 'info', title, children }: { icon?: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-4 py-8 text-center">
      <IconTile icon={icon} tone="green" size={44} />
      <p className="font-semibold">{title}</p>
      {children && <div className="max-w-md text-sm muted">{children}</div>}
    </div>
  );
}

export interface Point { x: string; y: number }

/** Smooth area line chart (SVG). Values are plotted as given; the caller formats labels. */
export function LineChart({ points, height = 220, format = (v: number) => String(v), valueFormat, xLabel = (x: string) => x }: { points: Point[]; height?: number;
  /** Axis ticks. */ format?: (v: number) => string; /** The highlighted point's label (defaults to `format`). */ valueFormat?: (v: number) => string;
  xLabel?: (x: string) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 640, H = height, L = 36, R = 12, T = 14, B = 26;
  const geo = useMemo(() => {
    if (points.length === 0) return null;
    const ys = points.map((p) => p.y);
    let lo = Math.min(...ys), hi = Math.max(...ys);
    if (lo === hi) { lo -= 1; hi += 1; }
    const pad = (hi - lo) * 0.15; lo -= pad; hi += pad;
    const step = points.length > 1 ? (W - L - R) / (points.length - 1) : 0;
    const xy = points.map((p, i) => ({ x: points.length > 1 ? L + i * step : (W - L - R) / 2 + L, y: T + (1 - (p.y - lo) / (hi - lo)) * (H - T - B) }));
    let d = `M${xy[0].x},${xy[0].y}`;
    for (let i = 1; i < xy.length; i++) {
      const a = xy[i - 1], b = xy[i], c = (b.x - a.x) / 2;
      d += ` C${a.x + c},${a.y} ${b.x - c},${b.y} ${b.x},${b.y}`;
    }
    const ticks = [0, 1, 2, 3, 4].map((k) => lo + ((hi - lo) * k) / 4);
    return { xy, d, area: `${d} L${xy[xy.length - 1].x},${H - B} L${xy[0].x},${H - B} Z`, ticks, lo, hi };
  }, [points, H]);
  if (!geo) return null;
  const yOf = (v: number) => T + (1 - (v - geo.lo) / (geo.hi - geo.lo)) * (H - T - B);
  const last = geo.xy.length - 1;
  const shown = hover ?? last;
  const every = Math.max(1, Math.ceil(points.length / 9));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Price trend chart" onMouseLeave={() => setHover(null)}>
      <defs>
        <linearGradient id="cosmy-area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#157f3c" stopOpacity="0.22" /><stop offset="1" stopColor="#157f3c" stopOpacity="0.02" /></linearGradient>
      </defs>
      {geo.ticks.map((tv, i) => (
        <g key={i}><line x1={L} x2={W - R} y1={yOf(tv)} y2={yOf(tv)} stroke="#eef1f4" />
          <text x={L - 6} y={yOf(tv) + 4} fontSize="11" textAnchor="end" fill="var(--muted)">{format(tv)}</text></g>))}
      <path d={geo.area} fill="url(#cosmy-area)" />
      <path d={geo.d} fill="none" stroke="#157f3c" strokeWidth="2.5" />
      {points.map((p, i) => i % every === 0 || i === last ? (
        <text key={p.x} x={geo.xy[i].x} y={H - 6} fontSize="11" textAnchor="middle" fill="var(--muted)">{xLabel(p.x)}</text>) : null)}
      {geo.xy.map((pt, i) => (
        <rect key={i} x={pt.x - 8} y={T} width={16} height={H - T - B} fill="transparent" onMouseEnter={() => setHover(i)} />))}
      <circle cx={geo.xy[shown].x} cy={geo.xy[shown].y} r="5" fill="#157f3c" stroke="#fff" strokeWidth="2" />
      <g transform={`translate(${Math.min(Math.max(geo.xy[shown].x - 42, L), W - R - 92)},${Math.max(geo.xy[shown].y - 34, 0)})`}>
        <rect width="92" height="24" rx="6" fill="#157f3c" />
        <text x="46" y="16" fontSize="12" fontWeight="700" textAnchor="middle" fill="#fff">{(valueFormat ?? format)(points[shown].y)}</text>
      </g>
    </svg>
  );
}

export interface Step { label: string; sub?: string; state: 'done' | 'current' | 'todo' }

/** Horizontal status timeline (order tracking). */
export function Timeline({ steps }: { steps: Step[] }) {
  return (
    <ol className="flex items-start">
      {steps.map((s, i) => (
        <li key={s.label} className="relative flex flex-1 flex-col items-center text-center">
          {i > 0 && <span className="absolute right-1/2 top-[13px] h-[2px] w-full" style={{ background: s.state === 'todo' ? 'var(--border-strong)' : 'var(--brand)' }} />}
          <span className="relative z-10 flex h-7 w-7 items-center justify-center rounded-full border-2"
            style={{ background: s.state === 'done' ? 'var(--brand)' : '#fff', borderColor: s.state === 'todo' ? 'var(--border-strong)' : s.state === 'current' ? 'var(--sidebar)' : 'var(--brand)' }}>
            {s.state === 'done' && <Icon name="check" size={15} style={{ color: '#fff' }} />}
            {s.state === 'current' && <span className="h-3 w-3 rounded-full" style={{ background: 'var(--sidebar)' }} />}
          </span>
          <span className="mt-2 text-[13px] font-semibold" style={{ color: s.state === 'todo' ? 'var(--muted)' : 'var(--text)' }}>{s.label}</span>
          {s.sub && <span className="text-xs muted">{s.sub}</span>}
        </li>))}
    </ol>
  );
}
