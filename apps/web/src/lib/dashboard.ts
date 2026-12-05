import type { Step } from '../components/kit';

// Pure helpers for the dashboards (UX-3/UX-4): every figure is computed from API rows, never invented.

/** Decimal kg string → integer grams (exact). */
export function kgToGrams(kg: string | null | undefined): bigint {
  if (!kg) return 0n;
  const [i, f = ''] = kg.trim().split('.');
  return BigInt(i || '0') * 1000n + BigInt((f + '000').slice(0, 3));
}

/** Sum of kg strings, shown in tonnes with one decimal ("27500.000" → "27.5"). */
export function tonnes(kgs: (string | null | undefined)[]): string {
  const g = kgs.reduce((a, k) => a + kgToGrams(k), 0n);
  const tenths = (g + 50_000n) / 100_000n; // round to 0.1 t
  return `${tenths / 10n}.${tenths % 10n}`;
}

export function greeting(d: Date): string {
  const h = d.getHours();
  return h < 12 ? 'Good Morning' : h < 17 ? 'Good Afternoon' : 'Good Evening';
}

export function isToday(iso: string, now: Date): boolean {
  const d = new Date(iso);
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
}

/** Time left until `iso` as "6h 24m" / "1d 4h" / "Expired". */
export function timeLeft(iso: string, now: Date): string {
  const ms = new Date(iso).getTime() - now.getTime();
  if (ms <= 0) return 'Expired';
  const m = Math.floor(ms / 60000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  return d > 0 ? `${d}d ${h}h` : `${h}h ${m % 60}m`;
}

export const ACTIVE_ORDER = ['accepted', 'dispatched', 'received', 'quantity_final'] as const;

/** DealPass status → order-tracking steps (§11.13). Only real states; no transit percentage (design gap G-07). */
export function dealSteps(status: string): Step[] {
  const order = ['accepted', 'dispatched', 'received', 'quantity_final', 'completed'];
  const labels = ['Confirmed', 'Dispatched', 'Received', 'Quantity final', 'Completed'];
  const at = order.indexOf(status);
  return labels.map((label, i) => ({ label, state: at < 0 ? 'todo' : i < at || status === 'completed' ? 'done' : i === at ? 'current' : 'todo' }));
}

export interface DealLite { id: string; deal_code: string; status: string; my_side: 'buyer' | 'seller'; final_qty_kg: string | null; created_at: string;
  dispute_hold: boolean; amendment_pending: boolean }

export interface PendingAction { key: string; icon: 'handshake' | 'truck' | 'box' | 'file' | 'orders'; title: string; sub: string; href: string }

/** Things waiting for this organization, from its own rows. */
export function pendingActions(input: { deals?: DealLite[]; collectionsRequested?: number; receivable?: number; verification?: string;
  isAggregator: boolean; canAcceptDeals: boolean }): PendingAction[] {
  const out: PendingAction[] = [];
  const deals = input.deals ?? [];
  const negotiating = deals.filter((d) => d.status === 'negotiating');
  if (negotiating.length) out.push({ key: 'neg', icon: 'handshake', title: `${negotiating.length} deal proposal${negotiating.length > 1 ? 's' : ''} in negotiation`,
    sub: input.canAcceptDeals ? 'Review, counter or accept' : 'Review or counter', href: '/deals?view=negotiating' });
  const toDispatch = deals.filter((d) => d.status === 'accepted' && d.my_side === 'seller' && !d.dispute_hold);
  if (toDispatch.length) out.push({ key: 'dispatch', icon: 'truck', title: `${toDispatch.length} order${toDispatch.length > 1 ? 's' : ''} ready to dispatch`,
    sub: toDispatch.slice(0, 2).map((d) => d.deal_code).join(', '), href: '/deals?view=orders' });
  const toReceive = deals.filter((d) => d.status === 'dispatched' && d.my_side === 'buyer');
  if (toReceive.length) out.push({ key: 'receive', icon: 'truck', title: `${toReceive.length} delivery to record as received`,
    sub: toReceive.slice(0, 2).map((d) => d.deal_code).join(', '), href: '/deals?view=orders' });
  const amend = deals.filter((d) => d.amendment_pending);
  if (amend.length) out.push({ key: 'amend', icon: 'orders', title: `${amend.length} amendment${amend.length > 1 ? 's' : ''} awaiting a decision`, sub: 'Both parties must accept', href: '/deals?view=orders' });
  if (input.isAggregator && input.collectionsRequested) out.push({ key: 'col', icon: 'truck', title: `${input.collectionsRequested} pickup request${input.collectionsRequested > 1 ? 's' : ''} to accept`,
    sub: 'From generators in your area', href: '/collections' });
  if (input.isAggregator && input.receivable) out.push({ key: 'recv', icon: 'box', title: `${input.receivable} confirmed collection${input.receivable > 1 ? 's' : ''} to receive into a lot`,
    sub: 'Generator-confirmed records', href: '/inventory' });
  if (input.verification && input.verification !== 'verified') out.push({ key: 'kyc', icon: 'file', title: 'KYC verification',
    sub: input.verification === 'info_requested' ? 'COSMY Group asked for more information' : input.verification === 'expired' ? 'A document has expired' : 'Your verification is not complete', href: '/org' });
  return out;
}
