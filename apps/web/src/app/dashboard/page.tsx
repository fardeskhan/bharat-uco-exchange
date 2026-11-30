'use client';
import { ReactNode, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { ACTIVE_ORDER, dealSteps, DealLite, greeting, isToday, pendingActions, timeLeft, tonnes } from '@/lib/dashboard';
import { formatDate, formatRupees, roleLabel } from '@/lib/format';
import { COLLECTION_STATUS, DEAL_STATUS, label } from '@/lib/labels';
import { FEATURES, Membership } from '@/lib/orgs';
import { can } from '@/lib/permissions';
import { useLoad } from '@/lib/use-load';
import { orgHref, useActiveOrg } from '@/lib/use-org';
import { Icon } from '@/components/icons';
import { EmptyState, IconTile, KpiCard, LineChart, Segmented, Timeline } from '@/components/kit';

// Role dashboards (UX-3, UX-4). Aggregators get the dashboard of the dedicated COSMY reference; buyers the
// manufacturer dashboard (reference screen 08); generators and collection agents a collections home. Every figure comes
// from the API for the active organization. Where the reference shows something COSMY doesn't do (verified market
// rates, earnings held by the platform, auctions, RFQs), the real equivalent is shown instead (planning/ui-redesign-plan.md §4).

interface Lot { id: string; status: string; qty_available: string }
interface Offer { id: string; status: string; qty_offered: string; indicative_price_paise_per_kg: string; valid_until: string; district: string | null;
  lot_code?: string; quality: Record<string, string> | null; open_proposals?: number }
interface Card { id: string; qty_offered: string; indicative_price_paise_per_kg: string; uco_grade: string | null; quality: Record<string, string> | null;
  district: string | null; valid_until: string }
interface Prices { series: { date: string; avg_paise_per_kg: string }[]; overall: { avg_paise_per_kg: string; change_pct: number | null } | null;
  by_state: { state: string; avg_paise_per_kg: string; change_pct: number | null }[]; min_sellers_per_bucket: number }
interface Version { id: string; qty_kg: string; price_paise_per_kg: string }
interface Col { id: string; status: string; preferred_date: string; window: string | null; est_qty_kg?: string; site?: { name: string }; confirmation_overdue: boolean }

const WINDOWS = { '7D': 7, '30D': 30, '90D': 90, '1Y': 365 } as const;
type Win = keyof typeof WINDOWS;

function DashboardInner() {
  const { session, org } = useActiveOrg();
  if (!session.loaded) return <p className="muted">Loading…</p>;
  if (session.error) return <p className="card error" role="alert">{session.error}</p>;
  if (!org) return <Welcome name={session.me?.name ?? ''} staff={(session.me?.platform_roles.length ?? 0) > 0} />;
  // Finance staff (commission:read, no trading or inventory permission) get a finance home, never empty trading tiles (UAT, 29 Nov).
  if (!can(org, 'deal:propose') && !can(org, 'inventory:manage') && can(org, 'commission:read')) return <FinanceHome org={org} />;
  if (org.org_type === 'aggregator' && org.role !== 'collection_agent' && org.verification_status === 'verified') return <TradingDashboard org={org} kind="aggregator" />;
  if (org.org_type === 'buyer' && org.verification_status === 'verified') return <TradingDashboard org={org} kind="buyer" />;
  if (FEATURES.collections(org)) return <CollectionsHome org={org} />;
  return <NotYetVerified org={org} />;
}

export default function DashboardPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><DashboardInner /></Suspense>;
}

function Header({ title, subtitle, children }: { title: string; subtitle: string; children?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-[26px] font-bold leading-tight">{title}</h1>
        <p className="mt-1 text-[15px] muted">{subtitle}</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <span className="inline-flex h-10 items-center gap-2 rounded-lg border bg-white px-3 text-sm font-medium" style={{ borderColor: 'var(--border)' }}>
          <Icon name="calendar" size={17} />{new Date().toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}
        </span>
        {children}
      </div>
    </div>
  );
}

const firstWord = (s: string) => s.replace(/^(m\/s\.?|the)\s+/i, '').split(/\s+/)[0] ?? s;

