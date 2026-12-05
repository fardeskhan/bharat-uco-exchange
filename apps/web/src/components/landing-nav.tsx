'use client';
import { ReactNode, useEffect, useRef, useState } from 'react';
import { Icon } from './icons';

/**
 * The public site's section links. Desktop: inline. Below 1024px: a menu button that opens the same links (previously the
 * links were simply hidden on phones and tablets). Escape and choosing a link close it; focus returns to the button.
 */
export function LandingNav({ items, actions }: { items: [string, string][]; actions?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); button.current?.focus(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
  return (
    <>
      <nav className="hidden items-center gap-6 text-sm font-medium lg:flex" aria-label="Site">
        {items.map(([t, h]) => <a key={t} href={h} className="opacity-90 hover:opacity-100">{t}</a>)}
      </nav>
      <div className="flex items-center gap-2">
      {actions}
      <div className="relative lg:hidden">
        <button ref={button} type="button" className="inline-flex h-9 w-9 items-center justify-center rounded-lg border"
          style={{ borderColor: 'rgba(255,255,255,0.5)', color: '#fff' }} aria-label="Menu" aria-expanded={open} aria-controls="landing-menu" onClick={() => setOpen((o) => !o)}>
          <Icon name={open ? 'x' : 'menu'} size={18} />
        </button>
        {open && (
          <nav id="landing-menu" aria-label="Site" className="absolute right-0 z-20 mt-2 w-56 rounded-xl bg-white p-2 shadow-lg" style={{ color: 'var(--text)' }}>
            {items.map(([t, h]) => (
              <a key={t} href={h} className="block rounded-lg px-3 py-2 text-sm font-medium hover:bg-slate-50" onClick={() => setOpen(false)}>{t}</a>))}
          </nav>)}
      </div>
      </div>
    </>
  );
}
