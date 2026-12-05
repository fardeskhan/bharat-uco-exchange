'use client';
import { useCallback, useEffect, useMemo } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { eligible, Feature, Membership, pickOrg } from './orgs';
import { useSession } from './session';

// The organization a page acts for. It lives in the URL (?org=…) so links, reloads and the back button keep it, and is
// remembered for the browser tab so moving between pages keeps the same organization. Only memberships eligible for
// the page's feature can be selected (lib/orgs.ts).

const KEY = 'ucoex.org';

function remembered(): string | null {
  try { return sessionStorage.getItem(KEY); } catch { return null; }
}
function remember(id: string): void {
  try { sessionStorage.setItem(KEY, id); } catch { /* storage unavailable: the URL still carries the org */ }
}

/** Builds a link that keeps the org context: orgHref('/deals', id) → "/deals?org=…". */
export function orgHref(path: string, orgId: string | null | undefined): string {
  return orgId ? `${path}${path.includes('?') ? '&' : '?'}org=${encodeURIComponent(orgId)}` : path;
}

/**
 * The organization the whole app is acting for (shell header and sidebar): the URL's ?org= if it is one of the user's
 * memberships, else the remembered one, else the first. Switching keeps the current page and updates ?org=.
 */
export function useActiveOrg() {
  const session = useSession();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const all = session.me?.organizations ?? [];
  const org = pickOrg(all, params.get('org'), remembered());
  const select = useCallback((id: string) => {
    const p = new URLSearchParams(params.toString());
    p.set('org', id);
    remember(id);
    router.push(`${pathname}?${p}`);
  }, [params, pathname, router]);
  return { session, orgs: all, org, select };
}

export function useOrgSelection(feature: Feature) {
  const session = useSession();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const wanted = params.get('org');
  const orgs = useMemo(() => eligible(session.me?.organizations, feature), [session.me, feature]);
  const org: Membership | null = useMemo(() => pickOrg(orgs, wanted, remembered()), [orgs, wanted]);

  const select = useCallback((id: string) => {
    const p = new URLSearchParams(params.toString());
    p.set('org', id);
    remember(id);
    router.replace(`${pathname}?${p}`, { scroll: false });
  }, [params, pathname, router]);

  // Put the effective org into the URL (and remember it) when it came from memory or the default.
  useEffect(() => {
    if (!org) return;
    remember(org.org_id);
    if (wanted !== org.org_id) select(org.org_id);
  }, [org, wanted, select]);

  return { session, orgs, org, select, loading: !session.loaded };
}
