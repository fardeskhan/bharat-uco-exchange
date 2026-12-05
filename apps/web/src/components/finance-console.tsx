'use client';
import { FormEvent, useCallback, useState } from 'react';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { formatDate, formatRupees, parseRupees, sentenceCase } from '@/lib/format';
import { useLoad } from '@/lib/use-load';
import { KpiCard, Segmented } from './kit';
import { Alerts } from './ui';
import { Badge, StatusBadge, useConfirm, type FormField } from './ds';
import { CommissionRules } from './commission-rules';

// COSMY Group Finance console (v3.2 §9.8–9.12, §13.12): invoicing, payment recording and verification (a different person
// verifies), allocation, and the maker-checker financial actions (cancel, waive, write off, correct, reverse, payment reversal,
// credit refunds). Every amount-changing action is PROPOSED here and executes only when a checker approves it in the
// Approvals tab (Director too above the B9 threshold). Nothing on this screen edits an amount directly (§9.12).

interface Obligation { id: string; deal_code: string | null; side: string; obligor_org_id: string; obligor: string; status: string; treatment: string;
  accrued_paise: string; balance_paise: string; dispute_hold: boolean; invoice_correction_required: boolean }
interface Line { id: string; obligation_id: string; deal_code: string | null; side: string | null; kind: string; status: string; amount_paise: string;
  gst_paise: string; outstanding_paise: string | null;
  /** Staff view only: what has been applied to or written off the line (each can be reversed by a maker-checker proposal). */
  allocations?: { id: string; kind: string; payment_id: string; amount_paise: string; at: string; reversed: boolean }[];
  writeoffs?: { id: string; kind: string; amount_paise: string; gst_paise: string; accounting_treatment: string; at: string; reversed: boolean }[] }
interface Invoice { id: string; org_id: string; status: string; number: string | null; invoice_date: string | null; due_date: string | null; overdue: boolean;
  total_paise: string; outstanding_paise: string; external_ref: string | null; lines: Line[] }
interface Payment { id: string; payer_org_id: string; amount_paise: string; received_on: string; method: string; bank_reference: string; status: string;
  unallocated_paise: string; recorded_by: string; evidence_file_id?: string | null }
interface Refund { id: string; obligation_id: string; amount_paise: string; status: string; bank_reference: string | null; paid_on: string | null }
interface Recon { ok: boolean; obligations: number; r1_failures: unknown[]; r2_failures: unknown[]; r3_failures: unknown[]; r5_failures: unknown[];
  r4: { difference: string }; unapplied_receipts_paise?: string; corrections_required?: number }
interface Correction { obligation_id: string; deal_code: string | null; side: string; status: string; uninvoiced_paise: string }

const VIEWS = ['Overview', 'Invoices', 'Payments', 'Obligations', 'Credit refunds', 'Rules'] as const;
type View = (typeof VIEWS)[number];
const post = (p: string, body: unknown = {}) => api<Record<string, unknown>>(p, { method: 'POST', body: JSON.stringify(body) });
const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const RUPEES = { inputMode: 'decimal', pattern: /^\d+(\.\d{1,2})?$/, patternMessage: 'Enter rupees, e.g. 2250 or 2250.50.' } as const;
const reasonField = (label = 'Reason'): FormField => ({ name: 'reason', label, kind: 'textarea', minLength: 5, maxLength: 1000 });
const refField = (label: string, name = 'ref'): FormField => ({ name, label, minLength: 3, maxLength: 64 });
const rupeesOf = (paise: string | bigint) => { const p = BigInt(paise); return `${p / 100n}.${(p % 100n).toString().padStart(2, '0')}`; };

