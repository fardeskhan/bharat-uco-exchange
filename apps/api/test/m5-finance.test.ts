import { COMMISSION_OBLIGATION_LIFECYCLE, statusChanges } from '@ucoex/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { http, newStaff, reauth, StaffSession, startApp, TestCtx } from './helpers';
import { acceptedDeal, API, B, dispatch, receive, tradeWorld, TradeWorld } from './helpers-deal';

// M5 commission finance (v3.2 §9.8–9.12, §11.15, §11.16, §11.20; financial tests §20.4 and §20.7). Real deals through the API:
// 1,000 kg at ₹60/kg with a synthetic test-only 1% rule (GST 18%, SAC 998599 — synthetic values; the real ones await the CA)
// accrue ₹600 per side; the invoice line is ₹600 + ₹108 GST = ₹708. Every test ends with the R1–R5 reconciliation at zero.

let ctx: TestCtx;
let t: TradeWorld;
let finance2: StaffSession;
let director: StaffSession;
const COMM = 60000n;
const GST = 10800n;

const fin = (s: StaffSession) => ({ Authorization: `Bearer ${s.token}` });
const post = (s: StaffSession, path: string, body: object = {}) => http(ctx).post(`${API}${path}`).set(fin(s)).send(body);
const get = (s: StaffSession, path: string) => http(ctx).get(`${API}${path}`).set(fin(s));

async function approve(actionId: string, who: StaffSession = t.sa) {
  return http(ctx).post(`${API}/admin/actions/${actionId}/approve`).set(fin(who)).send(await reauth(who));
}
async function setSetting(key: string, value: unknown) {
  const cur = await ctx.owner.systemSetting.findUniqueOrThrow({ where: { key } });
  const version = cur.currentVersion + 1;
  await ctx.owner.systemSettingVersion.create({ data: { key, version, value: value as never, effectiveFrom: new Date(Date.now() - 1000), reason: 'synthetic test value' } });
  await ctx.owner.systemSetting.update({ where: { key }, data: { value: value as never, currentVersion: version } });
}
/** A deal dispatched and received at 1,000 kg: both obligations accrued (§9.4). */
async function accrued() {
  const d = await acceptedDeal(ctx, t);
  expect((await dispatch(ctx, t, d.dealId, '1000')).status).toBe(200);
  expect((await receive(ctx, t, d.dealId, '1000')).status).toBe(200);
  const obs = await ctx.owner.commissionObligation.findMany({ where: { dealId: d.dealId } });
  const buyer = obs.find((o) => o.side === 'buyer')!;
  expect([buyer.status, buyer.balancePaise]).toEqual(['accrued', COMM]);
  return { dealId: d.dealId, buyer: buyer.id };
}
async function issuedInvoice(obligationId: string) {
  const d = await post(t.finance, '/admin/commission/invoices', { org_id: t.buyer.id, obligation_ids: [obligationId] });
  expect(d.status).toBe(201);
  const i = await post(t.finance, `/admin/commission/invoices/${d.body.id}/issue`, { external_ref: `SYN-INV-${d.body.id.slice(0, 8)}` });
  expect(i.status).toBe(200);
  return i.body as { id: string; number: string; lines: { id: string }[]; total_paise: string; status: string };
}
async function recordVerified(amount: bigint, ref: string) {
  const p = await post(t.finance, '/admin/commission/payments', { payer_org_id: t.buyer.id, amount_paise: amount.toString(), received_on: '2026-11-30',
    method: 'neft', bank_reference: ref });
  expect(p.status).toBe(201);
  expect((await post(finance2, `/admin/commission/payments/${p.body.id}/verify`)).status).toBe(200);
  return p.body.id as string;
}
async function reconcile() {
  const r = await get(t.finance, '/admin/commission/reconciliation');
  expect(r.status).toBe(200);
  return r.body as { ok: boolean; r1_failures: unknown[]; r2_failures: unknown[]; r3_failures: unknown[]; r5_failures: unknown[]; r4: { difference: string } };
}
async function obligation(id: string) {
  return ctx.owner.commissionObligation.findUniqueOrThrow({ where: { id } });
}

