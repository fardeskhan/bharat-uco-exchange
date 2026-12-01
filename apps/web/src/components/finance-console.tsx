'use client';
import { FormEvent, useCallback, useState } from 'react';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { formatDate, formatRupees, parseRupees } from '@/lib/format';
import { COMMISSION_STATUS, CREDIT_REFUND_STATUS, INVOICE_STATUS, PAYMENT_STATUS, label } from '@/lib/labels';
import { useLoad } from '@/lib/use-load';
import { KpiCard, Segmented } from './kit';
import { Alerts } from './ui';

// COSMY Group Finance console (v3.2 §9.8–9.12, §13.12): invoicing, payment recording and verification (a different person
// verifies), allocation, and the maker-checker financial actions (cancel, waive, write off, correct, reverse, payment reversal,
// credit refunds). Every amount-changing action is PROPOSED here and executes only when a checker approves it in the
// Approvals tab (Director too above the B9 threshold). Nothing on this screen edits an amount directly (§9.12).

interface Obligation { id: string; deal_code: string | null; side: string; obligor_org_id: string; obligor: string; status: string; treatment: string;
  accrued_paise: string; balance_paise: string; dispute_hold: boolean; invoice_correction_required: boolean }
interface Line { id: string; obligation_id: string; deal_code: string | null; side: string | null; kind: string; status: string; amount_paise: string;
  gst_paise: string; outstanding_paise: string | null }
interface Invoice { id: string; org_id: string; status: string; number: string | null; invoice_date: string | null; due_date: string | null; overdue: boolean;
  total_paise: string; outstanding_paise: string; external_ref: string | null; lines: Line[] }
interface Payment { id: string; payer_org_id: string; amount_paise: string; received_on: string; method: string; bank_reference: string; status: string;
  unallocated_paise: string; recorded_by: string; evidence_file_id?: string | null }
interface Refund { id: string; obligation_id: string; amount_paise: string; status: string; bank_reference: string | null; paid_on: string | null }
interface Recon { ok: boolean; obligations: number; r1_failures: unknown[]; r2_failures: unknown[]; r3_failures: unknown[]; r5_failures: unknown[];
  r4: { difference: string }; unapplied_receipts_paise?: string; corrections_required?: number }
interface Correction { obligation_id: string; deal_code: string | null; side: string; status: string; uninvoiced_paise: string }