type Tab = 'market' | 'listings' | 'orders';

/** Aggregator (dedicated reference) and buyer (screen 08) dashboards. Each source is requested only with its permission. */
function TradingDashboard({ org, kind }: { org: Membership; kind: 'aggregator' | 'buyer' }) {
  const now = useMemo(() => new Date(), []);
  const seller = kind === 'aggregator';
  const [win, setWin] = useState<Win>('30D');
  const [tab, setTab] = useState<Tab>(seller && can(org, 'offer:manage') ? 'listings' : FEATURES.marketplace(org) ? 'market' : 'orders');
  const orgId = org.org_id;
  const inv = can(org, 'inventory:manage');
  const offerMgr = can(org, 'offer:manage') && seller;
  const dealer = can(org, 'deal:propose');
  const market = FEATURES.marketplace(org);
  const lotsL = useCallback(() => api<Lot[]>('/lots?status=active', { orgId }), [orgId]);
  const offersL = useCallback(() => api<Offer[]>('/offers', { orgId }), [orgId]);
  const dealsL = useCallback(() => api<DealLite[]>('/deals', { orgId }), [orgId]);
  const pricesL = useCallback(() => api<Prices>(`/marketplace/indicative-prices?days=${WINDOWS[win]}`, { orgId }), [orgId, win]);
  const cardsL = useCallback(() => api<Card[]>('/marketplace/offers', { orgId }), [orgId]);
  const colsL = useCallback(() => api<Col[]>('/collections', { orgId }), [orgId]);
  const recvL = useCallback(() => api<unknown[]>('/lots/receivable-records', { orgId }), [orgId]);
  const lots = useLoad(seller && inv ? lotsL : null);
  const offers = useLoad(offerMgr ? offersL : null);
  const deals = useLoad(dealer ? dealsL : null);
  const prices = useLoad(market ? pricesL : null);
  const cards = useLoad(market ? cardsL : null);
  const cols = useLoad(seller && can(org, 'collection:manage') ? colsL : null);
  const recv = useLoad(seller && inv ? recvL : null);

  const dealRows = deals.data ?? [];
  const mine = dealRows.filter((d) => d.my_side === (seller ? 'seller' : 'buyer'));
  const negotiating = dealRows.filter((d) => d.status === 'negotiating');
  const published = (offers.data ?? []).filter((x) => x.status === 'published');
  const activeOrder = dealRows.filter((d) => (ACTIVE_ORDER as readonly string[]).includes(d.status)).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  const actions = pendingActions({ deals: dealRows, collectionsRequested: cols.data?.filter((c) => c.status === 'requested').length,
    receivable: recv.data?.length, verification: org.verification_status, isAggregator: seller, canAcceptDeals: can(org, 'deal:accept') });

  const kpis = seller ? (
    <>
      <KpiCard icon="droplet" tone="green" label="Available UCO" loading={lots.loading && !lots.data}
        value={lots.error ? '—' : <>{tonnes((lots.data ?? []).map((l) => l.qty_available))} <span className="text-lg font-semibold">tonnes</span></>}
        sub={lots.data ? `across ${lots.data.length} active lot${lots.data.length === 1 ? '' : 's'}` : undefined} />
      <KpiCard icon="layers" tone="blue" label="Active Listings" loading={offers.loading && !offers.data} value={offers.error ? '—' : published.length}
        sub={offers.data ? `${tonnes(published.map((x) => x.qty_offered))} tonnes total` : undefined} />
      <KpiCard icon="handshake" tone="amber" label="Open Proposals" loading={deals.loading && !deals.data} value={deals.error ? '—' : negotiating.length}
        sub={deals.data ? `${negotiating.filter((d) => isToday(d.created_at, now)).length} new today` : undefined} trend="dot" />
      <KpiCard icon="truck" tone="green" label="Delivered UCO" loading={deals.loading && !deals.data}
        value={deals.error ? '—' : <>{tonnes(mine.filter((d) => d.status === 'quantity_final' || d.status === 'completed').map((d) => d.final_qty_kg))} <span className="text-lg font-semibold">tonnes</span></>}
        sub="final determined quantity" />
    </>
  ) : (
    <>
      <KpiCard icon="handshake" tone="green" label="Open Proposals" loading={deals.loading && !deals.data} value={deals.error ? '—' : negotiating.length}
        sub={deals.data ? `${negotiating.filter((d) => isToday(d.created_at, now)).length} new today` : undefined} trend="dot" />
      <KpiCard icon="orders" tone="amber" label="Active Orders" loading={deals.loading && !deals.data}
        value={deals.error ? '—' : dealRows.filter((d) => (ACTIVE_ORDER as readonly string[]).includes(d.status)).length} />
      <KpiCard icon="truck" tone="blue" label="In Transit" loading={deals.loading && !deals.data} value={deals.error ? '—' : dealRows.filter((d) => d.status === 'dispatched').length}
        sub="dispatched, not yet received" />
      <KpiCard icon="check" tone="green" label="Received UCO" loading={deals.loading && !deals.data}
        value={deals.error ? '—' : <>{tonnes(mine.filter((d) => d.status === 'quantity_final' || d.status === 'completed').map((d) => d.final_qty_kg))} <span className="text-lg font-semibold">tonnes</span></>}
        sub="final determined quantity" />
    </>
  );

  const fmt = (v: number) => `₹${v.toFixed(1)}`;
  const val = (v: number) => `₹${v.toFixed(2)} / kg`;
  const overall = prices.data?.overall;
  return (
    <div>
      <Header title={`${greeting(now)}, ${firstWord(org.legal_name)} 👋`} subtitle={seller ? "Here's your UCO trading overview for today." : "Here's your UCO procurement overview for today."}>
        {offerMgr && <Link className="btn h-10 px-5" href={orgHref('/listings?new=1', orgId)}><Icon name="plus" size={18} />List UCO</Link>}
        {!seller && market && <Link className="btn h-10 px-5" href={orgHref('/marketplace', orgId)}><Icon name="marketplace" size={18} />Browse UCO</Link>}
      </Header>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 2xl:grid-cols-4">{kpis}</div>
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
            <section className="card">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="panel-title flex items-center gap-2">UCO Indicative Price <span title={`Average indicative price of offers published on Bharat UCO Exchange; a period is shown only when at least ${prices.data?.min_sellers_per_bucket ?? 3} sellers contributed. Not a verified market rate.`}><Icon name="info" size={17} style={{ color: 'var(--muted)' }} /></span></h2>
                <Segmented label="Period" options={Object.keys(WINDOWS) as Win[]} value={win} onChange={setWin} />
              </div>
              {prices.error ? <p className="mt-4 text-sm error">{prices.error}</p> : !market ? null : overall ? (
                <>
                  <p className="mt-3 flex items-center gap-3"><span className="text-[30px] font-bold">{formatRupees(overall.avg_paise_per_kg)}</span><span className="muted">/ kg · {win} average</span>
                    {overall.change_pct != null && <span className={`badge ${overall.change_pct >= 0 ? 'badge-green' : 'badge-red'}`} title={`Compared with the previous ${win}`}><Icon name={overall.change_pct >= 0 ? 'arrowUp' : 'arrowDown'} size={13} />{Math.abs(overall.change_pct).toFixed(1)}%</span>}</p>
                  {prices.data!.series.length > 0 && <LineChart points={prices.data!.series.map((s) => ({ x: s.date, y: Number(s.avg_paise_per_kg) / 100 }))} format={fmt} valueFormat={val}
                    xLabel={(x) => new Date(x).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} />}
                </>) : (
                <EmptyState icon="analytics" title={prices.loading ? 'Loading prices…' : 'Not enough offers yet'}>
                  {!prices.loading && `Prices appear once at least ${prices.data?.min_sellers_per_bucket ?? 3} different sellers have published offers in the period, so no single seller's price is shown.`}
                </EmptyState>)}
            </section>
            <PromoCard seller={seller} orgId={orgId} canList={offerMgr} />
          </div>
          <section className="card card-flush">
            <div className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div className="tabs" role="tablist">
                {market && <button type="button" role="tab" className="tab" aria-selected={tab === 'market'} onClick={() => setTab('market')}>Marketplace</button>}
                {offerMgr && <button type="button" role="tab" className="tab" aria-selected={tab === 'listings'} onClick={() => setTab('listings')}>My Listings</button>}
                {dealer && <button type="button" role="tab" className="tab" aria-selected={tab === 'orders'} onClick={() => setTab('orders')}>Recent Orders</button>}
              </div>
              <Link className="btn btn-secondary btn-sm" href={orgHref(tab === 'orders' ? '/deals' : tab === 'listings' ? '/listings' : '/marketplace', orgId)}>
                <Icon name="filter" size={16} />View all</Link>
            </div>
            <div className="overflow-x-auto">
              {tab === 'market' && <MarketTable rows={cards.data} error={cards.error} loading={cards.loading} now={now} orgId={orgId} />}
              {tab === 'listings' && <ListingTable rows={offers.data} error={offers.error} loading={offers.loading} now={now} orgId={orgId} />}
              {tab === 'orders' && <OrderTable rows={deals.data} error={deals.error} loading={deals.loading} orgId={orgId} />}
            </div>
          </section>
        </div>
        <aside className="space-y-6">
          <PricesPanel prices={prices} orgId={orgId} enabled={market} />
          <section className="card" id="pending">
            <h2 className="panel-title flex items-center gap-2">Pending Actions {actions.length > 0 && <span className="badge badge-red">{actions.length}</span>}</h2>
            {actions.length === 0 ? <p className="mt-3 text-sm muted">{deals.loading ? 'Loading…' : 'Nothing is waiting for you.'}</p> : (
              <ul className="mt-2 divide-y" style={{ borderColor: 'var(--border)' }}>
                {actions.map((a) => (
                  <li key={a.key}><Link href={orgHref(a.href, orgId)} className="flex items-center gap-3 py-3">
                    <IconTile icon={a.icon} tone="amber" size={40} />
                    <span className="min-w-0 flex-1"><span className="block font-semibold">{a.title}</span><span className="block truncate text-sm muted">{a.sub}</span></span>
                    <Icon name="chevronRight" size={18} /></Link></li>))}
              </ul>)}
          </section>
          {dealer && <ActiveOrder deal={activeOrder} orgId={orgId} />}
        </aside>
      </div>
    </div>
  );
}

