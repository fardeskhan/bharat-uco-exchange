import { Injectable } from '@nestjs/common';
import { CollectionRecord, CollectionRequest, Prisma } from '@ucoex/database';
import { COLLECTION_LIFECYCLE, InvalidTransitionError, gramsToKg, kgToGrams, litresToKg, transition } from '@ucoex/shared';
import { AuditService } from '../../platform/audit.service';
import { AppError, Errors } from '../../platform/errors';
import { MailService } from '../../platform/mail.service';
import { PrismaService, Tx } from '../../platform/prisma.service';
import type { AppRequest, OrgContext } from '../../platform/request';
import { FraudFlagsService } from '../compliance/fraud-flags.service';
import { SettingsService } from '../settings/settings.service';

type CState = (typeof COLLECTION_LIFECYCLE.states)[number];
type CEvent = Parameters<typeof transition>[2];
const ROLE_AGENT = '0195f000-0000-7000-8000-000000000104';
const ROLE_OWNER = '0195f000-0000-7000-8000-000000000101';

export interface RequestInput {
  site_id: string;
  est_qty: string;
  unit: 'kg' | 'l';
  uco_type: string;
  preferred_date: string;
  window?: string;
  instructions?: string;
}

export interface RecordInput {
  qty: string;
  unit: 'kg' | 'l';
  density_source?: 'default_setting' | 'measured';
  density?: string;
  density_ref?: string;
  measurement_method: 'platform_scale' | 'hanging_scale' | 'weighbridge';
  scale_ref?: string;
  scale_stamping_ref?: string;
  quality?: Record<string, unknown>;
  contamination?: boolean;
  lat?: string;
  lng?: string;
  gps_accuracy_m?: number;
  client_submitted_at?: string;
  evidence: { file_id: string; kind: 'scale_photo' | 'container' | 'weighbridge' | 'signature' }[];
}

/** Derived record status (§11.10): pending_confirmation, confirmed, disputed, superseded or voided. */
export type RecordStatus = 'pending_confirmation' | 'confirmed' | 'disputed' | 'superseded' | 'voided';

