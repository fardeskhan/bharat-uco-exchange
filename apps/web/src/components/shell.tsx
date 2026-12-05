'use client';
import { ReactNode, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { roleLabel } from '@/lib/format';
import { isActive, navFor } from '@/lib/nav';
import { orgHref, useActiveOrg } from '@/lib/use-org';
import { AuthFrame } from './header-nav';
import { BrandLogo, Icon } from './icons';

// App shell (UX-2): dark navy sidebar with the COSMY mark and role-aware navigation, and a top bar with search,
// notifications, help and the organization profile. Below 1024px the sidebar becomes a drawer.

const PUBLIC = ['/', '/login', '/register', '/verify-email', '/invite', '/forgot-password', '/reset-password'];

export function ShellSwitch({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (pathname === '/') return <>{children}</>;
  if (PUBLIC.includes(pathname) || pathname === '/onboarding' || pathname.startsWith('/verify/')) return <AuthFrame>{children}</AuthFrame>;
  return <Suspense fallback={<FrameFallback>{children}</FrameFallback>}><AppShell>{children}</AppShell></Suspense>;
}

function FrameFallback({ children }: { children: ReactNode }) {
  return <div className="min-h-screen lg:pl-[248px]"><aside className="fixed inset-y-0 left-0 hidden w-[248px] lg:block" style={{ background: 'var(--sidebar)' }} />
    <main className="px-4 py-6 md:px-8">{children}</main></div>;
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 1).map((w) => w[0]!.toUpperCase()).join('') || 'C';
}

function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const { session, orgs, org, select } = useActiveOrg();
  const [drawer, setDrawer] = useState(false);
  const staff = (session.me?.platform_roles.length ?? 0) > 0;
  const sections = useMemo(() => navFor(org, { staff }), [org, staff]);
  useEffect(() => { setDrawer(false); }, [pathname, search]);

  const sidebar = (
    <nav className="flex h-full flex-col" aria-label="Main">
      <div className="flex items-center justify-between px-5 pb-6 pt-5">
        <Link href={orgHref('/dashboard', org?.org_id)} aria-label="Bharat UCO Exchange home"><BrandLogo dark /></Link>
        <button type="button" className="-mr-2 inline-flex h-11 w-11 items-center justify-center rounded-lg lg:hidden" style={{ color: 'var(--sidebar-text)' }} onClick={() => setDrawer(false)} aria-label="Close menu">
          <Icon name="x" /></button>
      </div>
      <div className="flex-1 overflow-y-auto px-3">
        {sections.map((s, i) => (
          <div key={i} className={i > 0 ? 'mt-5 border-t pt-5' : ''} style={{ borderColor: 'rgba(255,255,255,0.08)' }}>
            {s.title && <p className="mb-2 px-3 text-xs font-semibold" style={{ color: 'var(--sidebar-muted)' }}>{s.title}</p>}
            <ul className="space-y-1">
              {s.items.map((it) => {
                const active = isActive(it, pathname, search);
                return (
                  <li key={it.href}>
                    <Link href={orgHref(it.href, org?.org_id)} aria-current={active ? 'page' : undefined}
                      className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-[15px] font-medium transition-colors"
                      style={{ background: active ? 'var(--sidebar-active)' : undefined, color: active ? '#fff' : 'var(--sidebar-text)' }}>
                      <Icon name={it.icon} />{it.label}
                    </Link>
                  </li>);
              })}
            </ul>
          </div>))}
      </div>
      <div className="m-3 rounded-xl p-4" style={{ background: 'var(--sidebar-hover)' }}>
        <p className="flex items-center gap-2 text-sm font-semibold text-white"><Icon name="help" size={18} />Need help?</p>
        <p className="mt-1 text-xs" style={{ color: 'var(--sidebar-muted)' }}>Pilot environment, synthetic data only.</p>
        <Link href="/#how-it-works" className="mt-3 flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-semibold text-white"
          style={{ borderColor: 'rgba(255,255,255,0.25)' }} title="How Bharat UCO Exchange works">How it works <Icon name="external" size={15} /></Link>
      </div>
    </nav>
  );

  return (
    <div className="min-h-screen lg:pl-[248px]">
      <a href="#main" className="skip-link">Skip to main content</a>
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[248px] lg:block" style={{ background: 'var(--sidebar)' }}>{sidebar}</aside>
      {drawer && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <button type="button" className="absolute inset-0 bg-black/40" aria-label="Close menu" onClick={() => setDrawer(false)} />
          <aside className="absolute inset-y-0 left-0 w-[270px] max-w-[85vw]" style={{ background: 'var(--sidebar)' }}>{sidebar}</aside>
        </div>)}
      <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b px-4 md:px-8" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
        <button type="button" className="-ml-2 inline-flex h-11 w-11 items-center justify-center rounded-lg hover:bg-slate-100 lg:hidden" onClick={() => setDrawer(true)} aria-label="Open menu"><Icon name="menu" /></button>
        <CommandSearch orgId={org?.org_id} items={sections.flatMap((s) => s.items)} />
        <div className="ml-auto flex items-center gap-1 md:gap-3">
          <Link href={orgHref('/dashboard', org?.org_id) + '#pending'} className="rounded-lg p-2 hover:bg-slate-100" aria-label="Pending actions" title="Pending actions">
            <Icon name="bell" size={22} /></Link>
          <Link href="/#how-it-works" className="hidden rounded-lg p-2 hover:bg-slate-100 sm:block" aria-label="Help" title="How Bharat UCO Exchange works"><Icon name="help" size={22} /></Link>
          <span className="mx-1 hidden h-8 w-px md:block" style={{ background: 'var(--border)' }} />
          <OrgMenu name={org?.legal_name ?? session.me?.name ?? ''} role={org ? roleLabel(org.role) : staff ? 'COSMY Group staff' : session.me ? 'No organization yet' : ''}
            orgs={orgs.map((o) => ({ id: o.org_id, label: o.legal_name, sub: `${o.org_type} · ${roleLabel(o.role)}` }))} current={org?.org_id}
            onSelect={select} onSignOut={() => void session.signOut()} />
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto max-w-[1440px] px-4 py-6 outline-none md:px-8">{children}</main>
    </div>
  );
}

