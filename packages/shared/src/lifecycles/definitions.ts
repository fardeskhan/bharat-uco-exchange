import { defineLifecycle } from './engine';

// §11.1 User (users.status)
export const USER_LIFECYCLE = defineLifecycle({
  entity: 'user',
  table: 'users',
  column: 'status',
  states: ['pending_verification', 'active', 'locked', 'suspended', 'closed'] as const,
  transitions: [
    { event: 'verify_email', from: ['pending_verification'], to: 'active', actor: 'User', audit: 'user.email_verified' },
    { event: 'lock', from: ['active'], to: 'locked', actor: 'Sys', audit: 'user.locked' },
    { event: 'unlock', from: ['locked'], to: 'active', actor: 'Sys / user', audit: 'user.unlocked' },
    { event: 'suspend', from: ['active', 'locked'], to: 'suspended', actor: 'Compliance', audit: 'user.suspended' },
    { event: 'reinstate', from: ['suspended'], to: 'active', actor: 'Compliance', audit: 'user.reinstated' },
    { event: 'close', from: ['pending_verification', 'active', 'locked', 'suspended'], to: 'closed', actor: 'User or Super Admin', audit: 'user.closed' },
  ],
});

// §11.2 Organization verification (organizations.verification_status)
export const ORG_VERIFICATION_LIFECYCLE = defineLifecycle({
  entity: 'org',
  table: 'organizations',
  column: 'verification_status',
  states: ['draft', 'pending_review', 'info_requested', 'verified', 'rejected', 'expired', 'revoked'] as const,
  transitions: [
    { event: 'submit', from: ['draft'], to: 'pending_review', actor: 'Org owner', audit: 'org.verification_submitted' },
    { event: 'request_info', from: ['pending_review'], to: 'info_requested', actor: 'Compliance', audit: 'org.info_requested' },
    { event: 'resubmit', from: ['info_requested', 'expired'], to: 'pending_review', actor: 'Owner', audit: 'org.verification_resubmitted' },
    { event: 'verify', from: ['pending_review'], to: 'verified', actor: 'Compliance', audit: 'org.verified' },
    { event: 'reject', from: ['pending_review'], to: 'rejected', actor: 'Compliance', audit: 'org.rejected' },
    { event: 'expire', from: ['verified'], to: 'expired', actor: 'Sys', audit: 'org.verification_expired' },
    { event: 'revoke', from: ['verified'], to: 'revoked', actor: 'Compliance maker + checker', audit: 'org.verification_revoked' },
  ],
});

// §11.2 Organization operating status (organizations.status)
export const ORG_STATUS_LIFECYCLE = defineLifecycle({
  entity: 'org_status',
  table: 'organizations',
  column: 'status',
  states: ['active', 'restricted', 'suspended', 'closed'] as const,
  transitions: [
    { event: 'restrict', from: ['active'], to: 'restricted', actor: 'Compliance', audit: 'org.restricted' },
    { event: 'suspend', from: ['active', 'restricted'], to: 'suspended', actor: 'Compliance maker + checker', audit: 'org.suspended' },
    { event: 'reinstate', from: ['restricted', 'suspended'], to: 'active', actor: 'Compliance', audit: 'org.reinstated' },
    { event: 'close', from: ['active', 'restricted', 'suspended'], to: 'closed', actor: 'Super Admin', audit: 'org.closed' },
  ],
});