beforeAll(async () => {
  ctx = await startApp();
  t = await tradeWorld(ctx, 'm5', { gst_rate_bps: 1800, sac_code: '998599' });
  finance2 = await newStaff(ctx, ['finance'], 'm5fin2');
  director = await newStaff(ctx, ['director'], 'm5dir');
});

afterAll(async () => {
  await ctx.close();
});

describe('M5 invoices (§9.10, §11.16)', () => {
  it('issue fails closed until COSMY Group configures the invoicing entity (B26); then a gapless number, GST, coverage and "due"', async () => {
    const { buyer } = await accrued();
    const d = await post(t.finance, '/admin/commission/invoices', { org_id: t.buyer.id, obligation_ids: [buyer] });
    expect([d.status, d.body.status, d.body.lines[0].amount_paise, d.body.lines[0].gst_paise]).toEqual([201, 'draft', COMM.toString(), GST.toString()]);
    expect((await obligation(buyer)).status).toBe('invoiced');
    const blocked = await post(t.finance, `/admin/commission/invoices/${d.body.id}/issue`, { external_ref: 'SYN-INV-0001' });
    expect([blocked.status, blocked.body.error.code]).toEqual([422, 'INVOICING_ENTITY_NOT_CONFIGURED']);

    await setSetting('commission_invoicing_entity', { legal_name: 'Synthetic COSMY Invoicing Entity', gstin: '27AAAAA0000A1Z5', pan: 'AAAAA0000A',
      state: 'Maharashtra', address: '1 Synthetic Road, Mumbai' });
    const i = await post(t.finance, `/admin/commission/invoices/${d.body.id}/issue`, { external_ref: 'SYN-INV-0001' });
    expect(i.status).toBe(200);
    expect(i.body).toMatchObject({ status: 'issued', supply_type: 'intra_state', total_paise: (COMM + GST).toString(), outstanding_paise: (COMM + GST).toString() });
    expect(i.body.number).toMatch(/^\d{4}-\d{2}\/\d{5}$/);
    expect((await obligation(buyer)).status).toBe('due');
    const gst = await ctx.owner.commissionLedgerEntry.findMany({ where: { obligationId: buyer, entryType: 'invoice_gst' } });
    expect(gst.map((e) => e.gstPaise)).toEqual([GST]);
    expect(await ctx.owner.commissionEntryCoverage.count({ where: { lineId: i.body.lines[0].id } })).toBe(1);
    // No editing after issue: the database refuses it even for a direct update by the app role.
    await expect(ctx.appDb.commissionInvoice.update({ where: { id: i.body.id }, data: { totalPaise: 1n } })).rejects.toThrow(/INVOICE_GUARD/);
    // The obligor sees it (and a PDF statement); another organization does not.
    const mine = await http(ctx).get(`${API}/commission/invoices/${i.body.id}`).set(B(t));
    expect([mine.status, mine.body.number]).toEqual([200, i.body.number]);
    const pdf = await http(ctx).get(`${API}/commission/invoices/${i.body.id}/pdf`).set(B(t)).buffer(true);
    expect([pdf.status, pdf.headers['content-type'], String(pdf.body).slice(0, 5)]).toEqual([200, 'application/pdf', '%PDF-']);
    const other = await http(ctx).get(`${API}/commission/invoices/${i.body.id}`).set({ Authorization: `Bearer ${t.outsiderOwner.token}`, 'X-Org-Id': t.outsider.id });
    expect(other.status).toBe(404);
    expect((await reconcile()).ok).toBe(true);
  });

  it('an obligation can be on only one active primary line; a draft line can be removed and the draft discarded', async () => {
    const { buyer } = await accrued();
    const d = await post(t.finance, '/admin/commission/invoices', { org_id: t.buyer.id, obligation_ids: [buyer] });
    const dup = await post(t.finance, '/admin/commission/invoices', { org_id: t.buyer.id, obligation_ids: [buyer] });
    expect([dup.status, dup.body.error.code]).toEqual([409, 'OBLIGATION_NOT_ACCRUED']);
    const rm = await post(t.finance, `/admin/commission/invoices/${d.body.id}/remove-line`, { line_id: d.body.lines[0].id });
    expect([rm.status, (await obligation(buyer)).status]).toEqual([200, 'accrued']);
    expect((await post(t.finance, `/admin/commission/invoices/${d.body.id}/discard`)).body.status).toBe('discarded');
  });

  it('numbers stay gapless and unique when two invoices are issued at once', async () => {
    const a = await accrued();
    const b = await accrued();
    const da = await post(t.finance, '/admin/commission/invoices', { org_id: t.buyer.id, obligation_ids: [a.buyer] });
    const db = await post(t.finance, '/admin/commission/invoices', { org_id: t.buyer.id, obligation_ids: [b.buyer] });
    const [ia, ib] = await Promise.all([post(t.finance, `/admin/commission/invoices/${da.body.id}/issue`, { external_ref: 'SYN-INV-A' }),
      post(t.finance, `/admin/commission/invoices/${db.body.id}/issue`, { external_ref: 'SYN-INV-B' })]);
    expect([ia.status, ib.status]).toEqual([200, 200]);
    const nos = [ia.body.invoice_no, ib.body.invoice_no].sort((x, y) => x - y);
    expect(nos[1] - nos[0]).toBe(1);
  });
});

