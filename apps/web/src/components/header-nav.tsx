'use client';
import { ReactNode } from 'react';
import Link from 'next/link';
import { usePeekSession } from '@/lib/session';
import { Icon } from './icons';

/** Header links for public pages: signed-in users see the dashboard; visitors see Login and Get Started. */
export function HeaderNav({ dark = false }: { dark?: boolean }) {
  const s = usePeekSession();
  const color = dark ? '#fff' : 'var(--text)';
  if (s?.me) {
    return (
      <nav className="flex items-center gap-3 text-sm">
        <Link className="btn btn-sm" href="/dashboard">Go to dashboard</Link>
      </nav>);
  }
  return (
    <nav className="flex items-center gap-2 text-sm">
      <Link href="/login" className="rounded-lg border px-4 py-1.5 font-semibold" style={{ color, borderColor: dark ? 'rgba(255,255,255,0.5)' : 'var(--border-strong)' }}>Login</Link>
      {/* On phones the landing hero already offers "Join as Aggregator / Buyer", so the dark header drops this to fit the menu button. */}
      <Link href="/register" className={dark ? 'btn btn-sm hide-below-sm' : 'btn btn-sm'}>Get Started</Link>
    </nav>);
}

/** Centered layout for sign-in, registration, onboarding, verification and invitation pages (each page renders its own card). */
export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col" style={{ background: 'linear-gradient(180deg,#f4f6f8 0%,#eef3ef 100%)' }}>
      <div className="px-4 pt-4 md:px-8">
        <Link href="/" className="-my-2 inline-flex min-h-11 items-center gap-1 py-2 text-sm font-medium muted hover:text-[color:var(--text)]"><Icon name="chevronLeft" size={16} />Back to home</Link>
      </div>
      <main className="flex flex-1 items-start justify-center px-4 py-6 md:items-center">{children}</main>
      <footer className="px-4 pb-6 text-center text-xs muted">Pilot environment. Synthetic data only until COSMY Group signs gate G1.</footer>
    </div>
  );
}
