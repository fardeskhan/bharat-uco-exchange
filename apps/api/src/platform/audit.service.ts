import { Injectable } from '@nestjs/common';
import { Prisma } from '@ucoex/database';
import { PrismaService, Tx } from './prisma.service';
import { AppRequest, clientIp } from './request';
import { CryptoService } from './crypto.service';

export interface AuditEntry {
  action: string;
  resourceType: string;
  resourceId?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  actorUserId?: string | null;
  actorOrgId?: string | null;
  actorPlatformRole?: string | null;
  makerCheckerId?: string | null;
}

// Fields never written into before/after (§16.7: sensitive fields are redacted).
const REDACT = new Set(['passwordHash', 'password_hash', 'totpSecretEnc', 'totp_secret_enc', 'panEnc', 'pan_enc',
  'panHash', 'pan_hash', 'refreshHash', 'tokenHash', 'inviteTokenHash', 'password', 'pan']);

function redact(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(redact);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = REDACT.has(k) ? '[redacted]' : redact(v);
    }
    return out;
  }
  return value;
}

/** INSERT-only audit writer (§16.7). Always called inside the same transaction as the change it records. */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService, private readonly crypto: CryptoService) {}

  async write(tx: Tx | PrismaService, entry: AuditEntry, req?: AppRequest): Promise<void> {
    const isStaff = Boolean(req?.staff);
    const ip = req ? clientIp(req) : null;
    await tx.auditLog.create({
      data: {
        action: entry.action,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId ?? null,
        before: (redact(entry.before) ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        after: (redact(entry.after) ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        reason: entry.reason ?? null,
        actorUserId: entry.actorUserId ?? req?.auth?.userId ?? null,
        actorOrgId: entry.actorOrgId ?? req?.org?.orgId ?? null,
        actorPlatformRole: entry.actorPlatformRole ?? req?.staff?.roles.join(',') ?? null,
        requestId: req?.requestId ?? null,
        // Participants: truncated to /24; admins: full IP (§16.7).
        ip: ip && !isStaff ? truncateIp(ip) : ip,
        userAgentHash: req ? this.crypto.uaHash(req.headers['user-agent']) : null,
        makerCheckerId: entry.makerCheckerId ?? null,
      },
    });
  }
}

function truncateIp(ip: string): string {
  const v4 = ip.replace(/^::ffff:/, '');
  const parts = v4.split('.');
  if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  return ip.split(':').slice(0, 3).join(':') + '::/48';
}