describe('M5 payment evidence upload (§9.9)', () => {
  it('Finance uploads the evidence (verified by magic bytes), records the payment with it; other roles cannot upload; the file view is logged', async () => {
    const body = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('synthetic remittance advice\n%%EOF\n')]);
    const u = await post(t.finance, '/admin/commission/payment-evidence/upload-url', { payer_org_id: t.buyer.id, mime: 'application/pdf', size_bytes: body.length });
    expect(u.status, JSON.stringify(u.body)).toBe(201);
    expect((await fetch(u.body.upload_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: new Uint8Array(body) })).ok).toBe(true);
    expect((await post(t.finance, `/admin/commission/payment-evidence/${u.body.file_id}/complete`)).body.upload_status).toBe('verified');
    const p = await post(t.finance, '/admin/commission/payments', { payer_org_id: t.buyer.id, amount_paise: '1000', received_on: '2026-11-30', method: 'neft',
      bank_reference: `SYN-EVID-${Date.now()}`, evidence_file_id: u.body.file_id });
    expect([p.status, p.body.evidence_file_id]).toEqual([201, u.body.file_id]);
    expect((await post(t.compliance, '/admin/commission/payment-evidence/upload-url', { payer_org_id: t.buyer.id, mime: 'application/pdf', size_bytes: 10 })).status).toBe(403);
    const view = await post(finance2, `/admin/files/${u.body.file_id}/view`, { reason_code: 'audit', note: 'payment verification' });
    expect(view.status).toBe(200);
    expect(await ctx.owner.auditLog.count({ where: { action: 'document.viewed', resourceId: u.body.file_id } })).toBe(1);
    expect((await post(finance2, `/admin/commission/payments/${p.body.id}/reject`, { reason: 'Synthetic test payment' })).status).toBe(200);
  });
});

