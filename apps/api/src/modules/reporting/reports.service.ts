import { Injectable } from '@nestjs/common';
import { Prisma } from '@ucoex/database';
import { AuditService } from '../../platform/audit.service';
import { Errors } from '../../platform/errors';
import { PrismaService } from '../../platform/prisma.service';
import type { AppRequest } from '../../platform/request';
import { ReconciliationService } from '../commission/reconciliation.service';
import { SettingsService } from '../settings/settings.service';

// M7 reports (v3.2 §17 "Reports", P0 = simple tables plus CSV). Every report states its financial category in the header so that
// facilitated deal value (B) is never presented as COSMY revenue (A, C) — M-10. Financial reports (C) need a Finance or Super
// Admin role; the others need `reports:read`. CSV exports are audited (§17 "Export (logged)"). Read-only: no report writes data.

export type Category = 'Operations' | 'Risk' | 'A: COSMY Academy revenue (course fees)' | 'B: facilitated value (not COSMY revenue)'
  | 'C: COSMY commission (revenue on collection)';
export interface Report { name: string; title: string; category: Category; financial: boolean; generated_at: string; params: Record<string, string | null>;
  columns: string[]; rows: Record<string, string | number | null>[]; notes: string[] }

type Row = Record<string, unknown>;
const s = (v: unknown): string | number | null => (v === null || v === undefined ? null : typeof v === 'bigint' ? v.toString()
  : v instanceof Prisma.Decimal ? v.toString() : v instanceof Date ? v.toISOString() : typeof v === 'number' ? v : String(v));
const norm = (rows: Row[]) => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, s(v)])));

export const REPORTS: Record<string, { title: string; category: Category; financial: boolean }> = {
  'verification': { title: 'Organizations registered vs verified, by type and district', category: 'Operations', financial: false },
  'aggregators': { title: 'Aggregators by capability status, and applications by status', category: 'Operations', financial: false },
  'collections': { title: 'Collections: confirmed kg by month, district and aggregator, with dispute rate', category: 'Operations', financial: false },
  'collection-corrections': { title: 'Collection corrections and losses (by aggregator, record, lot, reason)', category: 'Operations', financial: false },
  'inventory-mass-balance': { title: 'Inventory by lot (mass balance), corrections and losses shown separately', category: 'Operations', financial: false },
  'gross-deal-value': { title: 'Gross deal value facilitated — NOT COSMY revenue', category: 'B: facilitated value (not COSMY revenue)', financial: false },
  'disputes': { title: 'Disputes by type, status and ageing', category: 'Risk', financial: false },
  'fraud-flags': { title: 'Fraud flags by rule, severity and status', category: 'Risk', financial: false },
  'commission-receivables': { title: 'Commission receivables by side (buyer / seller)', category: 'C: COSMY commission (revenue on collection)', financial: true },
  'commission-collection': { title: 'Commission collected, outstanding, collection rate and overdue ageing', category: 'C: COSMY commission (revenue on collection)', financial: true },
  'commission-reconciliation': { title: 'Commission reconciliation (R1–R5), unapplied receipts, credit balances and refunds, cancelled invoices, write-offs',
    category: 'C: COSMY commission (revenue on collection)', financial: true },
  'overdue-commission': { title: 'Overdue commission by organization (B8): restriction candidates', category: 'C: COSMY commission (revenue on collection)', financial: true },
  'academy-revenue': { title: 'Academy course fees by course: gross, refunds, chargebacks, gateway fees and net', category: 'A: COSMY Academy revenue (course fees)', financial: true },
  'academy-reconciliation': { title: 'Academy payment reconciliation: refund ledger, access only with verified payment, orders, duplicates, stuck refunds',
    category: 'A: COSMY Academy revenue (course fees)', financial: true },
};

