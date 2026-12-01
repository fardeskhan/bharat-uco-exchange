// Versioned settings registry (v3.2 §3.3, AUD-05). Every key here is seeded by migration 20261110120000_m0_files
// with version 1 = the v3.2 RECOMMENDED value (pending formal COSMY approval). A test asserts registry ≡ seed.
//
// category decides who may propose a change (§5.4 "Sensitive setting change"):
//   financial  → Super Admin or Finance;  operational → Super Admin or Compliance;  platform → Super Admin only.
// All keys below are sensitive: changes go through an admin action with a different checker.

export type SettingCategory = 'financial' | 'operational' | 'platform';

export interface SettingDef {
  key: string;
  category: SettingCategory;
  source: string; // v3.2 reference
  validate: (v: unknown) => boolean;
}

const int = (min: number, max: number) => (v: unknown) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const bool = (v: unknown) => typeof v === 'boolean';
const oneOf = (...vals: string[]) => (v: unknown) => typeof v === 'string' && vals.includes(v);
const paise = (v: unknown) => typeof v === 'string' && /^\d{1,15}$/.test(v); // money as integer paise, serialized as string
const decimal3 = (v: unknown) => typeof v === 'string' && /^\d{1,3}\.\d{3}$/.test(v);

export const SETTINGS: SettingDef[] = [
  { key: 'deal_version_expiry_hours', category: 'operational', source: 'P-01', validate: int(1, 720) },
  { key: 'collection_confirmation_reminder_hours', category: 'operational', source: 'P-02', validate: int(1, 720) },
  { key: 'deal_non_response_case_days', category: 'operational', source: 'P-03', validate: int(1, 60) },
  { key: 'dispute_sla_days', category: 'operational', source: 'P-04', validate: int(1, 60) },
  { key: 'dispute_party_response_days', category: 'operational', source: 'P-04', validate: int(1, 60) },
  { key: 'dispute_evidence_deadline_days', category: 'operational', source: 'P-05', validate: int(1, 60) },
  { key: 'aggregator_notice_days', category: 'operational', source: 'P-06', validate: int(1, 60) },
  { key: 'admin_action_escalation_hours', category: 'platform', source: 'P-07', validate: int(1, 720) },
  { key: 'admin_action_expiry_days', category: 'platform', source: 'P-07', validate: int(1, 90) },
  { key: 'inventory_adjustment_threshold_bps', category: 'operational', source: 'P-08', validate: int(0, 10000) },
  { key: 'reservation_alert_days', category: 'operational', source: 'P-09', validate: int(1, 120) },
  { key: 'eway_bill_mode', category: 'operational', source: 'P-10', validate: oneOf('off', 'alert', 'require') },
  { key: 'eway_bill_threshold_paise', category: 'financial', source: 'P-10', validate: paise },
  { key: 'collection_max_kg', category: 'operational', source: 'P-11', validate: int(1, 100000) },
  { key: 'collection_estimate_variance_bps', category: 'operational', source: 'P-11', validate: int(0, 100000) },
  { key: 'collection_gps_distance_m', category: 'operational', source: 'P-11', validate: int(1, 100000) },
  { key: 'collection_gps_accuracy_m', category: 'operational', source: 'P-11', validate: int(1, 100000) },
  { key: 'density_kg_per_l', category: 'operational', source: 'P-12', validate: decimal3 },
  { key: 'academy_pass_mark_pct', category: 'operational', source: 'P-13', validate: int(1, 100) },
  { key: 'academy_max_attempts', category: 'operational', source: 'P-13', validate: int(1, 20) },
  { key: 'academy_cooldown_hours', category: 'operational', source: 'P-13', validate: int(0, 720) },
  { key: 'aggregator_reapply_cooldown_days', category: 'operational', source: 'P-16', validate: int(0, 365) },
  { key: 'credit_refund_alert_days', category: 'financial', source: 'P-17', validate: int(1, 90) },
  { key: 'provisional_accrual_on_quantity_dispute', category: 'financial', source: 'B6', validate: bool },
  { key: 'quantity_tolerance_bps', category: 'operational', source: 'B7', validate: int(0, 10000) },
  { key: 'invoice_due_days', category: 'financial', source: 'B8', validate: int(1, 180) },
  { key: 'overdue_restriction_days', category: 'financial', source: 'B8', validate: int(1, 365) },
  // B8 automation (P1): seeded OFF by migration 20261209100000 until COSMY Group approves B8 (CA). Reminders run regardless.
  { key: 'overdue_auto_restriction_enabled', category: 'financial', source: 'B8 (§9.10 ladder, P1)', validate: bool },
  { key: 'b9_director_threshold_paise', category: 'financial', source: 'B9', validate: paise },
  { key: 'appeal_window_days', category: 'operational', source: 'B10', validate: int(1, 90) },
  { key: 'deal_claim_window_days', category: 'operational', source: 'B24', validate: int(1, 90) },
  { key: 'claim_waiver_enabled', category: 'operational', source: 'B24', validate: bool },
  { key: 'collection_claim_window_days', category: 'operational', source: 'B25', validate: int(1, 90) },
  { key: 'completion_requires_settlement', category: 'operational', source: 'B27', validate: bool },
  { key: 'refund_after_completion_allowed', category: 'financial', source: 'B12', validate: bool },
  { key: 'partial_refund_access', category: 'financial', source: 'B12', validate: oneOf('keep', 'suspend') },
  { key: 'reenrol_after_full_refund', category: 'financial', source: 'B12', validate: oneOf('paid_only', 'admin_free_reenrol') },
  { key: 'participant_agreement_version', category: 'operational', source: '§4.1, G2-L1', validate: (v) => typeof v === 'string' && /^[a-z0-9.-]{3,40}$/.test(v) },
  { key: 'release_a_go_live', category: 'platform', source: '§3.5 G2, GATE-01/GATE-03', validate: bool },
  { key: 'release_b_go_live', category: 'platform', source: '§3.5 G3, GATE-02', validate: bool },
  // B26 (BLOCKED): the commission invoicing entity. Seeded null, so invoice issue fails closed until COSMY Group sets it
  // (Super Admin maker, different checker). GSTIN/PAN shapes are checked here; their correctness is CA validation, not code.
  { key: 'commission_invoicing_entity', category: 'platform', source: 'B26, CORP-01', validate: (v) => v === null || (
    typeof v === 'object' && !Array.isArray(v)
    && Object.keys(v).sort().join(',') === 'address,gstin,legal_name,pan,state'
    && Object.values(v).every((x) => typeof x === 'string' && x.trim().length > 0 && x.length <= 300)
    && /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test((v as Record<string, string>).gstin)
    && /^[A-Z]{5}\d{4}[A-Z]$/.test((v as Record<string, string>).pan)) },
  // SPEC-37 (PROVISIONAL): candidate related-party checks, each switched on or off. Not an approved legal definition.
  { key: 'related_party_checks', category: 'operational', source: 'SPEC-37 (provisional), §4.3, TM-I6', validate: (v) =>
    typeof v === 'object' && v !== null && !Array.isArray(v)
    && Object.keys(v).sort().join(',') === 'same_beneficial_owner_pan,same_org_pan,shared_member'
    && Object.values(v).every((x) => typeof x === 'boolean') },
];

export const SETTINGS_BY_KEY = new Map(SETTINGS.map((s) => [s.key, s]));

export const MAKER_ROLES_BY_CATEGORY: Record<SettingCategory, string[]> = {
  financial: ['super_admin', 'finance'],
  operational: ['super_admin', 'compliance'],
  platform: ['super_admin'],
};
