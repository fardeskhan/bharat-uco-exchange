/** Placeholder shapes while data loads. Decorative only: the surrounding region carries aria-busy and the loading text. */
export function Skeleton({ className = '', width, height = 14 }: { className?: string; width?: number | string; height?: number | string }) {
  return <span aria-hidden="true" className={`ds-skeleton ${className}`.trim()} style={{ width: width ?? '100%', height }} />;
}

/** Table body rows of skeleton cells, for a table that is loading for the first time. */
export function SkeletonRows({ rows = 3, columns }: { rows?: number; columns: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, r) => (
        <tr key={r} aria-hidden="true">
          {Array.from({ length: columns }, (_, c) => <td key={c}><Skeleton width={c === 0 ? '70%' : '50%'} /></td>)}
        </tr>))}
    </>
  );
}
