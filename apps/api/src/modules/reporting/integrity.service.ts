import { Injectable } from '@nestjs/common';
import { AuditService } from '../../platform/audit.service';
import { raiseFlag } from '../../platform/flag-writer';
import { PrismaService } from '../../platform/prisma.service';
import { ReconciliationService } from '../commission/reconciliation.service';
import { InventoryService } from '../inventory/inventory.service';

// M7 nightly integrity job (v3.2 §16.9 "integrity-R1-R5-D1-D3-mass-balance", §19.6 launch criterion 5). Reads only; any failure raises a
// high-severity flag and nothing is corrected automatically. The determination invariants are read as follows (§12
// deal_quantity_determinations, §9.4); the database already enforces D1 and D4 by constraints, the job proves them on the data:
//   D1  each deal's determinations form ONE chain: exactly one root, no fork (no two rows supersede the same row).
//   D2  the deal's current_determination_id is the chain tip, and its cached final_qty_kg equals the tip's final quantity.
//   D3  every live (unreversed) accrual on the deal's obligations was posted on the current determination.

@Injectable()
export class IntegrityService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly recon: ReconciliationService,
    private readonly inventory: InventoryService) {}

  async determinationChecks() {
    const d1 = await this.prisma.$queryRaw<{ deal_id: string; roots: number; forks: number }[]>`
      SELECT d.deal_id::text AS deal_id,
             count(*) FILTER (WHERE d.supersedes_id IS NULL)::int AS roots,
             (SELECT count(*) FROM (SELECT supersedes_id FROM deal_quantity_determinations x WHERE x.deal_id = d.deal_id AND x.supersedes_id IS NOT NULL
               GROUP BY supersedes_id HAVING count(*) > 1) f)::int AS forks
        FROM deal_quantity_determinations d GROUP BY d.deal_id
      HAVING count(*) FILTER (WHERE d.supersedes_id IS NULL) <> 1
          OR (SELECT count(*) FROM (SELECT supersedes_id FROM deal_quantity_determinations x WHERE x.deal_id = d.deal_id AND x.supersedes_id IS NOT NULL
               GROUP BY supersedes_id HAVING count(*) > 1) f) > 0`;
    const d2 = await this.prisma.$queryRaw<{ deal_id: string; problem: string }[]>`
      SELECT p.id::text AS deal_id,
             CASE WHEN p.current_determination_id IS NULL THEN 'no current determination'
                  WHEN EXISTS (SELECT 1 FROM deal_quantity_determinations s WHERE s.supersedes_id = p.current_determination_id) THEN 'current is not the tip'
                  ELSE 'cached final quantity differs' END AS problem
        FROM deal_passes p
       WHERE EXISTS (SELECT 1 FROM deal_quantity_determinations q WHERE q.deal_id = p.id)
         AND (p.current_determination_id IS NULL
              OR EXISTS (SELECT 1 FROM deal_quantity_determinations s WHERE s.supersedes_id = p.current_determination_id)
              OR p.final_qty_kg IS DISTINCT FROM (SELECT q.final_qty_kg FROM deal_quantity_determinations q WHERE q.id = p.current_determination_id))`;
    const d3 = await this.prisma.$queryRaw<{ obligation_id: string; entry_id: string }[]>`
      SELECT o.id::text AS obligation_id, a.id::text AS entry_id
        FROM commission_ledger a JOIN commission_obligations o ON o.id = a.obligation_id JOIN deal_passes p ON p.id = o.deal_id
       WHERE a.entry_type = 'accrual' AND NOT EXISTS (SELECT 1 FROM commission_ledger r WHERE r.reverses_entry_id = a.id)
         AND a.determination_id IS DISTINCT FROM p.current_determination_id`;
    return { d1, d2, d3 };
  }

  /** Nightly: R1–R5 (with flags), D1–D3 and mass balance. Returns counts; flags carry the details. */
  async run(): Promise<{ ok: boolean; r: boolean; d1: number; d2: number; d3: number; mass_balance: number }> {
    const r = await this.recon.run({ raiseFlags: true });
    const d = await this.determinationChecks();
    for (const x of d.d1) {
      await this.prisma.$transaction((tx) => raiseFlag(tx, this.audit, { ruleCode: 'determination_integrity', severity: 'high', resourceType: 'deal', resourceId: x.deal_id,
        orgId: null, details: { invariant: 'D1', roots: x.roots, forks: x.forks } }));
    }
    for (const x of d.d2) {
      await this.prisma.$transaction((tx) => raiseFlag(tx, this.audit, { ruleCode: 'determination_integrity', severity: 'high', resourceType: 'deal', resourceId: x.deal_id,
        orgId: null, details: { invariant: 'D2', problem: x.problem } }));
    }
    for (const x of d.d3) {
      await this.prisma.$transaction((tx) => raiseFlag(tx, this.audit, { ruleCode: 'determination_integrity', severity: 'high', resourceType: 'commission_obligation',
        resourceId: x.obligation_id, orgId: null, details: { invariant: 'D3', entry_id: x.entry_id } }));
    }
    const mb = await this.inventory.runMassBalanceCheck();
    const ok = r.ok && d.d1.length === 0 && d.d2.length === 0 && d.d3.length === 0 && mb.violations === 0;
    return { ok, r: r.ok, d1: d.d1.length, d2: d.d2.length, d3: d.d3.length, mass_balance: mb.violations };
  }
}
