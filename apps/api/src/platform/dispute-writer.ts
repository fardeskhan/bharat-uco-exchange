import type { AuditService } from './audit.service';
import type { Tx } from './prisma.service';
import type { AppRequest } from './request';

export interface DisputeOpenInput {
  subjectType: 'deal' | 'collection' | 'settlement';
  subjectId: string;
  category: 'quantity' | 'quality' | 'non_delivery' | 'non_response' | 'other' | 'collection_quantity' | 'settlement';
  affectsCommission: boolean;
  affectedSides: string[];
  raisedByOrgId: string | null; // null for a dispute the system opens (tolerance breach, non_response)
  raisedByUserId: string | null;
  description: string;
  evidenceRefs: string[];
  /** Day counts in force when the dispute opens (P-04, P-05), read by the caller from the versioned settings. */
  slaDays: number;
  partyResponseDays: number;
  evidenceDays: number;
}

/**
 * Open a dispute row (v3.2 §11.18 "(create) → open"). Lives in platform, like the fraud-flag writer, because several domain
 * modules must open disputes (collections, settlements, DealPass) while the dispute workflow itself (review, determination,
 * maker-checker resolution, appeal) belongs to the disputes module (M6). This function only creates `open` disputes: nothing
 * here, or anywhere in M4, decides one.
 */
export async function openDisputeRow(tx: Tx, audit: AuditService, d: DisputeOpenInput, req?: AppRequest, now: Date = new Date()) {
  const day = 86400_000;
  const row = await tx.dispute.create({ data: { subjectType: d.subjectType, subjectId: d.subjectId, category: d.category,
    affectsCommission: d.affectsCommission, affectedSides: d.affectedSides, raisedByOrgId: d.raisedByOrgId, raisedByUserId: d.raisedByUserId,
    description: d.description, evidenceRefs: d.evidenceRefs, slaDueAt: new Date(now.getTime() + d.slaDays * day),
    partyResponseDueAt: new Date(now.getTime() + d.partyResponseDays * day), evidenceDueAt: new Date(now.getTime() + d.evidenceDays * day) } });
  await audit.write(tx, { action: 'dispute.opened', resourceType: 'dispute', resourceId: row.id,
    after: { subject_type: d.subjectType, subject_id: d.subjectId, category: d.category, affects_commission: d.affectsCommission,
      raised_by: d.raisedByOrgId ? 'party' : 'system' }, ...(d.raisedByOrgId ? {} : { actorUserId: null }) }, req);
  return row;
}