describe('M5 payments and allocations (§9.9, §9.10 step 3)', () => {
  it('a different user verifies; partial then full allocation with the GST split; R1–R4 hold; receipt PDF', async () => {
    const { buyer } = await accrued();
    const inv = await issuedInvoice(buyer);
    const rec = await post(t.finance, '/admin/commission/payments', { payer_org_id: t.buyer.id, amount_paise: '70800', received_on: '2026-11-30',
      method: 'neft', bank_reference: 'SYNNEFT0001' });
    expect(rec.status).toBe(201);
    const self = await post(t.finance, `/admin/commission/payments/${rec.body.id}/verify`);
    expect([self.status, self.body.error.code]).toEqual([403, 'FORBIDDEN']);
    const dup = await post(t.finance, '/admin/commission/payments', { payer_org_id: t.buyer.id, amount_paise: '70800', received_on: '2026-11-30',
      method: 'neft', bank_reference: 'SYNNEFT0001' });
    expect([dup.status, dup.body.error.code]).toEqual([409, 'DUPLICATE_PAYMENT']);
    expect((await post(t.finance, `/admin/commission/payments/${rec.body.id}/allocate`, { line_id: inv.lines[0].id, amount_paise: '100' })).body.error.code)
      .toBe('PAYMENT_NOT_VERIFIED');
    expect((await post(finance2, `/admin/commission/payments/${rec.body.id}/verify`)).body.status).toBe('verified');

    const half = await post(t.finance, `/admin/commission/payments/${rec.body.id}/allocate`, { line_id: inv.lines[0].id, amount_paise: '35400' });
    expect(half.body).toMatchObject({ commission_paise: '30000', gst_paise: '5400', unallocated_paise: '35400' }); // 60000 : 10800
    expect((await obligation(buyer)).status).toBe('partially_paid');
    expect((await get(t.finance, `/admin/commission/invoices/${inv.id}`)).body.status).toBe('partially_paid');
    const over = await post(t.finance, `/admin/commission/payments/${rec.body.id}/allocate`, { line_id: inv.lines[0].id, amount_paise: '35401' });
    expect(over.body.error.code).toBe('ALLOCATION_EXCEEDS_PAYMENT');
    await post(t.finance, `/admin/commission/payments/${rec.body.id}/allocate`, { line_id: inv.lines[0].id, amount_paise: '35400' });
    const o = await obligation(buyer);
    expect([o.status, o.balancePaise]).toEqual(['paid', 0n]);
    expect((await get(t.finance, `/admin/commission/invoices/${inv.id}`)).body.status).toBe('paid');
    const receipt = await http(ctx).get(`${API}/commission/payments/${rec.body.id}/receipt.pdf`).set(B(t)).buffer(true);
    expect([receipt.status, String(receipt.body).slice(0, 5)]).toEqual([200, '%PDF-']);
    expect(await reconcile()).toMatchObject({ ok: true, r4: { difference: '0' } });
    // Allocations are append-only.
    await expect(ctx.appDb.commissionPaymentAllocation.updateMany({ where: { paymentId: rec.body.id }, data: { amountPaise: 1n } })).rejects.toThrow();
  });

  it('a bounced payment is reversed by maker-checker: every allocation reversed, the invoice and obligation reopen', async () => {
    const { buyer } = await accrued();
    const inv = await issuedInvoice(buyer);
    const pid = await recordVerified(70800n, 'SYNCHQ0002');
    await post(t.finance, `/admin/commission/payments/${pid}/allocate`, { line_id: inv.lines[0].id, amount_paise: '70800' });
    const a = await post(t.finance, `/admin/commission/payments/${pid}/reverse`, { reason: 'Cheque bounced (synthetic)' });
    expect(a.status).toBe(202);
    expect((await obligation(buyer)).status).toBe('paid'); // nothing happens before approval
    const self = await approve(a.body.id, t.finance);
    expect(self.status).not.toBe(200); // the maker cannot approve
    expect((await approve(a.body.id)).status).toBe(200);
    const pay = await ctx.owner.commissionPayment.findUniqueOrThrow({ where: { id: pid } });
    expect([pay.status, pay.unallocatedPaise]).toEqual(['reversed', 0n]);
    const o = await obligation(buyer);
    expect([o.status, o.balancePaise]).toEqual(['due', COMM + GST]);
    expect((await get(t.finance, `/admin/commission/invoices/${inv.id}`)).body.status).toBe('issued');
    expect((await reconcile()).ok).toBe(true);
  });
});

