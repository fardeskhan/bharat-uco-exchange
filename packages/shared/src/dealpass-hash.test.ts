import { describe, expect, it } from 'vitest';
import { canonicalDealVersionV1, CanonicalisationError, canonicalJson, DealVersionHashInput } from './dealpass-hash';

// AD-5: dealpass-hash-v1 canonicalisation. Golden text, determinism, and that every acceptance-relevant term is covered.
const base: DealVersionHashInput = {
  dealId: '01000000-0000-7000-8000-000000000001',
  buyerOrgId: '01000000-0000-7000-8000-0000000000b1',
  sellerOrgId: '01000000-0000-7000-8000-0000000000a1',
  versionId: '01000000-0000-7000-8000-000000000101',
  versionNo: 1,
  kind: 'proposal',
  parentVersionId: null,
  qtyKg: '1000.000',
  toleranceBps: 50,
  pricePaisePerKg: 6000n,
  taxableValuePaise: 6000000n,
  terms: { quality: { ffa_max_pct: '5.0', moisture_max_pct: '1.0' }, delivery: { incoterm: 'ex_works', by: '2026-12-01' } },
  gstFields: { hsn: null, rate_bps: null },
  buyerCommissionRuleSnapshot: { rule_id: 'r-b', rate_bps: 100, min_paise: null, max_paise: null },
  sellerCommissionRuleSnapshot: { rule_id: 'r-s', rate_bps: 100, min_paise: null, max_paise: null },
  estBuyerCommissionPaise: 60000n,
  estSellerCommissionPaise: 60000n,
  expiresAt: new Date('2026-11-15T10:00:00+05:30'),
};

