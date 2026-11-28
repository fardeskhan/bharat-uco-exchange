import type { Metadata, Viewport } from 'next';
import { ShellSwitch } from '@/components/shell';
import { SessionProvider } from '@/lib/session';
import './globals.css';

export const metadata: Metadata = {
  title: 'COSMY UCO Exchange',
  description: 'Controlled B2B platform for used cooking oil collection, inventory and deals.',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

// Signed-in pages render inside the COSMY app shell (sidebar and top bar); the public pages (landing, sign-in,
// registration, email verification, invitations) bring their own layout. See components/shell.tsx.
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <SessionProvider>
          <ShellSwitch>{children}</ShellSwitch>
        </SessionProvider>
      </body>
    </html>
  );
}
