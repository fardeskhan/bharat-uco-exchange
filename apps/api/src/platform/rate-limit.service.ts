import { Injectable } from '@nestjs/common';
import { Errors } from './errors';
import { PrismaService } from './prisma.service';

// Postgres-backed fixed-window limiter (§14 TM-T13: "kept in a Postgres-backed store for the pilot").
@Injectable()
export class RateLimitService {
  constructor(private readonly prisma: PrismaService) {}

  async hit(key: string, limit: number, windowSeconds = 60): Promise<void> {
    const windowMs = windowSeconds * 1000;
    const windowStart = new Date(Math.floor(Date.now() / windowMs) * windowMs);
    const rows = await this.prisma.$queryRaw<{ count: number }[]>`
      INSERT INTO rate_limit_buckets (key, window_start, count) VALUES (${key}, ${windowStart}, 1)
      ON CONFLICT (key, window_start) DO UPDATE SET count = rate_limit_buckets.count + 1
      RETURNING count`;
    if ((rows[0]?.count ?? 0) > limit) throw Errors.rateLimited();
  }
}