describe('dealpass-hash-v1 canonical form (AD-5)', () => {
  it('golden text: sorted keys at every level, decimal strings, UTC ISO time, no whitespace', () => {
    expect(canonicalDealVersionV1(base)).toBe(
      '{"buyer_commission_rule_snapshot":{"max_paise":null,"min_paise":null,"rate_bps":100,"rule_id":"r-b"},'
      + '"buyer_org_id":"01000000-0000-7000-8000-0000000000b1","deal_id":"01000000-0000-7000-8000-000000000001",'
      + '"est_buyer_commission_paise":"60000","est_seller_commission_paise":"60000","expires_at":"2026-11-15T04:30:00.000Z",'
      + '"gst_fields":{"hsn":null,"rate_bps":null},"hash_version":"dealpass-hash-v1","kind":"proposal","parent_version_id":null,'
      + '"price_paise_per_kg":"6000","qty_kg":"1000.000",'
      + '"seller_commission_rule_snapshot":{"max_paise":null,"min_paise":null,"rate_bps":100,"rule_id":"r-s"},'
      + '"seller_org_id":"01000000-0000-7000-8000-0000000000a1","taxable_value_paise":"6000000",'
      + '"terms":{"delivery":{"by":"2026-12-01","incoterm":"ex_works"},"quality":{"ffa_max_pct":"5.0","moisture_max_pct":"1.0"}},'
      + '"tolerance_bps":50,"version_id":"01000000-0000-7000-8000-000000000101","version_no":1}');
  });

  it('is independent of key insertion order and of the time zone the expiry was written in', () => {
    const reordered: DealVersionHashInput = { ...base,
      terms: { delivery: { by: '2026-12-01', incoterm: 'ex_works' }, quality: { moisture_max_pct: '1.0', ffa_max_pct: '5.0' } },
      expiresAt: new Date('2026-11-15T04:30:00Z') };
    expect(canonicalDealVersionV1(reordered)).toBe(canonicalDealVersionV1(base));
  });

  it('every acceptance-relevant term changes the canonical text', () => {
    const variants: Partial<DealVersionHashInput>[] = [
      { dealId: '01000000-0000-7000-8000-000000000002' }, { buyerOrgId: '01000000-0000-7000-8000-0000000000b2' },
      { sellerOrgId: '01000000-0000-7000-8000-0000000000a2' }, { versionId: '01000000-0000-7000-8000-000000000102' },
      { versionNo: 2 }, { kind: 'counter' }, { parentVersionId: '01000000-0000-7000-8000-000000000100' },
      { qtyKg: '1000.001' }, { toleranceBps: 51 }, { pricePaisePerKg: 6001n }, { taxableValuePaise: 6000001n },
      { terms: { quality: { ffa_max_pct: '5.1', moisture_max_pct: '1.0' }, delivery: { incoterm: 'ex_works', by: '2026-12-01' } } },
      { terms: { quality: { ffa_max_pct: '5.0', moisture_max_pct: '1.0' }, delivery: { incoterm: 'ex_works', by: '2026-12-02' } } },
      { gstFields: { hsn: '1518', rate_bps: null } }, { buyerCommissionRuleSnapshot: { rule_id: 'r-b', rate_bps: 101, min_paise: null, max_paise: null } },
      { sellerCommissionRuleSnapshot: { rule_id: 'r-s2', rate_bps: 100, min_paise: null, max_paise: null } },
      { estBuyerCommissionPaise: 60001n }, { estSellerCommissionPaise: 59999n }, { expiresAt: new Date('2026-11-15T04:30:00.001Z') },
    ];
    const seen = new Set([canonicalDealVersionV1(base)]);
    for (const v of variants) seen.add(canonicalDealVersionV1({ ...base, ...v }));
    expect(seen.size).toBe(variants.length + 1);
  });

  it('refuses values with no single canonical text: fractional numbers, bad quantities, undefined, invalid dates', () => {
    expect(() => canonicalJson({ a: 0.1 })).toThrow(CanonicalisationError);
    expect(() => canonicalJson({ a: Number.MAX_SAFE_INTEGER + 2 })).toThrow(CanonicalisationError);
    expect(() => canonicalJson({ a: undefined })).toThrow(CanonicalisationError);
    expect(() => canonicalDealVersionV1({ ...base, qtyKg: '1000' })).toThrow(CanonicalisationError);
    expect(() => canonicalDealVersionV1({ ...base, qtyKg: '1000.0000' })).toThrow(CanonicalisationError);
    expect(() => canonicalDealVersionV1({ ...base, expiresAt: new Date('nonsense') })).toThrow(CanonicalisationError);
  });

  it('HASH-01: refuses an object whose keys collide after NFC normalisation, at any depth, and accepts the same key once', () => {
    const composed = 'café';
    const decomposed = 'café';
    expect(composed).not.toBe(decomposed);
    expect(composed).toBe(decomposed.normalize('NFC'));
    expect(() => canonicalJson({ [composed]: '1', [decomposed]: '2' })).toThrow(CanonicalisationError);
    expect(() => canonicalJson({ terms: { quality: { [composed]: '1', [decomposed]: '1' } } })).toThrow(/collide after NFC/);
    expect(() => canonicalDealVersionV1({ ...base, terms: { [composed]: 'x', [decomposed]: 'y' } })).toThrow(CanonicalisationError);
    // A single decomposed key is written in its NFC form, so it hashes like the composed key.
    expect(canonicalJson({ [decomposed]: '1' })).toBe(canonicalJson({ [composed]: '1' }));
    expect(canonicalJson({ [decomposed]: '1' })).toBe(`{"${composed}":"1"}`);
  });

  it('sorts keys by their NFC form, so the order does not depend on how a key was typed', () => {
    // Decomposed "é" sorts before "f" by raw code units (0x65 < 0x66), but its NFC form "é" (0xE9) sorts after "f".
    expect(canonicalJson({ 'é': 1, f: 2 })).toBe('{"f":2,"é":1}');
    expect(canonicalJson({ 'é': 1, f: 2 })).toBe('{"f":2,"é":1}');
  });

  it('normalises strings to NFC so visually identical text hashes identically', () => {
    expect(canonicalJson({ note: 'Café' })).toBe(canonicalJson({ note: 'Café' }));
  });
});
