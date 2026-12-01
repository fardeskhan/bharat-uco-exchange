import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AuditService } from '../../platform/audit.service';
import { AppError, Errors } from '../../platform/errors';
import { raiseFlag } from '../../platform/flag-writer';
import { PrismaService } from '../../platform/prisma.service';
import type { AppRequest } from '../../platform/request';

/**
 * Academy settlement-report import (v3.2 §8.4 item 5, P1). Finance uploads the gateway's settlement reconciliation report (CSV);
 * every line is matched against the platform's captured payments and processed refunds and stored with its match status.
 * Reconciliation only: no payment, refund or enrollment is changed. Mismatches raise one flag per import for Finance.
 *
 * Column mapping (DEC-RB-7, to be confirmed against a real Razorpay "settlement recon" export before go-live — external verification
 * pending): `entity_id`, `type` (payment | refund | adjustment | …), `amount` (paise), `fee` (paise), `tax` (paise), `settlement_id`,
 * `settled_at` (Unix seconds or ISO date). Other columns are ignored. Header names are matched case-insensitively.
 */
@Injectable()
export class SettlementImportService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  static parseCsv(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]!;
      if (quoted) {
        if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); cell = '';
        if (row.some((c) => c.trim() !== '')) rows.push(row);
        row = [];
      } else cell += ch;
    }
    row.push(cell);
    if (row.some((c) => c.trim() !== '')) rows.push(row);
    return rows;
  }

  async import(userId: string, input: { filename: string; csv: string }, req: AppRequest) {
    const sha = createHash('sha256').update(input.csv, 'utf8').digest('hex');
    if (await this.prisma.academySettlementImport.count({ where: { fileSha256: sha } })) {
      throw new AppError(409, 'ALREADY_IMPORTED', 'This settlement report has already been imported.');
    }
    const rows = SettlementImportService.parseCsv(input.csv.replace(/^﻿/, ''));
    if (rows.length < 2) throw Errors.validation({ csv: 'A header row and at least one line' });
    const header = rows[0]!.map((h) => h.trim().toLowerCase());
    const col = (name: string) => header.indexOf(name);
    for (const required of ['entity_id', 'type', 'amount']) {
      if (col(required) < 0) throw Errors.validation({ csv: `Missing column "${required}" (expected the gateway settlement recon format)` });
    }
    const int = (v: string | undefined, field: string, line: number) => {
      const t = (v ?? '').trim();
      if (t === '') return 0n;
      if (!/^-?\d{1,15}$/.test(t)) throw Errors.validation({ csv: `Line ${line}: ${field} must be an integer amount in paise` });
      return BigInt(t);
    };
    const when = (v: string | undefined) => {
      const t = (v ?? '').trim();
      if (!t) return null;
      const d = /^\d{9,11}$/.test(t) ? new Date(Number(t) * 1000) : new Date(t);
      return Number.isNaN(d.getTime()) ? null : d;
    };
    const lines = rows.slice(1).map((r, i) => {
      const n = i + 1;
      const type = (r[col('type')] ?? '').trim().toLowerCase();
      return { lineNo: n, entityType: ['payment', 'refund', 'adjustment'].includes(type) ? type : 'other', entityId: (r[col('entity_id')] ?? '').trim(),
        amountPaise: int(r[col('amount')], 'amount', n), feePaise: col('fee') >= 0 ? int(r[col('fee')], 'fee', n) : 0n,
        taxPaise: col('tax') >= 0 ? int(r[col('tax')], 'tax', n) : 0n, settlementId: col('settlement_id') >= 0 ? (r[col('settlement_id')] ?? '').trim() || null : null,
        settledAt: col('settled_at') >= 0 ? when(r[col('settled_at')]) : null };
    });
    if (lines.some((l) => !l.entityId || l.entityId.length > 100)) throw Errors.validation({ csv: 'Every line needs an entity_id' });
    if (lines.length > 20000) throw Errors.validation({ csv: 'At most 20,000 lines per import' });

    return this.prisma.$transaction(async (tx) => {
      const importId = crypto.randomUUID();
      let matched = 0;
      let settled = 0n;
      let fees = 0n;
      const out: { id: string; importId: string; lineNo: number; entityType: string; entityId: string; amountPaise: bigint; feePaise: bigint; taxPaise: bigint;
        settlementId: string | null; settledAt: Date | null; matchStatus: string; transactionId: string | null; refundId: string | null; detail: string | null }[] = [];
      for (const l of lines) {
        let status = 'ignored';
        let transactionId: string | null = null;
        let refundId: string | null = null;
        let detail: string | null = null;
        if (l.entityType === 'payment') {
          const t = await tx.coursePaymentTransaction.findUnique({ where: { gatewayPaymentId: l.entityId } });
          if (!t) { status = 'unknown_entity'; detail = 'No captured Academy payment with this gateway id'; } else {
            transactionId = t.id;
            if (['authorized', 'failed'].includes(t.status)) { status = 'not_captured'; detail = `Platform status ${t.status}`; }
            else if (t.amountPaise !== l.amountPaise) { status = 'amount_mismatch'; detail = `Platform ${t.amountPaise} vs settled ${l.amountPaise}`; }
            else if (t.gatewayFeePaise !== null && (t.gatewayFeePaise !== l.feePaise || (t.gatewayTaxPaise ?? 0n) !== l.taxPaise)) {
              status = 'fee_mismatch'; detail = `Platform fee ${t.gatewayFeePaise}+${t.gatewayTaxPaise ?? 0n} vs settled ${l.feePaise}+${l.taxPaise}`;
            } else status = 'matched';
          }
        } else if (l.entityType === 'refund') {
          const r = await tx.coursePaymentRefund.findUnique({ where: { gatewayRefundId: l.entityId } });
          if (!r) { status = 'unknown_entity'; detail = 'No Academy refund with this gateway id'; } else {
            refundId = r.id;
            if (r.status !== 'processed') { status = 'not_processed'; detail = `Platform status ${r.status}`; }
            else if (r.amountPaise !== (l.amountPaise < 0n ? -l.amountPaise : l.amountPaise)) { status = 'amount_mismatch'; detail = `Platform ${r.amountPaise} vs settled ${l.amountPaise}`; }
            else status = 'matched';
          }
        }
        if (status === 'matched') matched++;
        if (l.entityType === 'payment') settled += l.amountPaise;
        if (l.entityType === 'refund') settled -= l.amountPaise < 0n ? -l.amountPaise : l.amountPaise;
        fees += l.feePaise + l.taxPaise;
        out.push({ id: crypto.randomUUID(), importId, ...l, matchStatus: status, transactionId, refundId, detail });
      }
      const mismatched = out.filter((l) => !['matched', 'ignored'].includes(l.matchStatus)).length;
      await tx.academySettlementImport.create({ data: { id: importId, source: 'razorpay_recon_csv', fileSha256: sha, filename: input.filename.slice(0, 200),
        lines: out.length, matched, mismatched, settledPaise: settled, feesPaise: fees, importedBy: userId } });
      await tx.academySettlementLine.createMany({ data: out });
      await this.audit.write(tx, { action: 'academy.settlement_imported', resourceType: 'academy_settlement_import', resourceId: importId,
        after: { lines: out.length, matched, mismatched, sha256: sha } }, req);
      if (mismatched > 0) {
        await raiseFlag(tx, this.audit, { ruleCode: 'academy_settlement_mismatch', severity: 'high', resourceType: 'academy_settlement_import', resourceId: importId,
          orgId: null, details: { mismatched, lines: out.length } }, req);
      }
      return { import_id: importId, lines: out.length, matched, mismatched, settled_paise: settled.toString(), fees_paise: fees.toString(),
        mismatches: out.filter((l) => !['matched', 'ignored'].includes(l.matchStatus)).slice(0, 50)
          .map((l) => ({ line: l.lineNo, type: l.entityType, entity_id: l.entityId, status: l.matchStatus, detail: l.detail })) };
    });
  }

  async list() {
    const rows = await this.prisma.academySettlementImport.findMany({ orderBy: { importedAt: 'desc' }, take: 50 });
    return rows.map((r) => ({ id: r.id, filename: r.filename, lines: r.lines, matched: r.matched, mismatched: r.mismatched,
      settled_paise: r.settledPaise.toString(), fees_paise: r.feesPaise.toString(), imported_at: r.importedAt }));
  }

  async lines(importId: string) {
    const rows = await this.prisma.academySettlementLine.findMany({ where: { importId, matchStatus: { notIn: ['matched', 'ignored'] } }, orderBy: { lineNo: 'asc' }, take: 500 });
    return rows.map((l) => ({ line: l.lineNo, type: l.entityType, entity_id: l.entityId, amount_paise: l.amountPaise.toString(), status: l.matchStatus, detail: l.detail }));
  }
}
