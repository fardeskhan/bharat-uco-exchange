'use client';
import { ReactNode } from 'react';
import { Icon, IconName } from './icons';

// Shared pieces of the registration and onboarding screens (reference screens 03–06).

export type OrgType = 'aggregator' | 'buyer' | 'generator';

export const ROLE_OPTIONS: { type: OrgType; title: string; text: string; icon: IconName; tone: string; bg: string }[] = [
  { type: 'aggregator', title: 'UCO Aggregator', text: 'I collect, consolidate and trade used cooking oil.', icon: 'truck', tone: 'var(--brand)', bg: 'var(--brand-soft)' },
  { type: 'buyer', title: 'Manufacturer / Buyer', text: 'I purchase UCO for biodiesel or other industrial use.', icon: 'building', tone: 'var(--info)', bg: 'var(--info-soft)' },
  { type: 'generator', title: 'UCO Generator', text: 'My business (restaurant / factory) generates used cooking oil.', icon: 'droplet', tone: 'var(--warning)', bg: 'var(--warning-soft)' },
];

export const INDIAN_STATES = ['Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Delhi', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh',
  'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan', 'Sikkim',
  'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal', 'Andaman and Nicobar Islands', 'Chandigarh',
  'Dadra and Nagar Haveli and Daman and Diu', 'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry'];

const TYPE_KEY = 'ucoex.signup_type';
export function rememberType(t: OrgType) { try { localStorage.setItem(TYPE_KEY, t); } catch { /* optional convenience */ } }
export function rememberedType(): OrgType | null {
  try { const v = localStorage.getItem(TYPE_KEY); return v === 'aggregator' || v === 'buyer' || v === 'generator' ? v : null; } catch { return null; }
}

/** The centered step card: back arrow, progress dots with "n / total", title and subtitle. */
export function StepCard({ step, total, title, subtitle, onBack, children, wide = false }: { step: number; total: number; title: string; subtitle?: string;
  onBack?: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <section className={`card w-full ${wide ? 'max-w-[600px]' : 'max-w-[480px]'} p-6 md:p-8`} style={{ boxShadow: 'var(--shadow-lg)' }}>
      <div className="flex items-center gap-3">
        {onBack ? <button type="button" onClick={onBack} aria-label="Back" className="rounded-lg p-1 hover:bg-slate-100"><Icon name="chevronLeft" size={20} /></button> : <span className="w-7" />}
        <ol className="flex flex-1 items-center justify-center gap-2" aria-label={`Step ${step} of ${total}`}>
          {Array.from({ length: total }, (_, i) => (
            <li key={i} className="flex items-center gap-2">
              <span className="block h-3 w-3 rounded-full border-2" style={{ background: i < step ? 'var(--brand)' : '#fff', borderColor: i < step ? 'var(--brand)' : 'var(--border-strong)' }} />
              {i < total - 1 && <span className="block h-0.5 w-8" style={{ background: i < step - 1 ? 'var(--brand)' : 'var(--border-strong)' }} />}
            </li>))}
          <li className="ml-1 text-xs muted">{step} / {total}</li>
        </ol>
        <span className="w-7" />
      </div>
      <h1 className="mt-6 text-center text-[24px] font-bold">{title}</h1>
      {subtitle && <p className="mt-1 text-center muted">{subtitle}</p>}
      <div className="mt-6">{children}</div>
    </section>
  );
}

/** The three business-role cards (reference screen 03), as a radio group. */
export function RoleOptions({ value, onChange }: { value: OrgType | null; onChange: (t: OrgType) => void }) {
  return (
    <div className="space-y-3" role="radiogroup" aria-label="Business role">
      {ROLE_OPTIONS.map((r) => {
        const on = value === r.type;
        return (
          <button key={r.type} type="button" role="radio" aria-checked={on} onClick={() => onChange(r.type)}
            className="flex w-full items-center gap-4 rounded-xl border-2 p-4 text-left transition-colors"
            style={{ borderColor: on ? 'var(--brand)' : 'var(--border)', background: on ? '#f4fbf6' : '#fff' }}>
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl" style={{ background: r.bg, color: r.tone }}><Icon name={r.icon} size={24} /></span>
            <span className="min-w-0 flex-1"><span className="block font-semibold">{r.title}</span><span className="block text-sm muted">{r.text}</span></span>
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2" style={{ borderColor: on ? 'var(--brand)' : 'var(--border-strong)' }}>
              {on && <span className="h-2.5 w-2.5 rounded-full" style={{ background: 'var(--brand)' }} />}</span>
          </button>);
      })}
    </div>
  );
}
