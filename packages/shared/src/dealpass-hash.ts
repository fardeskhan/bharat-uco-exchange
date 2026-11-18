// AD-5 (M4 approval condition): deterministic, versioned canonicalisation of a DealPass version before SHA-256 hashing.
// The server builds this from stored values only (never from client JSON), stores content_hash and hash_version on the version,
// and on acceptance recomputes the hash from the stored row and compares it with the hash the client was shown.
//
// dealpass-hash-v1 canonical form:
//   - a JSON object with keys sorted by code unit at every level, no insignificant whitespace;
//   - money and quantities as fixed-scale decimal strings (paise as integer strings, kg with exactly 3 decimals);
//   - timestamps as UTC ISO-8601 with milliseconds (Date.toISOString());
//   - free-form term objects (terms, gst_fields, rule snapshots) canonicalised the same way; within them only strings, booleans,
//     null, arrays, objects and safe integers are allowed: a fractional number is refused (send it as a decimal string).
// Every acceptance-relevant term is inside, including the deal and version ids, so an old hash never authorises a newer version.

export const DEALPASS_HASH_VERSION = 'dealpass-hash-v1';

export interface DealVersionHashInput {
  dealId: string;
  buyerOrgId: string;
  sellerOrgId: string;
  versionId: string;
  versionNo: number;
  kind: string;
  parentVersionId: string | null;
  qtyKg: string; // NUMERIC(14,3) as text
  toleranceBps: number;
  pricePaisePerKg: bigint;
  taxableValuePaise: bigint;
  terms: unknown; // quality specs, delivery terms and dates
  gstFields: unknown;
  buyerCommissionRuleSnapshot: unknown;
  sellerCommissionRuleSnapshot: unknown;
  estBuyerCommissionPaise: bigint;
  estSellerCommissionPaise: bigint;
  expiresAt: Date;
}

export class CanonicalisationError extends Error {}

const KG3 = /^\d{1,11}\.\d{3}$/;

/** Canonical JSON (sorted keys, no whitespace). Throws on values with no single canonical text. */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value.normalize('NFC'));
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isSafeInteger(value)) throw new CanonicalisationError(`non-integer or unsafe number ${value}: use a decimal string`);
      return String(value);
    case 'bigint':
      return JSON.stringify(value.toString());
    case 'object': {
      if (value instanceof Date) {
        if (Number.isNaN(value.getTime())) throw new CanonicalisationError('invalid date');
        return JSON.stringify(value.toISOString());
      }
      if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
      // HASH-01: keys are NFC-normalised before sorting, and two distinct keys that become the same text after normalisation
      // (for example a composed and a decomposed "é") have no single canonical form, so the object is refused rather than one
      // value silently winning.
      const obj = value as Record<string, unknown>;
      const byNormalised = new Map<string, string>();
      for (const k of Object.keys(obj)) {
        const n = k.normalize('NFC');
        if (byNormalised.has(n)) throw new CanonicalisationError(`keys ${JSON.stringify(byNormalised.get(n))} and ${JSON.stringify(k)} collide after NFC normalisation`);
        byNormalised.set(n, k);
      }
      const parts: string[] = [];
      for (const n of [...byNormalised.keys()].sort()) {
        const k = byNormalised.get(n)!;
        if (obj[k] === undefined) throw new CanonicalisationError(`undefined value at key ${k}`);
        parts.push(`${JSON.stringify(n)}:${canonicalJson(obj[k])}`);
      }
      return `{${parts.join(',')}}`;
    }
    default:
      throw new CanonicalisationError(`unsupported value of type ${typeof value}`);
  }
}

/** The dealpass-hash-v1 canonical text of a version. Hash it with SHA-256 (hex) to get content_hash. */
export function canonicalDealVersionV1(v: DealVersionHashInput): string {
  if (!KG3.test(v.qtyKg)) throw new CanonicalisationError(`qty_kg must have exactly 3 decimals: ${v.qtyKg}`);
  if (!Number.isInteger(v.versionNo) || v.versionNo < 1) throw new CanonicalisationError('version_no must be a positive integer');
  if (!Number.isInteger(v.toleranceBps)) throw new CanonicalisationError('tolerance_bps must be an integer');
  return canonicalJson({
    hash_version: DEALPASS_HASH_VERSION,
    deal_id: v.dealId,
    buyer_org_id: v.buyerOrgId,
    seller_org_id: v.sellerOrgId,
    version_id: v.versionId,
    version_no: v.versionNo,
    kind: v.kind,
    parent_version_id: v.parentVersionId,
    qty_kg: v.qtyKg,
    tolerance_bps: v.toleranceBps,
    price_paise_per_kg: v.pricePaisePerKg.toString(),
    taxable_value_paise: v.taxableValuePaise.toString(),
    terms: v.terms,
    gst_fields: v.gstFields,
    buyer_commission_rule_snapshot: v.buyerCommissionRuleSnapshot,
    seller_commission_rule_snapshot: v.sellerCommissionRuleSnapshot,
    est_buyer_commission_paise: v.estBuyerCommissionPaise.toString(),
    est_seller_commission_paise: v.estSellerCommissionPaise.toString(),
    expires_at: v.expiresAt,
  });
}
