import { Injectable } from '@nestjs/common';
import type { Prisma } from '@ucoex/database';
import { AuditService } from '../../platform/audit.service';
import { AppError, Errors } from '../../platform/errors';
import { PrismaService, Tx } from '../../platform/prisma.service';
import type { AppRequest } from '../../platform/request';
import { EligibilityService } from '../admin/actions/eligibility.service';

export type Gate = 'G0' | 'G1' | 'G2' | 'G3';

// Required checklist items per gate (v3.2 §3.5). Every item must be marked met with an evidence reference.
export const GATE_ITEMS: Record<Gate, { code: string; text: string }[]> = {
  G0: [
    { code: 'BASELINE_APPROVED', text: 'COSMY Group formally approves the v3.2 baseline, or records amendments' },
    { code: 'G0_DECISIONS', text: 'B1, B5, B6, B7 (rule), B9 (model), B10, B13, B16, B17 (roles), B18, B23, B24, B25, B27 approved' },
    { code: 'P06_P07', text: 'P-06 and P-07 approved' },
    { code: 'CORP02_DRAFT', text: 'CORP-02 conflict-of-interest policy adopted in draft' },
    { code: 'CORP03_ROLES', text: 'CORP-03 decision owner and role holders named' },
    { code: 'CORP04_PROVIDER', text: 'CORP-04 hosting provider shortlisted and verified (Mumbai region, backups, logging, support access, sub-processors)' },
    { code: 'COSMY_AGG_SEPARATION', text: 'COSMY Aggregation separation and conflict exclusions designed' },
    { code: 'TEAM_CAPACITY', text: 'Development team and QA capacity confirmed (B16)' },
  ],
  G1: [
    { code: 'B20_B22', text: 'B20 and B22 approved' },
    { code: 'G1L_PRIVACY', text: 'G1-L privacy and consent documents counsel-approved' },
    { code: 'CORP04_CONTRACT', text: 'CORP-04 hosting contract and data-processing terms signed' },
    { code: 'STAGING_CONTROLS', text: 'Staging has production-grade access controls; purge plan within 7 days of UAT sign-off documented' },
    { code: 'LEAST_PRIVILEGE', text: 'Data access is least-privilege and audited' },
  ],
  G2: [
    { code: 'G2_DECISIONS', text: 'B2, B3, B4, B7 (value), B8, B9 (amount), B14, B15, B17 (names), B19, B26 resolved' },
    { code: 'G2_PARAMETERS', text: 'P-01 to P-05, P-08 to P-12, P-15 to P-17 approved' },
    { code: 'G2L1', text: 'G2-L1 participant agreements signed off by counsel' },
    { code: 'G2L2', text: 'G2-L2 CA sign-off on commission invoicing, GST, internal obligations, obligors without GSTIN' },
    { code: 'G2L3', text: 'G2-L3 CA confirmation of e-way bill treatment' },
    { code: 'CORP01', text: 'CORP-01 entity evidence supplied; COSMY Aggregation treatment confirmed' },
    { code: 'CORP02_FINAL', text: 'CORP-02 final policy in place' },
    { code: 'CORP03_NAMED', text: 'CORP-03 named staff in place' },
    { code: 'MAKER_CHECKER_ACTIVE', text: 'Staff roles and maker-checker assignments active and tested' },
    { code: 'SECURITY_RESTORE', text: 'Security, cross-tenant and integrity tests green; backup restore drill passed' },
    { code: 'ZERO_P0', text: 'Zero open P0 defects' },
    { code: 'UAT_SIGNOFF', text: 'COSMY Group signs UAT and the production go/no-go' },
  ],
  G3: [
    { code: 'G3_DECISIONS', text: 'B11, B12 and B21 resolved' },
    { code: 'P13_P14', text: 'P-13 and P-14 approved' },
    { code: 'G3L1', text: 'G3-L1 Academy terms, refund policy and certificate disclaimer signed by counsel' },
    { code: 'G3L2', text: 'G3-L2 Academy GST treatment confirmed by the CA' },
    { code: 'MERCHANT_WEBHOOK', text: 'Razorpay merchant activation for the selling entity and webhook verification complete' },
    { code: 'TEST_MODE_TESTS', text: 'Test-mode payment, refund, replay, duplicate-webhook and reconciliation tests pass' },
    { code: 'LIVE_TEST_TXN', text: 'Any live test transaction authorised, reconciled and refunded as planned' },
    { code: 'RELEASE_B_SIGNOFF', text: 'COSMY Group signs Release B go-live' },
  ],
};

export interface ChecklistEntry {
  code: string;
  status: 'met';
  evidence_ref: string;
  note?: string;
}

// Roles that must be held by named, active staff before Release A can go live (GATE-01, B17, §5.6).
const RELEASE_A_ROLES = ['compliance', 'finance', 'super_admin', 'independent_reviewer', 'director'];
const B13_DUE_DAYS = 60;

