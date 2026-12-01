'use client';
import { Suspense, useCallback, useState } from 'react';
import Link from 'next/link';
import { api, saveFile } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { formatDate, formatDateTime, formatRupees, humanize } from '@/lib/format';
import { COMMISSION_STATUS, INVOICE_STATUS, LEDGER_ENTRY, PAYMENT_STATUS, label } from '@/lib/labels';
import { can } from '@/lib/permissions';
import { useLoad } from '@/lib/use-load';
import { orgHref, useOrgSelection } from '@/lib/use-org';
import { EmptyState, KpiCard, Segmented } from '@/components/kit';
import { Alerts, OrgGate } from '@/components/ui';

// Commission & billing (reference screen 15 "Membership & Billing"; §13.11). COSMY Group's revenue in v3.2 is commission on deals
// (B2/B3): this page shows the organization's commission obligations, its invoices (M5), the payments COSMY Group Finance has
// verified, and a statement. There is no membership plan (design gap G-02). Settlement of the oil itself happens between the
// parties and never passes through COSMY Group. Invoice PDFs are platform statements; the GST tax invoice is the document of the
// invoicing entity (B26), referenced on each invoice.

interface Obligation { id: string; deal_id: string; deal_code: string | null; side: string; status: string; treatment: string; accrued_paise: string;
  balance_paise: string; dispute_hold: boolean; provisional: boolean; rule: { rate_bps: number; test_only?: boolean } }
interface InvoiceLine { id: string; deal_code: string | null; side: string | null; kind: string; status: string; amount_paise: string; gst_paise: string;
  outstanding_paise: string | null }
interface Invoice { id: string; number: string | null; fy: string | null; invoice_no: number | null; status: string; invoice_date: string | null;
  due_date: string | null; overdue: boolean; subtotal_paise: string; gst_paise: string; total_paise: string; outstanding_paise: string;
  external_ref: string | null; lines: InvoiceLine[] }
interface Payment { id: string; amount_paise: string; received_on: string; method: string; bank_reference: string; status: string; unallocated_paise: string }
interface Statement { entries: { at: string; deal_code: string | null; side: string; type: string; amount_paise: string; gst_paise: string }[];
  balance_paise: string; credit_balance_paise: string }

const VIEWS = ['Obligations', 'Invoices', 'Payments', 'Statement'] as const;
type View = (typeof VIEWS)[number];
const sum = (xs: string[]) => xs.reduce((a, x) => a + BigInt(x), 0n);