export function FinanceConsole({ userId }: { userId: string }) {
  const [view, setView] = useState<View>('Overview');
  const [msg, setMsg] = useState<{ error?: string; notice?: string }>({});
  const [busy, setBusy] = useState(false);
  const recon = useLoad(useCallback(() => api<Recon>('/admin/commission/reconciliation'), []));
  const corrections = useLoad(useCallback(() => api<Correction[]>('/admin/commission/invoice-corrections'), []));
  const obligations = useLoad(useCallback(() => api<Obligation[]>('/admin/commission/obligations'), []));
  const invoices = useLoad(useCallback(() => api<Invoice[]>('/admin/commission/invoices'), []));
  const payments = useLoad(useCallback(() => api<Payment[]>('/admin/commission/payments'), []));
  const refunds = useLoad(useCallback(() => api<Refund[]>('/admin/commission/credit-refunds'), []));
  const reloadAll = () => Promise.all([recon.reload(), corrections.reload(), obligations.reload(), invoices.reload(), payments.reload(), refunds.reload()]);

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true); setMsg({});
    try { await fn(); setMsg({ notice: done }); await reloadAll(); } catch (e) { setMsg({ error: errorMessage(e) }); } finally { setBusy(false); }
  }
  const { askForm, dialog: formDialog } = useConfirm();
  /** Asks for one reference or reason; resolves the text or '' when cancelled. */
  const ask1 = async (title: string, field: FormField, confirmLabel = 'Continue') =>
    (await askForm({ title, fields: [field], confirmLabel }))?.[field.name] ?? '';
  const proposed = 'Proposed — it executes when a checker approves it in Approvals.';

  const obs = obligations.data ?? [];
  const invs = invoices.data ?? [];
  const orgName = new Map(obs.map((o) => [o.obligor_org_id, o.obligor]));
  const accrued = obs.filter((o) => o.status === 'accrued' && o.treatment === 'external');
  const byOrg = [...new Set(accrued.map((o) => o.obligor_org_id))];
  const openLines = invs.filter((i) => ['issued', 'partially_paid'].includes(i.status))
    .flatMap((i) => i.lines.filter((l) => l.status === 'active' && BigInt(l.outstanding_paise ?? '0') > 0n).map((l) => ({ ...l, invoice: i })));
  // Applied payments and write-offs that can still be reversed (an apply row with no reverse row yet).
  const reversible = invs.flatMap((i) => i.lines.flatMap((l) => [
    ...(l.allocations ?? []).filter((a) => a.kind === 'apply' && !a.reversed).map((a) => ({ type: 'allocation' as const, id: a.id, amount: a.amount_paise, at: a.at, invoice: i, line: l,
      detail: (payments.data ?? []).find((p) => p.id === a.payment_id)?.bank_reference ?? 'payment' })),
    ...(l.writeoffs ?? []).filter((w) => w.kind === 'apply' && !w.reversed).map((w) => ({ type: 'write-off' as const, id: w.id, amount: w.amount_paise, at: w.at, invoice: i, line: l,
      detail: sentenceCase(w.accounting_treatment) })),
  ]));

  function recordPayment(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const payer = String(f.get('payer'));
    const evidence = f.get('evidence');
    void act(async () => {
      // Evidence (bank statement extract or remittance advice) is uploaded first and verified by the server (§9.9).
      let evidenceFileId: string | undefined;
      if (evidence instanceof File && evidence.size > 0) {
        const u = await post('/admin/commission/payment-evidence/upload-url', { payer_org_id: payer, mime: evidence.type, size_bytes: evidence.size }) as { file_id: string; upload_url: string };
        const put = await fetch(u.upload_url, { method: 'PUT', headers: { 'Content-Type': evidence.type }, body: evidence });
        if (!put.ok) throw new Error('The evidence upload failed. Try again.');
        await post(`/admin/commission/payment-evidence/${u.file_id}/complete`);
        evidenceFileId = u.file_id;
      }
      await post('/admin/commission/payments', { payer_org_id: payer, amount_paise: parseRupees(String(f.get('amount'))),
        received_on: String(f.get('received_on')), method: String(f.get('method')), bank_reference: String(f.get('bank_reference')).trim(),
        ...(evidenceFileId ? { evidence_file_id: evidenceFileId } : {}) });
      form.reset();
    }, 'Payment recorded. Another Finance user must verify it against the bank statement before it can be applied.');
  }

  async function allocate(p: Payment) {
    const choices = openLines.filter((l) => l.invoice.org_id === p.payer_org_id);
    if (choices.length === 0) { setMsg({ error: 'This payer has no open invoice line to apply the payment to.' }); return; }
    const first = choices[0];
    const max = (l: typeof first) => (BigInt(l.outstanding_paise!) < BigInt(p.unallocated_paise) ? l.outstanding_paise! : p.unallocated_paise);
    const v = await askForm({ title: 'Apply this payment', description: `${formatRupees(p.unallocated_paise)} not yet applied · ${p.bank_reference}`,
      confirmLabel: 'Apply', fields: [
        { name: 'line', label: 'Invoice line', kind: 'select', defaultValue: first.id,
          options: choices.map((l) => ({ value: l.id, label: `${l.invoice.number} · ${l.deal_code} (${l.side}) · outstanding ${formatRupees(l.outstanding_paise!)}` })) },
        { name: 'amount', label: 'Amount (₹)', ...RUPEES, defaultValue: rupeesOf(max(first)),
          hint: 'At most the line outstanding and the unapplied amount.',
          check: (a, all) => { const l = choices.find((x) => x.id === all.line)!; return BigInt(parseRupees(a)) > BigInt(max(l)) ? `At most ${formatRupees(max(l))}.` : null; } }] });
    if (!v) return;
    void act(() => post(`/admin/commission/payments/${p.id}/allocate`, { line_id: v.line, amount_paise: parseRupees(v.amount) }), 'Applied to the invoice line.');
  }

  async function obligationAction(o: Obligation, kind: 'waive' | 'write-off' | 'correct' | 'reverse' | 'credit-refund') {
    const invoiced = !['pending', 'accrued'].includes(o.status);
    const who = `${o.deal_code} (${o.side}) · balance ${formatRupees(o.balance_paise)}`;
    const desc = <>{who}<br />It is proposed now and executes only when a checker approves it in Approvals.</>;
    try {
      if (kind === 'waive') {
        const v = await askForm({ title: 'Propose a waiver', description: desc, confirmLabel: 'Propose waiver', fields: [
          { name: 'amount', label: 'Commission to waive (₹, excl. GST)', ...RUPEES },
          ...(invoiced ? [refField('Credit note reference (accounting system)')] : []), reasonField()] });
        if (!v) return;
        void act(() => post(`/admin/commission/obligations/${o.id}/waive`, { amount_paise: parseRupees(v.amount), reason: v.reason, ...(v.ref ? { credit_note_ref: v.ref } : {}) }), proposed);
      } else if (kind === 'write-off') {
        const v = await askForm({ title: 'Propose a write-off', description: desc, confirmLabel: 'Propose write-off', tone: 'danger', fields: [
          { name: 'accounting', label: 'Accounting treatment', kind: 'select', defaultValue: 'bad_debt_expense', options: [
            { value: 'bad_debt_expense', label: 'Bad debt expense' }, { value: 'provision_utilised', label: 'Provision utilised' }, { value: 'other', label: 'Other' }] },
          { name: 'gst', label: 'GST treatment', kind: 'select', defaultValue: 'per_ca_note', options: [
            { value: 'output_gst_retained', label: 'Output GST retained' }, { value: 'credit_note_issued', label: 'Credit note issued' },
            { value: 'per_ca_note', label: 'As per CA note' }] }, reasonField()] });
        if (!v) return;
        void act(() => post(`/admin/commission/obligations/${o.id}/write-off`, { accounting_treatment: v.accounting, gst_treatment: v.gst, reason: v.reason }), proposed);
      } else if (kind === 'correct') {
        const v = await askForm({ title: 'Propose a correction', description: desc, confirmLabel: 'Propose correction', fields: [
          { name: 'amount', label: 'Change in commission (₹)', inputMode: 'text', pattern: /^[-+]?\d+(\.\d{1,2})?$/,
            patternMessage: 'Enter rupees, with a minus sign to reduce, e.g. -100.00.', hint: 'Negative reduces the commission, e.g. -100.00.' },
          ...(invoiced ? [refField('Credit note or supplementary invoice reference')] : []), reasonField()] });
        if (!v) return;
        const neg = v.amount.startsWith('-');
        const paise = parseRupees(v.amount.replace(/^[-+]/, ''));
        void act(() => post(`/admin/commission/obligations/${o.id}/correct`, { amount_paise: neg ? `-${paise}` : paise, reason: v.reason, ...(v.ref ? { document_ref: v.ref } : {}) }), proposed);
      } else if (kind === 'reverse') {
        const v = await askForm({ title: 'Propose reversing this commission', description: desc, confirmLabel: 'Propose reversal', tone: 'danger',
          fields: [...(invoiced ? [refField('Credit note reference')] : []), reasonField()] });
        if (!v) return;
        void act(() => post(`/admin/commission/obligations/${o.id}/reverse`, { reason: v.reason, ...(v.ref ? { credit_note_ref: v.ref } : {}) }), proposed);
      } else {
        const line = invs.flatMap((i) => i.lines).find((l) => l.obligation_id === o.id && l.kind === 'primary' && l.status === 'active');
        if (!line) { setMsg({ error: 'The obligation has no invoice line to refund against.' }); return; }
        const v = await askForm({ title: 'Propose a credit refund', description: desc, confirmLabel: 'Propose refund', fields: [
          { name: 'amount', label: 'Refund amount (₹)', ...RUPEES, defaultValue: rupeesOf(-BigInt(o.balance_paise)) },
          refField('Payee bank-account verification reference (offline)', 'bank'), reasonField()] });
        if (!v) return;
        void act(() => post(`/admin/commission/obligations/${o.id}/credit-refund`, { line_id: line.id, amount_paise: parseRupees(v.amount), payee_bank_verification_ref: v.bank, reason: v.reason }), proposed);
      }
    } catch (e) { setMsg({ error: errorMessage(e) }); }
  }

  const r = recon.data;
  return (
    <div className="space-y-6">
      {formDialog}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard icon="shield" tone={r && !r.ok ? 'red' : 'green'} label="Ledger reconciliation (R1–R5)" loading={recon.loading && !r}
          value={recon.error ? '—' : r ? (r.ok ? 'Balanced' : 'Differences') : '…'} sub={r ? `${r.obligations} obligations checked` : undefined} />
        <KpiCard icon="file" tone="amber" label="Accrued, not invoiced" loading={obligations.loading && !obligations.data} value={accrued.length}
          sub={formatRupees(accrued.reduce((s, o) => s + BigInt(o.balance_paise), 0n))} />
        <KpiCard icon="orders" tone="blue" label="Open invoices" loading={invoices.loading && !invoices.data}
          value={invs.filter((i) => ['issued', 'partially_paid'].includes(i.status)).length} sub={`${invs.filter((i) => i.overdue).length} overdue`} />
        <KpiCard icon="rupee" tone="amber" label="Payments to verify" loading={payments.loading && !payments.data}
          value={(payments.data ?? []).filter((p) => p.status === 'recorded').length} />
      </div>
      <Segmented label="Finance view" options={VIEWS} value={view} onChange={setView} />
      <Alerts error={msg.error ?? recon.error ?? obligations.error ?? invoices.error ?? payments.error} notice={msg.notice} />

      {view === 'Overview' && (
        <>
          <section className="card space-y-2">
            <h2 className="font-semibold">Reconciliation</h2>
            {r && (r.ok
              ? <p className="text-sm">Every obligation balances against its ledger (R1), receipts against allocations (R2, R3), the books against invoices (R4: difference {formatRupees(r.r4.difference)}) and accruals against final quantities (R5).</p>
              : <ul className="text-sm error">
                  {r.r1_failures.length > 0 && <li>R1 balance vs ledger: {r.r1_failures.length}</li>}
                  {r.r2_failures.length > 0 && <li>R2 payments vs allocations: {r.r2_failures.length}</li>}
                  {r.r3_failures.length > 0 && <li>R3 allocations vs ledger: {r.r3_failures.length}</li>}
                  {r.r4.difference !== '0' && <li>R4 difference: {formatRupees(r.r4.difference)}</li>}
                  {r.r5_failures.length > 0 && <li>R5 accrual vs final quantity: {r.r5_failures.length}</li>}
                </ul>)}
            <p className="text-xs muted">The nightly job raises a high-severity flag for any difference; nothing is corrected automatically.</p>
          </section>
          <section className="card space-y-2">
            <h2 className="font-semibold">Invoices needing a correction document</h2>
            {(corrections.data ?? []).length === 0 && <p className="text-sm muted">None. A re-determined quantity on an invoiced obligation appears here until a credit note or supplementary line documents it.</p>}
            {(corrections.data ?? []).map((c) => {
              const inv = invs.find((i) => i.lines.some((l) => l.obligation_id === c.obligation_id && l.kind === 'primary' && l.status === 'active' && ['issued', 'partially_paid', 'paid'].includes(i.status)));
              const up = BigInt(c.uninvoiced_paise) > 0n;
              return (
                <div key={c.obligation_id} className="flex flex-wrap items-center justify-between gap-2 border-b py-2 text-sm" style={{ borderColor: 'var(--border)' }}>
                  <span>{c.deal_code} ({c.side}) · uninvoiced {formatRupees(c.uninvoiced_paise)} · {inv?.number ?? 'no issued invoice'}</span>
                  {inv && <button className="btn btn-sm" disabled={busy} onClick={async () => {
                    const v = await askForm({ title: up ? 'Add a supplementary line' : 'Issue a credit note', description: `${c.deal_code} (${c.side}) on ${inv.number}`,
                      confirmLabel: up ? 'Add line' : 'Issue credit note', fields: [refField(up ? 'Supplementary invoice reference' : 'Credit note reference'), reasonField()] });
                    if (!v) return;
                    void act(() => post(`/admin/commission/invoices/${inv.id}/${up ? 'supplementary-lines' : 'credit-notes'}`, { obligation_id: c.obligation_id, external_ref: v.ref, reason: v.reason }),
                      up ? 'Supplementary line added.' : 'Credit note issued.');
                  }}>{up ? 'Add supplementary line' : 'Issue credit note'}</button>}
                </div>);
            })}
          </section>
        </>)}

      {view === 'Invoices' && (
        <>
          <section className="card space-y-2">
            <h2 className="font-semibold">Accrued commission to invoice</h2>
            <p className="text-xs muted">Issuing needs the invoicing entity (B26) configured by COSMY Group; until then issue is refused. GST follows the rule&apos;s CA-validated rate.</p>
            {byOrg.length === 0 && <p className="text-sm muted">Nothing accrued and uninvoiced.</p>}
            {byOrg.map((org) => {
              const rows = accrued.filter((o) => o.obligor_org_id === org);
              return (
                <div key={org} className="flex flex-wrap items-center justify-between gap-2 border-b py-2 text-sm" style={{ borderColor: 'var(--border)' }}>
                  <span><strong>{orgName.get(org)}</strong> · {rows.length} obligation{rows.length === 1 ? '' : 's'} · {formatRupees(rows.reduce((s, o) => s + BigInt(o.balance_paise), 0n))}
                    {rows.some((o) => o.dispute_hold) && <Badge tone="danger" className="ml-2">Dispute hold</Badge>}</span>
                  <button className="btn btn-sm" disabled={busy} onClick={() => act(() => post('/admin/commission/invoices', { org_id: org, obligation_ids: rows.filter((o) => !o.dispute_hold).map((o) => o.id) }), 'Draft invoice created.')}>Draft invoice</button>
                </div>);
            })}
          </section>
          <section className="card card-flush">
            <h2 className="panel-title p-5 pb-3">Invoices</h2>
            <div className="overflow-x-auto"><table className="table">
              <thead><tr><th>Number</th><th>Organization</th><th>Date / due</th><th>Total</th><th>Outstanding</th><th>Status</th><th /></tr></thead>
              <tbody>{invs.filter((i) => i.status !== 'discarded').map((i) => (
                <tr key={i.id}>
                  <td className="font-semibold">{i.number ?? 'draft'}<div className="text-xs muted">{i.lines.filter((l) => l.status === 'active').map((l) => l.deal_code).join(', ')}</div></td>
                  <td>{orgName.get(i.org_id) ?? i.org_id.slice(0, 8)}</td>
                  <td>{formatDate(i.invoice_date)}{i.due_date && <div className="text-xs muted">due {formatDate(i.due_date)}{i.overdue && <Badge tone="danger" className="ml-1">Overdue</Badge>}</div>}</td>
                  <td>{formatRupees(i.total_paise)}</td><td>{formatRupees(i.outstanding_paise)}</td>
                  <td><StatusBadge domain="invoice" status={i.status} /></td>
                  <td className="space-x-1 whitespace-nowrap">
                    {i.status === 'draft' && <>
                      <button className="btn btn-sm" disabled={busy} onClick={async () => { const ref = await ask1('Issue this invoice?', refField('Accounting-system invoice reference'), 'Issue invoice'); if (ref) void act(() => post(`/admin/commission/invoices/${i.id}/issue`, { external_ref: ref }), 'Invoice issued; the organization has been notified.'); }}>Issue</button>
                      <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => act(() => post(`/admin/commission/invoices/${i.id}/discard`), 'Draft discarded.')}>Discard</button>
                    </>}
                    {i.status === 'issued' && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={async () => {
                      const v = await askForm({ title: `Propose cancelling ${i.number}?`, confirmLabel: 'Propose cancellation', tone: 'danger',
                        fields: [refField('Cancellation reference (accounting system)'), reasonField()] });
                      if (v) void act(() => post(`/admin/commission/invoices/${i.id}/cancel`, { cancellation_ref: v.ref, reason: v.reason }), proposed);
                    }}>Cancel…</button>}
                  </td>
                </tr>))}</tbody>
            </table></div>
          </section>
          <section className="card card-flush">
            <h2 className="panel-title p-5 pb-3">Applied payments and write-offs</h2>
            <p className="px-5 pb-3 text-xs muted">Reversing one is proposed here and executes only when a checker approves it in Approvals.</p>
            <div className="ds-table-wrap"><table className="table">
              <thead><tr><th>Invoice</th><th>DealPass</th><th>Kind</th><th>Amount</th><th>When</th><th className="relative"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {reversible.length === 0 && <tr><td colSpan={6} className="muted">Nothing applied or written off yet.</td></tr>}
                {reversible.map((x) => (
                  <tr key={x.id}>
                    <td>{x.invoice.number ?? 'draft'}</td><td>{x.line.deal_code ?? '—'} <span className="text-xs muted">({x.line.side})</span></td>
                    <td>{x.type === 'allocation' ? 'Payment applied' : 'Write-off'}<div className="text-xs muted">{x.detail}</div></td>
                    <td>{formatRupees(x.amount)}</td><td>{formatDate(x.at)}</td>
                    <td><button className="btn btn-secondary btn-sm" disabled={busy} onClick={async () => {
                      const reason = await ask1(x.type === 'allocation' ? 'Propose reversing this applied payment?' : 'Propose reversing this write-off?',
                        reasonField('Reversal reason'), 'Propose reversal');
                      if (reason) void act(() => post(x.type === 'allocation' ? `/admin/commission/allocations/${x.id}/reverse` : `/admin/commission/write-offs/${x.id}/reverse`, { reason }), proposed);
                    }}>Reverse…</button></td>
                  </tr>))}
              </tbody>
            </table></div>
          </section>
        </>)}

      {view === 'Rules' && <CommissionRules orgs={[...orgName.entries()]} />}

      {view === 'Payments' && (
        <>
          <form className="card space-y-3" onSubmit={recordPayment}>
            <h2 className="font-semibold">Record a payment received</h2>
            <p className="text-xs muted">From the bank statement. A different Finance user verifies it before it can be applied (§9.10 step 3). Duplicates are refused.</p>
            <div className="grid gap-2 sm:grid-cols-3">
              <select className="input" name="payer" required aria-label="Payer organization">
                {[...orgName.entries()].map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select>
              <input className="input" name="amount" required inputMode="decimal" placeholder="Amount (₹)" aria-label="Amount in rupees" />
              <input className="input" name="received_on" type="date" required defaultValue={today()} aria-label="Received on" />
              <select className="input" name="method" aria-label="Method">{['neft', 'rtgs', 'imps', 'upi', 'cheque', 'other_bank_transfer'].map((m) => <option key={m} value={m}>{m.toUpperCase().replace(/_/g, ' ')}</option>)}</select>
              <input className="input" name="bank_reference" required minLength={3} maxLength={64} placeholder="Bank reference (UTR)" aria-label="Bank reference" />
              <label className="text-xs muted sm:col-span-2">Evidence (bank statement extract or remittance advice: PDF, JPEG, PNG or WebP)
                <input className="input" name="evidence" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" aria-label="Payment evidence" /></label>
              <button className="btn" disabled={busy}>Record payment</button>
            </div>
          </form>
          <section className="card card-flush">
            <h2 className="panel-title p-5 pb-3">Payments</h2>
            <div className="overflow-x-auto"><table className="table">
              <thead><tr><th>Received</th><th>Payer</th><th>Reference</th><th>Amount</th><th>Unapplied</th><th>Status</th><th /></tr></thead>
              <tbody>{(payments.data ?? []).map((p) => (
                <tr key={p.id}>
                  <td>{formatDate(p.received_on)}<div className="text-xs uppercase muted">{p.method}</div></td>
                  <td>{orgName.get(p.payer_org_id) ?? p.payer_org_id.slice(0, 8)}</td><td>{p.bank_reference}</td>
                  <td>{formatRupees(p.amount_paise)}</td><td>{formatRupees(p.unallocated_paise)}</td>
                  <td><StatusBadge domain="payment" status={p.status} /></td>
                  <td className="space-x-1 whitespace-nowrap">
                    {p.evidence_file_id && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => act(async () => {
                      const r = await post(`/admin/files/${p.evidence_file_id}/view`, { reason_code: 'audit', note: 'payment verification' }) as { url: string };
                      window.open(r.url, '_blank', 'noopener');
                    }, 'Evidence opened (the view is logged).')}>Evidence</button>}
                    {p.status === 'recorded' && (p.recorded_by === userId ? <span className="text-xs muted">another user verifies</span> : <>
                      <button className="btn btn-sm" disabled={busy} onClick={() => act(() => post(`/admin/commission/payments/${p.id}/verify`), 'Verified against the bank statement.')}>Verify</button>
                      <button className="btn btn-secondary btn-sm" disabled={busy} onClick={async () => { const reason = await ask1('Reject this payment record?', reasonField('Why is it rejected?'), 'Reject payment'); if (reason) void act(() => post(`/admin/commission/payments/${p.id}/reject`, { reason }), 'Rejected.'); }}>Reject</button>
                    </>)}
                    {p.status === 'verified' && BigInt(p.unallocated_paise) > 0n && <button className="btn btn-sm" disabled={busy} onClick={() => void allocate(p)}>Apply…</button>}
                    {p.status === 'verified' && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={async () => { const reason = await ask1('Propose reversing this payment?', reasonField('Reversal reason (bounce, error)'), 'Propose reversal'); if (reason) void act(() => post(`/admin/commission/payments/${p.id}/reverse`, { reason }), proposed); }}>Reverse…</button>}
                  </td>
                </tr>))}</tbody>
            </table></div>
          </section>
        </>)}

      {view === 'Obligations' && (
        <section className="card card-flush">
          <h2 className="panel-title p-5 pb-3">Commission obligations</h2>
          <p className="px-5 pb-3 text-xs muted">Waivers, write-offs, corrections, reversals and refunds are maker-checker actions; above ₹25,000 cumulative per obligation (B9) a Director approves too.</p>
          <div className="overflow-x-auto"><table className="table">
            <thead><tr><th>DealPass</th><th>Obligor</th><th>Accrued</th><th>Balance</th><th>Status</th><th /></tr></thead>
            <tbody>{obs.filter((o) => o.treatment === 'external').map((o) => (
              <tr key={o.id}>
                <td className="font-semibold">{o.deal_code}<div className="text-xs capitalize muted">{o.side}</div></td>
                <td>{o.obligor}</td><td>{formatRupees(o.accrued_paise)}</td><td>{formatRupees(o.balance_paise)}</td>
                <td><StatusBadge domain="commission" status={o.status} />{o.dispute_hold && <Badge tone="danger" className="ml-1">Dispute hold</Badge>}
                  {o.invoice_correction_required && <Badge tone="warning" className="ml-1">Correction needed</Badge>}</td>
                <td className="space-x-1 whitespace-nowrap">
                  {['accrued', 'due', 'partially_paid'].includes(o.status) && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => obligationAction(o, 'waive')}>Waive…</button>}
                  {['due', 'partially_paid'].includes(o.status) && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => obligationAction(o, 'write-off')}>Write off…</button>}
                  {['accrued', 'due', 'partially_paid', 'paid'].includes(o.status) && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => obligationAction(o, 'correct')}>Correct…</button>}
                  {['accrued', 'due', 'partially_paid', 'paid'].includes(o.status) && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => obligationAction(o, 'reverse')}>Reverse…</button>}
                  {BigInt(o.balance_paise) < 0n && <button className="btn btn-sm" disabled={busy} onClick={() => obligationAction(o, 'credit-refund')}>Refund credit…</button>}
                </td>
              </tr>))}</tbody>
          </table></div>
        </section>)}

      {view === 'Credit refunds' && (
        <section className="card card-flush">
          <h2 className="panel-title p-5 pb-3">Credit refunds</h2>
          <p className="px-5 pb-3 text-xs muted">Approval does not move money: mark a refund paid only after the bank transfer is made. A returned transfer is marked failed and the credit restored.</p>
          <div className="overflow-x-auto"><table className="table">
            <thead><tr><th>Obligation</th><th>Amount</th><th>Status</th><th>Bank reference</th><th /></tr></thead>
            <tbody>{(refunds.data ?? []).map((x) => (
              <tr key={x.id}>
                <td>{obs.find((o) => o.id === x.obligation_id)?.deal_code ?? x.obligation_id.slice(0, 8)}</td>
                <td>{formatRupees(x.amount_paise)}</td><td><StatusBadge domain="credit_refund" status={x.status} /></td>
                <td>{x.bank_reference ?? '—'}{x.paid_on && <div className="text-xs muted">{formatDate(x.paid_on)}</div>}</td>
                <td className="space-x-1 whitespace-nowrap">
                  {x.status === 'approved' && <>
                    <button className="btn btn-sm" disabled={busy} onClick={async () => { const ref = await ask1('Mark this refund paid?', refField('Bank reference of the refund transfer'), 'Mark paid'); if (ref) void act(() => post(`/admin/commission/credit-refunds/${x.id}/mark-paid`, { bank_reference: ref, paid_on: today() }), 'Refund marked paid.'); }}>Mark paid</button>
                    <button className="btn btn-secondary btn-sm" disabled={busy} onClick={async () => { const reason = await ask1('Propose cancelling this refund?', reasonField('Cancellation reason'), 'Propose cancellation'); if (reason) void act(() => post(`/admin/commission/credit-refunds/${x.id}/cancel`, { reason }), proposed); }}>Cancel…</button>
                  </>}
                  {x.status === 'paid' && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={async () => { const reason = await ask1('Mark this refund failed?', reasonField('Why did it fail (returned by the bank)?'), 'Mark failed'); if (reason) void act(() => post(`/admin/commission/credit-refunds/${x.id}/mark-failed`, { reason }), 'Refund marked failed; the credit is restored.'); }}>Mark failed</button>}
                </td>
              </tr>))}</tbody>
          </table></div>
        </section>)}
    </div>
  );
}
