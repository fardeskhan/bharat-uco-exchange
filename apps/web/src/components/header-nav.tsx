'use client';
import { ReactNode } from 'react';
import Link from 'next/link';
import { usePeekSession } from '@/lib/session';
import { CosmyLogo } from './icons';

/** Header links for public pages: signed-in users see the dashboard; visitors see sign in and get started. */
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
      <Link href="/register" className="btn btn-sm">Get Started</Link>
    </nav>);
}

/** Centered layout for sign-in, registration, verification and invitation pages (each page renders its own card). */
export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col" style={{ background: 'var(--bg)' }}>
      <header className="flex items-center justify-between px-4 py-4 md:px-10">
        <Link href="/" aria-label="COSMY home"><CosmyLogo /></Link>
        <HeaderNav />
      </header>
      <main className="flex flex-1 items-start justify-center px-4 pb-10 pt-4 md:items-center">
        <div className="auth-frame w-full max-w-[560px] [&>*]:mx-auto">{children}</div>
      </main>
      <footer className="px-4 pb-6 text-center text-xs muted">Pilot environment. Synthetic data only until COSMY signs gate G1.</footer>
    </div>
  );
}