const big = (v: unknown) => BigInt(String(v ?? 0));

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly recon: ReconciliationService,
    private readonly settings: SettingsService) {}

  /** §5.3: `reports:read` for every report; financial ones also need Finance or Super Admin. */
  assertAllowed(name: string, roles: string[]) {
    const def = REPORTS[name];
    if (!def) throw Errors.notFound();
    if (def.financial && !roles.some((r) => r === 'finance' || r === 'super_admin')) throw Errors.forbidden('Financial reports are for Finance and Super Admins.');
  }

  async run(name: string, p: { from?: string; to?: string }): Promise<Report> {
    const def = REPORTS[name];
    if (!def) throw Errors.notFound();
    const from = p.from ? new Date(`${p.from}T00:00:00+05:30`) : new Date('2000-01-01T00:00:00Z');
    const to = p.to ? new Date(`${p.to}T23:59:59.999+05:30`) : new Date('2999-12-31T00:00:00Z');
    const notes: string[] = [];
    let rows: Row[] = [];
    switch (name) {
      case 'verification':
        rows = await this.prisma.$queryRaw<Row[]>`SELECT org_type, COALESCE(district, '—') AS district, count(*)::int AS registered,
          count(*) FILTER (WHERE verification_status = 'verified')::int AS verified,
          count(*) FILTER (WHERE verification_status IN ('pending_review', 'info_requested'))::int AS in_review
          FROM organizations WHERE created_at BETWEEN ${from} AND ${to} GROUP BY org_type, district ORDER BY org_type, district`;
        break;
      case 'aggregators':
        rows = [
          ...(await this.prisma.$queryRaw<Row[]>`SELECT 'capability' AS kind, capability_status AS status, count(*)::int AS n FROM aggregators GROUP BY capability_status`),
          ...(await this.prisma.$queryRaw<Row[]>`SELECT 'application' AS kind, status, count(*)::int AS n FROM aggregator_applications
            WHERE created_at BETWEEN ${from} AND ${to} GROUP BY status`),
        ];
        break;
      case 'collections':
        rows = await this.prisma.$queryRaw<Row[]>`
          WITH cur AS (
            SELECT q.id AS request_id, q.status, q.aggregator_org_id, g.district, to_char(q.confirmed_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') AS month,
                   (SELECT r.qty_kg FROM collection_records r WHERE r.request_id = q.id
                      AND NOT EXISTS (SELECT 1 FROM collection_records x WHERE x.supersedes_id = r.id)
                      AND NOT EXISTS (SELECT 1 FROM collection_record_voids v WHERE v.record_id = r.id) LIMIT 1) AS qty_kg
              FROM collection_requests q JOIN organizations g ON g.id = q.generator_org_id WHERE q.created_at BETWEEN ${from} AND ${to})
          SELECT COALESCE(cur.month, '—') AS month, COALESCE(cur.district, '—') AS district, COALESCE(o.legal_name, '—') AS aggregator,
                 count(*)::int AS requests, count(*) FILTER (WHERE cur.status = 'confirmed')::int AS confirmed,
                 COALESCE(sum(qty_kg) FILTER (WHERE cur.status = 'confirmed'), 0)::numeric(14,3) AS confirmed_kg,
                 count(*) FILTER (WHERE EXISTS (SELECT 1 FROM disputes d WHERE d.subject_type = 'collection' AND d.subject_id = cur.request_id))::int AS disputed,
                 round(100.0 * count(*) FILTER (WHERE EXISTS (SELECT 1 FROM disputes d WHERE d.subject_type = 'collection' AND d.subject_id = cur.request_id))
                   / NULLIF(count(*), 0), 1)::text AS dispute_rate_pct
            FROM cur LEFT JOIN organizations o ON o.id = cur.aggregator_org_id
           GROUP BY cur.month, cur.district, o.legal_name ORDER BY 1 DESC, 2, 3`;
        break;
      case 'collection-corrections':
        rows = [
          ...(await this.prisma.$queryRaw<Row[]>`SELECT 'correction' AS kind, o.legal_name AS aggregator, m.collection_record_id::text AS record_id,
              l.lot_code, m.correction_kind, m.type AS movement, m.qty_kg, m.reason_code, m.dispute_id::text AS dispute_id, m.at
              FROM inventory_movements m JOIN inventory_lots l ON l.id = m.lot_id JOIN organizations o ON o.id = l.org_id
             WHERE m.correction_kind IS NOT NULL AND m.at BETWEEN ${from} AND ${to}`),
          ...(await this.prisma.$queryRaw<Row[]>`SELECT 'loss' AS kind, o.legal_name AS aggregator, c.collection_record_id::text AS record_id,
              l.lot_code, NULL AS correction_kind, NULL AS movement, c.qty_kg, c.reason_code, c.dispute_id::text AS dispute_id, c.at
              FROM collection_losses c JOIN inventory_lots l ON l.id = c.origin_lot_id JOIN organizations o ON o.id = c.aggregator_org_id
             WHERE c.at BETWEEN ${from} AND ${to}`),
          ...(await this.prisma.$queryRaw<Row[]>`SELECT 'void' AS kind, o.legal_name AS aggregator, v.record_id::text AS record_id, NULL AS lot_code,
              NULL AS correction_kind, NULL AS movement, r.qty_kg, 'record_voided' AS reason_code, v.dispute_id::text AS dispute_id, v.at
              FROM collection_record_voids v JOIN collection_records r ON r.id = v.record_id JOIN collection_requests q ON q.id = r.request_id
              LEFT JOIN organizations o ON o.id = q.aggregator_org_id WHERE v.at BETWEEN ${from} AND ${to}`),
        ];
        notes.push('Losses and cross-lot corrections are separate lines, never netted (§10.5).');
        break;
      case 'inventory-mass-balance':
        rows = await this.prisma.$queryRaw<Row[]>`SELECT o.legal_name AS aggregator, l.lot_code, l.status, l.qty_received, l.qty_returned_in,
            l.qty_sold, l.qty_reserved, l.qty_available,
            COALESCE(sum(m.qty_kg) FILTER (WHERE m.type = 'adjust_loss' AND m.correction_kind IS NULL), 0)::numeric(14,3) AS adjust_loss_ordinary,
            COALESCE(sum(m.qty_kg) FILTER (WHERE m.type = 'adjust_gain' AND m.correction_kind IS NULL), 0)::numeric(14,3) AS adjust_gain_ordinary,
            COALESCE(sum(m.qty_kg) FILTER (WHERE m.type = 'adjust_loss' AND m.correction_kind IS NOT NULL), 0)::numeric(14,3) AS correction_loss,
            COALESCE(sum(m.qty_kg) FILTER (WHERE m.type = 'adjust_gain' AND m.correction_kind IS NOT NULL), 0)::numeric(14,3) AS correction_gain,
            (l.qty_received + l.qty_returned_in - l.qty_sold - l.qty_reserved - l.qty_available - l.qty_adjusted)::numeric(14,3) AS imbalance
            FROM inventory_lots l JOIN organizations o ON o.id = l.org_id LEFT JOIN inventory_movements m ON m.lot_id = l.id
           GROUP BY o.legal_name, l.id ORDER BY o.legal_name, l.lot_code`;
        notes.push('imbalance must be 0 on every lot; the nightly mass-balance job flags any other value.');
        break;
      case 'gross-deal-value':
        rows = await this.prisma.$queryRaw<Row[]>`SELECT to_char(COALESCE(d.completed_at, d.quantity_final_at) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') AS month, d.status,
            count(*)::int AS deals, COALESCE(sum(d.final_qty_kg), 0)::numeric(14,3) AS final_kg,
            COALESCE(sum(round(d.final_qty_kg * q.price_paise_per_kg)), 0)::bigint AS gross_value_paise
            FROM deal_passes d JOIN deal_quantity_determinations q ON q.id = d.current_determination_id
           WHERE d.status IN ('quantity_final', 'completed') AND COALESCE(d.completed_at, d.quantity_final_at) BETWEEN ${from} AND ${to}
           GROUP BY 1, d.status ORDER BY 1 DESC, d.status`;
        notes.push('Category B: value traded between participants and settled between them. It is not COSMY Group revenue and is never added to a revenue total (M-10).');
        notes.push('Completed means B27 completion; quantity_final deals are shown on separate lines.');
        break;
      case 'disputes':
        rows = await this.prisma.$queryRaw<Row[]>`SELECT subject_type, category, status,
            count(*)::int AS disputes,
            count(*) FILTER (WHERE now() - created_at <= interval '7 days')::int AS age_0_7d,
            count(*) FILTER (WHERE now() - created_at > interval '7 days' AND now() - created_at <= interval '30 days')::int AS age_8_30d,
            count(*) FILTER (WHERE now() - created_at > interval '30 days')::int AS age_over_30d,
            count(*) FILTER (WHERE sla_breached_at IS NOT NULL)::int AS sla_breached
            FROM disputes WHERE created_at BETWEEN ${from} AND ${to} GROUP BY subject_type, category, status ORDER BY subject_type, category, status`;
        break;
      case 'fraud-flags':
        rows = await this.prisma.$queryRaw<Row[]>`SELECT rule_code, severity, status, count(*)::int AS flags FROM fraud_flags
           WHERE created_at BETWEEN ${from} AND ${to} GROUP BY rule_code, severity, status ORDER BY rule_code, severity, status`;
        break;
      case 'commission-receivables':
        rows = await this.prisma.$queryRaw<Row[]>`SELECT o.side, o.status, count(*)::int AS obligations, sum(o.accrued_paise)::bigint AS accrued_paise,
            sum(o.balance_paise)::bigint AS balance_paise, count(*) FILTER (WHERE o.dispute_hold)::int AS on_hold
            FROM commission_obligations o WHERE o.treatment = 'external' AND o.created_at BETWEEN ${from} AND ${to}
           GROUP BY o.side, o.status ORDER BY o.side, o.status`;
        notes.push('Internal (COSMY-unit) obligations are excluded: they are never invoiced (§9.10).');
        break;
      case 'commission-collection': {
        const issued = await this.prisma.$queryRaw<Row[]>`SELECT
            COALESCE(sum(i.total_paise) FILTER (WHERE i.status IN ('issued', 'partially_paid', 'paid')), 0)::bigint AS invoiced_paise,
            COALESCE((SELECT sum(CASE a.kind WHEN 'apply' THEN a.amount_paise ELSE -a.amount_paise END) FROM commission_payment_allocations a
              WHERE a.at BETWEEN ${from} AND ${to}), 0)::bigint AS collected_paise
            FROM commission_invoices i WHERE i.issued_at BETWEEN ${from} AND ${to}`;
        const ageing = await this.prisma.$queryRaw<Row[]>`
          WITH open AS (SELECT i.id, i.due_date, (SELECT COALESCE(sum(l.amount_paise + l.gst_paise), 0) FROM commission_invoice_lines l
                 WHERE l.invoice_id = i.id AND l.status = 'active') AS total,
                 (SELECT COALESCE(sum(CASE a.kind WHEN 'apply' THEN a.amount_paise ELSE -a.amount_paise END), 0) FROM commission_payment_allocations a
                 WHERE a.invoice_id = i.id) AS paid
                 FROM commission_invoices i WHERE i.status IN ('issued', 'partially_paid'))
          SELECT CASE WHEN due_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date THEN 'not yet due'
                      WHEN (now() AT TIME ZONE 'Asia/Kolkata')::date - due_date <= 15 THEN '1-15 days overdue'
                      WHEN (now() AT TIME ZONE 'Asia/Kolkata')::date - due_date <= 30 THEN '16-30 days overdue'
                      WHEN (now() AT TIME ZONE 'Asia/Kolkata')::date - due_date <= 60 THEN '31-60 days overdue' ELSE 'over 60 days overdue' END AS bucket,
                 count(*)::int AS invoices, sum(total - paid)::bigint AS outstanding_paise FROM open GROUP BY 1 ORDER BY 1`;
        const inv = BigInt(String(issued[0]?.invoiced_paise ?? 0));
        const col = BigInt(String(issued[0]?.collected_paise ?? 0));
        rows = [{ bucket: 'TOTAL (period)', invoices: null, invoiced_paise: inv, collected_paise: col,
          collection_rate_pct: inv > 0n ? (Number((col * 1000n) / inv) / 10).toFixed(1) : null, outstanding_paise: null }, ...ageing];
        notes.push('Commission is COSMY revenue when collected (category C). Amounts include GST as invoiced.');
        break;
      }
      case 'commission-reconciliation': {
        const r = await this.recon.run({ raiseFlags: false });
        const extra = await this.prisma.$queryRaw<Row[]>`SELECT
            (SELECT count(*) FROM commission_invoices WHERE status = 'cancelled' AND cancelled_at BETWEEN ${from} AND ${to})::int AS cancelled_invoices,
            (SELECT COALESCE(sum(amount_paise), 0) FROM commission_line_writeoffs WHERE kind = 'apply' AND at BETWEEN ${from} AND ${to})::bigint AS written_off_paise,
            (SELECT COALESCE(sum(-balance_paise), 0) FROM commission_obligations WHERE balance_paise < 0)::bigint AS credit_balances_paise,
            (SELECT count(*) FROM commission_credit_refunds WHERE status IN ('requested', 'approved'))::int AS refunds_open,
            (SELECT COALESCE(sum(amount_paise), 0) FROM commission_credit_refunds WHERE status = 'paid' AND created_at BETWEEN ${from} AND ${to})::bigint AS refunds_paid_paise`;
        rows = [{ check: 'R1 obligation balance = ledger', failures: r.r1_failures.length }, { check: 'R2 payment = allocations + unapplied', failures: r.r2_failures.length },
          { check: 'R3 one ledger entry per allocation', failures: r.r3_failures.length }, { check: 'R4 ledger vs invoices (difference, paise)', failures: r.r4.difference },
          { check: 'R5 accrual = target on final determination', failures: r.r5_failures.length },
          ...Object.entries(extra[0] ?? {}).map(([k, v]) => ({ check: k, failures: v as string }))];
        notes.push(r.ok ? 'All invariants hold.' : 'Differences found: the nightly job has raised ledger_reconciliation flags.');
        break;
      }
      case 'overdue-commission': {
        const days = await this.settings.getInt('overdue_restriction_days', new Date());
        rows = await this.prisma.$queryRaw<Row[]>`
          WITH open AS (SELECT i.org_id, i.id, i.due_date,
                 (SELECT COALESCE(sum(l.amount_paise + l.gst_paise), 0) FROM commission_invoice_lines l WHERE l.invoice_id = i.id AND l.status = 'active')
               - (SELECT COALESCE(sum(CASE a.kind WHEN 'apply' THEN a.amount_paise ELSE -a.amount_paise END), 0) FROM commission_payment_allocations a WHERE a.invoice_id = i.id) AS outstanding
                 FROM commission_invoices i WHERE i.status IN ('issued', 'partially_paid') AND i.due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date)
          SELECT o.id::text AS org_id, o.legal_name, o.status AS org_status, count(*)::int AS overdue_invoices, sum(open.outstanding)::bigint AS overdue_paise,
                 max((now() AT TIME ZONE 'Asia/Kolkata')::date - open.due_date)::int AS max_days_overdue,
                 (max((now() AT TIME ZONE 'Asia/Kolkata')::date - open.due_date) >= ${days}) AS restriction_candidate
            FROM open JOIN organizations o ON o.id = open.org_id WHERE open.outstanding > 0 GROUP BY o.id ORDER BY max_days_overdue DESC`;
        notes.push(`B8 (RECOMMENDED, CA approval pending): restriction of new offers and deals at ${days} days overdue is applied manually by staff (POST /admin/orgs/{id}/restrict, with a reason); automatic restriction is P1. Existing deals are never affected.`);
        break;
      }
      case 'academy-revenue': {
        // Gross: money captured in the period (captured, later refunded or disputed; never authorized-only or failed). Refunds by the
        // date the gateway processed them; chargebacks lost by the date of the gateway's decision; fees as reported by the gateway.
        const perCourse = await this.prisma.$queryRaw<Row[]>`
          WITH tx AS (SELECT t.*, e.course_id FROM course_payment_transactions t JOIN academy_enrollments e ON e.id = t.enrollment_id),
          gross AS (SELECT course_id, count(*)::int AS payments, sum(amount_paise)::bigint AS gross_paise,
                      COALESCE(sum(amount_paise) FILTER (WHERE is_duplicate), 0)::bigint AS duplicate_paise,
                      sum(COALESCE(gateway_fee_paise, 0) + COALESCE(gateway_tax_paise, 0))::bigint AS gateway_fees_paise
                      FROM tx WHERE status NOT IN ('authorized', 'failed') AND COALESCE(captured_at, created_at) BETWEEN ${from} AND ${to} GROUP BY course_id),
          ref AS (SELECT tx.course_id, count(*)::int AS refunds, sum(r.amount_paise)::bigint AS refunded_paise FROM course_payment_refunds r
                    JOIN tx ON tx.id = r.transaction_id WHERE r.status = 'processed' AND r.processed_at BETWEEN ${from} AND ${to} GROUP BY tx.course_id),
          cb AS (SELECT tx.course_id, sum(tx.amount_paise - COALESCE((SELECT sum(r.amount_paise) FROM course_payment_refunds r
                    WHERE r.transaction_id = tx.id AND r.status = 'processed'), 0))::bigint AS chargeback_lost_paise
                    FROM course_payment_status_events ev JOIN tx ON tx.id = ev.subject_id
                   WHERE ev.subject = 'transaction' AND ev.from_status = 'disputed' AND ev.to_status = 'refunded' AND ev.at BETWEEN ${from} AND ${to} GROUP BY tx.course_id),
          pending AS (SELECT tx.course_id, sum(r.amount_paise)::bigint AS refunds_pending_paise FROM course_payment_refunds r JOIN tx ON tx.id = r.transaction_id
                    WHERE r.status IN ('requested', 'approved', 'processing', 'failed') GROUP BY tx.course_id),
          disputed AS (SELECT course_id, sum(amount_paise)::bigint AS disputed_open_paise FROM tx WHERE status = 'disputed' GROUP BY course_id)
          SELECT c.slug AS course, c.title, COALESCE(g.payments, 0) AS payments, COALESCE(g.gross_paise, 0)::bigint AS gross_paise,
                 COALESCE(g.duplicate_paise, 0)::bigint AS duplicate_paise, COALESCE(r.refunds, 0) AS refunds, COALESCE(r.refunded_paise, 0)::bigint AS refunded_paise,
                 COALESCE(cb.chargeback_lost_paise, 0)::bigint AS chargeback_lost_paise, COALESCE(g.gateway_fees_paise, 0)::bigint AS gateway_fees_paise,
                 COALESCE(p.refunds_pending_paise, 0)::bigint AS refunds_pending_paise, COALESCE(d.disputed_open_paise, 0)::bigint AS disputed_open_paise
            FROM academy_courses c LEFT JOIN gross g ON g.course_id = c.id LEFT JOIN ref r ON r.course_id = c.id LEFT JOIN cb ON cb.course_id = c.id
            LEFT JOIN pending p ON p.course_id = c.id LEFT JOIN disputed d ON d.course_id = c.id
           WHERE g.course_id IS NOT NULL OR r.course_id IS NOT NULL OR cb.course_id IS NOT NULL OR p.course_id IS NOT NULL OR d.course_id IS NOT NULL
           ORDER BY c.slug`;
        const withNet: Row[] = perCourse.map((r) => ({ ...r, net_paise: big(r.gross_paise) - big(r.refunded_paise) - big(r.chargeback_lost_paise) - big(r.gateway_fees_paise) }));
        const sum = (k: string) => withNet.reduce((a, r) => a + big((r as Row)[k]), 0n);
        const total: Row = { course: 'TOTAL', title: null, payments: withNet.reduce((a, r) => a + Number(r.payments ?? 0), 0) };
        for (const k of ['gross_paise', 'duplicate_paise']) total[k] = sum(k);
        total.refunds = withNet.reduce((a, r) => a + Number(r.refunds ?? 0), 0);
        for (const k of ['refunded_paise', 'chargeback_lost_paise', 'gateway_fees_paise', 'refunds_pending_paise', 'disputed_open_paise', 'net_paise']) total[k] = sum(k);
        rows = [...withNet, total];
        notes.push('Category A: Academy course fees are COSMY Group revenue (Academy gateway account), never commission or deal settlement (§7.1).');
        notes.push('net = gross - refunds processed - chargebacks lost - gateway fees (incl. tax on fees). Duplicate payments are inside gross and are owed back until refunded.');
        notes.push('Amounts are as charged, gross of any GST: the GST treatment of training fees is pending CA advice (B11). This is not a tax statement.');
        notes.push('Pending refunds and open chargebacks are shown as at now, not for the period.');
        break;
      }
      case 'academy-reconciliation': {
        const r = await this.prisma.$queryRaw<Row[]>`SELECT
            (SELECT count(*) FROM course_payment_transactions t WHERE t.refunded_amount_paise <> CASE
                 WHEN t.status = 'refunded' AND t.payment_dispute_ref IS NOT NULL AND NOT t.dispute_after_refund THEN t.amount_paise
                 ELSE COALESCE((SELECT sum(x.amount_paise) FROM course_payment_refunds x WHERE x.transaction_id = t.id AND x.status = 'processed'), 0) END)::int AS refund_ledger,
            (SELECT count(*) FROM academy_enrollments e WHERE e.price_paise_snapshot > 0 AND e.status IN ('active', 'completed')
               AND NOT EXISTS (SELECT 1 FROM course_payment_transactions t WHERE t.enrollment_id = e.id AND t.status IN ('captured', 'partially_refunded')
                               AND NOT t.is_duplicate))::int AS access_without_payment,
            (SELECT count(*) FROM course_payment_orders o WHERE o.status = 'paid'
               AND NOT EXISTS (SELECT 1 FROM course_payment_transactions t WHERE t.order_id = o.id AND t.status NOT IN ('authorized', 'failed')))::int AS paid_order_without_capture,
            (SELECT count(*) FROM course_payment_transactions t WHERE t.is_duplicate AND t.refunded_amount_paise < t.amount_paise)::int AS duplicates_unrefunded,
            (SELECT COALESCE(sum(t.amount_paise - t.refunded_amount_paise), 0) FROM course_payment_transactions t
               WHERE t.is_duplicate AND t.refunded_amount_paise < t.amount_paise)::bigint AS duplicates_unrefunded_paise,
            (SELECT count(*) FROM course_payment_refunds x WHERE x.status = 'failed' OR (x.status = 'processing' AND x.processing_at < now() - interval '3 days'))::int AS refunds_stuck,
            (SELECT count(*) FROM course_payment_orders o WHERE o.status = 'mismatch_review')::int AS orders_in_mismatch_review,
            (SELECT count(*) FROM academy_settlement_lines l WHERE l.match_status NOT IN ('matched', 'ignored'))::int AS settlement_exceptions,
            (SELECT count(*) FROM course_payment_transactions t WHERE t.status IN ('captured', 'partially_refunded', 'refunded') AND t.captured_at < now() - interval '7 days'
               AND (SELECT count(*) FROM academy_settlement_imports) > 0
               AND NOT EXISTS (SELECT 1 FROM academy_settlement_lines l WHERE l.entity_type = 'payment' AND l.transaction_id = t.id))::int AS captured_not_settled`;
        const x = r[0] ?? {};
        rows = [
          { check: 'Refund ledger: refunded amount = processed refunds (or the full amount after a lost chargeback)', count: x.refund_ledger, amount_paise: null, ok: Number(x.refund_ledger) === 0 },
          { check: 'Access only with verified payment: paid enrollments in access without a captured payment', count: x.access_without_payment, amount_paise: null, ok: Number(x.access_without_payment) === 0 },
          { check: 'Paid orders without a captured transaction', count: x.paid_order_without_capture, amount_paise: null, ok: Number(x.paid_order_without_capture) === 0 },
          { check: 'Duplicate payments not yet refunded (owed back)', count: x.duplicates_unrefunded, amount_paise: x.duplicates_unrefunded_paise, ok: Number(x.duplicates_unrefunded) === 0 },
          { check: 'Refunds failed, or processing for more than 3 days', count: x.refunds_stuck, amount_paise: null, ok: Number(x.refunds_stuck) === 0 },
          { check: 'Orders in mismatch review (Finance decides by maker-checker)', count: x.orders_in_mismatch_review, amount_paise: null, ok: Number(x.orders_in_mismatch_review) === 0 },
          { check: 'Settlement report lines that did not match a captured payment or processed refund', count: x.settlement_exceptions, amount_paise: null, ok: Number(x.settlement_exceptions) === 0 },
          { check: 'Captured more than 7 days ago but in no imported settlement report (only once a report has been imported)', count: x.captured_not_settled, amount_paise: null,
            ok: Number(x.captured_not_settled) === 0 },
        ];
        notes.push(rows.every((y) => y.ok) ? 'All Academy payment checks hold.' : 'Differences found: review them in Academy > Payments and Refunds.');
        notes.push('As at now (not period-bound). The gateway is the payment record of truth; the reconciliation job re-fetches open orders and refunds.');
        break;
      }
    }
    const out = norm(rows);
    return { name, title: def.title, category: def.category, financial: def.financial, generated_at: new Date().toISOString(),
      params: { from: p.from ?? null, to: p.to ?? null }, columns: out[0] ? Object.keys(out[0]) : [], rows: out, notes };
  }

  /** CSV with the category line first (§17: "each report shows its financial category label in the header"). Export is audited. */
  async csv(name: string, p: { from?: string; to?: string }, userId: string, req: AppRequest): Promise<string> {
    const r = await this.run(name, p);
    await this.audit.write(this.prisma, { action: 'report.exported', resourceType: 'report', resourceId: name, after: { params: r.params, rows: r.rows.length },
      actorUserId: userId }, req);
    return toCsv(r);
  }
}

const cell = (v: unknown) => {
  const t = v === null || v === undefined ? '' : String(v);
  const safe = /^[=+\-@\t\r]/.test(t) ? `'${t}` : t; // CSV injection guard for spreadsheet tools
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
export function toCsv(r: Pick<Report, 'title' | 'category' | 'generated_at' | 'columns' | 'rows' | 'notes'>): string {
  const lines = [`# ${r.title}`, `# Category: ${r.category}`, `# Generated: ${r.generated_at}`, ...r.notes.map((n) => `# ${n}`),
    r.columns.map(cell).join(','), ...r.rows.map((row) => r.columns.map((c) => cell(row[c])).join(','))];
  return `${lines.join('\n')}\n`;
}
