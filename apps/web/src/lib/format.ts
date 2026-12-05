import { ClientError } from './errors';

// Money is integer paise and quantities are decimal strings end to end (§0.2): no floating point anywhere.

export const RUPEE_PATTERN = '\\d+(\\.\\d{1,2})?';
export const KG_PATTERN = '\\d+(\\.\\d{1,3})?';
const RUPEE_RE = new RegExp(`^${RUPEE_PATTERN}$`);
const KG_RE = new RegExp(`^${KG_PATTERN}$`);

/** "-123456" paise → "-₹1,234.56". */
export function formatRupees(paise: string | bigint): string {
  const p = BigInt(paise);
  const neg = p < 0n;
  const a = neg ? -p : p;
  return `${neg ? '-' : ''}₹${(a / 100n).toLocaleString('en-IN')}.${(a % 100n).toString().padStart(2, '0')}`;
}

/** Paise → a plain rupee figure for an input's default value ("6050" → "60.50"). */
export function rupeesInput(paise: string | bigint): string {
  const p = BigInt(paise);
  return `${p / 100n}.${(p % 100n).toString().padStart(2, '0')}`;
}

/** "60.5" rupees → "6050" paise, exactly. Throws a ClientError for anything that is not a rupee amount. */
export function parseRupees(text: string, what = 'amount'): string {
  const t = text.trim();
  if (!RUPEE_RE.test(t)) throw new ClientError(`Enter the ${what} in rupees, e.g. 2250 or 2250.50.`);
  const [r, p = ''] = t.split('.');
  return (BigInt(r) * 100n + BigInt(p.padEnd(2, '0'))).toString();
}

/** A kg figure with at most 3 decimals, trimmed. Throws a ClientError otherwise. */
export function parseKg(text: string, what = 'quantity'): string {
  const t = text.trim();
  if (!KG_RE.test(t)) throw new ClientError(`Enter the ${what} in kg, with at most 3 decimals.`);
  return t;
}

/** True for any zero quantity ("0", "0.000", "00.0"), whatever the API's formatting. */
export function isZeroQty(qty: string | null | undefined): boolean {
  return qty != null && /^0*(\.0*)?$/.test(qty.trim()) && qty.trim() !== '' && qty.trim() !== '.';
}

export function formatDate(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleDateString('en-IN') : '';
}

export function formatDateTime(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleString('en-IN') : '';
}

/** "seller_stock_issue" → "seller stock issue". */
export function humanize(code: string | null | undefined): string {
  return (code ?? '').replace(/_/g, ' ');
}

/** A status code as a badge label: "pending_invite" → "Pending invite". */
export function sentenceCase(code: string | null | undefined): string {
  const h = humanize(code);
  return h.charAt(0).toUpperCase() + h.slice(1);
}

/**
 * DealPass quality and delivery terms as one readable line:
 * { ffa_max_pct: '5.0', moisture_max_pct: '1.0' } + { incoterm: 'ex_works' } → "FFA ≤ 5.0% · Moisture ≤ 1.0% · Ex works".
 * Unknown keys fall back to "Key name: value", so a new term is still shown, never dropped.
 */
export function dealTerms(t: { quality?: Record<string, unknown>; delivery?: Record<string, unknown> }): string {
  const one = ([k, v]: [string, unknown]): string => {
    const s = String(v ?? '');
    const pct = /^(.*)_max_pct$/.exec(k);
    if (pct) return `${pct[1] === 'ffa' ? 'FFA' : sentenceCase(pct[1])} ≤ ${s}%`;
    if (k === 'incoterm') return sentenceCase(s);
    return `${sentenceCase(k)}: ${s}`;
  };
  return [...Object.entries(t.quality ?? {}), ...Object.entries(t.delivery ?? {})].map(one).join(' · ');
}

/** "org_finance_staff" → "finance staff". */
export function roleLabel(role: string | null | undefined): string {
  return humanize((role ?? '').replace(/^org_/, ''));
}