function CommandSearch({ items, orgId }: { items: { href: string; label: string }[]; orgId?: string }) {
  const router = useRouter();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); ref.current?.focus(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const hits = items.filter((i) => !q.trim() || i.label.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 8);
  const go = (href: string) => { setOpen(false); setQ(''); router.push(orgHref(href, orgId)); };
  return (
    <div className="relative hidden w-full max-w-[560px] md:block">
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--muted)' }}><Icon name="search" size={18} /></span>
      <input ref={ref} className="input" style={{ paddingLeft: 40, paddingRight: 64 }} placeholder="Search pages…" aria-label="Search pages"
        value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => { if (e.key === 'Enter' && hits[0]) go(hits[0].href); if (e.key === 'Escape') setOpen(false); }} />
      <kbd className="absolute right-3 top-1/2 hidden -translate-y-1/2 rounded border px-1.5 text-xs lg:block" style={{ color: 'var(--muted)', borderColor: 'var(--border)' }}>Ctrl K</kbd>
      {open && hits.length > 0 && (
        <ul className="absolute left-0 right-0 top-12 z-30 rounded-xl border bg-white p-1" style={{ borderColor: 'var(--border)', boxShadow: 'var(--shadow-lg)' }} role="listbox">
          {hits.map((h) => (
            <li key={h.href}><button type="button" className="w-full rounded-lg px-3 py-2 text-left hover:bg-slate-100" onMouseDown={() => go(h.href)}>{h.label}</button></li>))}
        </ul>)}
    </div>
  );
}

function OrgMenu({ name, role, orgs, current, onSelect, onSignOut }: { name: string; role: string; orgs: { id: string; label: string; sub: string }[];
  current?: string; onSelect: (id: string) => void; onSignOut: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button type="button" className="flex items-center gap-3 rounded-lg px-2 py-1 hover:bg-slate-100" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="menu">
        <span className="flex h-10 w-10 items-center justify-center rounded-full text-base font-bold text-white" style={{ background: 'var(--brand)' }}>{initials(name)}</span>
        <span className="hidden text-left leading-tight sm:block">
          <span className="block max-w-[220px] truncate text-[15px] font-semibold">{name}</span>
          <span className="block text-xs capitalize" style={{ color: 'var(--muted)' }}>{role}</span>
        </span>
        <Icon name="chevronDown" size={18} />
      </button>
      {open && (
        <div className="absolute right-0 top-14 z-30 w-72 rounded-xl border bg-white p-2" role="menu" style={{ borderColor: 'var(--border)', boxShadow: 'var(--shadow-lg)' }}>
          {orgs.length > 0 && <p className="px-3 pb-1 pt-2 text-xs font-semibold" style={{ color: 'var(--muted)' }}>Act for</p>}
          {orgs.map((o) => (
            <button key={o.id} type="button" role="menuitemradio" aria-checked={o.id === current} className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left hover:bg-slate-100"
              onClick={() => { setOpen(false); onSelect(o.id); }}>
              <span><span className="block text-sm font-semibold">{o.label}</span><span className="block text-xs capitalize" style={{ color: 'var(--muted)' }}>{o.sub}</span></span>
              {o.id === current && <Icon name="check" size={16} style={{ color: 'var(--brand)' }} />}
            </button>))}
          <div className="my-1 border-t" style={{ borderColor: 'var(--border)' }} />
          <Link href="/settings" role="menuitem" className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-slate-100" onClick={() => setOpen(false)}>
            <Icon name="settings" size={17} />Settings</Link>
          <button type="button" role="menuitem" className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-slate-100"
            style={{ color: 'var(--danger)' }} onClick={() => { setOpen(false); onSignOut(); }}><Icon name="logout" size={17} />Sign out</button>
        </div>)}
    </div>
  );
}
