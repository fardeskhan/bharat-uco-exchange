import type { Metadata, Viewport } from 'next';
import Link from 'next/link';
import { HeaderNav } from '@/components/header-nav';
import { SessionProvider } from '@/lib/session';
import './globals.css';

export const metadata: Metadata = {
  title: 'COSMY UCO Exchange',
  description: 'Controlled B2B platform for used cooking oil collection, inventory and deals.',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <SessionProvider>
        <header className="border-b" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
          <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
            <Link href="/" className="font-bold" style={{ color: 'var(--brand)' }}>COSMY UCO Exchange</Link>
            <HeaderNav />
          </div>
        </header>
        <main className="mx-auto max-w-5xl px-4 py-8">{children}</main>
        <footer className="mx-auto max-w-5xl px-4 pb-8 text-xs muted">
          Pilot environment. Synthetic data only until COSMY signs gate G1.
        </footer>
        </SessionProvider>
      </body>
    </html>
  );
}
