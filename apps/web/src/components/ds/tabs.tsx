'use client';
import { KeyboardEvent, ReactNode, useId, useRef } from 'react';

export interface TabItem<K extends string> { key: K; label: ReactNode; count?: number }

/**
 * Accessible tabs (WAI-ARIA tabs pattern): one tab stop, arrow keys / Home / End move between tabs, the panel is labelled by
 * its tab. Controlled: the page owns the selected key (so it can load data per tab).
 */
export function Tabs<K extends string>({ label, items, value, onChange, children }: {
  label: string;
  items: TabItem<K>[];
  value: K;
  onChange: (key: K) => void;
  children: ReactNode;
}) {
  const id = useId();
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const i = items.findIndex((t) => t.key === value);
    const next = e.key === 'ArrowRight' ? (i + 1) % items.length : e.key === 'ArrowLeft' ? (i - 1 + items.length) % items.length
      : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    onChange(items[next].key);
    refs.current[items[next].key]?.focus();
  }
  return (
    <div className="ds-tabs">
      <div role="tablist" aria-label={label} className="ds-tablist" onKeyDown={onKey}>
        {items.map((t) => (
          <button key={t.key} ref={(el) => { refs.current[t.key] = el; }} type="button" role="tab" id={`${id}-tab-${t.key}`}
            aria-selected={t.key === value} aria-controls={`${id}-panel`} tabIndex={t.key === value ? 0 : -1} className="ds-tab"
            onClick={() => onChange(t.key)}>
            {t.label}{t.count !== undefined && <span className="ds-tab-count">{t.count}</span>}
          </button>))}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${value}`} tabIndex={0} className="ds-tabpanel">{children}</div>
    </div>
  );
}
