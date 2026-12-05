import { describe, expect, it } from 'vitest';
import { eligible, FEATURES, Membership, pickOrg } from '../src/lib/orgs';
import { can, canAny } from '../src/lib/permissions';

// The role grants as seeded by migration 20261110063200_foundation_controls. In the app these come from GET /me
// (SPEC-50); the fixture only drives the UI rules under test.
const GRANTS: Record<string, string[]> = {
  org_owner: ['org:manage', 'collection:request', 'collection:confirm', 'collection:manage', 'collection:execute', 'inventory:manage',
    'offer:manage', 'deal:propose', 'deal:accept', 'settlement:report', 'commission:read'],
  org_staff: ['collection:request', 'collection:manage', 'inventory:manage', 'offer:manage', 'deal:propose', 'settlement:report'],
  org_finance_staff: ['commission:read'],
  collection_agent: ['collection:execute'],
};

function m(org_type: string, role: string, extra: Partial<Membership> = {}): Membership {
  return { org_id: `${org_type}-${role}`, org_type, legal_name: `${org_type} ${role}`, role, verification_status: 'verified', status: 'active',
    my_permissions: GRANTS[role], ...extra };
}

describe('permission checks (SPEC-50, UI visibility only)', () => {
  it('reads my_permissions and treats a missing list as no permission', () => {
    expect(can(m('buyer', 'org_owner'), 'deal:accept')).toBe(true);
    expect(can(m('buyer', 'org_staff'), 'deal:accept')).toBe(false);
    expect(can(null, 'org:manage')).toBe(false);
    expect(can({ my_permissions: undefined }, 'org:manage')).toBe(false);
    expect(canAny(m('aggregator', 'collection_agent'), ['collection:manage', 'collection:execute'])).toBe(true);
  });
});

describe('organization eligibility per page', () => {
  const table: [string, string, Record<string, boolean>][] = [
    ['aggregator', 'org_owner', { collections: true, inventory: true, marketplace: true, deals: true }],
    ['aggregator', 'org_staff', { collections: true, inventory: true, marketplace: true, deals: true }],
    ['aggregator', 'org_finance_staff', { collections: false, inventory: false, marketplace: false, deals: false }],
    ['aggregator', 'collection_agent', { collections: true, inventory: false, marketplace: false, deals: false }],
    ['generator', 'org_owner', { collections: true, inventory: false, marketplace: false, deals: false }],
    ['generator', 'org_staff', { collections: true, inventory: false, marketplace: false, deals: false }],
    ['generator', 'org_finance_staff', { collections: false, inventory: false, marketplace: false, deals: false }],
    ['buyer', 'org_owner', { collections: false, inventory: false, marketplace: true, deals: true }],
    ['buyer', 'org_staff', { collections: false, inventory: false, marketplace: true, deals: true }],
    ['buyer', 'org_finance_staff', { collections: false, inventory: false, marketplace: false, deals: false }],
  ];
  for (const [type, role, expected] of table) {
    it(`${type} ${role}`, () => {
      const membership = m(type, role);
      expect(FEATURES.org(membership)).toBe(true);
      for (const [feature, want] of Object.entries(expected)) {
        expect([feature, FEATURES[feature as keyof typeof FEATURES](membership)]).toEqual([feature, want]);
      }
    });
  }

  it('unverified organizations get no trading, inventory or collections pages', () => {
    const draft = m('buyer', 'org_owner', { verification_status: 'pending_review' });
    const agg = m('aggregator', 'org_owner', { verification_status: 'draft' });
    expect(FEATURES.marketplace(draft) || FEATURES.deals(draft)).toBe(false);
    expect(FEATURES.inventory(agg) || FEATURES.collections(agg)).toBe(false);
    expect(FEATURES.org(agg)).toBe(true);
  });

  it('a suspended organization cannot browse the marketplace but still sees its deals', () => {
    const suspended = m('buyer', 'org_owner', { status: 'suspended' });
    expect(FEATURES.marketplace(suspended)).toBe(false);
    expect(FEATURES.deals(suspended)).toBe(true);
  });

  it('picks the org from the URL if eligible, else the remembered one, else the first', () => {
    const list = eligible([m('buyer', 'org_owner'), m('aggregator', 'org_owner'), m('generator', 'org_owner')], 'deals');
    expect(list.map((o) => o.org_type)).toEqual(['buyer', 'aggregator']);
    expect(pickOrg(list, 'aggregator-org_owner', null)?.org_type).toBe('aggregator');
    expect(pickOrg(list, 'generator-org_owner', 'aggregator-org_owner')?.org_type).toBe('aggregator'); // ineligible URL org is ignored
    expect(pickOrg(list, null, 'nope')?.org_type).toBe('buyer');
    expect(pickOrg([], 'x', 'y')).toBeNull();
  });
});
