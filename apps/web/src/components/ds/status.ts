import {
  APPLICATION_STATUS, COLLECTION_STATUS, COMMISSION_STATUS, CREDIT_REFUND_STATUS, DEAL_STATUS, DISPUTE_STATUS, INVOICE_STATUS, LOT_STATUS,
  PAYMENT_STATUS, SETTLEMENT_STATUS, VERIFICATION_STATUS, label,
} from '@/lib/labels';

/**
 * One status vocabulary for the whole product: every API status maps to a label (lib/labels) and a tone. The tone carries the
 * meaning, so "paid", "verified" and "completed" look the same everywhere, and so do "overdue", "rejected" and "failed".
 *   success  finished well          warning  needs someone's action / waiting on time
 *   danger   failed, refused, held  info     in progress, nothing to do yet
 *   neutral  closed without outcome (withdrawn, superseded, draft)
 */
export type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

export const DOCUMENT_STATUS: Record<string, string> = { uploaded: 'Uploaded — awaiting review', accepted: 'Accepted', rejected: 'Rejected',
  expired: 'Expired', superseded: 'Superseded' };

export const OFFER_STATUS: Record<string, string> = { draft: 'Draft', published: 'Published', paused: 'Paused', closed: 'Closed', expired: 'Expired' };

export const ENROLLMENT_STATUS: Record<string, string> = { pending_payment: 'Awaiting payment', active: 'In progress', completed: 'Completed',
  suspended: 'Suspended', revoked: 'Revoked', refunded: 'Refunded', cancelled: 'Cancelled' };

export const CERTIFICATE_STATUS: Record<string, string> = { valid: 'Valid', suspended: 'Suspended', revoked: 'Revoked' };

export const STATUS_DOMAINS = {
  enrollment: { labels: ENROLLMENT_STATUS, tones: { pending_payment: 'warning', active: 'info', completed: 'success', suspended: 'danger',
    revoked: 'danger', refunded: 'neutral', cancelled: 'neutral' } },
  certificate: { labels: CERTIFICATE_STATUS, tones: { valid: 'success', suspended: 'warning', revoked: 'danger' } },
  offer: { labels: OFFER_STATUS, tones: { draft: 'neutral', published: 'success', paused: 'warning', closed: 'neutral', expired: 'danger' } },
  deal: { labels: DEAL_STATUS, tones: { negotiating: 'warning', accepted: 'info', dispatched: 'info', received: 'info', quantity_final: 'info',
    completed: 'success', rejected: 'danger', expired: 'neutral', withdrawn: 'neutral', cancelled: 'neutral', voided: 'danger' } },
  settlement: { labels: SETTLEMENT_STATUS, tones: { not_reported: 'neutral', reported: 'info', partially_confirmed: 'warning', confirmed: 'success',
    contested: 'danger' } },
  commission: { labels: COMMISSION_STATUS, tones: { pending: 'neutral', accrued: 'info', reversed: 'neutral', invoiced: 'info', due: 'warning',
    partially_paid: 'warning', paid: 'success', waived: 'neutral', written_off: 'danger' } },
  invoice: { labels: INVOICE_STATUS, tones: { draft: 'neutral', discarded: 'neutral', issued: 'warning', partially_paid: 'warning', paid: 'success',
    cancelled: 'neutral' } },
  payment: { labels: PAYMENT_STATUS, tones: { recorded: 'info', verified: 'success', rejected: 'danger', reversed: 'danger' } },
  credit_refund: { labels: CREDIT_REFUND_STATUS, tones: { requested: 'info', approved: 'info', rejected: 'danger', paid: 'success', failed: 'danger',
    cancelled: 'neutral' } },
  dispute: { labels: DISPUTE_STATUS, tones: { open: 'warning', under_review: 'info', awaiting_party: 'warning', determination_pending: 'info',
    resolved: 'success', appealed: 'warning', closed: 'neutral', withdrawn: 'neutral' } },
  collection: { labels: COLLECTION_STATUS, tones: { requested: 'info', accepted: 'info', scheduled: 'info', in_progress: 'info', collected: 'warning',
    confirmed: 'success', disputed: 'danger', voided: 'danger', cancelled: 'neutral', no_show: 'danger', pending_confirmation: 'warning',
    superseded: 'neutral' } },
  lot: { labels: LOT_STATUS, tones: { active: 'success', quarantined: 'danger', depleted: 'neutral', closed: 'neutral' } },
  verification: { labels: VERIFICATION_STATUS, tones: { draft: 'neutral', pending_review: 'info', info_requested: 'warning', verified: 'success',
    rejected: 'danger', expired: 'danger', revoked: 'danger' } },
  application: { labels: APPLICATION_STATUS, tones: { draft: 'neutral', submitted: 'info', under_review: 'info', info_requested: 'warning',
    approval_pending: 'info', approved: 'success', rejected: 'danger', withdrawn: 'neutral' } },
  document: { labels: DOCUMENT_STATUS, tones: { uploaded: 'info', accepted: 'success', rejected: 'danger', expired: 'danger', superseded: 'neutral' } },
} satisfies Record<string, { labels: Record<string, string>; tones: Record<string, Tone> }>;

export type StatusDomain = keyof typeof STATUS_DOMAINS;

/** Label and tone for a status. An unknown status is shown as its humanised code, in the neutral tone (never hidden). */
export function statusOf(domain: StatusDomain, status: string | null | undefined): { label: string; tone: Tone } {
  const d = STATUS_DOMAINS[domain];
  const tones: Record<string, Tone> = d.tones;
  return { label: label(d.labels, status), tone: (status && tones[status]) || 'neutral' };
}
