import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { JOB_SCHEDULES } from '@ucoex/shared';
import { AppModule } from './app.module';
import { AdminActionsService } from './modules/admin/actions/admin-actions.service';
import { loadConfig } from './platform/config';
import { JobsService } from './platform/jobs.service';

// Worker process (v3.2 §16.1, §16.9): same codebase as the API, separate start command, no HTTP listener.
async function main(): Promise<void> {
  const log = new Logger('Worker');
  const config = loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule.forRoot(config), { logger: ['log', 'warn', 'error'] });
  app.enableShutdownHooks();
  const boss = await app.get(JobsService).client({ schedule: true });
  const actions = app.get(AdminActionsService);

  await boss.work('admin-action-escalation', async () => {
    const r = await actions.runEscalation(new Date());
    log.log(`admin-action-escalation: ${JSON.stringify(r)}`);
  });
  await boss.schedule('admin-action-escalation', JOB_SCHEDULES['admin-action-escalation'], {}, { tz: 'Asia/Kolkata' });

  log.log(`UCOEX worker started (APP_ENV=${config.APP_ENV})`);
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