describe('M5 cancellation, waivers, write-offs and refunds (§9.10, §11.15, §11.20, B9)', () => {
  it('cancel: refused with activity; approved cancel releases lines and GST; the reissue gets the next number', async () => {
    const { buyer } = await accrued();
    const paidInv = await issuedInvoice(buyer);
    const pid = await recordVerified(1000n, 'SYNIMPS0003');
    await post(t.finance, `/admin/commission/payments/${pid}/allocate`, { line_id: paidInv.lines[0].id, amount_paise: '1000' });
    const refused = await post(t.finance, `/admin/commission/invoices/${paidInv.id}/cancel`, { cancellation_ref: 'SYN-CN-1', reason: 'Synthetic cancel test' });
    expect([refused.status, refused.body.error.code]).toEqual([409, 'INVOICE_HAS_ACTIVITY']);

    const fresh = await accrued();
    const inv = await issuedInvoice(fresh.buyer);
    const c = await post(t.finance, `/admin/commission/invoices/${inv.id}/cancel`, { cancellation_ref: 'SYN-CANCEL-1', reason: 'Issued to the wrong GSTIN (synthetic)' });
    expect((await approve(c.body.id)).status).toBe(200);
    expect((await get(t.finance, `/admin/commission/invoices/${inv.id}`)).body.status).toBe('cancelled');
    const o = await obligation(fresh.buyer);
    expect([o.status, o.balancePaise, o.activeInvoiceLineId]).toEqual(['accrued', COMM, null]);
    expect(await ctx.owner.commissionLedgerEntry.count({ where: { obligationId: fresh.buyer, entryType: 'invoice_gst_reversal' } })).toBe(1);
    expect((await reconcile()).ok).toBe(true);
    const re = await post(t.finance, '/admin/commission/invoices', { org_id: t.buyer.id, obligation_ids: [fresh.buyer], replaces_invoice_id: inv.id });
    const ri = await post(t.finance, `/admin/commission/invoices/${re.body.id}/issue`, { external_ref: 'SYN-INV-REISSUE' });
    expect([ri.status, ri.body.replaces_invoice_id]).toEqual([200, inv.id]);
    expect((await reconcile()).ok).toBe(true);
  });

  it('a full waiver of an invoiced obligation needs a credit note reference and issues the credit note; status waived', async () => {
    const { buyer } = await accrued();
    await issuedInvoice(buyer);
    const noRef = await post(t.finance, `/admin/commission/obligations/${buyer}/waive`, { amount_paise: COMM.toString(), reason: 'Goodwill (synthetic)' });
    expect(noRef.body.error.code).toBe('CREDIT_NOTE_REF_REQUIRED');
    const w = await post(t.finance, `/admin/commission/obligations/${buyer}/waive`, { amount_paise: COMM.toString(), credit_note_ref: 'SYN-CN-W1',
      reason: 'Goodwill concession (synthetic)' });
    const ok = await approve(w.body.id);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const o = await obligation(buyer);
    expect([o.status, o.balancePaise]).toEqual(['waived', 0n]);
    expect(await ctx.owner.commissionCreditNote.count({ where: { line: { obligationId: buyer } } })).toBe(1);
    expect((await reconcile()).ok).toBe(true);
  });

  it('B9: a waiver above the Director threshold waits for a Director after the checker, then executes', async () => {
    await setSetting('b9_director_threshold_paise', '10000');
    try {
      const { buyer } = await accrued();
      const w = await post(t.finance, `/admin/commission/obligations/${buyer}/waive`, { amount_paise: '20000', reason: 'Partial goodwill (synthetic)' });
      expect((await approve(w.body.id)).status).toBe(200);
      const pending = await ctx.owner.adminAction.findUniqueOrThrow({ where: { id: w.body.id } });
      expect([pending.executedAt, pending.checkerId]).toEqual([null, t.sa.userId]);
      expect((await approve(w.body.id, director)).status).toBe(200);
      const done = await ctx.owner.adminAction.findUniqueOrThrow({ where: { id: w.body.id } });
      expect([done.directorId, done.executedAt !== null]).toEqual([director.userId, true]);
      const o = await obligation(buyer);
      expect([o.status, o.balancePaise]).toEqual(['accrued', COMM - 20000n]);
    } finally {
      await setSetting('b9_director_threshold_paise', '2500000');
    }
    expect((await reconcile()).ok).toBe(true);
  });

  it('write-off clears the receivable on both sides; its reversal reopens it', async () => {
    const { buyer } = await accrued();
    await issuedInvoice(buyer);
    const w = await post(t.finance, `/admin/commission/obligations/${buyer}/write-off`, { accounting_treatment: 'bad_debt_expense',
      gst_treatment: 'per_ca_note', reason: 'Uncollectable (synthetic)' });
    expect((await approve(w.body.id)).status).toBe(200);
    let o = await obligation(buyer);
    expect([o.status, o.balancePaise]).toEqual(['written_off', 0n]);
    expect((await reconcile()).ok).toBe(true);
    const wo = await ctx.owner.commissionLineWriteoff.findFirstOrThrow({ where: { line: { obligationId: buyer }, kind: 'apply' } });
    const r = await post(t.finance, `/admin/commission/write-offs/${wo.id}/reverse`, { reason: 'Late recovery (synthetic)' });
    expect((await approve(r.body.id)).status).toBe(200);
    o = await obligation(buyer);
    expect([o.status, o.balancePaise]).toEqual(['due', COMM + GST]);
    expect((await reconcile()).ok).toBe(true);
  });

  it('a downward correction after payment leaves a credit balance; the refund is approved, paid, then fails — R1 holds throughout', async () => {
    const { buyer } = await accrued();
    const inv = await issuedInvoice(buyer);
    const pid = await recordVerified(70800n, 'SYNRTGS0005');
    await post(t.finance, `/admin/commission/payments/${pid}/allocate`, { line_id: inv.lines[0].id, amount_paise: '70800' });
    const c = await post(t.finance, `/admin/commission/obligations/${buyer}/correct`, { amount_paise: '-10000', document_ref: 'SYN-CN-C1',
      reason: 'Rate applied in error (synthetic)' });
    expect((await approve(c.body.id)).status).toBe(200);
    const credit = -(await obligation(buyer)).balancePaise; // 10000 + 1800 GST
    expect(credit).toBe(11800n);
    expect((await reconcile()).ok).toBe(true);

    const too = await post(t.finance, `/admin/commission/obligations/${buyer}/credit-refund`, { line_id: inv.lines[0].id, amount_paise: '11801',
      payee_bank_verification_ref: 'SYN-BANK-VERIFIED-1', reason: 'Refund the credit (synthetic)' });
    expect(too.body.error.code).toBe('REFUND_EXCEEDS_CREDIT');
    const rq = await post(t.finance, `/admin/commission/obligations/${buyer}/credit-refund`, { line_id: inv.lines[0].id, amount_paise: '11800',
      payee_bank_verification_ref: 'SYN-BANK-VERIFIED-1', reason: 'Refund the credit (synthetic)' });
    expect(rq.status).toBe(202);
    const refundId = rq.body.target_id as string;
    expect((await approve(rq.body.id)).status).toBe(200);
    expect((await obligation(buyer)).balancePaise).toBe(-11800n); // approved but unpaid: nothing moves
    expect((await post(t.finance, `/admin/commission/credit-refunds/${refundId}/mark-paid`, { bank_reference: 'SYNREFUND1', paid_on: '2026-12-01' })).status).toBe(200);
    expect((await obligation(buyer)).balancePaise).toBe(0n);
    expect((await reconcile()).ok).toBe(true);
    expect((await post(t.finance, `/admin/commission/credit-refunds/${refundId}/mark-failed`, { reason: 'Returned by the bank (synthetic)' })).status).toBe(200);
    expect((await obligation(buyer)).balancePaise).toBe(-11800n);
    expect((await reconcile()).ok).toBe(true);
  });

  it('Phase 8: an approved, unpaid credit refund can be cancelled through maker-checker; a paid one cannot', async () => {
    const { buyer } = await accrued();
    const inv = await issuedInvoice(buyer);
    const pid = await recordVerified(70800n, 'SYNRTGS0P8C');
    await post(t.finance, `/admin/commission/payments/${pid}/allocate`, { line_id: inv.lines[0].id, amount_paise: '70800' });
    const c = await post(t.finance, `/admin/commission/obligations/${buyer}/correct`, { amount_paise: '-10000', document_ref: 'SYN-CN-P8',
      reason: 'Rate applied in error (synthetic)' });
    expect((await approve(c.body.id)).status).toBe(200);
    const rq = await post(t.finance, `/admin/commission/obligations/${buyer}/credit-refund`, { line_id: inv.lines[0].id, amount_paise: '11800',
      payee_bank_verification_ref: 'SYN-BANK-VERIFIED-P8', reason: 'Refund the credit (synthetic)' });
    expect((await approve(rq.body.id)).status).toBe(200);
    const refundId = rq.body.target_id as string;
    const cancel = await post(t.finance, `/admin/commission/credit-refunds/${refundId}/cancel`, { reason: 'Payer asked to keep the credit (synthetic)' });
    expect(cancel.status).toBe(202);
    expect((await approve(cancel.body.id)).status).toBe(200);
    expect((await ctx.owner.commissionCreditRefund.findUniqueOrThrow({ where: { id: refundId } })).status).toBe('cancelled');
    expect((await obligation(buyer)).balancePaise).toBe(-11800n); // the credit stays with the payer
    expect((await reconcile()).ok).toBe(true);
    const again = await post(t.finance, `/admin/commission/credit-refunds/${refundId}/cancel`, { reason: 'Second attempt (synthetic)' });
    expect(again.body.error.code).toBe('REFUND_NOT_APPROVED');
  });
});