function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** Collections (v3.2 §4.1, §10.1–§10.4, §11.10, §13.6). Nothing is ever auto-confirmed. */
@Injectable()
export class CollectionsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly settings: SettingsService,
              private readonly flags: FraudFlagsService, private readonly mail: MailService) {}

  // ───────── helpers ─────────

  async lock(tx: Tx, id: string): Promise<CollectionRequest> {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM collection_requests WHERE id = ${id}::uuid FOR UPDATE`;
    if (rows.length === 0) throw Errors.notFound();
    return tx.collectionRequest.findUniqueOrThrow({ where: { id } });
  }

  async move(tx: Tx, r: CollectionRequest, event: CEvent, data: Prisma.CollectionRequestUncheckedUpdateInput, req?: AppRequest, reason?: string | null,
    extraAudit: Record<string, unknown> = {}): Promise<CollectionRequest> {
    let t: { to: CState; audit: string };
    try {
      t = transition(COLLECTION_LIFECYCLE, r.status as CState, event as never);
    } catch (e) {
      if (e instanceof InvalidTransitionError) {
        // Written outside the (about to roll back) transaction so the rejected attempt stays on record (L-01).
        await this.audit.write(this.prisma, { action: 'collection.transition_rejected', resourceType: 'collection_request', resourceId: r.id,
          before: { status: r.status }, reason: String(event) }, req);
        throw new AppError(409, 'INVALID_STATE_TRANSITION', e.message);
      }
      throw e;
    }
    const u = await tx.collectionRequest.update({ where: { id: r.id }, data: { ...data, status: t.to } });
    await this.audit.write(tx, { action: t.audit, resourceType: 'collection_request', resourceId: r.id, before: { status: r.status },
      after: { status: t.to, ...extraAudit }, reason: reason ?? null }, req);
    return u;
  }

  private requireVerifiedActive(ctx: OrgContext) {
    if (ctx.verificationStatus !== 'verified') throw Errors.business('ORG_NOT_VERIFIED', 'Your organization must be verified first.');
    if (ctx.orgStatus !== 'active') throw Errors.business('ORG_NOT_ACTIVE', 'Your organization is not active.');
  }

  /** The caller must be the generator party of this request (404 otherwise — no existence leak). */
  private asGenerator(ctx: OrgContext, r: CollectionRequest) {
    if (r.generatorOrgId !== ctx.orgId) throw Errors.notFound();
  }

  /** The caller must be the routed aggregator; operations also need an approved capability (§11.10 guard). */
  private async asAggregator(tx: Tx | PrismaService, ctx: OrgContext, r: CollectionRequest, requireCapability = true) {
    if (!r.aggregatorOrgId || r.aggregatorOrgId !== ctx.orgId) throw Errors.notFound();
    if (requireCapability) {
      this.requireVerifiedActive(ctx);
      const agg = await tx.aggregator.findUnique({ where: { orgId: ctx.orgId } });
      if (agg?.capabilityStatus !== 'approved') {
        throw Errors.business('CAPABILITY_NOT_APPROVED', 'Your aggregator capability is not approved (SPEC-24).');
      }
    }
  }

  private async isApprovedAggregator(tx: Tx | PrismaService, orgId: string): Promise<boolean> {
    const org = await tx.organization.findUnique({ where: { id: orgId }, include: { aggregator: true } });
    return Boolean(org && org.orgType === 'aggregator' && org.verificationStatus === 'verified' && org.status === 'active'
      && org.aggregator?.capabilityStatus === 'approved');
  }

  /** Which org of the request is the caller acting for? Agents see only requests assigned to them (§5.2). */
  private async visible(ctx: OrgContext, userId: string, r: CollectionRequest): Promise<'generator' | 'aggregator' | 'agent'> {
    if (r.generatorOrgId === ctx.orgId) return 'generator';
    if (r.aggregatorOrgId === ctx.orgId) {
      if (ctx.roleCode !== 'collection_agent') return 'aggregator';
      const mine = await this.prisma.collectionAssignment.count({ where: { requestId: r.id, agentUserId: userId } });
      if (mine) return 'agent';
    }
    throw Errors.notFound();
  }

  view(r: CollectionRequest & { site?: { name: string; address: string; pincode: string; contactName: string | null; contactMobile: string | null } | null },
    as: 'generator' | 'aggregator' | 'agent' | 'staff') {
    const base = {
      id: r.id, status: r.status, preferred_date: r.preferredDate, window: r.window, instructions: r.instructions, uco_type: r.ucoType,
      site: r.site ? { name: r.site.name, address: r.site.address, pincode: r.site.pincode, contact_name: r.site.contactName,
        contact_mobile: r.site.contactMobile } : undefined,
      confirmation_overdue: Boolean(r.confirmationOverdueAt),
    };
    if (as === 'agent') return base; // minimum details for the job (§5.2)
    return { ...base, generator_org_id: r.generatorOrgId, aggregator_org_id: r.aggregatorOrgId, est_qty: r.estQty.toFixed(3), unit: r.unit,
      est_qty_kg: r.estQtyKg.toFixed(3), confirmed_at: r.confirmedAt, claim_window_ends_at: r.claimWindowEndsAt, cancelled_reason: r.cancelledReason,
      created_at: r.createdAt };
  }

  recordStatus(rec: CollectionRecord & { confirmations: { party: string; decision: string }[]; supersededBy?: { id: string } | null;
    void?: { id: string } | null }): RecordStatus {
    if (rec.void) return 'voided';
    if (rec.supersededBy) return 'superseded';
    if (rec.confirmations.some((c) => c.decision === 'dispute')) return 'disputed';
    if (rec.confirmations.some((c) => c.party === 'generator' && c.decision === 'confirm')) return 'confirmed';
    return 'pending_confirmation';
  }

  recordView(rec: Awaited<ReturnType<CollectionsService['loadRecord']>>) {
    return {
      id: rec.id, request_id: rec.requestId, status: this.recordStatus(rec), qty_kg: rec.qtyKg.toFixed(3), qty_l: rec.qtyL?.toFixed(3) ?? null,
      density: rec.density?.toFixed(3) ?? null, density_source: rec.densitySource, measurement_method: rec.measurementMethod,
      scale_ref: rec.scaleRef, quality: rec.quality, contamination: rec.contamination, lat: rec.lat?.toString() ?? null, lng: rec.lng?.toString() ?? null,
      gps_accuracy_m: rec.gpsAccuracyM, server_received_at: rec.serverReceivedAt, agent_user_id: rec.agentUserId,
      supersedes_id: rec.supersedesId, supersede_reason: rec.supersedeReason, correction_kind: rec.correctionKind,
      aggregator_reviewed: rec.confirmations.some((c) => c.party === 'aggregator' && c.decision === 'confirm'),
      evidence: rec.evidence.map((e) => ({ file_id: e.fileId, kind: e.kind })),
    };
  }

  async loadRecord(db: Tx | PrismaService, requestId: string, recordId: string) {
    const rec = await db.collectionRecord.findFirst({ where: { id: recordId, requestId },
      include: { confirmations: true, supersededBy: { select: { id: true } }, void: { select: { id: true } }, evidence: true } });
    if (!rec) throw Errors.notFound();
    return rec;
  }

  // ───────── requests ─────────

  async create(ctx: OrgContext, userId: string, input: RequestInput, req: AppRequest) {
    if (ctx.orgType !== 'generator') throw Errors.business('ORG_TYPE_MISMATCH', 'Only generator organizations request collections.');
    this.requireVerifiedActive(ctx); // F-02
    const site = await this.prisma.site.findFirst({ where: { id: input.site_id, orgId: ctx.orgId, archivedAt: null } });
    if (!site) throw Errors.notFound();
    const now = new Date();
    const density = input.unit === 'l' ? await this.settings.get<string>('density_kg_per_l', now) : null;
    const estKg = input.unit === 'l' ? litresToKg(input.est_qty, density!) : gramsToKg(kgToGrams(input.est_qty));
    const maxKg = await this.settings.getInt('collection_max_kg', now);
    if (kgToGrams(estKg) <= 0n || kgToGrams(estKg) > BigInt(maxKg) * 1000n) {
      throw Errors.business('QUANTITY_OUT_OF_RANGE', `The estimate must be more than 0 and at most ${maxKg} kg (P-11).`);
    }
    return this.prisma.$transaction(async (tx) => {
      const route = site.assignedAggregatorOrgId && (await this.isApprovedAggregator(tx, site.assignedAggregatorOrgId))
        ? site.assignedAggregatorOrgId : null;
      const r = await tx.collectionRequest.create({ data: { generatorOrgId: ctx.orgId, siteId: site.id, estQty: new Prisma.Decimal(input.est_qty),
        unit: input.unit, estQtyKg: new Prisma.Decimal(estKg), densityKgPerL: density ? new Prisma.Decimal(density) : null, ucoType: input.uco_type,
        preferredDate: new Date(input.preferred_date), window: input.window ?? null, instructions: input.instructions ?? null,
        aggregatorOrgId: route, createdBy: userId } });
      await tx.collectionRequestRoute.create({ data: { requestId: r.id, aggregatorOrgId: route, action: route ? 'routed' : 'queued', actorId: userId,
        reason: route ? 'site assigned aggregator' : 'no eligible assigned aggregator: COSMY Group dispatch queue' } });
      await this.audit.write(tx, { action: 'collection.requested', resourceType: 'collection_request', resourceId: r.id,
        after: { site_id: site.id, est_qty_kg: estKg, routed_to: route } }, req);
      return this.view({ ...r, site }, 'generator');
    });
  }

  async list(ctx: OrgContext, userId: string, status?: string) {
    const where: Prisma.CollectionRequestWhereInput = ctx.roleCode === 'collection_agent'
      ? { aggregatorOrgId: ctx.orgId, assignments: { some: { agentUserId: userId, status: 'active' } } }
      : { OR: [{ generatorOrgId: ctx.orgId }, { aggregatorOrgId: ctx.orgId }] };
    const rows = await this.prisma.collectionRequest.findMany({ where: { ...where, ...(status ? { status } : {}) }, include: { site: true },
      orderBy: { preferredDate: 'asc' }, take: 200 });
    return rows.map((r) => this.view(r, ctx.roleCode === 'collection_agent' ? 'agent' : r.generatorOrgId === ctx.orgId ? 'generator' : 'aggregator'));
  }

  async get(ctx: OrgContext, userId: string, id: string) {
    const r = await this.prisma.collectionRequest.findUnique({ where: { id }, include: { site: true } });
    if (!r) throw Errors.notFound();
    const as = await this.visible(ctx, userId, r);
    const records = await this.prisma.collectionRecord.findMany({ where: { requestId: id }, orderBy: { serverReceivedAt: 'asc' },
      include: { confirmations: true, supersededBy: { select: { id: true } }, void: { select: { id: true } }, evidence: true } });
    const assignment = await this.prisma.collectionAssignment.findFirst({ where: { requestId: id, status: 'active' } });
    return { ...this.view(r, as), assignment: assignment && as !== 'generator' ? { agent_user_id: assignment.agentUserId,
      scheduled_start: assignment.scheduledStart, scheduled_end: assignment.scheduledEnd, vehicle_no: assignment.vehicleNo } : null,
      records: as === 'agent' ? records.filter((x) => x.agentUserId === userId).map((x) => this.recordView(x)) : records.map((x) => this.recordView(x)) };
  }

  async accept(ctx: OrgContext, id: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lock(tx, id);
      await this.asAggregator(tx, ctx, r);
      return this.view(await this.move(tx, r, 'accept', {}, req), 'aggregator');
    });
  }

  async decline(ctx: OrgContext, userId: string, id: string, reason: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lock(tx, id);
      await this.asAggregator(tx, ctx, r, false);
      const u = await this.move(tx, r, 'route', { aggregatorOrgId: null }, req, reason, { declined_by: ctx.orgId });
      await tx.collectionRequestRoute.create({ data: { requestId: id, aggregatorOrgId: ctx.orgId, action: 'declined', actorId: userId, reason } });
      return this.view(u, 'aggregator');
    });
  }

  async adminRoute(staffId: string, id: string, aggregatorOrgId: string, reason: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lock(tx, id);
      if (!(await this.isApprovedAggregator(tx, aggregatorOrgId))) {
        throw Errors.business('AGGREGATOR_NOT_ELIGIBLE', 'The target must be a verified, active aggregator with an approved capability.');
      }
      const u = await this.move(tx, r, 'route', { aggregatorOrgId }, req, reason, { routed_to: aggregatorOrgId });
      await tx.collectionRequestRoute.create({ data: { requestId: id, aggregatorOrgId, action: r.aggregatorOrgId ? 'rerouted' : 'routed', actorId: staffId, reason } });
      return this.view(u, 'staff');
    });
  }

  private async assertAgent(tx: Tx, aggregatorOrgId: string, agentUserId: string) {
    const m = await tx.organizationMember.findFirst({ where: { orgId: aggregatorOrgId, userId: agentUserId, status: 'active', removedAt: null, roleId: ROLE_AGENT,
      user: { status: 'active' } } }); // SPEC-51 active-agent rule: the agent's own account must be active too
    if (!m) throw Errors.business('AGENT_NOT_ELIGIBLE', 'The agent must be an active collection agent of your organization.');
  }

  async schedule(ctx: OrgContext, userId: string, id: string, input: { slot_start: string; slot_end: string; agent_user_id: string; vehicle_no?: string },
    req: AppRequest, reassign = false) {
    if (new Date(input.slot_end) <= new Date(input.slot_start)) throw Errors.business('INVALID_SLOT', 'The slot must end after it starts.');
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lock(tx, id);
      await this.asAggregator(tx, ctx, r);
      await this.assertAgent(tx, ctx.orgId, input.agent_user_id);
      const prev = await tx.collectionAssignment.findFirst({ where: { requestId: id, status: 'active' } });
      if (reassign && !prev) throw new AppError(409, 'INVALID_STATE_TRANSITION', 'There is no active assignment to replace.');
      const u = await this.move(tx, r, reassign ? 'reassign' : 'schedule', {}, req, null, { agent_user_id: input.agent_user_id });
      if (prev) await tx.collectionAssignment.update({ where: { id: prev.id }, data: { status: 'reassigned' } });
      const a = await tx.collectionAssignment.create({ data: { requestId: id, agentUserId: input.agent_user_id, vehicleNo: input.vehicle_no ?? null,
        scheduledStart: new Date(input.slot_start), scheduledEnd: new Date(input.slot_end), assignedBy: userId } });
      if (prev) await tx.collectionAssignment.update({ where: { id: prev.id }, data: { replacedById: a.id } });
      return { ...this.view(u, 'aggregator'), assignment_id: a.id };
    });
  }

  private async assertAssignedAgent(tx: Tx, ctx: OrgContext, userId: string, r: CollectionRequest, allowOwner: boolean) {
    if (r.aggregatorOrgId !== ctx.orgId) throw Errors.notFound();
    const a = await tx.collectionAssignment.findFirst({ where: { requestId: r.id, status: 'active' } });
    if (a?.agentUserId === userId) return a;
    if (allowOwner && ctx.roleCode === 'org_owner' && a) return a;
    throw Errors.forbidden('Only the assigned agent can do this.');
  }

  async start(ctx: OrgContext, userId: string, id: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lock(tx, id);
      await this.assertAssignedAgent(tx, ctx, userId, r, false);
      return this.view(await this.move(tx, r, 'start', {}, req), 'agent');
    });
  }

  async noShow(ctx: OrgContext, userId: string, id: string, note: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lock(tx, id);
      const a = await this.assertAssignedAgent(tx, ctx, userId, r, false);
      const u = await this.move(tx, r, 'no_show', {}, req, note);
      await tx.collectionAssignment.update({ where: { id: a.id }, data: { status: 'no_show', note } });
      return this.view(u, 'agent');
    });
  }

  async cancel(ctx: OrgContext, id: string, reason: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lock(tx, id);
      if (r.generatorOrgId !== ctx.orgId && r.aggregatorOrgId !== ctx.orgId) throw Errors.notFound();
      if (ctx.roleCode === 'collection_agent') throw Errors.forbidden();
      const u = await this.move(tx, r, 'cancel', { cancelledReason: reason }, req, reason);
      await tx.collectionAssignment.updateMany({ where: { requestId: id, status: 'active' }, data: { status: 'cancelled' } });
      return this.view(u, r.generatorOrgId === ctx.orgId ? 'generator' : 'aggregator');
    });
  }

  // ───────── records (§10.1, §10.2, §10.4) ─────────

  private async resolveQuantity(input: RecordInput, at: Date): Promise<{ qtyKg: string; qtyL: string | null; density: string | null;
    densitySource: string | null; densityRef: string | null }> {
    if (input.unit === 'kg') {
      if (input.density || input.density_source) throw Errors.business('INVALID_QUANTITY', 'Density applies only to litre measurements.');
      return { qtyKg: gramsToKg(kgToGrams(input.qty)), qtyL: null, density: null, densitySource: null, densityRef: null };
    }
    const source = input.density_source ?? 'default_setting';
    if (source === 'measured' && (!input.density || !input.density_ref)) {
      throw Errors.business('DENSITY_EVIDENCE_REQUIRED', 'A measured density needs the value and a reference to its evidence (P-12).');
    }
    const density = source === 'measured' ? input.density! : await this.settings.get<string>('density_kg_per_l', at);
    return { qtyKg: litresToKg(input.qty, density), qtyL: gramsToKg(kgToGrams(input.qty)), density, densitySource: source,
      densityRef: source === 'measured' ? input.density_ref! : null };
  }

  /**
   * Evidence (§10.1): at least one verified scale photo uploaded by the aggregator org. A photo whose hash already
   * backs a record of another collection raises a flag; it never blocks (§13.6).
   */
  private async attachEvidence(tx: Tx, aggregatorOrgId: string, requestId: string, recordId: string, evidence: RecordInput['evidence'],
    req: AppRequest) {
    if (!evidence.some((e) => e.kind === 'scale_photo')) throw Errors.business('SCALE_PHOTO_REQUIRED', 'At least one scale photo is required.');
    if (new Set(evidence.map((e) => e.file_id)).size !== evidence.length) throw Errors.validation({ evidence: 'duplicate file_id' });
    for (const e of evidence) {
      const f = await tx.file.findFirst({ where: { id: e.file_id, orgId: aggregatorOrgId, purpose: 'evidence' } });
      if (!f) throw Errors.notFound();
      if (f.uploadStatus !== 'verified' || !f.sha256) throw Errors.business('FILE_NOT_VERIFIED', 'Complete each evidence upload first.');
      await tx.collectionEvidence.create({ data: { recordId, fileId: f.id, kind: e.kind } });
      const reused = await tx.collectionEvidence.count({ where: { file: { sha256: f.sha256 }, record: { requestId: { not: requestId } } } });
      if (reused > 0) {
        await this.flags.raise(tx, { ruleCode: 'collection_duplicate_evidence', severity: 'high', resourceType: 'collection_record', resourceId: recordId,
          orgId: aggregatorOrgId, details: { sha256: f.sha256, other_records: reused } }, req);
      }
    }
  }

  /** Anomaly flags (§10.2, P-11): information for reviewers, never automatic decisions. */
  private async anomalyFlags(tx: Tx, r: CollectionRequest, rec: CollectionRecord, at: Date, req: AppRequest): Promise<string[]> {
    const raised: string[] = [];
    const varianceBps = await this.settings.getInt('collection_estimate_variance_bps', at, tx);
    const est = kgToGrams(r.estQtyKg.toFixed(3));
    const act = kgToGrams(rec.qtyKg.toFixed(3));
    const diff = act > est ? act - est : est - act;
    if (est > 0n && diff * 10000n > est * BigInt(varianceBps)) {
      await this.flags.raise(tx, { ruleCode: 'collection_estimate_variance', severity: 'low', resourceType: 'collection_record', resourceId: rec.id,
        orgId: r.aggregatorOrgId, details: { est_kg: r.estQtyKg.toFixed(3), actual_kg: rec.qtyKg.toFixed(3) } }, req);
      raised.push('collection_estimate_variance');
    }
    if (rec.lat && rec.lng) {
      const site = await tx.site.findUniqueOrThrow({ where: { id: r.siteId } });
      if (site.lat && site.lng) {
        const maxM = await this.settings.getInt('collection_gps_distance_m', at, tx);
        const d = haversineM(Number(rec.lat), Number(rec.lng), Number(site.lat), Number(site.lng));
        if (d > maxM) {
          await this.flags.raise(tx, { ruleCode: 'collection_gps_distance', severity: 'medium', resourceType: 'collection_record', resourceId: rec.id,
            orgId: r.aggregatorOrgId, details: { distance_m: Math.round(d), limit_m: maxM } }, req);
          raised.push('collection_gps_distance');
        }
      }
      const prev = await tx.collectionRecord.findFirst({ where: { agentUserId: rec.agentUserId, id: { not: rec.id }, lat: { not: null } },
        orderBy: { serverReceivedAt: 'desc' } });
      if (prev?.lat && prev.lng) {
        const km = haversineM(Number(rec.lat), Number(rec.lng), Number(prev.lat), Number(prev.lng)) / 1000;
        const hours = Math.max((rec.serverReceivedAt.getTime() - prev.serverReceivedAt.getTime()) / 3_600_000, 1 / 3600);
        if (km > 1 && km / hours > 80) { // §10.2 "impossible time or distance"
          await this.flags.raise(tx, { ruleCode: 'agent_impossible_travel', severity: 'medium', resourceType: 'collection_record', resourceId: rec.id,
            orgId: r.aggregatorOrgId, details: { km: Math.round(km), hours: Number(hours.toFixed(3)), agent_user_id: rec.agentUserId } }, req);
          raised.push('agent_impossible_travel');
        }
      }
    }
    if (rec.gpsAccuracyM != null) {
      const maxAcc = await this.settings.getInt('collection_gps_accuracy_m', at, tx);
      if (rec.gpsAccuracyM > maxAcc) {
        await this.flags.raise(tx, { ruleCode: 'collection_gps_accuracy', severity: 'low', resourceType: 'collection_record', resourceId: rec.id,
          orgId: r.aggregatorOrgId, details: { accuracy_m: rec.gpsAccuracyM, limit_m: maxAcc } }, req);
        raised.push('collection_gps_accuracy');
      }
    }
    return raised;
  }

  async submitRecord(ctx: OrgContext, userId: string, id: string, idempotencyKey: string, input: RecordInput, req: AppRequest) {
    const now = new Date();
    const q = await this.resolveQuantity(input, now);
    if (kgToGrams(q.qtyKg) <= 0n) throw Errors.business('QUANTITY_OUT_OF_RANGE', 'The collected quantity must be more than 0 kg.');
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lock(tx, id);
      await this.asAggregator(tx, ctx, r);
      if (r.status !== 'in_progress') { // a second submission for a collected request is a state error, not an auth error
        await this.audit.write(this.prisma, { action: 'collection.transition_rejected', resourceType: 'collection_request', resourceId: r.id,
          before: { status: r.status }, reason: 'submit_record' }, req);
        throw new AppError(409, 'INVALID_STATE_TRANSITION', `Cannot submit a record for a collection in status ${r.status}.`);
      }
      const a = await this.assertAssignedAgent(tx, ctx, userId, r, true);
      const dup = await tx.collectionRecord.findUnique({ where: { idempotencyKey } });
      if (dup) throw Errors.conflict('DUPLICATE_SUBMISSION', 'This collection was already submitted.');
      const rec = await tx.collectionRecord.create({ data: {
        assignmentId: a.id, requestId: r.id, qtyKg: new Prisma.Decimal(q.qtyKg), qtyL: q.qtyL ? new Prisma.Decimal(q.qtyL) : null,
        density: q.density ? new Prisma.Decimal(q.density) : null, densitySource: q.densitySource, densityRef: q.densityRef,
        measurementMethod: input.measurement_method, scaleRef: input.scale_ref ?? null, scaleStampingRef: input.scale_stamping_ref ?? null,
        quality: (input.quality ?? {}) as Prisma.InputJsonValue, contamination: input.contamination ?? false,
        lat: input.lat ? new Prisma.Decimal(input.lat) : null, lng: input.lng ? new Prisma.Decimal(input.lng) : null,
        gpsAccuracyM: input.gps_accuracy_m ?? null, clientSubmittedAt: input.client_submitted_at ? new Date(input.client_submitted_at) : null,
        agentUserId: a.agentUserId, submittedBy: userId, idempotencyKey } });
      await this.attachEvidence(tx, ctx.orgId, r.id, rec.id, input.evidence, req);
      await this.move(tx, r, 'submit_record', {}, req, null, { record_id: rec.id, qty_kg: q.qtyKg });
      await tx.collectionAssignment.update({ where: { id: a.id }, data: { status: 'completed' } });
      const flags = await this.anomalyFlags(tx, r, rec, now, req);
      const full = await this.loadRecord(tx, r.id, rec.id);
      return { ...this.recordView(full), anomaly_flags: flags };
    });
  }

  /** Aggregator review (precondition for the generator's confirmation). */
  async aggregatorConfirm(ctx: OrgContext, userId: string, id: string, rid: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lock(tx, id);
      await this.asAggregator(tx, ctx, r);
      if (ctx.roleCode === 'collection_agent') throw Errors.forbidden();
      const rec = await this.loadRecord(tx, id, rid);
      if (this.recordStatus(rec) !== 'pending_confirmation') throw new AppError(409, 'INVALID_STATE_TRANSITION', 'This record is no longer pending.');
      if (rec.confirmations.some((c) => c.party === 'aggregator' && c.decision === 'confirm')) return this.recordView(rec);
      await tx.collectionConfirmation.create({ data: { recordId: rid, party: 'aggregator', decision: 'confirm', userId } });
      await this.audit.write(tx, { action: 'collection.aggregator_reviewed', resourceType: 'collection_record', resourceId: rid }, req);
      return this.recordView(await this.loadRecord(tx, id, rid));
    });
  }

  /** Ordinary correction (§10.4): aggregator owner, only while pending_confirmation (SPEC-21). */
  async supersede(ctx: OrgContext, userId: string, id: string, rid: string, idempotencyKey: string, input: RecordInput & { reason: string },
    req: AppRequest) {
    if (ctx.roleCode !== 'org_owner') throw Errors.forbidden('Only the aggregator owner can correct a record.');
    const now = new Date();
    const q = await this.resolveQuantity(input, now);
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lock(tx, id);
      await this.asAggregator(tx, ctx, r);
      const old = await this.loadRecord(tx, id, rid);
      if (this.recordStatus(old) !== 'pending_confirmation' || r.status !== 'collected') {
        throw new AppError(409, 'INVALID_STATE_TRANSITION', 'A record can only be corrected before the generator confirms or disputes it (COL-01).');
      }
      if (await tx.collectionRecord.findUnique({ where: { idempotencyKey } })) throw Errors.conflict('DUPLICATE_SUBMISSION', 'Already submitted.');
      const rec = await tx.collectionRecord.create({ data: {
        assignmentId: old.assignmentId, requestId: id, qtyKg: new Prisma.Decimal(q.qtyKg), qtyL: q.qtyL ? new Prisma.Decimal(q.qtyL) : null,
        density: q.density ? new Prisma.Decimal(q.density) : null, densitySource: q.densitySource, densityRef: q.densityRef,
        measurementMethod: input.measurement_method, scaleRef: input.scale_ref ?? null, scaleStampingRef: input.scale_stamping_ref ?? null,
        quality: (input.quality ?? {}) as Prisma.InputJsonValue, contamination: input.contamination ?? false,
        lat: input.lat ? new Prisma.Decimal(input.lat) : null, lng: input.lng ? new Prisma.Decimal(input.lng) : null,
        gpsAccuracyM: input.gps_accuracy_m ?? null, agentUserId: old.agentUserId, submittedBy: userId, idempotencyKey,
        supersedesId: old.id, supersedeReason: input.reason, correctionKind: 'ordinary' } });
      await this.attachEvidence(tx, ctx.orgId, id, rec.id, input.evidence, req);
      await this.audit.write(tx, { action: 'collection.record_superseded', resourceType: 'collection_record', resourceId: rec.id,
        before: { record_id: old.id, qty_kg: old.qtyKg.toFixed(3) }, after: { record_id: rec.id, qty_kg: q.qtyKg }, reason: input.reason }, req);
      return this.recordView(await this.loadRecord(tx, id, rec.id));
    });
  }

  /** Generator confirmation (§11.10 collected → confirmed): never automatic; needs the aggregator review. Starts the B25 window. */
  async generatorConfirm(ctx: OrgContext, userId: string, id: string, rid: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lock(tx, id);
      this.asGenerator(ctx, r);
      const rec = await this.loadRecord(tx, id, rid);
      if (this.recordStatus(rec) !== 'pending_confirmation') throw new AppError(409, 'INVALID_STATE_TRANSITION', 'This record is not awaiting confirmation.');
      if (!rec.confirmations.some((c) => c.party === 'aggregator' && c.decision === 'confirm')) {
        throw Errors.business('AGGREGATOR_REVIEW_REQUIRED', 'The aggregator has not reviewed this record yet.');
      }
      const now = new Date();
      const days = await this.settings.getInt('collection_claim_window_days', now, tx); // stamped (§3.3)
      await tx.collectionConfirmation.create({ data: { recordId: rid, party: 'generator', decision: 'confirm', userId } });
      const u = await this.move(tx, r, 'confirm', { confirmedAt: now, claimWindowEndsAt: new Date(now.getTime() + days * 86400_000), confirmationOverdueAt: null },
        req, null, { record_id: rid });
      return { ...this.view(u, 'generator'), record: this.recordView(await this.loadRecord(tx, id, rid)) };
    });
  }

  /**
   * Open a dispute row (§12). M2 creates disputes in `open`; review, determination and the maker-checker resolution are M6
   * (SPEC-22). Never auto-decided on any deadline.
   */
  async openDispute(tx: Tx, input: { subjectType: 'collection' | 'settlement'; subjectId: string; category: 'collection_quantity' | 'settlement';
    raisedByOrgId: string; raisedByUserId: string; description: string; evidenceRefs: string[]; affectedSides: string[] }, req?: AppRequest) {
    const now = new Date();
    const sla = await this.settings.getInt('dispute_sla_days', now, tx);
    const resp = await this.settings.getInt('dispute_party_response_days', now, tx);
    const ev = await this.settings.getInt('dispute_evidence_deadline_days', now, tx);
    const d = await tx.dispute.create({ data: { subjectType: input.subjectType, subjectId: input.subjectId, category: input.category,
      affectsCommission: false, affectedSides: input.affectedSides, raisedByOrgId: input.raisedByOrgId, raisedByUserId: input.raisedByUserId,
      description: input.description, evidenceRefs: input.evidenceRefs, slaDueAt: new Date(now.getTime() + sla * 86400_000),
      partyResponseDueAt: new Date(now.getTime() + resp * 86400_000), evidenceDueAt: new Date(now.getTime() + ev * 86400_000) } });
    await this.audit.write(tx, { action: 'dispute.opened', resourceType: 'dispute', resourceId: d.id,
      after: { subject_type: input.subjectType, subject_id: input.subjectId, category: input.category } }, req);
    return d;
  }

  /**
   * Report a problem (§10.3, §11.10). collected → disputed by the generator; confirmed → disputed by the generator or the
   * aggregator owner within B25 (422 CLAIM_WINDOW_CLOSED after). Opens a collection_quantity dispute.
   */
  async dispute(ctx: OrgContext, userId: string, id: string, rid: string, input: { description: string; evidence_file_ids?: string[] }, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lock(tx, id);
      const party = r.generatorOrgId === ctx.orgId ? 'generator' : r.aggregatorOrgId === ctx.orgId ? 'aggregator' : null;
      if (!party) throw Errors.notFound();
      const rec = await this.loadRecord(tx, id, rid);
      if (rec.supersededBy || rec.void) throw new AppError(409, 'INVALID_STATE_TRANSITION', 'Only the current record can be disputed.');
      let event: 'dispute' | 'dispute_after_confirmation';
      if (r.status === 'collected') {
        if (party !== 'generator') throw Errors.forbidden('Before confirmation only the generator can report a problem.');
        event = 'dispute';
      } else if (r.status === 'confirmed') {
        if (party === 'aggregator' && ctx.roleCode !== 'org_owner') throw Errors.forbidden();
        if (!r.claimWindowEndsAt || new Date() > r.claimWindowEndsAt) {
          throw Errors.business('CLAIM_WINDOW_CLOSED', 'The window for disputing this confirmed collection has closed (B25).');
        }
        event = 'dispute_after_confirmation';
      } else {
        throw new AppError(409, 'INVALID_STATE_TRANSITION', `A collection in status ${r.status} cannot be disputed.`);
      }
      const evidence = input.evidence_file_ids ?? [];
      for (const fid of evidence) {
        const f = await tx.file.findFirst({ where: { id: fid, orgId: ctx.orgId, purpose: 'evidence', uploadStatus: 'verified' } });
        if (!f) throw Errors.notFound();
      }
      await tx.collectionConfirmation.create({ data: { recordId: rid, party, decision: 'dispute', userId, note: input.description } });
      const d = await this.openDispute(tx, { subjectType: 'collection', subjectId: r.id, category: 'collection_quantity', raisedByOrgId: ctx.orgId,
        raisedByUserId: userId, description: input.description, evidenceRefs: evidence, affectedSides: ['generator', 'aggregator'] }, req);
      const u = await this.move(tx, r, event, { statusBeforeDispute: r.status }, req, input.description, { dispute_id: d.id, record_id: rid });
      return { ...this.view(u, party), dispute_id: d.id };
    });
  }

  async adminList(status?: string) {
    const rows = await this.prisma.collectionRequest.findMany({ where: status ? { status } : {}, include: { site: true },
      orderBy: { createdAt: 'desc' }, take: 200 });
    return rows.map((r) => this.view(r, 'staff'));
  }

  currentRecordOf(records: Awaited<ReturnType<CollectionsService['loadRecord']>>[]) {
    return records.find((x) => !x.supersededBy && !x.void) ?? null;
  }

  // ───────── jobs and exports ─────────

  /** P-02: generator silent → flag + reminder. Never auto-confirmed (C-01). */
  async runConfirmationReminders(now: Date = new Date()): Promise<number> {
    const hours = await this.settings.getInt('collection_confirmation_reminder_hours', now);
    const cutoff = new Date(now.getTime() - hours * 3600_000);
    const due = await this.prisma.collectionRequest.findMany({ where: { status: 'collected', confirmationOverdueAt: null,
      records: { some: { serverReceivedAt: { lte: cutoff }, supersededBy: null } } } });
    for (const r of due) {
      await this.prisma.$transaction(async (tx) => {
        const locked = await this.lock(tx, r.id);
        if (locked.status !== 'collected' || locked.confirmationOverdueAt) return;
        await tx.collectionRequest.update({ where: { id: r.id }, data: { confirmationOverdueAt: now } });
        await this.audit.write(tx, { action: 'collection.confirmation_overdue', resourceType: 'collection_request', resourceId: r.id,
          reason: `no generator decision ${hours}h after the record (P-02); not auto-confirmed` });
      });
      const owner = await this.prisma.organizationMember.findFirst({ where: { orgId: r.generatorOrgId, roleId: ROLE_OWNER, removedAt: null }, include: { user: true } });
      if (owner?.user) await this.mail.send({ to: owner.user.email, template: 'collection_confirmation_reminder', data: { request_id: r.id } });
    }
    return due.length;
  }

  /** FSSAI-format UCO disposal register for the generator (§13.6, §15.1). */
  async disposalCsv(ctx: OrgContext): Promise<string> {
    if (ctx.orgType !== 'generator') throw Errors.business('ORG_TYPE_MISMATCH', 'The disposal register is for generator organizations.');
    const rows = await this.prisma.collectionRequest.findMany({ where: { generatorOrgId: ctx.orgId, status: { in: ['confirmed', 'disputed', 'voided'] } },
      include: { site: true, records: { include: { supersededBy: { select: { id: true } }, void: { select: { id: true } }, confirmations: true, evidence: true } } },
      orderBy: { confirmedAt: 'asc' } });
    const aggIds = [...new Set(rows.map((r) => r.aggregatorOrgId).filter((x): x is string => Boolean(x)))];
    const aggs = await this.prisma.organization.findMany({ where: { id: { in: aggIds } }, include: { aggregator: true } });
    const byId = new Map(aggs.map((a) => [a.id, a]));
    const esc = (v: unknown) => {
      const s = v == null ? '' : String(v);
      return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"` : s;
    };
    const header = ['collection_date', 'site_name', 'site_pincode', 'quantity_kg', 'quantity_l', 'collected_by_aggregator', 'aggregator_fssai_recognition_ref',
      'aggregator_fssai_recognised', 'record_id', 'record_status'];
    const lines = [header.join(',')];
    for (const r of rows) {
      const rec = this.currentRecordOf(r.records);
      if (!rec) continue;
      const agg = r.aggregatorOrgId ? byId.get(r.aggregatorOrgId) : undefined;
      lines.push([rec.serverReceivedAt.toISOString().slice(0, 10), r.site.name, r.site.pincode, rec.qtyKg.toFixed(3), rec.qtyL?.toFixed(3) ?? '',
        agg?.legalName ?? '', agg?.aggregator?.fssaiRecognitionRef ?? '', agg?.aggregator?.fssaiRecognitionRef ? 'yes' : 'not recorded', rec.id,
        this.recordStatus(rec)].map(esc).join(','));
    }
    return lines.join('\r\n') + '\r\n';
  }
}
