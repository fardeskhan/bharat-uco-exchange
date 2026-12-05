import { Injectable, Logger } from '@nestjs/common';
import { ORG_STATUS_LIFECYCLE, transition } from '@ucoex/shared';
import { AuditService } from '../../platform/audit.service';
import { raiseFlag } from '../../platform/flag-writer';
import { MailService } from '../../platform/mail.service';
import { PrismaService, Tx } from '../../platform/prisma.service';
import { SettingsService } from '../settings/settings.service';

const STAGES = [{ stage: 'd15', days: 15 }, { stage: 'd7', days: 7 }, { stage: 'd0', days: 0 }] as const;

interface Overdue { invoice_id: string; org_id: string; fy: string; invoice_no: number; due_date: Date; days_overdue: number; outstanding: bigint }

/**
 * B8 overdue-commission ladder (v3.2 §9.10 "Overdue commission ladder": reminders at D+0, D+7, D+15, then restrict new offers and
 * deals at the B8 day, then suspend after review). Daily job. Each stage is sent once per invoice (a unique row per invoice and
 * stage, written in the same transaction as the outbox e-mails, so a retry never sends twice).
 *
 * Restriction: when `overdue_auto_restriction_enabled` is on (seeded OFF: B8 is RECOMMENDED, CA approval pending), an active org with
 * an invoice at least `overdue_restriction_days` overdue becomes `restricted` through the org lifecycle, audited with actor system,
 * with a high fraud flag for review. Restriction only blocks NEW offers and deals; existing deals are never touched (§9.10 rule 4).
 * Reinstatement stays a staff decision (POST /admin/orgs/{id}/reinstate); suspension after review is maker-checker. With the setting
 * off, candidates are only flagged (medium) for manual action.
 */
