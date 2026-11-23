import { describe, expect, it } from 'vitest';
import { ClientError } from '../src/lib/errors';
import { formatRupees, isZeroQty, parseKg, parseRupees, roleLabel, rupeesInput } from '../src/lib/format';

describe('money and quantity formatting (§0.2: integer paise, decimal strings, no floating point)', () => {
  it('formats paise as rupees, including negatives and large values', () => {
    expect(formatRupees('6050')).toBe('₹60.50');
    expect(formatRupees('-123456')).toBe('-₹1,234.56');
    expect(formatRupees('5')).toBe('₹0.05');
    expect(formatRupees(123456789012345678n)).toBe(`₹${(1234567890123456n).toLocaleString('en-IN')}.78`);
  });

  it('parses rupee input to exact paise and rejects anything else', () => {
    expect(parseRupees('60.5')).toBe('6050');
    expect(parseRupees(' 2250 ')).toBe('225000');
    expect(parseRupees('0.07')).toBe('7');
    for (const bad of ['', '1.234', '-5', '1e3', '12,50', 'abc', '.5']) expect(() => parseRupees(bad)).toThrow(ClientError);
  });

  it('round-trips paise through the input default', () => {
    expect(rupeesInput('6050')).toBe('60.50');
    expect(parseRupees(rupeesInput('100007'))).toBe('100007');
  });

  it('accepts kg with at most 3 decimals', () => {
    expect(parseKg(' 48.500 ')).toBe('48.500');
    for (const bad of ['', '1.2345', '-1', 'x']) expect(() => parseKg(bad)).toThrow(ClientError);
  });

  it('recognises zero quantities whatever the formatting (Close lot no longer depends on "0.000")', () => {
    for (const z of ['0', '0.000', '00.0', '0.']) expect(isZeroQty(z)).toBe(true);
    for (const nz of ['0.001', '10', '', null, undefined, '.']) expect(isZeroQty(nz)).toBe(false);
  });

  it('labels roles', () => {
    expect(roleLabel('org_finance_staff')).toBe('finance staff');
    expect(roleLabel('collection_agent')).toBe('collection agent');
  });
});
