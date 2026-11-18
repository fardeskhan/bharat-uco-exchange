import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { JOB_QUEUES, JobQueue } from '@ucoex/shared';
import PgBoss from 'pg-boss';
import { APP_CONFIG, AppConfig } from './config';

/**
 * pg-boss client (v3.2 §16.9). Runs as the restricted app role with migrate=false: the schema and queues are
 * installed by the owner role (database/scripts/install-pgboss.js). The API only enqueues; the worker process
 * (src/worker.ts) also consumes and schedules.
 */
@Injectable()
export class JobsService implements OnModuleDestroy {
  private readonly log = new Logger('Jobs');
  private boss: PgBoss | null = null;
  private starting: Promise<PgBoss> | null = null;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async client(opts: { schedule?: boolean } = {}): Promise<PgBoss> {
    if (this.boss) return this.boss;
    if (!this.starting) {
      const boss = new PgBoss({ connectionString: this.config.DATABASE_URL, schema: 'pgboss', migrate: false,
        schedule: opts.schedule ?? false, supervise: opts.schedule ?? false });
      boss.on('error', (e) => this.log.error(e.message));
      this.starting = boss.start().then(() => (this.boss = boss));
    }
    return this.starting;
  }

  async send(queue: JobQueue, data: object = {}, options: PgBoss.SendOptions = {}): Promise<string | null> {
    if (!(JOB_QUEUES as readonly string[]).includes(queue)) throw new Error(`unknown queue ${queue}`);
    return (await this.client()).send(queue, data, options);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.boss) await this.boss.stop({ graceful: true, wait: true, timeout: 5000 }).catch(() => undefined);
    this.boss = null;
    this.starting = null;
  }
}
