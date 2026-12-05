import type { Metadata, Viewport } from 'next';
import { ToastProvider } from '@/components/ds/toast';
import { ShellSwitch } from '@/components/shell';
import { SessionProvider } from '@/lib/session';
import './globals.css';

// Product: Bharat UCO Exchange. Legal entity and operator: COSMY Group.
export const metadata: Metadata = {
  title: { default: 'Bharat UCO Exchange', template: '%s | Bharat UCO Exchange' },
  applicationName: 'Bharat UCO Exchange',
  description: 'Bharat UCO Exchange, operated by COSMY Group: a controlled B2B platform for used cooking oil collection, inventory and deals.',
  openGraph: { siteName: 'Bharat UCO Exchange', title: 'Bharat UCO Exchange' },
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

// Signed-in pages render inside the app shell (sidebar and top bar); the public pages (landing, sign-in,
// registration, email verification, invitations) bring their own layout. See components/shell.tsx.
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <SessionProvider>
          <ToastProvider>
            <ShellSwitch>{children}</ShellSwitch>
          </ToastProvider>
        </SessionProvider>
      </body>
    </html>
  );
}