// §11.19 Admin action (admin_actions.status)
export const ADMIN_ACTION_LIFECYCLE = defineLifecycle({
  entity: 'admin_action',
  table: 'admin_actions',
  column: 'status',
  states: ['pending', 'escalated', 'external_review_required', 'approved', 'rejected', 'expired', 'stale'] as const,
  transitions: [
    { event: 'approve', from: ['pending', 'escalated', 'external_review_required'], to: 'approved', actor: 'Checker (and Director where required)', audit: 'admin_action.approved' },
    { event: 'reject', from: ['pending', 'escalated', 'external_review_required'], to: 'rejected', actor: 'Eligible checker', audit: 'admin_action.rejected' },
    { event: 'escalate', from: ['pending'], to: 'escalated', actor: 'Sys', audit: 'admin_action.escalated' },
    { event: 'require_external_review', from: ['pending', 'escalated'], to: 'external_review_required', actor: 'Sys', audit: 'admin_action.external_review_required' },
    { event: 'expire', from: ['escalated'], to: 'expired', actor: 'Sys', audit: 'admin_action.expired' },
    { event: 'mark_stale', from: ['pending', 'escalated'], to: 'stale', actor: 'Sys', audit: 'admin_action.stale' },
  ],
});

// §11.3 Aggregator capability (aggregators.capability_status)
export const CAPABILITY_LIFECYCLE = defineLifecycle({
  entity: 'capability',
  table: 'aggregators',
  column: 'capability_status',
  states: ['none', 'applicant', 'approved', 'restricted', 'suspended', 'revoked'] as const,
  transitions: [
    { event: 'apply', from: ['none'], to: 'applicant', actor: 'Sys (application submit)', audit: 'capability.applied' },
    { event: 'approve', from: ['none', 'applicant'], to: 'approved', actor: 'Compliance maker + checker', audit: 'capability.granted' },
    { event: 'restrict', from: ['approved'], to: 'restricted', actor: 'Compliance / Sys (B13)', audit: 'capability.restricted' },
    { event: 'suspend', from: ['approved', 'restricted'], to: 'suspended', actor: 'Compliance maker + checker', audit: 'capability.suspended' },
    { event: 'reinstate', from: ['restricted', 'suspended'], to: 'approved', actor: 'Compliance (+ checker from suspended)', audit: 'capability.reinstated' },
    { event: 'revoke', from: ['applicant', 'approved', 'restricted', 'suspended'], to: 'revoked', actor: 'Compliance maker + checker', audit: 'capability.revoked' },
  ],
});

// §11.10 Collection request (collection_requests.status). Flag: confirmation_overdue_at (never a status).
export const COLLECTION_LIFECYCLE = defineLifecycle({
  entity: 'collection',
  table: 'collection_requests',
  column: 'status',
  states: ['requested', 'accepted', 'scheduled', 'in_progress', 'collected', 'confirmed', 'disputed', 'voided', 'cancelled', 'no_show'] as const,
  transitions: [
    { event: 'route', from: ['requested'], to: 'requested', actor: 'Aggregator (decline) / COSMY dispatch', audit: 'collection.routed' },
    { event: 'accept', from: ['requested'], to: 'accepted', actor: 'Routed aggregator', audit: 'collection.accepted' },
    { event: 'schedule', from: ['accepted', 'no_show'], to: 'scheduled', actor: 'Aggregator', audit: 'collection.scheduled' },
    { event: 'reassign', from: ['scheduled'], to: 'scheduled', actor: 'Aggregator', audit: 'collection.reassigned' },
    { event: 'start', from: ['scheduled'], to: 'in_progress', actor: 'Assigned agent', audit: 'collection.started' },
    { event: 'submit_record', from: ['in_progress'], to: 'collected', actor: 'Assigned agent / aggregator owner', audit: 'collection.record_submitted' },
    { event: 'confirm', from: ['collected'], to: 'confirmed', actor: 'Generator', audit: 'collection.confirmed' },
    { event: 'dispute', from: ['collected'], to: 'disputed', actor: 'Generator', audit: 'collection.disputed' },
    { event: 'dispute_after_confirmation', from: ['confirmed'], to: 'disputed', actor: 'Generator or aggregator (within B25)', audit: 'collection.disputed_after_confirmation' },
    { event: 'resolve', from: ['disputed'], to: 'confirmed', actor: 'Dispute resolution (maker-checker)', audit: 'collection.dispute_resolved' },
    { event: 'void', from: ['disputed'], to: 'voided', actor: 'Dispute resolution (maker-checker)', audit: 'collection.voided' },
    { event: 'cancel', from: ['requested', 'accepted', 'scheduled'], to: 'cancelled', actor: 'Generator or aggregator', audit: 'collection.cancelled' },
    { event: 'no_show', from: ['scheduled', 'in_progress'], to: 'no_show', actor: 'Agent', audit: 'collection.no_show' },
  ],
});

