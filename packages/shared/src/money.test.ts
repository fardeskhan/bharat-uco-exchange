import { describe, expect, it } from 'vitest';
import { basePaise, calcCommission, divRoundHalfUp, formatInr, gramsToKg, kgToGrams, litresToKg } from './money';

describe('money (v3.2 §9.3, tests M-01, M-02, M-11)', () => {
  it('M-01: base ₹1,23,456.78, buyer 150 bps, seller 200 bps', () => {
    const base = 12345678n;
    expect(calcCommission(base, { rateBps: 150 })).toBe(185185n); // ₹1,851.85
    expect(calcCommission(base, { rateBps: 200 })).toBe(246914n); // ₹2,469.14
  });

  it('M-11: 100 bps per side, round half-up to paise', () => {
    expect(calcCommission(12345678n, { rateBps: 100 })).toBe(123457n); // 123456.78 → 123457
    expect(calcCommission(50n, { rateBps: 100 })).toBe(1n); // 0.5 → 1
    expect(calcCommission(49n, { rateBps: 100 })).toBe(0n);
  });

  it('M-02: exact integer results over random inputs (no floating point)', () => {
    for (let i = 0; i < 2000; i++) {
      const base = BigInt(Math.floor(Math.random() * 1e12));
      const bps = Math.floor(Math.random() * 1000);
      const c = calcCommission(base, { rateBps: bps });
      const exactTimes2 = base * BigInt(bps) * 2n;
      // c is the nearest integer to base*bps/10000 with ties up: |2*c*10000 - 2*base*bps| <= 10000
      const diff = c * 20000n - exactTimes2;
      expect(diff >= -10000n && diff <= 10000n).toBe(true);
      expect(typeof c).toBe('bigint');
    }
  });

  it('clamps to min and max', () => {
    expect(calcCommission(100n, { rateBps: 100, minPaise: 500n })).toBe(500n);
    expect(calcCommission(10_000_000n, { rateBps: 100, maxPaise: 1000n })).toBe(1000n);
  });

  it('kg ↔ grams and base', () => {
    expect(kgToGrams('998')).toBe(998000n);
    expect(kgToGrams('998.125')).toBe(998125n);
    expect(() => kgToGrams('1.2345')).toThrow();
    expect(gramsToKg(998125n)).toBe('998.125');
    expect(basePaise('998', 4500n)).toBe(4491000n);
    expect(basePaise('0.001', 4500n)).toBe(5n); // 4.5 → 5
  });

  it('litres → kg with a recorded density, exact to 3 decimals (P-12)', () => {
    expect(litresToKg('100', '0.920')).toBe('92.000');
    expect(litresToKg('36.5', '0.920')).toBe('33.580');
    expect(litresToKg('0.001', '0.920')).toBe('0.001'); // 0.00092 → 0.001 (half up)
    expect(() => litresToKg('1.2345', '0.920')).toThrow();
  });

  it('divRoundHalfUp handles negatives symmetrically', () => {
    expect(divRoundHalfUp(-5n, 10n)).toBe(-1n);
    expect(divRoundHalfUp(-4n, 10n)).toBe(0n);
  });

  it('formats Indian grouping', () => {
    expect(formatInr(12345678n)).toBe('₹1,23,456.78');
    expect(formatInr(5n)).toBe('₹0.05');
    expect(formatInr(1234567890n)).toBe('₹1,23,45,678.90');
  });
});
