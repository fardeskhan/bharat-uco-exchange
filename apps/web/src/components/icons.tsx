// COSMY icon set: inline SVG line icons (24px grid, 1.8 stroke), so no icon dependency is added.
import type { SVGProps } from 'react';

const PATHS = {
  dashboard: 'M3 10.5 12 3l9 7.5M5 9v11h5v-6h4v6h5V9',
  marketplace: 'M12 3 3 7.5l9 4.5 9-4.5L12 3Zm-9 9.5 9 4.5 9-4.5M3 17l9 4.5 9-4.5',
  listings: 'M8 3h8l4 4v14H4V3h4Zm0 0v4h8M8 12h8M8 16h5',
  bids: 'm14 4 6 6M4 20l7-7m1.5-7.5 6 6-4 4-6-6 4-4Zm-8 12 2 2',
  orders: 'M9 4h6v3H9zM7 5H5v16h14V5h-2M8 11h8M8 15h6',
  truck: 'M3 6h11v10H3zM14 9h4l3 3v4h-7M7 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm10 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
  rupee: 'M6 4h12M6 9h12M9 4c4 0 6 2 6 5s-3 5-6 5H7l8 7',
  documents: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z',
  analytics: 'M5 20V12m5 8V6m5 14v-9m5 9V4',
  team: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-6 9c0-3.3 2.7-6 6-6s6 2.7 6 6m1-9a3 3 0 1 0 0-6m2 15c0-2.5-1.3-4.6-3-5.5',
  crown: 'M3 8l4 4 5-7 5 7 4-4-2 11H5L3 8Z',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7.4-3a7.5 7.5 0 0 0-.1-1.3l2-1.6-2-3.4-2.4 1a7.4 7.4 0 0 0-2.2-1.3L14.4 3h-4l-.4 2.5a7.4 7.4 0 0 0-2.2 1.3l-2.4-1-2 3.4 2 1.6a7.5 7.5 0 0 0 0 2.6l-2 1.6 2 3.4 2.4-1a7.4 7.4 0 0 0 2.2 1.3l.4 2.5h4l.4-2.5a7.4 7.4 0 0 0 2.2-1.3l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.3Z',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14Zm5-2 5 5',
  bell: 'M6 16V11a6 6 0 1 1 12 0v5l2 2H4l2-2Zm4 4a2 2 0 0 0 4 0',
  help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm-2.5-11.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14m0 3h.01',
  chevronDown: 'm6 9 6 6 6-6',
  chevronRight: 'm9 6 6 6-6 6',
  chevronLeft: 'm15 6-6 6 6 6',
  plus: 'M12 5v14M5 12h14',
  calendar: 'M4 6h16v15H4zM4 10h16M8 3v4m8-4v4',
  arrowUp: 'M12 19V5m-6 6 6-6 6 6',
  arrowDown: 'M12 5v14m-6-6 6 6 6-6',
  arrowRight: 'M5 12h14m-6-6 6 6-6 6',
  check: 'm5 12 5 5 9-10',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-13v5l3 2',
  mapPin: 'M12 21s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12Zm0-9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  filter: 'M4 5h16l-6 8v6l-4-2v-4L4 5Z',
  file: 'M7 3h7l5 5v13H7V3Zm7 0v5h5',
  shield: 'M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6l-8-3Zm-3 9 2 2 4-4',
  layers: 'm12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5m-18 4 9 5 9-5',
  box: 'm12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Zm0 9 8-4.5M12 12 4 7.5M12 12v9',
  recycle: 'M7 19H4l2.5-4.3M17 19h3l-2.5-4.3M9.5 5.5 12 2l2.5 3.5M5 15l3-5.2m11 5.2-3-5.2M8 19h8',
  logout: 'M15 4h4v16h-4M10 8l-4 4 4 4m-4-4h11',
  menu: 'M4 6h16M4 12h16M4 18h16',
  x: 'M6 6l12 12M18 6 6 18',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 9c0-3.9 3.1-7 7-7s7 3.1 7 7',
  building: 'M4 21V5l8-2v18M12 8l8 2v11M8 8h.01M8 12h.01M8 16h.01M16 13h.01M16 17h.01M3 21h18',
  upload: 'M12 16V4m-5 5 5-5 5 5M4 20h16',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-10v6m0-9h.01',
  handshake: 'm11 17 2 2a1.4 1.4 0 0 0 2-2m-4 0 2.5 2.5M11 17l-3-3m3 3 2-2m-7-3 4-4 3 1 2-2h3l3 3-4 4m-11-2L3 9l3-3 2 1',
  external: 'M14 4h6v6m0-6-9 9M18 14v6H4V6h6',
  droplet: 'M12 3s-6 6.6-6 11a6 6 0 0 0 12 0c0-4.4-6-11-6-11Z',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20, ...rest }: { name: IconName; size?: number } & SVGProps<SVGSVGElement>) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round"
      strokeLinejoin="round" aria-hidden="true" focusable="false" {...rest}>
      <path d={PATHS[name]} />
    </svg>
  );
}

/** The COSMY mark: a green droplet with a leaf highlight, and the two-line wordmark. */
export function CosmyMark({ size = 34 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
      <defs>
        <linearGradient id="cosmy-drop" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#3bbf62" />
          <stop offset="1" stopColor="#137a38" />
        </linearGradient>
      </defs>
      <path d="M20 3C20 3 7 17.5 7 26a13 13 0 0 0 26 0C33 17.5 20 3 20 3Z" fill="url(#cosmy-drop)" />
      <path d="M14.5 27.5c1.5 3.5 5 5 8.5 4.2" stroke="#fff" strokeWidth="2.6" fill="none" strokeLinecap="round" opacity="0.9" />
    </svg>
  );
}

export function CosmyLogo({ dark = false }: { dark?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <CosmyMark />
      <span className="leading-none">
        <span className="block text-[19px] font-extrabold tracking-wide" style={{ color: dark ? '#fff' : 'var(--text)' }}>COSMY</span>
        <span className="block whitespace-nowrap text-[10.5px] font-semibold tracking-[0.12em]" style={{ color: dark ? '#c9d4de' : 'var(--muted)' }}>UCO EXCHANGE</span>
      </span>
    </span>
  );
}
