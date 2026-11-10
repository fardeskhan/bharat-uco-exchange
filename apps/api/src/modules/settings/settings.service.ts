import { Injectable } from '@nestjs/common';
import { Prisma } from '@ucoex/database';
import { AuditService } from '../../platform/audit.service';
import { Errors } from '../../platform/errors';
import { PrismaService, Tx } from '../../platform/prisma.service';
import type { AppRequest } from '../../platform/request';
import { SETTINGS_BY_KEY } from './registry';

type Db = Tx | PrismaService;

/**
 * Versioned settings (v3.2 §3.3, AUD-05). A read returns the version in force at the given time:
 * the version with the latest effective_from <= at (ties broken by the higher version number).
 * system_settings holds the most recently approved version as a cache for listing only.
 */
@Injectable()
export class SettingsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async get<T = unknown>(key: string, at: Date = new Date(), db: Db = this.prisma): Promise<T> {
    if (!SETTINGS_BY_KEY.has(key)) throw new Error(`unknown setting ${key}`);
    const row = await db.systemSettingVersion.findFirst({
      where: { key, effectiveFrom: { lte: at } },
      orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }],
    });
    if (!row) throw new Error(`setting ${key} has no version in force at ${at.toISOString()}`);
    return row.value as T;
  }

  async getInt(key: string, at?: Date, db?: Db): Promise<number> {
    const v = await this.get<number>(key, at, db);
    if (!Number.isInteger(v)) throw new Error(`setting ${key} is not an integer`);
    return v;
  }

  async getPaise(key: string, at?: Date, db?: Db): Promise<bigint> {
    return BigInt(await this.get<string>(key, at, db));
  }

  /** Stamping helper (§3.3): the value bound to an object at its creation time. */
  async stamp<T>(key: string, objectCreatedAt: Date, db?: Db): Promise<T> {
    return this.get<T>(key, objectCreatedAt, db);
  }

  async list(at: Date = new Date()) {
    const out: { key: string; value: unknown; version: number; effective_from: Date; source: string; category: string }[] = [];
    for (const def of SETTINGS_BY_KEY.values()) {
      const row = await this.prisma.systemSettingVersion.findFirst({
        where: { key: def.key, effectiveFrom: { lte: at } },
        orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }],
      });
      if (row) out.push({ key: def.key, value: row.value, version: row.version, effective_from: row.effectiveFrom, source: def.source, category: def.category });
    }
    return out;
  }

  async history(key: string) {
    if (!SETTINGS_BY_KEY.has(key)) throw Errors.notFound();
    const rows = await this.prisma.systemSettingVersion.findMany({ where: { key }, orderBy: { version: 'asc' } });
    return rows.map((r) => ({ version: r.version, value: r.value, effective_from: r.effectiveFrom, reason: r.reason,
      maker_id: r.makerId, checker_id: r.checkerId, admin_action_id: r.adminActionId, created_at: r.createdAt }));
  }

  validate(key: string, value: unknown): void {
    const def = SETTINGS_BY_KEY.get(key);
    if (!def) throw Errors.business('UNKNOWN_SETTING', `Unknown setting: ${key}`);
    if (!def.validate(value)) throw Errors.business('INVALID_SETTING_VALUE', `The value for ${key} is not valid.`);
  }

  /** Writes a new version. Called only from the approved setting.change admin action (same transaction). */
  async applyVersion(tx: Tx, input: { key: string; value: unknown; effectiveFrom: Date; reason: string; makerId: string;
    checkerId: string; adminActionId: string }, req?: AppRequest): Promise<number> {
    this.validate(input.key, input.value);
    // Serialise concurrent writers of the same key.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'setting:' + input.key}))`;
    const last = await tx.systemSettingVersion.findFirst({ where: { key: input.key }, orderBy: { version: 'desc' } });
    const version = (last?.version ?? 0) + 1;
    await tx.systemSettingVersion.create({
      data: { key: input.key, version, value: input.value as Prisma.InputJsonValue, effectiveFrom: input.effectiveFrom,
        reason: input.reason, makerId: input.makerId, checkerId: input.checkerId, adminActionId: input.adminActionId },
    });
    await tx.systemSetting.upsert({
      where: { key: input.key },
      create: { key: input.key, value: input.value as Prisma.InputJsonValue, currentVersion: version },
      update: { value: input.value as Prisma.InputJsonValue, currentVersion: version },
    });
    await this.audit.write(tx, { action: 'setting.version_created', resourceType: 'system_setting', resourceId: input.key,
      before: last ? { version: last.version, value: last.value } : null,
      after: { version, value: input.value, effective_from: input.effectiveFrom }, reason: input.reason,
      makerCheckerId: input.adminActionId }, req);
    return version;
  }
}
