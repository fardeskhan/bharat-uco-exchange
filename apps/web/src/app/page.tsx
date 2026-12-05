import Link from 'next/link';
import { HeaderNav } from '@/components/header-nav';
import { BrandLogo, Icon, IconName } from '@/components/icons';
import { LandingNav } from '@/components/landing-nav';

// Public landing page (reference screen 01). Claims are limited to what the platform does: verified participants,
// negotiated DealPasses, quality and compliance records, order tracking by status, and offline settlement records
// (COSMY never holds or routes settlement money). See planning/ui-redesign-plan.md §4 (G-03, G-04, G-07).

const TRUST: { icon: IconName; title: string; text: string }[] = [
  { icon: 'shield', title: 'Verified Businesses', text: 'Every aggregator and buyer is checked by COSMY Group before trading.' },
  { icon: 'handshake', title: 'Negotiated DealPasses', text: 'Propose, counter and accept the same version and hash.' },
  { icon: 'check', title: 'Quality & Compliance', text: 'Quality terms, evidence and audit trail on every deal.' },
  { icon: 'truck', title: 'Order Tracking', text: 'Dispatch, receipt and final quantity, step by step.' },
  { icon: 'file', title: 'Settlement Records', text: 'Parties settle directly; both sides confirm the record.' },
];

const NAV: [string, string][] = [['Home', '#top'], ['How it Works', '#how-it-works'], ['For Aggregators', '#aggregators'], ['For Buyers', '#buyers'],
  ['Generators', '#generators'], ['Academy', '#academy']];

function Hero() {
  return (
    <svg className="absolute inset-0 h-full w-full" viewBox="0 0 1200 520" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#0b2a1f" /><stop offset="0.55" stopColor="#123f2c" /><stop offset="1" stopColor="#2c5a35" /></linearGradient>
        <linearGradient id="tank" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#9fb3a3" /><stop offset="0.5" stopColor="#e9efe9" /><stop offset="1" stopColor="#8aa293" /></linearGradient>
        <linearGradient id="fade" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#0b2a1f" stopOpacity="0.96" /><stop offset="0.5" stopColor="#0b2a1f" stopOpacity="0.7" /><stop offset="1" stopColor="#0b2a1f" stopOpacity="0.05" /></linearGradient>
        <linearGradient id="oilj" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#f7c04a" /><stop offset="1" stopColor="#c27a10" /></linearGradient>
      </defs>
      <rect width="1200" height="520" fill="url(#sky)" />
      <g opacity="0.95">
        <rect x="700" y="130" width="150" height="330" rx="12" fill="url(#tank)" />
        <ellipse cx="775" cy="130" rx="75" ry="16" fill="#dfe7df" />
        <rect x="870" y="90" width="190" height="370" rx="14" fill="url(#tank)" />
        <ellipse cx="965" cy="90" rx="95" ry="20" fill="#e6ece6" />
        <text x="965" y="250" textAnchor="middle" fontSize="34" fontWeight="800" fill="#1d3b2a" letterSpacing="2">BIODIESEL</text>
        <rect x="1075" y="170" width="120" height="290" rx="10" fill="url(#tank)" />
        <path d="M640 460h560" stroke="#87a08d" strokeWidth="3" />
        <path d="M700 200h-40v200h40M1060 300h15" stroke="#c9d5ca" strokeWidth="6" fill="none" />
      </g>
      <g>
        <rect x="560" y="330" width="92" height="120" rx="8" fill="rgba(255,255,255,0.35)" stroke="#e8d3a6" strokeWidth="2" />
        <rect x="566" y="360" width="80" height="84" rx="6" fill="url(#oilj)" />
        <path d="M606 250c8 30 4 60-2 82" stroke="#f0b33b" strokeWidth="8" strokeLinecap="round" fill="none" />
      </g>
      <rect width="1200" height="520" fill="url(#fade)" />
    </svg>
  );
}

