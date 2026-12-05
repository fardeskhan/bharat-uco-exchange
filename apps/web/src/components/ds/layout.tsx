import { ReactNode } from 'react';
import Link from 'next/link';

export interface Crumb { label: string; href?: string }

/** Where the page sits; the last crumb is the current page. */
export function Breadcrumbs({ items }: { items: Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" className="ds-breadcrumbs">
      <ol>
        {items.map((c, i) => (
          <li key={`${c.label}-${i}`}>
            {c.href && i < items.length - 1 ? <Link href={c.href}>{c.label}</Link> : <span aria-current={i === items.length - 1 ? 'page' : undefined}>{c.label}</span>}
          </li>))}
      </ol>
    </nav>
  );
}

/** The standard page frame: breadcrumbs, title, one-line description, actions on the right, then the content. */
export function Page({ title, description, actions, breadcrumbs, children }: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  breadcrumbs?: Crumb[];
  children: ReactNode;
}) {
  return (
    <div className="ds-page">
      {breadcrumbs && <Breadcrumbs items={breadcrumbs} />}
      <header className="ds-page-header">
        <div className="min-w-0">
          <h1 className="ds-page-title">{title}</h1>
          {description && <p className="ds-page-desc">{description}</p>}
        </div>
        {actions && <div className="ds-page-actions">{actions}</div>}
      </header>
      <div className="ds-page-body">{children}</div>
    </div>
  );
}

/** A titled card. `flush` removes the padding for tables that run edge to edge. */
export function Section({ title, description, actions, footer, flush = false, children, labelledBy }: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  flush?: boolean;
  children: ReactNode;
  labelledBy?: string;
}) {
  return (
    <section className={`card ${flush ? 'card-flush' : ''}`.trim()} aria-labelledby={labelledBy}>
      {(title || actions) && (
        <div className={`ds-section-head ${flush ? 'p-5 pb-3' : 'mb-4'}`}>
          <div className="min-w-0">
            {title && <h2 id={labelledBy} className="panel-title">{title}</h2>}
            {description && <p className="mt-0.5 text-sm muted">{description}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>)}
      {children}
      {footer && <div className={`ds-section-foot ${flush ? 'px-5 pb-5' : 'mt-4'}`}>{footer}</div>}
    </section>
  );
}

/** Responsive grid for KPI cards: 1 column on phones, 2 on tablets, 4 on desktops. */
export function KpiGrid({ children }: { children: ReactNode }) {
  return <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{children}</div>;
}