// §11.14 Offline settlement record (offline_settlement_records.status). Category B: COSMY never processes these funds.
export const SETTLEMENT_LIFECYCLE = defineLifecycle({
  entity: 'settlement',
  table: 'offline_settlement_records',
  column: 'status',
  states: ['reported', 'confirmed', 'contested', 'voided'] as const,
  transitions: [
    { event: 'confirm', from: ['reported'], to: 'confirmed', actor: 'Counterparty', audit: 'settlement.confirmed' },
    { event: 'contest', from: ['reported'], to: 'contested', actor: 'Counterparty', audit: 'settlement.contested' },
    { event: 'resolve_confirm', from: ['contested'], to: 'confirmed', actor: 'Dispute resolution', audit: 'settlement.resolved' },
    { event: 'resolve_void', from: ['contested'], to: 'voided', actor: 'Dispute resolution', audit: 'settlement.resolved' },
    { event: 'withdraw', from: ['reported'], to: 'voided', actor: 'Reporter', audit: 'settlement.withdrawn' },
  ],
});

// §11.11 Inventory lot (inventory_lots.status). depleted ↔ active is set only by inv_apply_movement() (DB guard).
export const LOT_LIFECYCLE = defineLifecycle({
  entity: 'lot',
  table: 'inventory_lots',
  column: 'status',
  states: ['active', 'quarantined', 'depleted', 'closed'] as const,
  transitions: [
    { event: 'quarantine', from: ['active'], to: 'quarantined', actor: 'Aggregator / Compliance', audit: 'lot.quarantined' },
    { event: 'release', from: ['quarantined'], to: 'active', actor: 'Compliance (or the aggregator, if they quarantined it)', audit: 'lot.released' },
    { event: 'deplete', from: ['active'], to: 'depleted', actor: 'Sys (available = 0 and reserved = 0)', audit: 'lot.depleted' },
    { event: 'replenish', from: ['depleted'], to: 'active', actor: 'Sys (a receipt)', audit: 'lot.replenished' },
    { event: 'close', from: ['active', 'depleted', 'quarantined'], to: 'closed', actor: 'Aggregator (Compliance for a quarantined lot)', audit: 'lot.closed' },
  ],
});

// §11.12 Marketplace offer (marketplace_offers.status).
export const OFFER_LIFECYCLE = defineLifecycle({
  entity: 'offer',
  table: 'marketplace_offers',
  column: 'status',
  states: ['draft', 'published', 'paused', 'expired', 'closed'] as const,
  transitions: [
    { event: 'publish', from: ['draft'], to: 'published', actor: 'Aggregator', audit: 'offer.published' },
    { event: 'pause', from: ['published'], to: 'paused', actor: 'Aggregator', audit: 'offer.paused' },
    { event: 'resume', from: ['paused'], to: 'published', actor: 'Aggregator', audit: 'offer.resumed' },
    { event: 'expire', from: ['published'], to: 'expired', actor: 'Sys (valid_until)', audit: 'offer.expired' },
    { event: 'close', from: ['draft', 'published', 'paused', 'expired'], to: 'closed', actor: 'Aggregator / Sys (lot depleted)', audit: 'offer.closed' },
  ],
});

export const ALL_LIFECYCLES = [USER_LIFECYCLE, ORG_VERIFICATION_LIFECYCLE, ORG_STATUS_LIFECYCLE, ADMIN_ACTION_LIFECYCLE, CAPABILITY_LIFECYCLE,
  COLLECTION_LIFECYCLE, SETTLEMENT_LIFECYCLE, LOT_LIFECYCLE, OFFER_LIFECYCLE];
