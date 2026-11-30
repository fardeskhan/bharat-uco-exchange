'use client';
import { useEffect, useRef } from 'react';

// Cloudflare Turnstile widget (TM-T11: a CAPTCHA after 2 OTP requests). The site key is public by design
// (NEXT_PUBLIC_TURNSTILE_SITE_KEY); the secret stays on the API, which verifies every token. Without a site key the widget
// is not shown and the API refuses requests past the threshold (fail closed).

declare global {
  interface Window {
    turnstile?: {
      render: (el: HTMLElement, opts: { sitekey: string; callback: (token: string) => void; 'expired-callback'?: () => void;
        'error-callback'?: () => void; theme?: 'light' | 'dark' | 'auto' }) => string;
      remove: (id: string) => void;
    };
  }
}

export const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? '';
const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let loading: Promise<void> | null = null;

function loadScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = SCRIPT_SRC;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => { loading = null; reject(new Error('security check failed to load')); };
      document.head.appendChild(s);
    });
  }
  return loading;
}

export function Turnstile({ onToken, onError }: { onToken: (token: string | null) => void; onError: (msg: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let id: string | null = null;
    let cancelled = false;
    loadScript().then(() => {
      if (cancelled || !box.current || !window.turnstile) return;
      id = window.turnstile.render(box.current, { sitekey: TURNSTILE_SITE_KEY, theme: 'light', callback: (t) => onToken(t),
        'expired-callback': () => onToken(null), 'error-callback': () => onError('The security check could not be completed. Please try again.') });
    }).catch(() => onError('The security check could not be loaded. Check your connection, or sign in with your email and password.'));
    return () => { cancelled = true; if (id && window.turnstile) window.turnstile.remove(id); };
  }, [onToken, onError]);
  return <div ref={box} className="flex justify-center" aria-label="Security check" />;
}
