// Money and quantity utilities (v3.2 §0.2, §9.3). No floating point anywhere:
// money is integer paise (bigint), quantities are kg with exactly 3 decimals (NUMERIC(14,3)),
// represented here as integer grams (bigint) for exact arithmetic.

/** Divide a / b (b > 0) rounding half up, for non-negative and negative a (half away from zero). */
export function divRoundHalfUp(a: bigint, b: bigint): bigint {
  if (b <= 0n) throw new Error('divisor must be positive');
  const neg = a < 0n;
  const abs = neg ? -a : a;
  const q = abs / b;
  const r = abs % b;
  const rounded = r * 2n >= b ? q + 1n : q;
  return neg ? -rounded : rounded;
}

const KG_RE = /^(\d{1,11})(?:\.(\d{1,3}))?$/;

/** Parse a decimal kg string ("998", "998.5", "998.125") into integer grams. Rejects >3 decimals. */
export function kgToGrams(kg: string): bigint {
  const m = KG_RE.exec(kg.trim());
  if (!m) throw new Error(`invalid kg quantity: ${kg}`);
  const frac = (m[2] ?? '').padEnd(3, '0');
  return BigInt(m[1]) * 1000n + BigInt(frac);
}

/** Format integer grams as a NUMERIC(14,3) kg string. */
export function gramsToKg(grams: bigint): string {
  const neg = grams < 0n;
  const abs = neg ? -grams : grams;
  const s = `${abs / 1000n}.${(abs % 1000n).toString().padStart(3, '0')}`;
  return neg ? `-${s}` : s;
}

/**
 * Litres → kg with a recorded density (§0.2, P-12): kg = litres × density, exact to 3 decimals (round half up).
 * litres and density are decimal strings with ≤3 decimals; result is a NUMERIC(14,3) kg string.
 */
export function litresToKg(litres: string, densityKgPerL: string): string {
  const ml = kgToGrams(litres); // same 3-decimal scaling: 1 L = 1000 mL
  const dens = kgToGrams(densityKgPerL); // density × 1000
  return gramsToKg(divRoundHalfUp(ml * dens, 1000n));
}

/** base_paise = round_half_up(final_qty_kg × price_paise_per_kg)  (§9.3) */
export function basePaise(qtyKg: string, pricePaisePerKg: bigint): bigint {
  return divRoundHalfUp(kgToGrams(qtyKg) * pricePaisePerKg, 1000n);
}

export interface CommissionRule {
  rateBps: number;
  minPaise?: bigint | null;
  maxPaise?: bigint | null;
}

/** commission = clamp(round_half_up(base × rate_bps / 10000), min, max)  (§9.3) */
export function calcCommission(base: bigint, rule: CommissionRule): bigint {
  if (!Number.isInteger(rule.rateBps) || rule.rateBps < 0) throw new Error('rate_bps must be a non-negative integer');
  let c = divRoundHalfUp(base * BigInt(rule.rateBps), 10000n);
  if (rule.minPaise != null && c < rule.minPaise) c = rule.minPaise;
  if (rule.maxPaise != null && c > rule.maxPaise) c = rule.maxPaise;
  return c;
}

/** Display paise as Indian-grouped rupees, e.g. 12345678n → "₹1,23,456.78" (§18). */
export function formatInr(paise: bigint): string {
  const neg = paise < 0n;
  const abs = neg ? -paise : paise;
  const rupees = (abs / 100n).toString();
  const p = (abs % 100n).toString().padStart(2, '0');
  const last3 = rupees.slice(-3);
  const rest = rupees.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}` : last3;
  return `${neg ? '-' : ''}₹${grouped}.${p}`;
}
