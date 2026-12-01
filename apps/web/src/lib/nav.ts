import type { IconName } from '../components/icons';
import { FEATURES, Membership } from './orgs';
import { can } from './permissions';

// The sidebar for the active organization. Each entry appears only when its page has something the membership may use
// (the same FEATURES rules and permissions the pages apply), so the navigation never leads to an empty or refused page.

export interface NavItem { href: string; label: string; icon: IconName; match?: string }
export interface NavSection { title?: string; items: NavItem[] }

export function navFor(m: Membership | null, opts: { staff?: boolean } = {}): NavSection[] {
  const main: NavItem[] = [{ href: '/dashboard', label: 'Dashboard', icon: 'dashboard' }];
  if (m) {
    if (FEATURES.marketplace(m)) main.push({ href: '/marketplace', label: 'Marketplace', icon: 'marketplace' });
    if (m.org_type === 'aggregator' && can(m, 'offer:manage') && m.verification_status === 'verified') {
      main.push({ href: '/listings', label: 'My Listings', icon: 'listings' });
    }
    if (FEATURES.deals(m)) {
      main.push({ href: '/deals?view=negotiating', label: 'Bids & Offers', icon: 'bids', match: 'view=negotiating' });
      main.push({ href: '/deals?view=orders', label: 'Orders', icon: 'orders', match: 'view=orders' });
    }
    if (FEATURES.collections(m)) main.push({ href: '/collections', label: m.role === 'collection_agent' ? 'My Pickups' : 'Collections', icon: 'truck' });
    if (FEATURES.inventory(m)) main.push({ href: '/inventory', label: 'Inventory', icon: 'box' });
    if (FEATURES.marketplace(m)) main.push({ href: '/market', label: 'Market Rates', icon: 'analytics' });
  }
  main.push({ href: '/academy', label: 'Academy', icon: 'layers' }); // Release B: personal (the student), not organization-scoped
  const org: NavItem[] = [];
  if (m) org.push({ href: '/org', label: can(m, 'org:manage') ? 'Organization & Team' : 'Organization', icon: 'team' });
  if (m && can(m, 'org:manage')) org.push({ href: '/documents', label: 'Documents', icon: 'documents' });
  if (m && can(m, 'commission:read')) org.push({ href: '/billing', label: 'Commission & Billing', icon: 'rupee' });
  if (m) org.push({ href: '/disputes', label: 'Disputes', icon: 'shield' });
  org.push({ href: '/settings', label: 'Settings', icon: 'settings' });
  const sections: NavSection[] = [{ items: main }, { title: 'Organization', items: org }];
  if (opts.staff) sections.push({ title: 'COSMY Group', items: [{ href: '/admin', label: 'Admin Console', icon: 'shield' }] });
  return sections;
}

/** Whether a nav item is the current page (path, plus the query marker for entries that share a path). */
export function isActive(item: NavItem, pathname: string, search: string): boolean {
  const path = item.href.split('?')[0];
  if (item.match) return pathname === path && search.includes(item.match);
  if (path === '/deals') return pathname.startsWith('/deals') && !/view=(negotiating|orders)/.test(search);
  return pathname === path || (path !== '/dashboard' && pathname.startsWith(`${path}/`));
}
