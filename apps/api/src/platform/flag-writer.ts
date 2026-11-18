import type { Prisma } from '@ucoex/database';
import type { AuditService } from './audit.service';
import type { Tx } from './prisma.service';
import type { AppRequest } from './request';

export interface FlagInput {
  ruleCode: string;
  severity: 'low' | 'medium' | 'high';
  resourceType: string;
  resourceId: string | null;
  orgId: string | null;
  details?: Record<string, unknown>;
}

/**
 * Raise a fraud flag (v3.2 §10.2, §12): information for reviewers, never an automatic decision.
 * Idempotent per (rule, resource) while a flag is open. Lives in platform because every domain module
 * may raise flags (like audit), while handling flags stays in the compliance module.
 */
export async function raiseFlag(tx: Tx, audit: AuditService, f: FlagInput, req?: AppRequest): Promise<string> {
  const open = await tx.fraudFlag.findFirst({ where: { ruleCode: f.ruleCode, resourceType: f.resourceType, resourceId: f.resourceId, status: 'open' } });
  if (open) return open.id;
  const row = await tx.fraudFlag.create({ data: { ruleCode: f.ruleCode, severity: f.severity, resourceType: f.resourceType,
    resourceId: f.resourceId, orgId: f.orgId, details: (f.details ?? {}) as Prisma.InputJsonValue } });
  await audit.write(tx, { action: 'fraud_flag.raised', resourceType: 'fraud_flag', resourceId: row.id,
    after: { rule_code: f.ruleCode, severity: f.severity, resource_type: f.resourceType, resource_id: f.resourceId } }, req);
  return row.id;
}