@Injectable()
export class GatesService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService,
              private readonly eligibility: EligibilityService) {}

  async list() {
    const rows = await this.prisma.releaseGateSignoff.findMany({ orderBy: { signedAt: 'asc' } });
    return {
      required_items: GATE_ITEMS,
      signoffs: rows.map((r) => ({ id: r.id, gate: r.gate, signed_by: r.signedBy, signed_at: r.signedAt, checklist: r.checklist,
        evidence_refs: r.evidenceRefs })),
    };
  }

  /**
   * Records COSMY's sign-off of a gate (§3.5, §13.12). Every required item must be marked met with evidence.
   * The record is append-only. Signing G3 sets certificate_due_by on founding exceptions (B13).
   */
  async signoff(gate: Gate, checklist: ChecklistEntry[], evidenceRefs: string[], signedBy: string, req?: AppRequest) {
    const required = GATE_ITEMS[gate];
    const byCode = new Map(checklist.map((c) => [c.code, c]));
    const unknown = checklist.filter((c) => !required.some((r) => r.code === c.code)).map((c) => c.code);
    if (unknown.length) throw Errors.business('UNKNOWN_CHECKLIST_ITEM', 'The checklist contains items that are not part of this gate.', { unknown });
    const missing = required.filter((r) => {
      const e = byCode.get(r.code);
      return !e || e.status !== 'met' || !e.evidence_ref || e.evidence_ref.trim().length < 3;
    }).map((r) => r.code);
    if (missing.length) {
      throw Errors.business('GATE_CHECKLIST_INCOMPLETE', 'Every checklist item must be met and carry an evidence reference.', { missing });
    }
    if (gate !== 'G0') {
      const prev = (['G0', 'G1', 'G2'] as Gate[]).slice(0, ['G1', 'G2', 'G3'].indexOf(gate) + 1);
      for (const g of prev) {
        if (!(await this.isSigned(g))) throw Errors.business('PREVIOUS_GATE_NOT_SIGNED', `${g} must be signed before ${gate}.`);
      }
    }
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.releaseGateSignoff.create({
        data: { gate, checklist: { items: checklist, required: required.map((r) => r.code) } as unknown as Prisma.InputJsonValue,
          signedBy, evidenceRefs },
      });
      await this.audit.write(tx, { action: 'gate.signed', resourceType: 'release_gate_signoff', resourceId: row.id,
        after: { gate, items: checklist.length, evidence_refs: evidenceRefs } }, req);
      let foundingDue: number | undefined;
      if (gate === 'G3') {
        const due = new Date(row.signedAt.getTime() + B13_DUE_DAYS * 86400_000);
        const r = await tx.aggregator.updateMany({ where: { exceptionType: 'founding', certificateDueBy: null }, data: { certificateDueBy: due } });
        foundingDue = r.count;
        await this.audit.write(tx, { action: 'aggregator.certificate_due_set', resourceType: 'aggregator', resourceId: null,
          after: { certificate_due_by: due, founding_exceptions: r.count }, reason: 'B13: G3 signed + 60 days' }, req);
      }
      return { id: row.id, gate, signed_at: row.signedAt, ...(foundingDue !== undefined ? { founding_exceptions_due_set: foundingDue } : {}) };
    });
  }

  async isSigned(gate: Gate, db: Tx | PrismaService = this.prisma): Promise<boolean> {
    return (await db.releaseGateSignoff.count({ where: { gate } })) > 0;
  }

  /**
   * Go-live flags (GATE-01, GATE-02, GATE-03): turning a release on requires the signed gates and their evidence.
   * Checked when the change is proposed and again when it executes.
   */
  async assertGoLiveAllowed(key: string, value: unknown, db: Tx | PrismaService = this.prisma): Promise<void> {
    if (value !== true) return;
    if (key === 'release_a_go_live') {
      for (const g of ['G0', 'G1', 'G2'] as Gate[]) {
        if (!(await this.isSigned(g, db))) throw new AppError(422, 'GATE_NOT_SIGNED', `Release A can't go live: ${g} is not signed.`);
      }
      const g2 = await db.releaseGateSignoff.findFirst({ where: { gate: 'G2' }, orderBy: { signedAt: 'desc' } });
      const items = ((g2?.checklist as { items?: ChecklistEntry[] } | null)?.items ?? []);
      if (!items.some((i) => i.code === 'CORP01' && i.status === 'met' && i.evidence_ref)) {
        throw new AppError(422, 'GATE_EVIDENCE_MISSING', "Release A can't go live: CORP-01 evidence is missing from the G2 sign-off (GATE-03).");
      }
      for (const role of RELEASE_A_ROLES) {
        if ((await this.eligibility.usersWithAnyRole([role], db)).length === 0) {
          throw new AppError(422, 'NAMED_STAFF_MISSING', `Release A can't go live: no active staff member holds the ${role} role.`);
        }
      }
      // GATE-01 / §19.6 item 8: counsel-confirmed verification checklists are active for every participant type (B14/B15).
      for (const orgType of ['generator', 'aggregator', 'buyer']) {
        const c = await db.verificationChecklist.findFirst({ where: { orgType, status: 'active' } });
        if (!c?.counselConfirmedAt) {
          throw new AppError(422, 'CHECKLIST_NOT_CONFIRMED', `Release A can't go live: the active ${orgType} checklist is not counsel-confirmed.`);
        }
      }
    }
    if (key === 'release_b_go_live') {
      for (const g of ['G0', 'G1', 'G2', 'G3'] as Gate[]) {
        if (!(await this.isSigned(g, db))) throw new AppError(422, 'GATE_NOT_SIGNED', `Release B can't go live: ${g} is not signed.`);
      }
      // Counsel-approved terms and live gateway keys are added to this check with Release B (IMPL-09).
    }
  }
}