function PromoCard({ seller, orgId, canList }: { seller: boolean; orgId: string; canList: boolean }) {
  return (
    <section className="relative overflow-hidden rounded-[12px] border p-6" style={{ borderColor: '#f3dfc6', background: 'linear-gradient(135deg,#fff6ec 0%,#fde9d2 100%)' }}>
      <svg className="pointer-events-none absolute -bottom-6 -right-4 h-48 w-40 opacity-95" viewBox="0 0 120 150" aria-hidden="true">
        <defs><linearGradient id="oil" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#f6b73c" /><stop offset="1" stopColor="#c97c12" /></linearGradient></defs>
        <path d="M70 0c6 20 4 40-2 58" stroke="#e4a12b" strokeWidth="6" fill="none" strokeLinecap="round" />
        <rect x="22" y="58" width="80" height="88" rx="10" fill="rgba(255,255,255,0.55)" stroke="#e8c896" />
        <rect x="26" y="78" width="72" height="64" rx="8" fill="url(#oil)" />
        <circle cx="44" cy="96" r="3" fill="#ffe6a8" /><circle cx="70" cy="112" r="2.4" fill="#ffe6a8" /><circle cx="58" cy="126" r="2" fill="#ffe6a8" />
      </svg>
      <div className="relative max-w-[60%]">
        <h2 className="text-[22px] font-bold leading-snug">{seller ? 'Get Better Prices for Your UCO' : 'Source Verified UCO'}</h2>
        <p className="mt-3 text-sm" style={{ color: 'var(--text-2)' }}>
          {seller ? 'List your available UCO and receive deal proposals from verified buyers.' : 'Browse offers from verified aggregators and propose a DealPass on your terms.'}</p>
        {(canList || !seller) && <Link href={orgHref(seller ? '/listings?new=1' : '/marketplace', orgId)} className="btn btn-dark mt-5">
          {seller ? 'Create Listing' : 'Open Marketplace'}<Icon name="arrowRight" size={17} /></Link>}
      </div>
    </section>
  );
}

