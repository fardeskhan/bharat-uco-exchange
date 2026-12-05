'use client';
import { useId } from 'react';

// Bharat UCO Exchange brand mark and wordmark (operated by COSMY Group; see docs/branding.md). The droplet artwork is unchanged.
// Each mark gets its own gradient id: with a shared id, a copy inside a hidden element (the desktop sidebar on a phone) made
// the visible copy's gradient resolve to nothing, so the droplet disappeared in the mobile menu.

/** The droplet mark with a leaf highlight. */
export function BrandMark({ size = 34 }: { size?: number }) {
  const gradient = `brand-drop-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#3bbf62" />
          <stop offset="1" stopColor="#137a38" />
        </linearGradient>
      </defs>
      <path d="M20 3C20 3 7 17.5 7 26a13 13 0 0 0 26 0C33 17.5 20 3 20 3Z" fill={`url(#${gradient})`} />
      <path d="M14.5 27.5c1.5 3.5 5 5 8.5 4.2" stroke="#fff" strokeWidth="2.6" fill="none" strokeLinecap="round" opacity="0.9" />
    </svg>
  );
}

/** Mark plus the two-line wordmark BHARAT / UCO EXCHANGE. */
export function BrandLogo({ dark = false }: { dark?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5" role="img" aria-label="Bharat UCO Exchange">
      <BrandMark />
      <span className="leading-none" aria-hidden="true">
        <span className="block text-[19px] font-extrabold tracking-wide" style={{ color: dark ? '#fff' : 'var(--text)' }}>BHARAT</span>
        <span className="block whitespace-nowrap text-[10.5px] font-semibold tracking-[0.12em]" style={{ color: dark ? '#c9d4de' : 'var(--muted)' }}>UCO EXCHANGE</span>
      </span>
    </span>
  );
}