const VIEWS = ['Overview', 'Invoices', 'Payments', 'Obligations', 'Credit refunds'] as const;
type View = (typeof VIEWS)[number];
const post = (p: string, body: unknown = {}) => api<Record<string, unknown>>(p, { method: 'POST', body: JSON.stringify(body) });
const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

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
  const ask = (q: string, min = 5) => { const a = window.prompt(q)?.trim() ?? ''; return a.length >= min ? a : ''; };
  const proposed = 'Proposed — it executes when a checker approves it in Approvals.';

  const obs = obligations.data ?? [];
  const invs = invoices.data ?? [];
  const orgName = new Map(obs.map((o) => [o.obligor_org_id, o.obligor]));
  const accrued = obs.filter((o) => o.status === 'accrued' && o.treatment === 'external');
  const byOrg = [...new Set(accrued.map((o) => o.obligor_org_id))];
  const openLines = invs.filter((i) => ['issued', 'partially_paid'].includes(i.status))
    .flatMap((i) => i.lines.filter((l) => l.status === 'active' && BigInt(l.outstanding_paise ?? '0') > 0n).map((l) => ({ ...l, invoice: i })));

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

  function allocate(p: Payment) {
    const choices = openLines.filter((l) => l.invoice.org_id === p.payer_org_id);
    if (choices.length === 0) { setMsg({ error: 'This payer has no open invoice line to apply the payment to.' }); return; }
    const pick = window.prompt(`Apply to which line?\n${choices.map((l, n) => `${n + 1}. ${l.invoice.number} · ${l.deal_code} (${l.side}) · outstanding ${formatRupees(l.outstanding_paise!)}`).join('\n')}`, '1');
    const line = choices[Number(pick) - 1];
    if (!line) return;
    const max = BigInt(line.outstanding_paise!) < BigInt(p.unallocated_paise) ? line.outstanding_paise! : p.unallocated_paise;
    const amount = window.prompt('Amount in rupees', `${BigInt(max) / 100n}.${(BigInt(max) % 100n).toString().padStart(2, '0')}`);
    if (!amount) return;
    void act(() => post(`/admin/commission/payments/${p.id}/allocate`, { line_id: line.id, amount_paise: parseRupees(amount) }), 'Applied to the invoice line.');
  }

  function obligationAction(o: Obligation, kind: 'waive' | 'write-off' | 'correct' | 'reverse' | 'credit-refund') {
    const invoiced = !['pending', 'accrued'].includes(o.status);
    const reason = ask('Reason (at least 5 characters)');
    if (!reason) return;
    try {
      if (kind === 'waive') {
        const amount = window.prompt('Commission to waive, in rupees (excl. GST)');
        if (!amount) return;
        const ref = invoiced ? ask('Credit note reference from the accounting system', 3) : '';
        if (invoiced && !ref) return;
        void act(() => post(`/admin/commission/obligations/${o.id}/waive`, { amount_paise: parseRupees(amount), reason, ...(ref ? { credit_note_ref: ref } : {}) }), proposed);
      } else if (kind === 'write-off') {
        const accounting = window.prompt('Accounting treatment: bad_debt_expense, provision_utilised or other', 'bad_debt_expense') ?? '';
        const gst = window.prompt('GST treatment: output_gst_retained, credit_note_issued or per_ca_note', 'per_ca_note') ?? '';
        void act(() => post(`/admin/commission/obligations/${o.id}/write-off`, { accounting_treatment: accounting.trim(), gst_treatment: gst.trim(), reason }), proposed);
      } else if (kind === 'correct') {
        const amount = window.prompt('Change in commission, in rupees (negative to reduce), e.g. -100.00') ?? '';
        const neg = amount.trim().startsWith('-');
        const paise = parseRupees(amount.trim().replace(/^[-+]/, ''));
        const ref = invoiced ? ask('Credit note or supplementary invoice reference', 3) : '';
        if (invoiced && !ref) return;
        void act(() => post(`/admin/commission/obligations/${o.id}/correct`, { amount_paise: neg ? `-${paise}` : paise, reason, ...(ref ? { document_ref: ref } : {}) }), proposed);
      } else if (kind === 'reverse') {
        const ref = invoiced ? ask('Credit note reference', 3) : '';
        if (invoiced && !ref) return;
        void act(() => post(`/admin/commission/obligations/${o.id}/reverse`, { reason, ...(ref ? { credit_note_ref: ref } : {}) }), proposed);
      } else {
        const line = invs.flatMap((i) => i.lines).find((l) => l.obligation_id === o.id && l.kind === 'primary' && l.status === 'active');
        if (!line) { setMsg({ error: 'The obligation has no invoice line to refund against.' }); return; }
        const amount = window.prompt('Refund amount in rupees', formatRupees(-BigInt(o.balance_paise)).replace(/[₹,-]/g, ''));
        if (!amount) return;
        const bank = ask('Reference of the offline payee bank-account verification', 3);
        if (!bank) return;
        void act(() => post(`/admin/commission/obligations/${o.id}/credit-refund`, { line_id: line.id, amount_paise: parseRupees(amount), payee_bank_verification_ref: bank, reason }), proposed);
      }
    } catch (e) { setMsg({ error: errorMessage(e) }); }
  }

  const r = recon.data;
  return (
    <div className="space-y-6">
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
                  {inv && <button className="btn btn-sm" disabled={busy} onClick={() => {
                    const ref = ask(up ? 'Supplementary invoice reference' : 'Credit note reference', 3); if (!ref) return;
                    const reason = ask('Reason'); if (!reason) return;
                    void act(() => post(`/admin/commission/invoices/${inv.id}/${up ? 'supplementary-lines' : 'credit-notes'}`, { obligation_id: c.obligation_id, external_ref: ref, reason }),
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
                    {rows.some((o) => o.dispute_hold) && <span className="badge badge-red ml-2">hold</span>}</span>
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
                  <td>{formatDate(i.invoice_date)}{i.due_date && <div className="text-xs muted">due {formatDate(i.due_date)}{i.overdue && <span className="badge badge-red ml-1">overdue</span>}</div>}</td>
                  <td>{formatRupees(i.total_paise)}</td><td>{formatRupees(i.outstanding_paise)}</td>
                  <td><span className="badge">{label(INVOICE_STATUS, i.status)}</span></td>
                  <td className="space-x-1 whitespace-nowrap">
                    {i.status === 'draft' && <>
                      <button className="btn btn-sm" disabled={busy} onClick={() => { const ref = ask('Accounting-system invoice reference', 3); if (ref) void act(() => post(`/admin/commission/invoices/${i.id}/issue`, { external_ref: ref }), 'Invoice issued; the organization has been notified.'); }}>Issue</button>
                      <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => act(() => post(`/admin/commission/invoices/${i.id}/discard`), 'Draft discarded.')}>Discard</button>
                    </>}
                    {i.status === 'issued' && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => {
                      const ref = ask('Cancellation reference from the accounting system', 3); if (!ref) return;
                      const reason = ask('Reason'); if (reason) void act(() => post(`/admin/commission/invoices/${i.id}/cancel`, { cancellation_ref: ref, reason }), proposed);
                    }}>Cancel…</button>}
                  </td>
                </tr>))}</tbody>
            </table></div>
          </section>
        </>)}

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
                  <td><span className="badge">{label(PAYMENT_STATUS, p.status)}</span></td>
                  <td className="space-x-1 whitespace-nowrap">
                    {p.evidence_file_id && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => act(async () => {
                      const r = await post(`/admin/files/${p.evidence_file_id}/view`, { reason_code: 'audit', note: 'payment verification' }) as { url: string };
                      window.open(r.url, '_blank', 'noopener');
                    }, 'Evidence opened (the view is logged).')}>Evidence</button>}
                    {p.status === 'recorded' && (p.recorded_by === userId ? <span className="text-xs muted">another user verifies</span> : <>
                      <button className="btn btn-sm" disabled={busy} onClick={() => act(() => post(`/admin/commission/payments/${p.id}/verify`), 'Verified against the bank statement.')}>Verify</button>
                      <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => { const reason = ask('Why is it rejected?'); if (reason) void act(() => post(`/admin/commission/payments/${p.id}/reject`, { reason }), 'Rejected.'); }}>Reject</button>
                    </>)}
                    {p.status === 'verified' && BigInt(p.unallocated_paise) > 0n && <button className="btn btn-sm" disabled={busy} onClick={() => allocate(p)}>Apply…</button>}
                    {p.status === 'verified' && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => { const reason = ask('Reversal reason (bounce, error)'); if (reason) void act(() => post(`/admin/commission/payments/${p.id}/reverse`, { reason }), proposed); }}>Reverse…</button>}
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
                <td><span className="badge">{label(COMMISSION_STATUS, o.status)}</span>{o.dispute_hold && <span className="badge badge-red ml-1">hold</span>}
                  {o.invoice_correction_required && <span className="badge badge-amber ml-1">correction</span>}</td>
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
                <td>{formatRupees(x.amount_paise)}</td><td><span className="badge">{label(CREDIT_REFUND_STATUS, x.status)}</span></td>
                <td>{x.bank_reference ?? '—'}{x.paid_on && <div className="text-xs muted">{formatDate(x.paid_on)}</div>}</td>
                <td className="space-x-1 whitespace-nowrap">
                  {x.status === 'approved' && <>
                    <button className="btn btn-sm" disabled={busy} onClick={() => { const ref = ask('Bank reference of the refund transfer', 3); if (ref) void act(() => post(`/admin/commission/credit-refunds/${x.id}/mark-paid`, { bank_reference: ref, paid_on: today() }), 'Refund marked paid.'); }}>Mark paid</button>
                    <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => { const reason = ask('Cancellation reason'); if (reason) void act(() => post(`/admin/commission/credit-refunds/${x.id}/cancel`, { reason }), proposed); }}>Cancel…</button>
                  </>}
                  {x.status === 'paid' && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => { const reason = ask('Why did it fail (returned by the bank)?'); if (reason) void act(() => post(`/admin/commission/credit-refunds/${x.id}/mark-failed`, { reason }), 'Refund marked failed; the credit is restored.'); }}>Mark failed</button>}
                </td>
              </tr>))}</tbody>
          </table></div>
        </section>)}
    </div>
  );
}