function PricesPanel({ prices, orgId, enabled }: { prices: { data?: Prices; error: string | null; loading: boolean }; orgId: string; enabled: boolean }) {
  if (!enabled) return null;
  const rows = prices.data?.by_state.slice(0, 4) ?? [];
  return (
    <section className="card">
      <h2 className="panel-title flex items-center gap-2">Indicative Prices by State
        <span title="From offers published on Bharat UCO Exchange (at least 3 sellers per state). Not a verified market rate."><Icon name="info" size={17} style={{ color: 'var(--muted)' }} /></span></h2>
      {prices.error ? <p className="mt-3 text-sm error">{prices.error}</p> : rows.length === 0 ? (
        <p className="mt-3 text-sm muted">{prices.loading ? 'Loading…' : 'No state has offers from enough sellers yet.'}</p>) : (
        <ul className="mt-2">
          {rows.map((r) => (
            <li key={r.state} className="flex items-center justify-between py-2.5">
              <span className="font-semibold">{r.state}</span>
              <span className="flex items-center gap-3"><span className="font-semibold">{formatRupees(r.avg_paise_per_kg)} <span className="font-normal muted">/ kg</span></span>
                {r.change_pct != null ? <span className={`badge ${r.change_pct >= 0 ? 'badge-green' : 'badge-red'}`}><Icon name={r.change_pct >= 0 ? 'arrowUp' : 'arrowDown'} size={12} />{Math.abs(r.change_pct).toFixed(1)}%</span>
                  : <span className="badge">new</span>}</span>
            </li>))}
        </ul>)}
      <Link href={orgHref('/market', orgId)} className="mt-3 flex items-center justify-center gap-2 border-t pt-3 text-sm font-semibold" style={{ borderColor: 'var(--border)' }}>
        View detailed market rates <Icon name="arrowRight" size={16} /></Link>
    </section>
  );
}

