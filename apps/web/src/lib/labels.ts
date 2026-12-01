// Display labels for API status codes, shared by every page that shows them.

export const DEAL_STATUS: Record<string, string> = { negotiating: 'Negotiating', accepted: 'Accepted', dispatched: 'Dispatched', received: 'Received',
  quantity_final: 'Quantity final', completed: 'Completed', rejected: 'Rejected', expired: 'Expired', withdrawn: 'Withdrawn',
  cancelled: 'Cancelled', voided: 'Voided' };

export const SETTLEMENT_STATUS: Record<string, string> = { not_reported: 'Not reported', reported: 'Reported', partially_confirmed: 'Partially confirmed',
  confirmed: 'Confirmed', contested: 'Contested' };

export const COMMISSION_STATUS: Record<string, string> = { pending: 'Pending (nothing accrued yet)', accrued: 'Accrued', reversed: 'Reversed (none due)',
  invoiced: 'Invoiced', due: 'Due', partially_paid: 'Partially paid', paid: 'Paid', waived: 'Waived', written_off: 'Written off' };

export const INVOICE_STATUS: Record<string, string> = { draft: 'Draft', discarded: 'Discarded', issued: 'Issued', partially_paid: 'Partially paid',
  paid: 'Paid', cancelled: 'Cancelled' };

export const PAYMENT_STATUS: Record<string, string> = { recorded: 'Recorded — awaiting verification', verified: 'Verified', rejected: 'Rejected',
  reversed: 'Reversed' };

export const CREDIT_REFUND_STATUS: Record<string, string> = { requested: 'Requested', approved: 'Approved — not yet paid', rejected: 'Rejected',
  paid: 'Paid', failed: 'Failed (returned)', cancelled: 'Cancelled' };

export const LEDGER_ENTRY: Record<string, string> = { accrual: 'Commission accrued', reversal: 'Accrual reversed', adjustment: 'Adjustment',
  waiver: 'Waiver', invoice_gst: 'GST invoiced', invoice_gst_reversal: 'GST reversed (invoice cancelled)', credit_note_gst: 'GST credited',
  payment: 'Payment applied', payment_reversal: 'Payment reversed', write_off: 'Written off', write_off_reversal: 'Write-off reversed',
  credit_refund: 'Credit refunded', credit_refund_reversal: 'Refund returned' };

export const DISPUTE_STATUS: Record<string, string> = { open: 'Open', under_review: 'Under review', awaiting_party: 'Waiting for a party',
  determination_pending: 'Resolution awaiting approval', resolved: 'Resolved — appeal window open', appealed: 'Appealed', closed: 'Closed', withdrawn: 'Withdrawn' };

export const COLLECTION_STATUS: Record<string, string> = {
  requested: 'Requested', accepted: 'Accepted', scheduled: 'Scheduled', in_progress: 'In progress', collected: 'Awaiting confirmation',
  confirmed: 'Confirmed', disputed: 'Disputed', voided: 'Voided', cancelled: 'Cancelled', no_show: 'No-show',
  pending_confirmation: 'Pending confirmation', superseded: 'Superseded',
};

export const LOT_STATUS: Record<string, string> = { active: 'Active', quarantined: 'Quarantined', depleted: 'Depleted', closed: 'Closed' };

export const VERIFICATION_STATUS: Record<string, string> = { draft: 'Draft — not yet submitted', pending_review: 'Submitted — COSMY Group is reviewing',
  info_requested: 'COSMY Group asked for more information', verified: 'Verified by COSMY Group', rejected: 'Rejected', expired: 'Expired — a document lapsed',
  revoked: 'Verification revoked' };

export const APPLICATION_STATUS: Record<string, string> = { draft: 'Draft', submitted: 'Submitted', under_review: 'Under review',
  info_requested: 'More information requested', approval_pending: 'Awaiting approval', approved: 'Approved', rejected: 'Rejected', withdrawn: 'Withdrawn' };

export function label(map: Record<string, string>, code: string | null | undefined): string {
  return code ? map[code] ?? code.replace(/_/g, ' ') : '';
}
