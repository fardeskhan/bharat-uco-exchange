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

// §11.13 DealPass (deal_passes.status). Every status-changing row of the §11.13 table, as data. The same graph is enforced for
// the app role by the deal_passes guard trigger (migration 20261112160000_m4_dealpass); a generated API test keeps them equal.
// Not status transitions (so not here): amendments (a new version; the status is unchanged), dispute_hold, confirmation_overdue_at,
// claim waivers and the claim-window flag (§11.13 "(flag)" rows).
export const DEAL_LIFECYCLE = defineLifecycle({
  entity: 'deal',
  table: 'deal_passes',
  column: 'status',
  states: ['negotiating', 'accepted', 'dispatched', 'received', 'quantity_final', 'completed',
    'rejected', 'expired', 'withdrawn', 'cancelled', 'voided'] as const,
  transitions: [
    { event: 'counter', from: ['negotiating'], to: 'negotiating', actor: 'Counterparty (deal:propose)', audit: 'deal.countered' },
    { event: 'accept', from: ['negotiating'], to: 'accepted', actor: 'Both owners (deal:accept), same version and hash', audit: 'deal.accepted' },
    { event: 'reject', from: ['negotiating'], to: 'rejected', actor: 'Counterparty', audit: 'deal.rejected' },
    { event: 'expire', from: ['negotiating'], to: 'expired', actor: 'Sys (version expires_at, P-01)', audit: 'deal.expired' },
    { event: 'withdraw', from: ['negotiating'], to: 'withdrawn', actor: 'Proposer, before the counterparty accepts', audit: 'deal.withdrawn' },
    { event: 'cancel', from: ['accepted'], to: 'cancelled', actor: 'Both parties (cancel-request + cancel-agree; SPEC-38: never one-sided)', audit: 'deal.cancelled' },
    { event: 'dispatch', from: ['accepted'], to: 'dispatched', actor: 'Seller, with evidence', audit: 'deal.dispatched' },
    { event: 'receive', from: ['dispatched'], to: 'received', actor: 'Buyer, with evidence', audit: 'deal.received' },
    { event: 'determine', from: ['received'], to: 'quantity_final', actor: 'Sys (post_determination, §9.4)', audit: 'deal.quantity_final' },
    { event: 'supersede_determination', from: ['quantity_final'], to: 'quantity_final', actor: 'Sys (post_determination, §9.4)', audit: 'deal.determination_superseded' },
    { event: 'complete', from: ['quantity_final'], to: 'completed', actor: 'Sys (all §9.7 conditions)', audit: 'deal.completed' },
    { event: 'void_by_return', from: ['quantity_final'], to: 'voided', actor: 'Sys (approved dispute resolution posts a return with qty 0, §9.6)', audit: 'deal.voided' },
    { event: 'void_by_dispute', from: ['dispatched', 'received'], to: 'voided', actor: 'Dispute resolution (maker-checker)', audit: 'deal.voided' },
  ],
});

// §11.13 quality_status (deal_passes.quality_status), from §9.5 S3 and §9.6. `dispute` from `pending` only is a reading
// pending COSMY confirmation (SPEC-41): whether a buyer who accepted quality may still dispute it inside the claim window.
export const DEAL_QUALITY_LIFECYCLE = defineLifecycle({
  entity: 'deal_quality',
  table: 'deal_passes',
  column: 'quality_status',
  states: ['pending', 'accepted', 'disputed', 'adjusted', 'rejected'] as const,
  transitions: [
    { event: 'accept', from: ['pending'], to: 'accepted', actor: 'Buyer (POST /deals/{id}/quality/accept)', audit: 'deal.quality_accepted' },
    { event: 'dispute', from: ['pending'], to: 'disputed', actor: 'Buyer, inside the claim window (opens a quality dispute)', audit: 'deal.quality_disputed' },
    { event: 'resolve_accept', from: ['disputed'], to: 'accepted', actor: 'Dispute resolution, outcome (a)', audit: 'deal.quality_accepted' },
    { event: 'adjust', from: ['pending', 'accepted', 'disputed', 'adjusted'], to: 'adjusted', actor: 'price_adjustment determination (amendment or dispute resolution)', audit: 'deal.quality_adjusted' },
    { event: 'reject', from: ['pending', 'disputed'], to: 'rejected', actor: 'Dispute resolution (return, or non-delivery S4)', audit: 'deal.quality_rejected' },
  ],
});

// §11.15 Commission obligation (commission_obligations.status). All nine states (the DB CHECK lists them), but only the
// transitions M4 performs (AD-1): invoicing, payment, waiver, write-off and post-accrual reversal are M5/M6.
export const COMMISSION_OBLIGATION_LIFECYCLE = defineLifecycle({
  entity: 'commission_obligation',
  table: 'commission_obligations',
  column: 'status',
  states: ['pending', 'accrued', 'invoiced', 'due', 'partially_paid', 'paid', 'waived', 'reversed', 'written_off'] as const,
  transitions: [
    { event: 'accrue', from: ['pending'], to: 'accrued', actor: 'Sys (determination posted; commission_post_entry)', audit: 'commission.accrued' },
    { event: 'repost', from: ['accrued'], to: 'accrued', actor: 'Sys (superseding determination: reversal + accrual)', audit: 'commission.adjusted' },
    { event: 'reverse_unaccrued', from: ['pending'], to: 'reversed', actor: 'Sys (deal cancelled, rejected or voided before accrual)', audit: 'commission.reversed' },
  ],
});

export const ALL_LIFECYCLES = [USER_LIFECYCLE, ORG_VERIFICATION_LIFECYCLE, ORG_STATUS_LIFECYCLE, ADMIN_ACTION_LIFECYCLE, CAPABILITY_LIFECYCLE,
  COLLECTION_LIFECYCLE, SETTLEMENT_LIFECYCLE, LOT_LIFECYCLE, OFFER_LIFECYCLE, DEAL_LIFECYCLE, DEAL_QUALITY_LIFECYCLE,
  COMMISSION_OBLIGATION_LIFECYCLE];

/** Status pairs (from → to, from ≠ to) a lifecycle allows; used to keep DB guard triggers aligned with the definitions. */
export function statusChanges(lc: { transitions: readonly { from: readonly string[]; to: string }[] }): Set<string> {
  const out = new Set<string>();
  for (const t of lc.transitions) for (const f of t.from) if (f !== t.to) out.add(`${f}>${t.to}`);
  return out;
}