describe('M5 reversal of a paid obligation (§9.8, §11.15)', () => {
  it('reversing a paid, invoiced obligation issues the credit note, closes it as reversed and leaves a refundable credit', async () => {
    const { buyer } = await accrued();
    const inv = await issuedInvoice(buyer);
    const pid = await recordVerified(70800n, 'SYNNEFT0007');
    await post(t.finance, `/admin/commission/payments/${pid}/allocate`, { line_id: inv.lines[0].id, amount_paise: '70800' });
    expect((await obligation(buyer)).status).toBe('paid');
    const rv = await post(t.finance, `/admin/commission/obligations/${buyer}/reverse`, { credit_note_ref: 'SYN-CN-R1', reason: 'Deal annulled (synthetic)' });
    expect(rv.status).toBe(202);
    const ok = await approve(rv.body.id);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const o = await obligation(buyer);
    expect([o.status, o.balancePaise]).toEqual(['reversed', -(COMM + GST)]);
    expect((await reconcile()).ok).toBe(true);
    const rq = await post(t.finance, `/admin/commission/obligations/${buyer}/credit-refund`, { line_id: inv.lines[0].id, amount_paise: (COMM + GST).toString(),
      payee_bank_verification_ref: 'SYN-BANK-VERIFIED-2', reason: 'Refund after annulment (synthetic)' });
    expect((await approve(rq.body.id)).status).toBe(200);
    await post(t.finance, `/admin/commission/credit-refunds/${rq.body.target_id}/mark-paid`, { bank_reference: 'SYNREFUND2', paid_on: '2026-12-01' });
    expect((await obligation(buyer)).balancePaise).toBe(0n);
    expect((await reconcile()).ok).toBe(true);
  });
});

