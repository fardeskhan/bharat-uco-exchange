'use client';
import Link from 'next/link';
import { usePeekSession } from '@/lib/session';

/** Header links: signed-in users see the dashboard and sign out; visitors see sign in and register. */
export function HeaderNav() {
  const s = usePeekSession();
  if (s?.me) {
    return (
      <nav className="flex items-center gap-4 text-sm">
        <Link href="/dashboard">Dashboard</Link>
        <button type="button" className="underline" onClick={() => void s.signOut()}>Sign out</button>
      </nav>
    );
  }
  return (
    <nav className="flex gap-4 text-sm">
      <Link href="/login">Sign in</Link>
      <Link href="/register">Register</Link>
    </nav>
  );
}
