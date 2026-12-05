'use client';
import { Suspense, useCallback, useState } from 'react';
import Link from 'next/link';
import { api, saveFile } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { formatDate, formatDateTime, formatRupees, humanize } from '@/lib/format';
import { LEDGER_ENTRY, label } from '@/lib/labels';
import { can } from '@/lib/permissions';
import { useLoad } from '@/lib/use-load';
import { orgHref, useOrgSelection } from '@/lib/use-org';
import { Badge, DataTable, KpiCard, KpiGrid, Page, Section, StatusBadge, Tabs, useToast, type Column } from '@/components/ds';
import { OrgGate } from '@/components/ui';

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
interface StatementEntry { at: string; deal_code: string | null; side: string; type: string; amount_paise: string; gst_paise: string }
interface Statement { entries: StatementEntry[]; balance_paise: string; credit_balance_paise: string }

type View = 'obligations' | 'invoices' | 'payments' | 'statement';
const sum = (xs: string[]) => xs.reduce((a, x) => a + BigInt(x), 0n);

function Billing() {
  const { session, org, loading } = useOrgSelection('org');
  const orgId = org?.org_id;
  const allowed = can(org, 'commission:read');
  const toast = useToast();
  const [view, setView] = useState<View>('obligations');
  const ready = Boolean(orgId && allowed);
  const obligationsL = useCallback(() => api<Obligation[]>('/commission/obligations', { orgId }), [orgId]);
  const invoicesL = useCallback(() => api<Invoice[]>('/commission/invoices', { orgId }), [orgId]);
  const paymentsL = useCallback(() => api<Payment[]>('/commission/payments', { orgId }), [orgId]);
  const statementL = useCallback(() => api<Statement>('/commission/statement', { orgId }), [orgId]);
  const obligations = useLoad(ready ? obligationsL : null);
  const invoices = useLoad(ready ? invoicesL : null);
  const payments = useLoad(ready && view === 'payments' ? paymentsL : null);
  const statement = useLoad(ready && view === 'statement' ? statementL : null);

  const obs = obligations.data ?? [];
  const invs = invoices.data ?? [];
  const open = invs.filter((i) => ['issued', 'partially_paid'].includes(i.status));
  const overdue = open.filter((i) => i.overdue);
  const firstLoad = (x: { loading: boolean; data?: unknown }) => x.loading && !x.data;

  async function download(path: string, filename: string) {
    try { await saveFile(path, filename, { orgId }); toast.success(`${filename} downloaded.`); } catch (e) { toast.error(errorMessage(e)); }
  }

  const obligationCols: Column<Obligation>[] = [
    { key: 'deal', header: 'DealPass', cell: (o) => <span className="font-semibold">{o.deal_code ?? '—'}{o.treatment === 'internal' && <Badge className="ml-2">{humanize(o.treatment)}</Badge>}</span> },
    { key: 'side', header: 'Side', cell: (o) => <span className="capitalize">{o.side}</span> },
    { key: 'rate', header: 'Rate', align: 'right', cell: (o) => <>{(o.rule.rate_bps / 100).toFixed(2)}%{o.rule.test_only && <Badge tone="warning" className="ml-1">test rule</Badge>}</> },
    { key: 'accrued', header: 'Accrued', align: 'right', cell: (o) => <>{formatRupees(o.accrued_paise)}{o.provisional && <Badge tone="warning" className="ml-1">provisional</Badge>}</> },
    { key: 'balance', header: 'Balance', align: 'right', cell: (o) => formatRupees(o.balance_paise) },
    { key: 'status', header: 'Status', cell: (o) => <><StatusBadge domain="commission" status={o.status} />{o.dispute_hold && <Badge tone="danger" className="ml-1">dispute hold</Badge>}</> },
    { key: 'open', header: '', srHeader: 'Actions', cell: (o) => can(org, 'deal:propose') && <Link className="btn btn-secondary btn-sm" href={orgHref(`/deals/${o.deal_id}`, orgId)}>Open</Link> },
  ];
  const invoiceCols: Column<Invoice>[] = [
    { key: 'number', header: 'Invoice', cell: (i) => <><span className="font-semibold">{i.number}</span><div className="text-xs muted">ref {i.external_ref}</div></> },
    { key: 'date', header: 'Date', cell: (i) => formatDate(i.invoice_date) },
    { key: 'due', header: 'Due', cell: (i) => <>{formatDate(i.due_date)}{i.overdue && <Badge tone="danger" className="ml-1">overdue</Badge>}</> },
    { key: 'deals', header: 'DealPasses', wrap: true, cell: (i) => <span className="text-sm">{[...new Set(i.lines.filter((l) => l.status === 'active').map((l) => l.deal_code))].join(', ')}</span> },
    { key: 'total', header: 'Total (incl. GST)', align: 'right', cell: (i) => <>{formatRupees(i.total_paise)}<div className="text-xs muted">GST {formatRupees(i.gst_paise)}</div></> },
    { key: 'outstanding', header: 'Outstanding', align: 'right', cell: (i) => formatRupees(i.outstanding_paise) },
    { key: 'status', header: 'Status', cell: (i) => <StatusBadge domain="invoice" status={i.status} /> },
    { key: 'pdf', header: '', srHeader: 'Download', cell: (i) => <button type="button" className="btn btn-secondary btn-sm" aria-label={`Download invoice ${i.number ?? ''} PDF`.trim()}
      onClick={() => void download(`/commission/invoices/${i.id}/pdf`, `invoice-${i.fy}-${i.invoice_no}.pdf`)}>PDF</button> },
  ];
  const paymentCols: Column<Payment>[] = [
    { key: 'received', header: 'Received', cell: (p) => formatDate(p.received_on) },
    { key: 'method', header: 'Method', cell: (p) => <span className="uppercase">{p.method}</span> },
    { key: 'ref', header: 'Bank reference', cell: (p) => p.bank_reference },
    { key: 'amount', header: 'Amount', align: 'right', cell: (p) => formatRupees(p.amount_paise) },
    { key: 'unallocated', header: 'Not yet applied', align: 'right', cell: (p) => formatRupees(p.unallocated_paise) },
    { key: 'status', header: 'Status', cell: (p) => <StatusBadge domain="payment" status={p.status} /> },
    { key: 'receipt', header: '', srHeader: 'Receipt', cell: (p) => p.status === 'verified' && <button type="button" className="btn btn-secondary btn-sm"
      onClick={() => void download(`/commission/payments/${p.id}/receipt.pdf`, `receipt-${p.received_on}.pdf`)}>Receipt</button> },
  ];
  const statementCols: Column<StatementEntry & { n: number }>[] = [
    { key: 'at', header: 'When', cell: (e) => formatDateTime(e.at) },
    { key: 'deal', header: 'DealPass', cell: (e) => <>{e.deal_code ?? '—'} <span className="capitalize muted">({e.side})</span></> },
    { key: 'type', header: 'Entry', cell: (e) => label(LEDGER_ENTRY, e.type) },
    { key: 'amount', header: 'Commission', align: 'right', cell: (e) => formatRupees(e.amount_paise) },
    { key: 'gst', header: 'GST', align: 'right', cell: (e) => formatRupees(e.gst_paise) },
  ];

  return (
    <Page title="Commission & Billing" description="COSMY Group commission on your DealPasses">
      <OrgGate loading={loading} error={session.error} org={org} empty="Join or register an organization to see billing.">
        {!allowed ? <p className="card muted">Commission is visible to the owner and finance staff.</p> : (
          <div className="space-y-6">
            <KpiGrid>
              <KpiCard icon="rupee" tone="green" label="Accrued commission" loading={firstLoad(obligations)} value={formatRupees(sum(obs.map((o) => o.accrued_paise)))} sub="your side, excl. GST" />
              <KpiCard icon="orders" tone="blue" label="Invoiced, outstanding" loading={firstLoad(invoices)} value={formatRupees(sum(open.map((i) => i.outstanding_paise)))} sub={`${open.length} open invoice${open.length === 1 ? '' : 's'}, incl. GST`} />
              <KpiCard icon="info" tone="red" label="Overdue invoices" loading={firstLoad(invoices)} value={overdue.length} sub={overdue.length ? formatRupees(sum(overdue.map((i) => i.outstanding_paise))) : 'none'} />
              <KpiCard icon="shield" tone="amber" label="On dispute hold" loading={firstLoad(obligations)} value={obs.filter((o) => o.dispute_hold).length} />
            </KpiGrid>

            <section className="card card-flush">
              <Tabs label="Billing view" value={view} onChange={setView} items={[
                { key: 'obligations', label: 'Obligations', count: obligations.data?.length },
                { key: 'invoices', label: 'Invoices', count: invoices.data?.length },
                { key: 'payments', label: 'Payments' },
                { key: 'statement', label: 'Statement' }]}>
                {view === 'obligations' && (
                  <DataTable caption="Commission obligations" columns={obligationCols} rows={obligations.data} rowKey={(o) => o.id}
                    loading={obligations.loading} error={obligations.error}
                    empty={{ icon: 'rupee', title: 'No commission yet', body: 'An obligation is created when a DealPass is accepted and accrues on the final quantity.' }} />)}
                {view === 'invoices' && (
                  <>
                    <DataTable caption="Invoices" columns={invoiceCols} rows={invoices.data} rowKey={(i) => i.id} loading={invoices.loading} error={invoices.error}
                      empty={{ icon: 'file', title: 'No invoices yet', body: 'COSMY Group Finance invoices accrued commission; issued invoices appear here with their due date.' }} />
                    <p className="px-5 py-4 text-xs muted">Pay by bank transfer quoting the invoice number. The PDF is a platform statement; the GST tax invoice is issued by the invoicing entity under the reference shown.</p>
                  </>)}
                {view === 'payments' && (
                  <DataTable caption="Payments received" columns={paymentCols} rows={payments.data} rowKey={(p) => p.id} loading={payments.loading} error={payments.error}
                    empty={{ icon: 'rupee', title: 'No payments recorded', body: 'A payment appears here once COSMY Group Finance has verified it against the bank statement.' }} />)}
                {view === 'statement' && (
                  <>
                    {statement.data && (
                      <p className="px-5 pt-4 text-sm">Balance <strong>{formatRupees(statement.data.balance_paise)}</strong>
                        {statement.data.credit_balance_paise !== '0' && <Badge tone="success" className="ml-2">credit {formatRupees(statement.data.credit_balance_paise)}</Badge>}</p>)}
                    <DataTable caption="Commission statement" columns={statementCols} rows={statement.data?.entries.map((e, n) => ({ ...e, n }))} rowKey={(e) => String(e.n)}
                      loading={statement.loading} error={statement.error} empty={{ icon: 'rupee', title: 'Nothing on the ledger yet' }} />
                    <p className="px-5 py-4 text-xs muted">Negative amounts reduce what you owe (payments, credits, waivers). A credit balance can be refunded by COSMY Group Finance after your bank details are verified.</p>
                  </>)}
              </Tabs>
            </section>

            <p className="text-sm muted">COSMY Group does not charge a membership fee in the pilot. Payments for oil are made directly between buyer and seller and never pass through COSMY Group.</p>
          </div>)}
      </OrgGate>
    </Page>
  );
}

export default function BillingPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Billing /></Suspense>;
}