describe('M5 lifecycle alignment (L-02)', () => {
  it('COMMISSION_OBLIGATION_LIFECYCLE status changes equal the commission_obligation_transition() whitelist (plus the M4 pending → accrued and pending → reversed)', async () => {
    const [{ def }] = await ctx.owner.$queryRawUnsafe<{ def: string }[]>(
      `SELECT pg_get_functiondef('commission_obligation_transition(uuid,text,uuid,boolean)'::regprocedure) AS def`);
    const db = new Set([...def.matchAll(/\('([a-z_]+)', '([a-z_]+)'\)/g)].map((m) => `${m[1]}>${m[2]}`));
    db.add('pending>accrued'); // set by commission_post_entry() on the first accrual (M4)
    db.add('pending>reversed'); // the M4 obligation guard's only app-role change: cancelled before accrual
    expect([...db].sort()).toEqual([...statusChanges(COMMISSION_OBLIGATION_LIFECYCLE)].sort());
  });
});

describe('B8 overdue-commission ladder (§9.10, P1 automation)', () => {
  it('reminders are sent once per stage; restriction stays manual until enabled, then restricts new activity only and is audited', async () => {
    const { OverdueLadderService } = await import('../src/modules/commission/overdue-ladder.service');
    const { MailService } = await import('../src/platform/mail.service');
    const ladder = ctx.app.get(OverdueLadderService);
    const mail = ctx.app.get(MailService);
    const { buyer, dealId } = await accrued();
    const inv = await issuedInvoice(buyer);
    const setDue = async (daysAgo: number) => {
      await ctx.owner.$executeRawUnsafe(`ALTER TABLE commission_invoices DISABLE TRIGGER USER`);
      try {
        // Due dates are calendar days and overdue days are counted in India (IST): set the IST date N days ago, at any hour of the run.
        const istToday = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
        await ctx.owner.commissionInvoice.update({ where: { id: inv.id },
          data: { dueDate: new Date(new Date(`${istToday}T00:00:00Z`).getTime() - daysAgo * 86400_000) } });
      } finally {
        await ctx.owner.$executeRawUnsafe(`ALTER TABLE commission_invoices ENABLE TRIGGER USER`);
      }
    };
    // 16 days overdue on the first run: one reminder (the d15 stage), not three.
    await setDue(16);
    await ladder.run(new Date());
    expect((await ctx.owner.commissionOverdueNotice.findMany({ where: { invoiceId: inv.id } })).map((n) => n.stage)).toEqual(['d15']);
    await ladder.run(new Date()); // idempotent
    expect(await ctx.owner.commissionOverdueNotice.count({ where: { invoiceId: inv.id } })).toBe(1);
    await mail.runDelivery(new Date());
    const owner = mail.lastTo(t.buyerOwner.email.toLowerCase(), 'commission_overdue_reminder');
    expect([owner?.data.invoice_no, owner?.data.days_overdue]).toEqual([inv.number, '16']);
    await expect(ctx.appDb.commissionOverdueNotice.deleteMany({ where: { invoiceId: inv.id } })).rejects.toThrow();

    // Past the B8 day with automatic restriction OFF (seeded): only a candidate flag; the org stays active.
    await setDue(31);
    const off = await ladder.run(new Date());
    expect(off.auto_restriction).toBe(false);
    expect((await ctx.owner.organization.findUniqueOrThrow({ where: { id: t.buyer.id } })).status).toBe('active');
    expect(await ctx.owner.fraudFlag.count({ where: { ruleCode: 'commission_overdue_restriction_candidate', resourceId: t.buyer.id, status: 'open' } })).toBe(1);

    // Enabled (a COSMY decision through a settings change): the org is restricted for NEW offers and deals; the existing deal is untouched.
    const dealBefore = await ctx.owner.dealPass.findUniqueOrThrow({ where: { id: dealId } });
    await setSetting('overdue_auto_restriction_enabled', true);
    try {
      const on = await ladder.run(new Date());
      expect(on.restricted).toBeGreaterThanOrEqual(1);
      expect((await ctx.owner.organization.findUniqueOrThrow({ where: { id: t.buyer.id } })).status).toBe('restricted');
      expect((await ctx.owner.dealPass.findUniqueOrThrow({ where: { id: dealId } })).status).toBe(dealBefore.status);
      expect(await ctx.owner.auditLog.count({ where: { resourceType: 'organization', resourceId: t.buyer.id, actorUserId: null,
        reason: { startsWith: 'B8 automatic restriction' } } })).toBe(1);
      expect(await ctx.owner.fraudFlag.count({ where: { ruleCode: 'commission_overdue_auto_restricted', resourceId: t.buyer.id } })).toBe(1);
      await ladder.run(new Date()); // never twice
      expect(await ctx.owner.commissionOverdueNotice.count({ where: { invoiceId: inv.id, stage: 'restricted' } })).toBe(1);
      await mail.runDelivery(new Date());
      expect(mail.lastTo(t.buyerOwner.email.toLowerCase(), 'commission_overdue_restricted')?.data.invoice_no).toBe(inv.number);
    } finally {
      // Staff reinstate (single step with a reason) and the setting returns to its seeded value for the other tests.
      expect((await post(t.compliance, `/admin/orgs/${t.buyer.id}/reinstate`, { reason: 'Synthetic: test reinstatement after B8 check' })).status).toBe(200);
      await setSetting('overdue_auto_restriction_enabled', false);
      await setDue(-15);
    }
  });
});

describe('M5 controls', () => {
  it('participants cannot reach finance administration; internal obligations are never invoiced (database trigger)', async () => {
    const r = await http(ctx).get(`${API}/admin/commission/invoices`).set(B(t));
    expect([401, 403, 404]).toContain(r.status);
    const { buyer } = await accrued();
    await ctx.owner.$executeRawUnsafe(`ALTER TABLE commission_obligations DISABLE TRIGGER commission_obligations_guard`);
    try {
      await ctx.owner.$executeRawUnsafe(`UPDATE commission_obligations SET treatment = 'internal' WHERE id = '${buyer}'`);
    } finally {
      await ctx.owner.$executeRawUnsafe(`ALTER TABLE commission_obligations ENABLE TRIGGER commission_obligations_guard`);
    }
    const d = await post(t.finance, '/admin/commission/invoices', { org_id: t.buyer.id, obligation_ids: [buyer] });
    expect(d.body.error.code).toBe('INTERNAL_OBLIGATION');
  });
});