function ActiveOrder({ deal, orgId }: { deal?: DealLite; orgId: string }) {
  const versionsL = useCallback(() => api<Version[]>(`/deals/${deal!.id}/versions`, { orgId }), [deal, orgId]);
  const versions = useLoad(deal ? versionsL : null);
  const v = versions.data?.[versions.data.length - 1];
  return (
    <section className="card">
      <h2 className="panel-title">Active Order</h2>
      {!deal ? <p className="mt-3 text-sm muted">No order in progress.</p> : (
        <>
          <div className="mt-3 flex items-start gap-3">
            <IconTile icon="box" tone="green" size={44} />
            <div className="min-w-0 flex-1">
              <p className="flex items-center justify-between gap-2 font-semibold">Order {deal.deal_code}
                <span className="badge badge-green"><span className="h-1.5 w-1.5 rounded-full" style={{ background: 'var(--brand)' }} />{label(DEAL_STATUS, deal.status)}</span></p>
              <p className="text-sm muted">{v ? `${tonnes([deal.final_qty_kg ?? v.qty_kg])} tonnes • ${formatRupees(v.price_paise_per_kg)}/kg` : '…'} • you are the {deal.my_side}</p>
            </div>
          </div>
          <div className="mt-5"><Timeline steps={dealSteps(deal.status)} /></div>
          <Link href={orgHref(`/deals/${deal.id}`, orgId)} className="btn btn-secondary btn-block mt-5">View Order Details <Icon name="arrowRight" size={16} /></Link>
        </>)}
    </section>
  );
}

function GradeCell({ grade, quality }: { grade: string | null; quality: Record<string, string> | null }) {
  const q = quality ?? {};
  const bits = [q.ffa_max_pct && `FFA ≤ ${q.ffa_max_pct}%`, q.moisture_max_pct && `Moisture ≤ ${q.moisture_max_pct}%`].filter(Boolean).join(' • ');
  return (
    <span className="flex items-center gap-3">
      <span className="h-10 w-10 shrink-0 rounded-lg" style={{ background: 'linear-gradient(180deg,#f3c25a,#b66d0e)' }} aria-hidden="true" />
      <span><span className="block font-semibold">UCO{grade ? ` – Grade ${grade}` : ''}</span>{bits && <span className="block text-xs muted">{bits}</span>}</span>
    </span>
  );
}

