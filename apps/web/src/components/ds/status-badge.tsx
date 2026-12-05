import { StatusDomain, statusOf, Tone } from './status';

/** A status pill: the label from lib/labels and the tone from the shared status map. */
export function StatusBadge({ domain, status, className = '' }: { domain: StatusDomain; status: string | null | undefined; className?: string }) {
  if (!status) return null;
  const s = statusOf(domain, status);
  return <Badge tone={s.tone} className={className}>{s.label}</Badge>;
}

/** A pill for anything that is not an API status (e.g. "overdue", "test rule", "provisional"). */
export function Badge({ tone = 'neutral', children, className = '' }: { tone?: Tone; children: React.ReactNode; className?: string }) {
  return <span className={`ds-badge ds-badge-${tone} ${className}`.trim()} data-tone={tone}>{children}</span>;
}
