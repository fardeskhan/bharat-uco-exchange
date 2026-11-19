import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, it } from 'vitest';
import { DealFulfilmentService } from '../src/modules/dealpass/deal-fulfilment.service';
import { startApp } from '../test/helpers';

// LOCAL BROWSER-UAT: runs the P-03 receipt-reminder job code against the LOCAL DEV database for one dispatched deal (UAT_DEAL),
// at simulated times 1.5, 2.1, 2.2 and 5.1 days after its dispatch, and writes what happened to UAT_OUT. Synthetic data only;
// refuses to run unless .env says APP_ENV=local with the localhost ucoex database.

function env(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(path.resolve(__dirname, '../../../.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

it('P-03 reminders for one dispatched deal (local UAT)', async () => {
  const e = env();
  const dealId = process.env.UAT_DEAL;
  if (e.APP_ENV !== 'local' || !/@localhost:\d+\/ucoex$/.test(e.DATABASE_URL ?? '') || !process.env.UAT_OUT || !dealId) {
    throw new Error('jobs-uat runs only with APP_ENV=local against the localhost ucoex database, with UAT_OUT and UAT_DEAL set');
  }
  process.env.TEST_RUN_DB = 'ucoex';
  process.env.TEST_DATABASE_OWNER_URL = e.DATABASE_OWNER_URL;
  process.env.TEST_DATABASE_URL = e.DATABASE_URL;
  const ctx = await startApp({ FIELD_ENCRYPTION_KEY: e.FIELD_ENCRYPTION_KEY, IDENTIFIER_HASH_PEPPER: e.IDENTIFIER_HASH_PEPPER });
  try {
    const job = ctx.app.get(DealFulfilmentService);
    const deal = await ctx.owner.dealPass.findUniqueOrThrow({ where: { id: dealId } });
    const day = 86400_000;
    const at = (d: number) => new Date(deal.dispatchedAt!.getTime() + d * day);
    const count = () => ctx.owner.auditLog.count({ where: { action: 'deal.receipt_reminder_sent', resourceId: dealId } });
    const steps: Record<string, unknown>[] = [];
    for (const d of [1.5, 2.1, 2.2, 5.1]) {
      await job.runReceiptReminders(at(d));
      steps.push({ simulated_days_after_dispatch: d, reminders_recorded_for_deal: await count() });
    }
    const after = await ctx.owner.dealPass.findUniqueOrThrow({ where: { id: dealId } });
    const mails = ctx.mail.captured.filter((m) => m.template === 'deal_receipt_reminder' && m.data.deal_code === deal.dealCode);
    const out = { deal_code: deal.dealCode, steps, mails: mails.map((m) => ({ to: m.to, day: m.data.day })),
      deal_after: { status: after.status, confirmation_overdue_at: after.confirmationOverdueAt, dispute_hold: after.disputeHold } };
    fs.writeFileSync(process.env.UAT_OUT, JSON.stringify(out, null, 2));
    expect(steps.map((s) => s.reminders_recorded_for_deal)).toEqual([0, 1, 1, 2]);
  } finally {
    await ctx.close();
  }
}, 120000);