function TableState({ loading, error, empty, cols }: { loading: boolean; error: string | null; empty: boolean; cols: number }) {
  if (error) return <tr><td colSpan={cols} className="error">{error}</td></tr>;
  if (loading && empty) return <tr><td colSpan={cols} className="muted">Loading…</td></tr>;
  if (empty) return <tr><td colSpan={cols} className="muted">Nothing to show yet.</td></tr>;
  return null;
}

function MarketTable({ rows, error, loading, now, orgId }: { rows?: Card[]; error: string | null; loading: boolean; now: Date; orgId: string }) {
  const list = (rows ?? []).slice(0, 6);
  return (
    <table className="table">
      <thead><tr><th>Listing / Grade</th><th>Quantity</th><th>Location</th><th>Price / kg</th><th>Valid for</th><th /></tr></thead>
      <tbody>
        <TableState loading={loading} error={error} empty={list.length === 0} cols={6} />
        {list.map((c) => (
          <tr key={c.id}>
            <td><GradeCell grade={c.uco_grade} quality={c.quality} /></td>
            <td>{tonnes([c.qty_offered])} tonnes</td>
            <td><span className="inline-flex items-center gap-1"><Icon name="mapPin" size={15} style={{ color: 'var(--muted)' }} />{c.district ?? '—'}</span></td>
            <td className="font-semibold">{formatRupees(c.indicative_price_paise_per_kg)}</td>
            <td><span className="badge badge-red"><Icon name="clock" size={13} />{timeLeft(c.valid_until, now)}</span></td>
            <td><Link className="btn btn-secondary btn-sm" href={orgHref('/marketplace', orgId)}>Propose</Link></td>
          </tr>))}
      </tbody>
    </table>
  );
}

function ListingTable({ rows, error, loading, now, orgId }: { rows?: Offer[]; error: string | null; loading: boolean; now: Date; orgId: string }) {
  const list = (rows ?? []).filter((x) => x.status !== 'closed' && x.status !== 'expired').slice(0, 6);
  return (
    <table className="table">
      <thead><tr><th>Listing / Lot</th><th>Quantity</th><th>Location</th><th>Price / kg</th><th>Proposals</th><th>Valid for</th><th /></tr></thead>
      <tbody>
        <TableState loading={loading} error={error} empty={list.length === 0} cols={7} />
        {list.map((x) => (
          <tr key={x.id}>
            <td><span className="block font-semibold">{x.lot_code}</span><span className="badge mt-1">{x.status}</span></td>
            <td>{tonnes([x.qty_offered])} tonnes</td>
            <td>{x.district ?? '—'}</td>
            <td className="font-semibold">{formatRupees(x.indicative_price_paise_per_kg)}</td>
            <td><span className="badge badge-green">{x.open_proposals ?? 0}</span></td>
            <td>{x.status === 'published' ? <span className="badge badge-red"><Icon name="clock" size={13} />{timeLeft(x.valid_until, now)}</span> : formatDate(x.valid_until)}</td>
            <td><Link className="btn btn-secondary btn-sm" href={orgHref(`/listings?offer=${x.id}`, orgId)}>View</Link></td>
          </tr>))}
      </tbody>
    </table>
  );
}

function OrderTable({ rows, error, loading, orgId }: { rows?: DealLite[]; error: string | null; loading: boolean; orgId: string }) {
  const list = [...(rows ?? [])].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 6);
  return (
    <table className="table">
      <thead><tr><th>Order</th><th>Your side</th><th>Final quantity</th><th>Status</th><th>Created</th><th /></tr></thead>
      <tbody>
        <TableState loading={loading} error={error} empty={list.length === 0} cols={6} />
        {list.map((d) => (
          <tr key={d.id}>
            <td className="font-semibold">{d.deal_code}</td><td className="capitalize">{d.my_side}</td>
            <td>{d.final_qty_kg ? `${tonnes([d.final_qty_kg])} tonnes` : '—'}</td>
            <td><span className="badge">{label(DEAL_STATUS, d.status)}</span>{d.dispute_hold && <span className="badge badge-red ml-1">On hold</span>}</td>
            <td>{formatDate(d.created_at)}</td>
            <td><Link className="btn btn-secondary btn-sm" href={orgHref(`/deals/${d.id}`, orgId)}>Open</Link></td>
          </tr>))}
      </tbody>
    </table>
  );
}

