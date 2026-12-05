import { ReactNode } from 'react';
import { EmptyState } from '../kit';
import type { IconName } from '../icons';
import { SkeletonRows } from './skeleton';

export interface Column<T> {
  /** Stable key (also the React key of the cell). */
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** Numbers and amounts align right and use tabular figures. */
  align?: 'left' | 'right';
  /** Let this column wrap instead of keeping one line (long text). */
  wrap?: boolean;
  /** Hidden header text, for action columns that need no visible title. */
  srHeader?: string;
}

/**
 * The product's data table. It owns the four states every list has: first load (skeleton rows, aria-busy), error (the API's
 * message in the table), empty (an explanation, not a blank grid) and data. Wide tables scroll inside their card on small
 * screens instead of squeezing columns.
 */
export function DataTable<T>({ caption, columns, rows, rowKey, loading = false, error, empty }: {
  /** Accessible name of the table (visually hidden). */
  caption: string;
  columns: Column<T>[];
  rows: T[] | undefined;
  rowKey: (row: T) => string;
  loading?: boolean;
  error?: string | null;
  empty?: { icon?: IconName; title: string; body?: ReactNode };
}) {
  const first = loading && rows === undefined;
  const showEmpty = !first && !error && rows !== undefined && rows.length === 0;
  return (
    <div className="ds-table-wrap" aria-busy={first || undefined}>
      {showEmpty && empty ? <EmptyState icon={empty.icon ?? 'info'} title={empty.title}>{empty.body}</EmptyState> : (
        <table className="table ds-table">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>{columns.map((c) => (
              <th key={c.key} scope="col" className={[c.align === 'right' ? 'num' : '', c.wrap ? 'wrap' : ''].join(' ').trim() || undefined}>
                {c.header}{c.srHeader && <span className="sr-only">{c.srHeader}</span>}
              </th>))}</tr>
          </thead>
          <tbody>
            {first && <SkeletonRows columns={columns.length} />}
            {first && <tr className="sr-only"><td colSpan={columns.length}>Loading…</td></tr>}
            {error && !first && <tr><td colSpan={columns.length} className="wrap error" role="alert">{error}</td></tr>}
            {(rows ?? []).map((row) => (
              <tr key={rowKey(row)}>
                {columns.map((c) => (
                  <td key={c.key} className={[c.align === 'right' ? 'num' : '', c.wrap ? 'wrap' : ''].join(' ').trim() || undefined}>{c.cell(row)}</td>))}
              </tr>))}
          </tbody>
        </table>)}
    </div>
  );
}