@Injectable()
export class OverdueLadderService {
  private readonly log = new Logger('OverdueLadder');

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly mail: MailService,
    private readonly settings: SettingsService) {}

  private async overdue(now: Date): Promise<Overdue[]> {
    return this.prisma.$queryRaw<Overdue[]>`
      WITH open AS (SELECT i.id, i.org_id, i.fy, i.invoice_no, i.due_date,
             (SELECT COALESCE(sum(l.amount_paise + l.gst_paise), 0) FROM commission_invoice_lines l WHERE l.invoice_id = i.id AND l.status = 'active')
           - (SELECT COALESCE(sum(CASE a.kind WHEN 'apply' THEN a.amount_paise ELSE -a.amount_paise END), 0) FROM commission_payment_allocations a WHERE a.invoice_id = i.id) AS outstanding
             FROM commission_invoices i WHERE i.status IN ('issued', 'partially_paid') AND i.due_date IS NOT NULL)
      SELECT id::text AS invoice_id, org_id::text AS org_id, fy, invoice_no, due_date,
             ((${now}::timestamptz AT TIME ZONE 'Asia/Kolkata')::date - due_date)::int AS days_overdue, outstanding::bigint AS outstanding
        FROM open WHERE outstanding > 0 AND due_date <= (${now}::timestamptz AT TIME ZONE 'Asia/Kolkata')::date`;
  }

  private async owners(tx: Tx, orgId: string): Promise<string[]> {
    const role = await tx.role.findFirst({ where: { code: 'org_owner' }, select: { id: true } });
    if (!role) return [];
    const m = await tx.organizationMember.findMany({ where: { orgId, status: 'active', removedAt: null, roleId: role.id }, include: { user: { select: { email: true } } } });
    return [...new Set(m.map((x) => x.user?.email).filter((e): e is string => Boolean(e)))];
  }

  async run(now: Date = new Date()) {
    const restrictionDays = await this.settings.getInt('overdue_restriction_days', now);
    const auto = (await this.settings.get<boolean>('overdue_auto_restriction_enabled', now)) === true;
    const out = { reminders: 0, restricted: 0, candidates: 0 };
    for (const o of await this.overdue(now)) {
      const number = `${o.fy}/${String(o.invoice_no).padStart(5, '0')}`;
      const data = { invoice_no: number, due_date: o.due_date.toISOString().slice(0, 10), days_overdue: String(o.days_overdue),
        outstanding: o.outstanding.toString(), restriction_days: String(restrictionDays) };
      // The highest stage reached that has not been sent yet (a late first run sends one reminder, not three).
      const stage = STAGES.find((s) => o.days_overdue >= s.days);
      if (stage) {
        const sent = await this.prisma.$transaction(async (tx) => {
          if (await tx.commissionOverdueNotice.count({ where: { invoiceId: o.invoice_id, stage: { in: STAGES.filter((s) => s.days >= stage.days).map((s) => s.stage) } } })) return false;
          const to = await this.owners(tx, o.org_id);
          for (const email of to) await this.mail.enqueue(tx, { to: email, template: 'commission_overdue_reminder', data });
          await tx.commissionOverdueNotice.create({ data: { id: crypto.randomUUID(), invoiceId: o.invoice_id, orgId: o.org_id, stage: stage.stage,
            daysOverdue: o.days_overdue, outstandingPaise: o.outstanding, notificationCount: to.length, at: now } });
          await this.audit.write(tx, { action: 'commission.overdue_reminder', resourceType: 'commission_invoice', resourceId: o.invoice_id,
            after: { stage: stage.stage, days_overdue: o.days_overdue, recipients: to.length }, actorUserId: null });
          return true;
        });
        if (sent) out.reminders++;
      }
      if (o.days_overdue < restrictionDays) continue;
      out.candidates++;
      const restricted = await this.prisma.$transaction(async (tx) => {
        if (await tx.commissionOverdueNotice.count({ where: { invoiceId: o.invoice_id, stage: 'restricted' } })) return false;
        await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${o.org_id}::uuid FOR UPDATE`;
        const org = await tx.organization.findUniqueOrThrow({ where: { id: o.org_id } });
        if (!auto || org.status !== 'active') {
          // Manual path: one candidate flag per invoice (the overdue-commission report lists them too).
          await raiseFlag(tx, this.audit, { ruleCode: 'commission_overdue_restriction_candidate', severity: 'medium', resourceType: 'organization', resourceId: o.org_id,
            orgId: o.org_id, details: { invoice_id: o.invoice_id, invoice_no: number, days_overdue: o.days_overdue, auto_restriction_enabled: auto, org_status: org.status } });
          return false;
        }
        const t = transition(ORG_STATUS_LIFECYCLE, org.status as never, 'restrict' as never);
        await tx.organization.update({ where: { id: org.id }, data: { status: t.to } });
        await this.audit.write(tx, { action: t.audit, resourceType: 'organization', resourceId: org.id, before: { status: org.status }, after: { status: t.to },
          reason: `B8 automatic restriction: invoice ${number} ${o.days_overdue} days overdue (threshold ${restrictionDays})`, actorUserId: null });
        const to = await this.owners(tx, o.org_id);
        for (const email of to) await this.mail.enqueue(tx, { to: email, template: 'commission_overdue_restricted', data });
        await tx.commissionOverdueNotice.create({ data: { id: crypto.randomUUID(), invoiceId: o.invoice_id, orgId: o.org_id, stage: 'restricted',
          daysOverdue: o.days_overdue, outstandingPaise: o.outstanding, notificationCount: to.length, at: now } });
        await raiseFlag(tx, this.audit, { ruleCode: 'commission_overdue_auto_restricted', severity: 'high', resourceType: 'organization', resourceId: o.org_id, orgId: o.org_id,
          details: { invoice_id: o.invoice_id, invoice_no: number, days_overdue: o.days_overdue } });
        return true;
      });
      if (restricted) out.restricted++;
    }
    this.log.log(JSON.stringify({ event: 'overdue_ladder.run', ...out, auto_restriction: auto }));
    return { ...out, auto_restriction: auto };
  }
}
