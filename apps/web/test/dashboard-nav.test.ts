import { describe, expect, it } from 'vitest';
import { dealSteps, kgToGrams, pendingActions, timeLeft, tonnes, DealLite } from '../src/lib/dashboard';
import { isActive, navFor } from '../src/lib/nav';
import type { Membership } from '../src/lib/orgs';

const GRANTS: Record<string, string[]> = {
  org_owner: ['org:manage', 'collection:request', 'collection:confirm', 'collection:manage', 'collection:execute', 'inventory:manage',
    'offer:manage', 'deal:propose', 'deal:accept', 'settlement:report', 'commission:read'],
  org_staff: ['collection:request', 'collection:manage', 'inventory:manage', 'offer:manage', 'deal:propose', 'settlement:report'],
  org_finance_staff: ['commission:read'],
  collection_agent: ['collection:execute'],
};
const m = (org_type: string, role: string, extra: Partial<Membership> = {}): Membership => ({ org_id: 'o', org_type, legal_name: 'X', role,
  verification_status: 'verified', status: 'active', my_permissions: GRANTS[role], ...extra });
const labels = (mm: Membership | null, opts?: { staff?: boolean }) => navFor(mm, opts).flatMap((s) => s.items.map((i) => i.label));

describe('dashboard figures come from rows, exactly', () => {
  it('sums kg strings to tonnes without floating point', () => {
    expect(kgToGrams('27500.000')).toBe(27_500_000n);
    expect(kgToGrams('0.5')).toBe(500n);
    expect(tonnes(['27500.000'])).toBe('27.5');
    expect(tonnes(['1000.000', '500.000', null])).toBe('1.5');
    expect(tonnes(['149.999'])).toBe('0.1');
    expect(tonnes([])).toBe('0.0');
  });

  it('formats time left until an offer expires', () => {
    const now = new Date('2026-11-28T10:00:00Z');
    expect(timeLeft('2026-11-28T16:24:00Z', now)).toBe('6h 24m');
    expect(timeLeft('2026-11-29T14:00:00Z', now)).toBe('1d 4h');
    expect(timeLeft('2026-11-28T09:00:00Z', now)).toBe('Expired');
  });

  it('maps DealPass status to the order timeline (no invented transit percentage)', () => {
    expect(dealSteps('dispatched').map((s) => s.state)).toEqual(['done', 'current', 'todo', 'todo', 'todo']);
    expect(dealSteps('completed').every((s) => s.state === 'done')).toBe(true);
    expect(dealSteps('negotiating').every((s) => s.state === 'todo')).toBe(true);
  });

  it('lists pending actions only from real rows', () => {
    const d = (status: string, side: 'buyer' | 'seller', extra: Partial<DealLite> = {}): DealLite => ({ id: status + side, deal_code: `DP-${status}`, status, my_side: side,
      final_qty_kg: null, created_at: '2026-11-28T00:00:00Z', dispute_hold: false, amendment_pending: false, ...extra });
    expect(pendingActions({ deals: [], isAggregator: true, canAcceptDeals: true, verification: 'verified' })).toEqual([]);
    const a = pendingActions({ deals: [d('negotiating', 'seller'), d('accepted', 'seller'), d('accepted', 'seller', { dispute_hold: true })],
      collectionsRequested: 2, receivable: 1, verification: 'verified', isAggregator: true, canAcceptDeals: true });
    expect(a.map((x) => x.key)).toEqual(['neg', 'dispatch', 'col', 'recv']);
    expect(a.find((x) => x.key === 'dispatch')!.title).toBe('1 order ready to dispatch'); // held deal excluded
    expect(pendingActions({ deals: [d('dispatched', 'buyer')], isAggregator: false, canAcceptDeals: false, verification: 'info_requested' }).map((x) => x.key))
      .toEqual(['receive', 'kyc']);
  });
});

describe('sidebar navigation follows the membership', () => {
  it('aggregator owner sees the full trading set', () => {
    expect(labels(m('aggregator', 'org_owner'))).toEqual(['Dashboard', 'Marketplace', 'My Listings', 'Bids & Offers', 'Orders', 'Collections', 'Inventory',
      'Market Rates', 'Academy', 'Organization & Team', 'Documents', 'Commission & Billing', 'Disputes', 'Settings']);
  });
  it('finance staff see billing only; agents see their pickups', () => {
    expect(labels(m('aggregator', 'org_finance_staff'))).toEqual(['Dashboard', 'Academy', 'Organization', 'Commission & Billing', 'Disputes', 'Settings']);
    expect(labels(m('aggregator', 'collection_agent'))).toEqual(['Dashboard', 'My Pickups', 'Academy', 'Organization', 'Disputes', 'Settings']);
  });
  it('buyers have no listings, collections or inventory; generators no trading', () => {
    expect(labels(m('buyer', 'org_staff'))).toEqual(['Dashboard', 'Marketplace', 'Bids & Offers', 'Orders', 'Market Rates', 'Academy', 'Organization', 'Disputes', 'Settings']);
    expect(labels(m('generator', 'org_owner'))).toEqual(['Dashboard', 'Collections', 'Academy', 'Organization & Team', 'Documents', 'Commission & Billing', 'Disputes', 'Settings']);
  });
  it('unverified organizations and users without one see no trading pages', () => {
    expect(labels(m('aggregator', 'org_owner', { verification_status: 'draft' }))).toEqual(['Dashboard', 'Academy', 'Organization & Team', 'Documents',
      'Commission & Billing', 'Disputes', 'Settings']);
    expect(labels(null)).toEqual(['Dashboard', 'Academy', 'Settings']);
  });
  it('COSMY Group staff get the admin console entry', () => {
    expect(labels(null, { staff: true })).toEqual(['Dashboard', 'Academy', 'Settings', 'Admin Console']);
    // Branding: the staff section names the operator (the legal entity), not the product.
    expect(navFor(null, { staff: true }).at(-1)!.title).toBe('COSMY Group');
  });
  it('marks the active entry, telling the two deal views apart', () => {
    const items = navFor(m('aggregator', 'org_owner')).flatMap((s) => s.items);
    const bids = items.find((i) => i.label === 'Bids & Offers')!;
    const orders = items.find((i) => i.label === 'Orders')!;
    expect(isActive(bids, '/deals', 'view=negotiating&org=o')).toBe(true);
    expect(isActive(orders, '/deals', 'view=negotiating&org=o')).toBe(false);
    expect(isActive(items[0], '/dashboard', '')).toBe(true);
    expect(isActive(items.find((i) => i.label === 'Collections')!, '/dashboard', '')).toBe(false);
  });
});
