import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { JOB_QUEUES, JOB_SCHEDULES, JobQueue } from '@ucoex/shared';
import { AppModule } from './app.module';
import { AdminActionsService } from './modules/admin/actions/admin-actions.service';
import { FoundingCertificateJob } from './modules/aggregator-onboarding/onboarding.controllers';
import { CollectionsService } from './modules/collections/collections.service';
import { DealFulfilmentService } from './modules/dealpass/deal-fulfilment.service';
import { VerificationService } from './modules/organizations/verification.service';
import { SettlementsService } from './modules/settlements/settlements.service';
import { InventoryService } from './modules/inventory/inventory.service';
import { OffersService } from './modules/marketplace/offers.service';
import { loadConfig } from './platform/config';
import { JobsService } from './platform/jobs.service';
import { MailService } from './platform/mail.service';
import { ReconciliationService } from './modules/commission/reconciliation.service';
import { OverdueLadderService } from './modules/commission/overdue-ladder.service';
import { DisputesService } from './modules/disputes/disputes.service';
import { IntegrityService } from './modules/reporting/integrity.service';
import { AcademyService } from './modules/academy/academy.service';
import { AcademyPaymentsService } from './modules/academy-payments/academy-payments.service';

// Worker process (v3.2 §16.1, §16.9): same codebase as the API, separate start command, no HTTP listener.
async function main(): Promise<void> {
  const log = new Logger('Worker');
  const config = loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule.forRoot(config), { logger: ['log', 'warn', 'error'] });
  app.enableShutdownHooks();
  const boss = await app.get(JobsService).client({ schedule: true });

  const handlers: Record<JobQueue, () => Promise<unknown>> = {
    'admin-action-escalation': () => app.get(AdminActionsService).runEscalation(new Date()),
    'document-expiry-check': () => app.get(VerificationService).runDocumentExpiry(new Date()),
    'founding-certificate-due': () => app.get(FoundingCertificateJob).run(new Date()),
    'collection-confirmation-reminder': () => app.get(CollectionsService).runConfirmationReminders(new Date()),
    'settlement-one-sided-flag': () => app.get(SettlementsService).flagStaleOneSided(new Date()),
    'offer-expiry': () => app.get(OffersService).runExpiry(new Date()),
    'inventory-mass-balance': () => app.get(InventoryService).runMassBalanceCheck(),
    'deal-version-expiry': () => app.get(DealFulfilmentService).runVersionExpiry(new Date()),
    'deal-non-response': () => app.get(DealFulfilmentService).runNonResponse(new Date()),
    'deal-reservation-alert': () => app.get(DealFulfilmentService).runReservationAlert(new Date()),
    'claim-window-close': () => app.get(DealFulfilmentService).runCompletion(new Date()),
    'send-notification-email': () => app.get(MailService).runDelivery(new Date()),
    'commission-reconciliation': async () => {
      const r = await app.get(ReconciliationService).run({ raiseFlags: true });
      return { ok: r.ok, obligations: r.obligations, r1: r.r1_failures.length, r2: r.r2_failures.length, r3: r.r3_failures.length,
        r5: r.r5_failures.length, r4_difference: r.r4.difference };
    },
    'commission-overdue-ladder': () => app.get(OverdueLadderService).run(new Date()),
    'dispute-deadlines': () => app.get(DisputesService).runDeadlines(new Date()),
    'dispute-close': () => app.get(DisputesService).runClose(new Date()),
    'integrity-nightly': () => app.get(IntegrityService).run(),
    'academy-payment-reconcile': () => app.get(AcademyPaymentsService).runReconcile(new Date()),
    'academy-refund-dispatch': () => app.get(AcademyPaymentsService).runRefundDispatch(),
    'academy-attempt-expiry': () => app.get(AcademyService).runAttemptExpiry(new Date()),
  };

  for (const queue of JOB_QUEUES) {
    await boss.work(queue, async () => {
      const r = await handlers[queue]();
      log.log(`${queue}: ${JSON.stringify(r)}`);
    });
    await boss.schedule(queue, JOB_SCHEDULES[queue], {}, { tz: 'Asia/Kolkata' });
  }
  log.log(`Bharat UCO Exchange worker started (APP_ENV=${config.APP_ENV}); queues: ${JOB_QUEUES.join(', ')}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
