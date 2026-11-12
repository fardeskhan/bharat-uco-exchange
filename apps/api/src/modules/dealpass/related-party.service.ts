import { Injectable } from '@nestjs/common';
import { PrismaService, Tx } from '../../platform/prisma.service';
import { SettingsService } from '../settings/settings.service';

/**
 * SPEC-37 — PROVISIONAL CANDIDATE CHECKS, NOT AN APPROVED LEGAL DEFINITION of related parties or common control.
 * v3.2 §4.3/§11.13 require a "related-party block" and TM-I6 mentions "share a member or an owner PAN" without defining either.
 * Pending COSMY and CA/legal review, three separately named checks exist, each switched by the versioned, maker-checker
 * setting `related_party_checks` and each with its own reason code:
 *   shared_member              — an active member user common to both organisations;
 *   same_org_pan               — both organisations have the same PAN hash;
 *   same_beneficial_owner_pan  — both organisations record the same beneficial-owner PAN hash.
 * Increment 1 provides the evaluation only; POST /deals (Increment 2) refuses with 422 RELATED_PARTY and audits each hit.
 */
export type RelatedPartyCheck = 'shared_member' | 'same_org_pan' | 'same_beneficial_owner_pan';
export const RELATED_PARTY_REASON: Record<RelatedPartyCheck, string> = {
  shared_member: 'RELATED_PARTY_SHARED_MEMBER',
  same_org_pan: 'RELATED_PARTY_SAME_ORG_PAN',
  same_beneficial_owner_pan: 'RELATED_PARTY_SAME_BENEFICIAL_OWNER_PAN',
};

export interface RelatedPartyHit {
  check: RelatedPartyCheck;
  reason_code: string;
}

@Injectable()
export class RelatedPartyService {
  constructor(private readonly prisma: PrismaService, private readonly settings: SettingsService) {}

  async evaluate(buyerOrgId: string, sellerOrgId: string, at: Date = new Date(), db: Tx | PrismaService = this.prisma): Promise<RelatedPartyHit[]> {
    const enabled = await this.settings.get<Record<RelatedPartyCheck, boolean>>('related_party_checks', at, db);
    const hits: RelatedPartyHit[] = [];
    const hit = (check: RelatedPartyCheck) => hits.push({ check, reason_code: RELATED_PARTY_REASON[check] });

    if (enabled.shared_member) {
      const shared = await db.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM organization_members a JOIN organization_members b ON a.user_id = b.user_id
         WHERE a.org_id = ${buyerOrgId}::uuid AND b.org_id = ${sellerOrgId}::uuid
           AND a.status = 'active' AND b.status = 'active' AND a.user_id IS NOT NULL`;
      if (shared[0].n > 0n) hit('shared_member');
    }
    if (enabled.same_org_pan || enabled.same_beneficial_owner_pan) {
      const [b, s] = await Promise.all([buyerOrgId, sellerOrgId].map((id) =>
        db.organization.findUniqueOrThrow({ where: { id }, select: { panHash: true, beneficialOwnerPanHash: true } })));
      if (enabled.same_org_pan && b.panHash && b.panHash === s.panHash) hit('same_org_pan');
      if (enabled.same_beneficial_owner_pan && b.beneficialOwnerPanHash && b.beneficialOwnerPanHash === s.beneficialOwnerPanHash) {
        hit('same_beneficial_owner_pan');
      }
    }
    return hits;
  }
}
