import { can, canAny, HasPermissions } from './permissions';

/** One membership as GET /me returns it (§13.2, SPEC-50). */
export interface Membership extends HasPermissions {
  org_id: string;
  org_type: string;
  legal_name: string;
  role: string;
  verification_status: string;
  status: string;
  my_permissions: string[];
}

export type Feature = 'org' | 'collections' | 'inventory' | 'marketplace' | 'deals';

const verified = (m: Membership) => m.verification_status === 'verified';
const trading = (m: Membership) => verified(m) && m.status !== 'suspended' && m.status !== 'closed';

/**
 * Which memberships each page offers in its organization selector. One rule per feature, shared by the dashboard links
 * and the pages, so a link never leads to a page that then has nothing to show. These mirror the API's own checks; they
 * never replace them.
 */
export const FEATURES: Record<Feature, (m: Membership) => boolean> = {
  org: () => true,
  // Verified generators and aggregators; anyone who can request, confirm, manage or carry out pickups. Finance staff can't.
  collections: (m) => (m.org_type === 'generator' || m.org_type === 'aggregator') && verified(m)
    && canAny(m, ['collection:request', 'collection:confirm', 'collection:manage', 'collection:execute']),
  inventory: (m) => m.org_type === 'aggregator' && verified(m) && can(m, 'inventory:manage'),
  // Browsing is for proposing (§13.7, §13.8): verified, not suspended, not a generator, and allowed to propose.
  marketplace: (m) => m.org_type !== 'generator' && trading(m) && m.role !== 'collection_agent' && can(m, 'deal:propose'),
  deals: (m) => m.org_type !== 'generator' && verified(m) && can(m, 'deal:propose'),
};

export function eligible(memberships: readonly Membership[] | null | undefined, feature: Feature): Membership[] {
  return (memberships ?? []).filter(FEATURES[feature]);
}

/** The org in the URL if it is eligible, else the remembered one, else the first eligible one. */
export function pickOrg(list: readonly Membership[], wanted: string | null | undefined, remembered: string | null | undefined): Membership | null {
  return list.find((o) => o.org_id === wanted) ?? list.find((o) => o.org_id === remembered) ?? list[0] ?? null;
}
