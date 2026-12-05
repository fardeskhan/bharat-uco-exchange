'use client';
import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { api, onIdentityChange, onUnauthenticated, setAccessToken } from './api';
import { errorMessage } from './errors';
import type { Membership } from './orgs';

// The signed-in user, loaded once from GET /me and shared by every page (no page fetches /me itself). It is loaded only
// when a page asks for it, so public pages never call the API. A sign-in or sign-out clears it; an unrecoverable 401
// anywhere sends the user to sign in (except on public pages, which handle signed-out visitors themselves).

export interface Me {
  id: string;
  name: string;
  email: string;
  status: string;
  email_verified: boolean;
  mobile?: string | null;
  mobile_verified?: boolean;
  mfa_enabled?: boolean;
  session_mfa_verified?: boolean;
  /** An initial password must be replaced before anything else (the API refuses other routes until then). */
  password_change_required?: boolean;
  platform_roles: string[];
  organizations: Membership[];
}

interface SessionValue {
  me: Me | null;
  /** True once /me has answered (or failed). */
  loaded: boolean;
  error: string | null;
  /** Starts loading /me if no page has yet. */
  ensure: () => void;
  /** Reloads /me (e.g. after creating an organization). */
  reload: () => Promise<void>;
  signOut: () => Promise<void>;
}

const PUBLIC_PATHS = ['/', '/login', '/register', '/verify-email', '/invite', '/forgot-password', '/reset-password'];
const Ctx = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [state, setState] = useState<{ me: Me | null; loaded: boolean; error: string | null }>({ me: null, loaded: false, error: null });
  const started = useRef(false);
  const generation = useRef(0);

  const reload = useCallback(async () => {
    started.current = true;
    const gen = generation.current;
    try {
      const me = await api<Me>('/me');
      if (gen === generation.current) setState({ me, loaded: true, error: null });
    } catch (e) {
      if (gen === generation.current) setState({ me: null, loaded: true, error: errorMessage(e) });
    }
  }, []);

  const ensure = useCallback(() => { if (!started.current) void reload(); }, [reload]);

  const reset = useCallback(() => {
    generation.current += 1; // a /me answer for the previous identity is ignored
    started.current = false;
    setState({ me: null, loaded: false, error: null });
  }, []);

  useEffect(() => onIdentityChange(reset), [reset]);

  const pathRef = useRef(pathname);
  pathRef.current = pathname;
  useEffect(() => onUnauthenticated(() => {
    reset();
    if (!PUBLIC_PATHS.includes(pathRef.current) && !pathRef.current.startsWith('/verify/')) router.push('/login');
  }), [reset, router]);

  // A forced password change comes first, whichever page the user opened (sign-out and settings stay reachable for 2FA).
  useEffect(() => {
    if (state.me?.password_change_required && !['/change-password', '/settings'].includes(pathname)) router.push('/change-password');
  }, [state.me, pathname, router]);

  const signOut = useCallback(async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    setAccessToken(null);
    router.push('/login');
  }, [router]);

  const value = useMemo(() => ({ ...state, ensure, reload, signOut }), [state, ensure, reload, signOut]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The session for a signed-in page: loads /me on first use. */
export function useSession(): SessionValue {
  const s = useContext(Ctx);
  if (!s) throw new Error('useSession must be used inside SessionProvider');
  const { ensure } = s;
  useEffect(() => { ensure(); }, [ensure]);
  return s;
}

/** The session without loading it (for the header, which must not call the API on public pages). */
export function usePeekSession(): SessionValue | null {
  return useContext(Ctx);
}
