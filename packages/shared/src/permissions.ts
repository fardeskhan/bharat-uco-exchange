// Permission and role codes (v3.2 §5.8). The authoritative mapping lives in the database
// (seeded by migration); these constants exist so code references are typo-checked.

export const ORG_PERMISSIONS = [
  'org:manage',
  'collection:request',
  'collection:confirm',
  'collection:manage',
  'collection:execute',
  'inventory:manage',
  'offer:manage',
  'deal:propose',
  'deal:accept',
  'settlement:report',
  'commission:read',
] as const;

export const PLATFORM_PERMISSIONS = [
  'verify:org',
  'org:suspend',
  'user:suspend',
  'aggregator:review',
  'dispute:resolve',
  'dispute:resolve:approve',
  'dispute:appeal:decide',
  'compliance:manage',
  'compliance:fraud',
  'collection:route',
  'inventory:quarantine',
  'ops:read',
  'finance:commission',
  'finance:payment:verify',
  'finance:payments',
  'finance:refund',
  'academy:manage',
  'academy:enrollment',
  'academy:certificate',
  'settings:manage',
  'staff:manage',
  'audit:read',
  'reports:read',
] as const;

export type OrgPermission = (typeof ORG_PERMISSIONS)[number];
export type PlatformPermission = (typeof PLATFORM_PERMISSIONS)[number];

export const ORG_ROLES = ['org_owner', 'org_staff', 'org_finance_staff', 'collection_agent'] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export const PLATFORM_ROLES = [
  'support',
  'compliance',
  'finance',
  'academy_admin',
  'super_admin',
  'independent_reviewer',
  'director',
] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];

export const ORG_TYPES = ['generator', 'aggregator', 'buyer'] as const;
export type ParticipantOrgType = (typeof ORG_TYPES)[number];
