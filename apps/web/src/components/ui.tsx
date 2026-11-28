'use client';
import { ReactNode } from 'react';
import Link from 'next/link';
import type { Membership } from '@/lib/orgs';
import { roleLabel } from '@/lib/format';

/** The page's error and notice, in one place and one style. */
export function Alerts({ error, notice }: { error?: string | null; notice?: string | null }) {
  return (
    <>
      {error && <p className="card error" role="alert">{error}</p>}
      {notice && <p className="card" role="status">{notice}</p>}
    </>
  );
}

/** A section that failed to load on its own, without blanking the rest of the page. */
export function SectionError({ what, error }: { what: string; error: string | null | undefined }) {
  if (!error) return null;
  return <p className="error text-sm" role="alert">Couldn&apos;t load {what}: {error}</p>;
}

/** The organization selector: a select when there is a choice, the name otherwise. */
export function OrgPicker({ orgs, org, onSelect, showRole = false }:
  { orgs: Membership[]; org: Membership | null; onSelect: (id: string) => void; showRole?: boolean }) {
  if (!org) return null;
  const label = (o: Membership) => `${o.legal_name}${showRole ? ` · ${o.org_type} · ${roleLabel(o.role)}` : ''}`;
  if (orgs.length < 2) return <span className="muted text-sm">{label(org)}</span>;
  return (
    <select className="input" aria-label="Organization" value={org.org_id} onChange={(e) => onSelect(e.target.value)}>
      {orgs.map((o) => <option key={o.org_id} value={o.org_id}>{label(o)}</option>)}
    </select>
  );
}

/**
 * The states before a page has an organization to act for: loading, /me failed, or no membership is eligible.
 * Renders `children` only when an org is selected.
 */
export function OrgGate({ loading, error, org, empty, children }:
  { loading: boolean; error: string | null; org: Membership | null; empty: ReactNode; children: ReactNode }) {
  if (loading) return <p className="muted">Loading…</p>;
  if (error) return <p className="card error" role="alert">{error}</p>;
  if (!org) return <div className="card space-y-2"><p>{empty}</p><Link className="underline" href="/dashboard">Back to the dashboard</Link></div>;
  return <>{children}</>;
}

export function PageHeader({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <h1 className="text-[26px] font-bold leading-tight">{title}</h1>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}