export default function Home() {
  return (
    <div id="top" style={{ background: 'var(--bg)' }}>
      <main className="mx-auto max-w-[1280px] px-4 pt-4 md:px-6">
        <section className="relative overflow-hidden rounded-2xl text-white" style={{ minHeight: 480 }}>
          <Hero />
          <div className="relative z-10 flex flex-col">
            <header className="flex items-center justify-between gap-2 px-4 py-4 sm:gap-4 md:px-8">
              <Link href="/" aria-label="Bharat UCO Exchange home"><BrandLogo dark /></Link>
              <LandingNav items={NAV} actions={<HeaderNav dark />} />
            </header>
            <div className="max-w-[620px] px-5 pb-14 pt-10 md:px-10 md:pt-16">
              <h1 className="text-[34px] font-extrabold leading-tight md:text-[46px]" style={{ color: '#fff' }}>India&apos;s Digital Marketplace for Used Cooking Oil (UCO)</h1>
              <p className="mt-5 max-w-[520px] text-[16px] leading-relaxed" style={{ color: '#d7e4dc' }}>
                Connect verified aggregators with authorized biodiesel manufacturers. Negotiated prices, transparent DealPasses and a full compliance record.</p>
              <div className="mt-8 flex flex-wrap gap-3">
                <Link href="/register?type=aggregator" className="btn h-11 px-5">Join as Aggregator <Icon name="arrowRight" size={17} /></Link>
                <Link href="/register?type=buyer" className="btn h-11 px-5" style={{ background: 'transparent', borderColor: 'rgba(255,255,255,0.7)' }}>Join as Buyer <Icon name="arrowRight" size={17} /></Link>
              </div>
            </div>
          </div>
        </section>
        <section className="-mt-1 grid gap-4 rounded-b-2xl bg-white px-4 py-6 sm:grid-cols-2 md:px-8 lg:grid-cols-5" style={{ boxShadow: 'var(--shadow)' }}>
          {TRUST.map((t) => (
            <div key={t.title} className="flex flex-col items-center gap-2 text-center">
              <span className="flex h-11 w-11 items-center justify-center rounded-xl" style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}><Icon name={t.icon} size={22} /></span>
              <p className="text-sm font-semibold">{t.title}</p>
              <p className="text-xs muted">{t.text}</p>
            </div>))}
        </section>

        <section id="how-it-works" className="py-16">
          <h2 className="text-center text-[28px] font-bold">How Bharat UCO Exchange works</h2>
          <p className="mx-auto mt-2 max-w-2xl text-center muted">Collected oil is confirmed by both sides, stock stays traceable to its source, and every trade is a versioned DealPass.</p>
          <ol className="mt-10 grid gap-5 md:grid-cols-4">
            {[['Register & verify', 'Create your account, add business details and upload KYC documents for COSMY Group review.'],
              ['Collect or list', 'Generators request pickups; aggregators confirm collections into lots and list available UCO.'],
              ['Negotiate a DealPass', 'Buyers propose; both owners accept the same version and hash. Contacts are shared only then.'],
              ['Deliver & settle', 'Dispatch and receipt with evidence, final quantity, then settlement directly between the parties.']]
              .map(([t, d], i) => (
                <li key={t} className="card">
                  <span className="flex h-9 w-9 items-center justify-center rounded-full text-sm font-bold text-white" style={{ background: 'var(--brand)' }}>{i + 1}</span>
                  <p className="mt-3 font-semibold">{t}</p><p className="mt-1 text-sm muted">{d}</p>
                </li>))}
          </ol>
        </section>

        <section className="grid gap-5 pb-16 md:grid-cols-3">
          {[['aggregators', 'For Aggregators', 'Manage pickups, lots and listings; receive deal proposals from verified buyers.', '/register?type=aggregator', 'Join as Aggregator'],
            ['buyers', 'For Buyers', 'Source verified UCO, negotiate DealPasses and track every order to final quantity.', '/register?type=buyer', 'Join as Buyer'],
            ['generators', 'For Generators', 'Restaurants, hotels and caterers: request pickups and confirm what was collected.', '/register?type=generator', 'Register as Generator']]
            .map(([id, t, d, href, cta]) => (
              <div key={id} id={id} className="card flex flex-col">
                <p className="text-lg font-bold">{t}</p><p className="mt-2 flex-1 text-sm muted">{d}</p>
                <Link href={href} className="btn btn-secondary mt-4 self-start">{cta} <Icon name="arrowRight" size={16} /></Link>
              </div>))}
        </section>

        <section id="academy" className="card mb-16 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-start gap-4">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl" style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}><Icon name="layers" size={22} /></span>
            <div>
              <h2 className="text-lg font-bold">Bharat UCO Academy</h2>
              <p className="mt-1 text-sm muted">Training for used-cooking-oil aggregators, operated by COSMY Group: lessons, quizzes and a verifiable certificate on completion. Sign in to browse the courses.</p>
            </div>
          </div>
          <Link href="/academy" className="btn btn-secondary self-start md:self-center">Browse courses <Icon name="arrowRight" size={16} /></Link>
        </section>
      </main>
      <footer className="border-t bg-white py-6 text-center text-xs muted" style={{ borderColor: 'var(--border)' }}>
        Pilot environment. Synthetic data only until COSMY Group signs gate G1. Payments for oil happen directly between buyer and seller; COSMY Group does not process or hold these funds.
      </footer>
    </div>
  );
}
