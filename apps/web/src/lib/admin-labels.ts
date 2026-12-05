import { sentenceCase } from './format';

// Readable labels for the staff console's maker-checker inbox.

/** "commission.write_off_reverse" → "Commission: write off reverse". */
export function actionLabel(type: string): string {
  const [area, ...rest] = type.split('.');
  return rest.length ? `${sentenceCase(area)}: ${sentenceCase(rest.join(' ')).toLowerCase()}` : sentenceCase(type);
}
/** A maker-checker payload as readable rows; ids are shortened, nested values shown as JSON. */
export function payloadRows(payload: unknown): [string, string][] {
  if (!payload || typeof payload !== 'object') return [];
  return Object.entries(payload as Record<string, unknown>).filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => {
    const text = typeof v === 'string' ? (/^[0-9a-f-]{36}$/i.test(v) ? `${v.slice(0, 8)}…` : v) : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return [sentenceCase(k.replace(/_paise$/, ' (paise)').replace(/_bps$/, ' (basis points)')), text];
  });
}