function CollectionsHome({ org }: { org: Membership }) {
  const orgId = org.org_id;
  const agent = org.role === 'collection_agent';
  const rows = useLoad(useCallback(() => api<Col[]>('/collections', { orgId }), [orgId]));
  const list = rows.data ?? [];
  const count = (...s: string[]) => list.filter((c) => s.includes(c.status)).length;
  const now = new Date();
  return (
    <div>
      <Header title={`${greeting(now)}, ${firstWord(org.legal_name)} 👋`}
        subtitle={agent ? 'Your assigned pickups for today.' : org.org_type === 'generator' ? 'Your used cooking oil pickups at a glance.' : 'Collections overview.'}>
        {can(org, 'collection:request') && <Link className="btn h-10 px-5" href={orgHref('/collections', orgId)}><Icon name="plus" size={18} />Request pickup</Link>}
      </Header>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard icon="clock" tone="amber" label={agent ? 'Scheduled' : 'Requested'} loading={rows.loading && !rows.data} value={agent ? count('scheduled') : count('requested', 'accepted')} />
        <KpiCard icon="truck" tone="blue" label={agent ? 'In progress' : 'Scheduled'} loading={rows.loading && !rows.data} value={agent ? count('in_progress') : count('scheduled', 'in_progress')} />
        <KpiCard icon="file" tone="violet" label="Awaiting confirmation" loading={rows.loading && !rows.data} value={count('collected')}
          sub={list.some((c) => c.confirmation_overdue) ? 'some are overdue' : undefined} trend={list.some((c) => c.confirmation_overdue) ? 'down' : undefined} />
        <KpiCard icon="check" tone="green" label="Confirmed" loading={rows.loading && !rows.data} value={count('confirmed')} />
      </div>
      <section className="card card-flush mt-6">
        <div className="flex items-center justify-between p-4"><h2 className="panel-title">{agent ? 'Assigned pickups' : 'Recent pickups'}</h2>
          <Link className="btn btn-secondary btn-sm" href={orgHref('/collections', orgId)}>Open collections</Link></div>
        <div className="overflow-x-auto"><table className="table">
          <thead><tr><th>Site</th><th>Date</th><th>Estimated</th><th>Status</th></tr></thead>
          <tbody>
            <TableState loading={rows.loading} error={rows.error} empty={list.length === 0} cols={4} />
            {list.slice(0, 8).map((c) => (
              <tr key={c.id}><td className="font-semibold">{c.site?.name ?? 'Site'}</td><td>{c.preferred_date.slice(0, 10)}{c.window ? ` ${c.window}` : ''}</td>
                <td>{c.est_qty_kg ? `${c.est_qty_kg} kg` : '—'}</td>
                <td><span className="badge">{label(COLLECTION_STATUS, c.status)}</span>{c.confirmation_overdue && <span className="badge badge-red ml-1">Overdue</span>}</td></tr>))}
          </tbody></table></div>
      </section>
    </div>
  );
}

interface Obligation { id: string; deal_id: string; deal_code: string | null; side: string; status: string; accrued_paise: string; balance_paise: string;
  dispute_hold: boolean; provisional: boolean }

