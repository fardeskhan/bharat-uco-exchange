import { Controller, Get, Inject, Res } from '@nestjs/common';
import type { Response } from 'express';
import { APP_CONFIG, AppConfig } from './config';
import { Public } from './decorators';
import { PrismaService } from './prisma.service';

const DB_TIMEOUT_MS = 2000;

/**
 * Health endpoints for the hosting platform's checks.
 * - GET /api/v1/health: liveness (the process answers). Use it as the restart probe.
 * - GET /api/v1/health/ready: readiness. 200 only when the database answers within 2 s; 503 otherwise. Use it to gate traffic
 *   and for deployment verification. It reports the environment and the mail mode, never hosts, credentials or keys.
 * (GET /api/v1/auth/health, the earlier liveness endpoint, is kept for existing checks.)
 */
@Controller('health')
export class HealthController {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig, private readonly prisma: PrismaService) {}

  @Public() @Get()
  live() {
    return { status: 'ok' };
  }

  @Public() @Get('ready')
  async ready(@Res({ passthrough: true }) res: Response) {
    let database: 'ok' | 'unavailable' = 'ok';
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.prisma.$queryRaw`SELECT 1`,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), DB_TIMEOUT_MS); }),
      ]);
    } catch {
      database = 'unavailable';
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (database !== 'ok') res.status(503);
    return { status: database === 'ok' ? 'ready' : 'not_ready', app_env: this.config.APP_ENV,
      checks: { database, mail_mode: this.config.MAIL_MODE } };
  }
}