function Billing() {
  const { session, org, loading } = useOrgSelection('org');
  const orgId = org?.org_id;
  const allowed = can(org, 'commission:read');
  const [view, setView] = useState<View>('Obligations');
  const [msg, setMsg] = useState<{ error?: string; notice?: string }>({});
  const ready = Boolean(orgId && allowed);
  const obligationsL = useCallback(() => api<Obligation[]>('/commission/obligations', { orgId }), [orgId]);
  const invoicesL = useCallback(() => api<Invoice[]>('/commission/invoices', { orgId }), [orgId]);
  const paymentsL = useCallback(() => api<Payment[]>('/commission/payments', { orgId }), [orgId]);
  const statementL = useCallback(() => api<Statement>('/commission/statement', { orgId }), [orgId]);
  const obligations = useLoad(ready ? obligationsL : null);
  const invoices = useLoad(ready ? invoicesL : null);
  const payments = useLoad(ready && view === 'Payments' ? paymentsL : null);
  const statement = useLoad(ready && view === 'Statement' ? statementL : null);

  const obs = obligations.data ?? [];
  const invs = invoices.data ?? [];
  const open = invs.filter((i) => ['issued', 'partially_paid'].includes(i.status));
  const overdue = open.filter((i) => i.overdue);
  const firstLoad = (x: { loading: boolean; data?: unknown }) => x.loading && !x.data;

  async function download(path: string, filename: string) {
    setMsg({});
    try { await saveFile(path, filename, { orgId }); setMsg({ notice: `${filename} downloaded.` }); } catch (e) { setMsg({ error: errorMessage(e) }); }
  }

  return (
    <div>
      <div className="mb-6"><h1 className="text-[26px] font-bold">Commission &amp; Billing</h1><p className="mt-1 text-[15px] muted">COSMY Group commission on your DealPasses</p></div>
      <OrgGate loading={loading} error={session.error} org={org} empty="Join or register an organization to see billing.">
        {!allowed ? <p className="card muted">Commission is visible to the owner and finance staff.</p> : (
          <div className="space-y-6">
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <KpiCard icon="rupee" tone="green" label="Accrued commission" loading={firstLoad(obligations)} value={formatRupees(sum(obs.map((o) => o.accrued_paise)))} sub="your side, excl. GST" />
              <KpiCard icon="orders" tone="blue" label="Invoiced, outstanding" loading={firstLoad(invoices)} value={formatRupees(sum(open.map((i) => i.outstanding_paise)))} sub={`${open.length} open invoice${open.length === 1 ? '' : 's'}, incl. GST`} />
              <KpiCard icon="info" tone="red" label="Overdue invoices" loading={firstLoad(invoices)} value={overdue.length} sub={overdue.length ? formatRupees(sum(overdue.map((i) => i.outstanding_paise))) : 'none'} />
              <KpiCard icon="shield" tone="amber" label="On dispute hold" loading={firstLoad(obligations)} value={obs.filter((o) => o.dispute_hold).length} />
            </div>
            <Segmented label="Billing view" options={VIEWS} value={view} onChange={setView} />
            <Alerts error={msg.error ?? obligations.error ?? invoices.error ?? payments.error ?? statement.error} notice={msg.notice} />

            {view === 'Obligations' && (
              <section className="card card-flush">
                <h2 className="panel-title p-5 pb-3">Commission obligations</h2>
                {obligations.data && obs.length === 0 ? <EmptyState icon="rupee" title="No commission yet">An obligation is created when a DealPass is accepted and accrues on the final quantity.</EmptyState> : (
                  <div className="overflow-x-auto"><table className="table">
                    <thead><tr><th>DealPass</th><th>Side</th><th>Rate</th><th>Accrued</th><th>Balance</th><th>Status</th><th /></tr></thead>
                    <tbody>
                      {firstLoad(obligations) && <tr><td colSpan={7} className="muted">Loading…</td></tr>}
                      {obs.map((o) => (
                        <tr key={o.id}>
                          <td className="font-semibold">{o.deal_code ?? '—'}{o.treatment === 'internal' && <span className="badge ml-2">{humanize(o.treatment)}</span>}</td>
                          <td className="capitalize">{o.side}</td>
                          <td>{(o.rule.rate_bps / 100).toFixed(2)}%{o.rule.test_only && <span className="badge badge-amber ml-1">test rule</span>}</td>
                          <td>{formatRupees(o.accrued_paise)}{o.provisional && <span className="badge badge-amber ml-1">provisional</span>}</td>
                          <td>{formatRupees(o.balance_paise)}</td>
                          <td><span className="badge">{label(COMMISSION_STATUS, o.status)}</span>{o.dispute_hold && <span className="badge badge-red ml-1">hold</span>}</td>
                          <td>{can(org, 'deal:propose') && <Link className="btn btn-secondary btn-sm" href={orgHref(`/deals/${o.deal_id}`, orgId)}>Open</Link>}</td>
                        </tr>))}
                    </tbody>
                  </table></div>)}
              </section>)}

            {view === 'Invoices' && (
              <section className="card card-flush">
                <h2 className="panel-title p-5 pb-3">Invoices</h2>
                {invoices.data && invs.length === 0 ? <EmptyState icon="file" title="No invoices yet">COSMY Group Finance invoices accrued commission; issued invoices appear here with their due date.</EmptyState> : (
                  <div className="overflow-x-auto"><table className="table">
                    <thead><tr><th>Invoice</th><th>Date</th><th>Due</th><th>DealPasses</th><th>Total (incl. GST)</th><th>Outstanding</th><th>Status</th><th /></tr></thead>
                    <tbody>
                      {firstLoad(invoices) && <tr><td colSpan={8} className="muted">Loading…</td></tr>}
                      {invs.map((i) => (
                        <tr key={i.id}>
                          <td className="font-semibold">{i.number}<div className="text-xs muted">ref {i.external_ref}</div></td>
                          <td>{formatDate(i.invoice_date)}</td>
                          <td>{formatDate(i.due_date)}{i.overdue && <span className="badge badge-red ml-1">overdue</span>}</td>
                          <td className="text-sm">{[...new Set(i.lines.filter((l) => l.status === 'active').map((l) => l.deal_code))].join(', ')}</td>
                          <td>{formatRupees(i.total_paise)}<div className="text-xs muted">GST {formatRupees(i.gst_paise)}</div></td>
                          <td>{formatRupees(i.outstanding_paise)}</td>
                          <td><span className="badge">{label(INVOICE_STATUS, i.status)}</span></td>
                          <td><button type="button" className="btn btn-secondary btn-sm" onClick={() => download(`/commission/invoices/${i.id}/pdf`, `invoice-${i.fy}-${i.invoice_no}.pdf`)}>PDF</button></td>
                        </tr>))}
                    </tbody>
                  </table></div>)}
                <p className="px-5 pb-5 text-xs muted">Pay by bank transfer quoting the invoice number. The PDF is a platform statement; the GST tax invoice is issued by the invoicing entity under the reference shown.</p>
              </section>)}

            {view === 'Payments' && (
              <section className="card card-flush">
                <h2 className="panel-title p-5 pb-3">Payments received</h2>
                {payments.data && payments.data.length === 0 ? <EmptyState icon="rupee" title="No payments recorded">A payment appears here once COSMY Group Finance has verified it against the bank statement.</EmptyState> : (
                  <div className="overflow-x-auto"><table className="table">
                    <thead><tr><th>Received</th><th>Method</th><th>Bank reference</th><th>Amount</th><th>Not yet applied</th><th>Status</th><th /></tr></thead>
                    <tbody>
                      {firstLoad(payments) && <tr><td colSpan={7} className="muted">Loading…</td></tr>}
                      {(payments.data ?? []).map((p) => (
                        <tr key={p.id}>
                          <td>{formatDate(p.received_on)}</td><td className="uppercase">{p.method}</td><td>{p.bank_reference}</td>
                          <td>{formatRupees(p.amount_paise)}</td><td>{formatRupees(p.unallocated_paise)}</td>
                          <td><span className="badge">{label(PAYMENT_STATUS, p.status)}</span></td>
                          <td>{p.status === 'verified' && <button type="button" className="btn btn-secondary btn-sm" onClick={() => download(`/commission/payments/${p.id}/receipt.pdf`, `receipt-${p.received_on}.pdf`)}>Receipt</button>}</td>
                        </tr>))}
                    </tbody>
                  </table></div>)}
              </section>)}

            {view === 'Statement' && (
              <section className="card card-flush">
                <div className="flex flex-wrap items-baseline justify-between gap-2 p-5 pb-3">
                  <h2 className="panel-title">Commission statement</h2>
                  {statement.data && <p className="text-sm">Balance <strong>{formatRupees(statement.data.balance_paise)}</strong>
                    {statement.data.credit_balance_paise !== '0' && <span className="badge badge-green ml-2">credit {formatRupees(statement.data.credit_balance_paise)}</span>}</p>}
                </div>
                {statement.data && statement.data.entries.length === 0 ? <EmptyState icon="rupee" title="Nothing on the ledger yet" /> : (
                  <div className="overflow-x-auto"><table className="table">
                    <thead><tr><th>When</th><th>DealPass</th><th>Entry</th><th>Commission</th><th>GST</th></tr></thead>
                    <tbody>
                      {firstLoad(statement) && <tr><td colSpan={5} className="muted">Loading…</td></tr>}
                      {(statement.data?.entries ?? []).map((e, n) => (
                        <tr key={n}><td>{formatDateTime(e.at)}</td><td>{e.deal_code ?? '—'} <span className="capitalize muted">({e.side})</span></td>
                          <td>{label(LEDGER_ENTRY, e.type)}</td><td>{formatRupees(e.amount_paise)}</td><td>{formatRupees(e.gst_paise)}</td></tr>))}
                    </tbody>
                  </table></div>)}
                <p className="px-5 pb-5 text-xs muted">Negative amounts reduce what you owe (payments, credits, waivers). A credit balance can be refunded by COSMY Group Finance after your bank details are verified.</p>
              </section>)}

            <p className="text-sm muted">COSMY Group does not charge a membership fee in the pilot. Payments for oil are made directly between buyer and seller and never pass through COSMY Group.</p>
          </div>)}
      </OrgGate>
    </div>
  );
}

export default function BillingPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Billing /></Suspense>;
}