/** Finance staff home: the organization's COSMY commission obligations (§13.11, commission:read). */
function FinanceHome({ org }: { org: Membership }) {
  const orgId = org.org_id;
  const rows = useLoad(useCallback(() => api<Obligation[]>('/commission/obligations', { orgId }), [orgId]));
  const list = rows.data ?? [];
  const sum = (xs: string[]) => xs.reduce((a, x) => a + BigInt(x), 0n);
  const now = new Date();
  return (
    <div>
      <Header title={`${greeting(now)}, ${firstWord(org.legal_name)} 👋`} subtitle="COSMY Group commission for your organization.">
        <Link className="btn h-10 px-5" href={orgHref('/billing', orgId)}><Icon name="rupee" size={18} />Commission &amp; Billing</Link>
      </Header>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard icon="rupee" tone="green" label="Accrued commission" loading={rows.loading && !rows.data} value={rows.error ? '—' : formatRupees(sum(list.map((o) => o.accrued_paise)))} sub="your side, excl. GST" />
        <KpiCard icon="orders" tone="blue" label="Outstanding balance" loading={rows.loading && !rows.data} value={rows.error ? '—' : formatRupees(sum(list.map((o) => o.balance_paise)))} sub="invoicing starts with M5" />
        <KpiCard icon="clock" tone="amber" label="Provisional" loading={rows.loading && !rows.data} value={list.filter((o) => o.provisional).length} sub="accrued on an undisputed minimum" />
        <KpiCard icon="shield" tone="red" label="On dispute hold" loading={rows.loading && !rows.data} value={list.filter((o) => o.dispute_hold).length} />
      </div>
      <section className="card card-flush mt-6">
        <div className="flex items-center justify-between p-4"><h2 className="panel-title">Recent obligations</h2>
          <Link className="btn btn-secondary btn-sm" href={orgHref('/billing', orgId)}>View all</Link></div>
        <div className="overflow-x-auto"><table className="table">
          <thead><tr><th>DealPass</th><th>Side</th><th>Accrued</th><th>Balance</th><th>Status</th></tr></thead>
          <tbody>
            <TableState loading={rows.loading} error={rows.error} empty={list.length === 0} cols={5} />
            {list.slice(0, 8).map((o) => (
              <tr key={o.id}><td className="font-semibold">{o.deal_code ?? '—'}</td><td className="capitalize">{o.side}</td><td>{formatRupees(o.accrued_paise)}</td>
                <td>{formatRupees(o.balance_paise)}</td><td><span className="badge">{o.status}</span>{o.dispute_hold && <span className="badge badge-red ml-1">hold</span>}</td></tr>))}
          </tbody></table></div>
      </section>
    </div>
  );
}

function NotYetVerified({ org }: { org: Membership }) {
  return (
    <div>
      <Header title={`Welcome, ${org.legal_name}`} subtitle={`${org.org_type} · ${roleLabel(org.role)}`} />
      <section className="card flex flex-wrap items-center gap-4">
        <IconTile icon="shield" tone="amber" />
        <div className="flex-1"><p className="font-semibold">Verification is not complete</p>
          <p className="text-sm muted">Trading, inventory and collections open once COSMY Group has verified this organization.</p></div>
        <Link className="btn" href={can(org, 'org:manage') ? `/onboarding?org=${org.org_id}` : orgHref('/org', org.org_id)}>
          {can(org, 'org:manage') ? 'Continue verification' : 'View organization'} <Icon name="arrowRight" size={16} /></Link>
      </section>
    </div>
  );
}

function Welcome({ name, staff }: { name: string; staff: boolean }) {
  const router = useRouter();
  // A signed-in user without an organization continues straight into business onboarding (reference screens 03–06);
  // COSMY staff, who act for no organization, go to the console instead.
  useEffect(() => { router.replace(staff ? '/admin' : '/onboarding'); }, [router, staff]);
  return (
    <div>
      <Header title={`Welcome${name ? `, ${name}` : ''} 👋`} subtitle="Register your business to start trading used cooking oil on Bharat UCO Exchange." />
      <section className="card flex flex-wrap items-center gap-4">
        <IconTile icon="building" tone="green" />
        <div className="flex-1"><p className="font-semibold">No organization yet</p>
          <p className="text-sm muted">Create your organization as an aggregator, a buyer or a generator, then upload your KYC documents for COSMY Group verification.</p></div>
        <Link className="btn" href="/onboarding">Register your business <Icon name="arrowRight" size={16} /></Link>
      </section>
    </div>
  );
}
