import { Injectable } from '@nestjs/common';
import type { DealVersion } from '@ucoex/database';
import { canonicalDealVersionV1, DEALPASS_HASH_VERSION } from '@ucoex/shared';
import * as crypto from 'node:crypto';
import { CryptoService } from '../../platform/crypto.service';

type HashableVersion = Pick<DealVersion, 'id' | 'dealId' | 'versionNo' | 'kind' | 'parentVersionId' | 'qtyKg' | 'toleranceBps' | 'pricePaisePerKg'
  | 'taxableValuePaise' | 'terms' | 'gstFields' | 'buyerCommissionRuleSnapshot' | 'sellerCommissionRuleSnapshot' | 'estBuyerCommissionPaise'
  | 'estSellerCommissionPaise' | 'expiresAt'>;

/**
 * AD-5: the server computes and verifies DealPass version hashes itself. The hash is SHA-256 (hex) of the dealpass-hash-v1
 * canonical text built from the stored row and the deal's parties — never from client-supplied JSON.
 */
@Injectable()
export class VersionHashService {
  constructor(private readonly crypto: CryptoService) {}

  readonly version = DEALPASS_HASH_VERSION;

  canonical(v: HashableVersion, deal: { buyerOrgId: string; sellerOrgId: string }): string {
    return canonicalDealVersionV1({
      dealId: v.dealId, buyerOrgId: deal.buyerOrgId, sellerOrgId: deal.sellerOrgId, versionId: v.id, versionNo: v.versionNo, kind: v.kind,
      parentVersionId: v.parentVersionId, qtyKg: v.qtyKg.toFixed(3), toleranceBps: v.toleranceBps, pricePaisePerKg: v.pricePaisePerKg,
      taxableValuePaise: v.taxableValuePaise, terms: v.terms, gstFields: v.gstFields, buyerCommissionRuleSnapshot: v.buyerCommissionRuleSnapshot,
      sellerCommissionRuleSnapshot: v.sellerCommissionRuleSnapshot, estBuyerCommissionPaise: v.estBuyerCommissionPaise,
      estSellerCommissionPaise: v.estSellerCommissionPaise, expiresAt: v.expiresAt,
    });
  }

  hash(v: HashableVersion, deal: { buyerOrgId: string; sellerOrgId: string }): string {
    return this.crypto.sha256(this.canonical(v, deal));
  }

  /**
   * True only if (a) the stored row still hashes to its stored content_hash under its stored hash_version, and (b) the hash the
   * client echoes equals it. Comparison is constant-time.
   */
  verify(v: HashableVersion & { contentHash: string; hashVersion: string }, deal: { buyerOrgId: string; sellerOrgId: string },
    clientHash: string): boolean {
    if (v.hashVersion !== DEALPASS_HASH_VERSION || !/^[0-9a-f]{64}$/.test(clientHash)) return false;
    const recomputed = this.hash(v, deal);
    const a = Buffer.from(recomputed, 'hex');
    return crypto.timingSafeEqual(a, Buffer.from(v.contentHash, 'hex')) && crypto.timingSafeEqual(a, Buffer.from(clientHash, 'hex'));
  }
}
