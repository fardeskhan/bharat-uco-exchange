import { Injectable } from '@nestjs/common';
import { InventoryLot, Prisma } from '@ucoex/database';
import { InvalidTransitionError, LOT_LIFECYCLE, kgToGrams, transition } from '@ucoex/shared';
import { AuditService } from '../../platform/audit.service';
import { AppError, Errors } from '../../platform/errors';
import { raiseFlag } from '../../platform/flag-writer';
import { PrismaService, Tx } from '../../platform/prisma.service';
import type { AppRequest, OrgContext } from '../../platform/request';
import { AdminActionsService } from '../admin/actions/admin-actions.service';
import { SettingsService } from '../settings/settings.service';

type LotState = (typeof LOT_LIFECYCLE.states)[number];
type Db = Tx | PrismaService;
export type MovementType = 'receipt' | 'reserve' | 'release' | 'dispatch' | 'return_in' | 'adjust_loss' | 'adjust_gain';

export interface MovementMeta {
  collection_record_id?: string;
  correction_record_id?: string;
  correction_origin_lot_id?: string;
  correction_kind?: 'same_lot' | 'cross_lot';
  reason_code?: string;
  reason?: string;
  deal_item_id?: string;
  dispute_id?: string;
  evidence_refs?: string[];
  admin_action_id?: string;
}

/** Error codes raised by inv_apply_movement() → HTTP status. */
const DB_ERRORS: Record<string, number> = {
  INSUFFICIENT_QUANTITY: 409, INSUFFICIENT_RESERVED: 409, RECORD_ALREADY_RECEIVED: 409, LOT_NOT_ACTIVE: 409, LOT_CLOSED: 409,
  LOT_NOT_QUARANTINED: 409, RECORD_NOT_CONFIRMED: 422, QUANTITY_MISMATCH: 422, INVALID_QUANTITY: 422, CROSS_ORG_CORRECTION: 422,
  CROSS_LOT_GAIN_NOT_ALLOWED: 422, MOVEMENT_TYPE_NOT_SUPPORTED: 422, RECORD_NOT_FOUND: 404, LOT_NOT_FOUND: 404,
};

export const ADJUSTMENT_ACTION = 'inventory.adjustment';
const ROLE_OWNER = '0195f000-0000-7000-8000-000000000101';
const kg = (d: Prisma.Decimal | null | undefined) => (d == null ? null : d.toFixed(3));

export function mapMovementError(e: unknown): never {
  const msg = e instanceof Error ? e.message : String(e);
  if (msg.includes('inventory_movements_one_receipt_per_record') || /23505/.test(msg)) {
    throw new AppError(409, 'RECORD_ALREADY_RECEIVED', 'This collection record has already been received into a lot (F-14).');
  }
  for (const [code, status] of Object.entries(DB_ERRORS)) {
    if (new RegExp(`\\b${code}\\b`).test(msg)) {
      if (status === 404) throw Errors.notFound();
      throw new AppError(status, code, MESSAGES[code] ?? code);
    }
  }
  throw e;
}

const MESSAGES: Record<string, string> = {
  INSUFFICIENT_QUANTITY: 'Not enough available quantity in the lot.',
  INSUFFICIENT_RESERVED: 'Not enough reserved quantity in the lot.',
  RECORD_ALREADY_RECEIVED: 'This collection record (or another record in its correction chain) has already been received.',
  LOT_NOT_ACTIVE: 'The lot must be active to do this.',
  LOT_CLOSED: 'The lot is closed.',
  LOT_NOT_QUARANTINED: 'Returns go into a quarantined lot only.',
  RECORD_NOT_CONFIRMED: 'Only records confirmed by the generator can be received.',
  QUANTITY_MISMATCH: 'A receipt must equal the recorded quantity.',
  INVALID_QUANTITY: 'The quantity must be more than 0 kg with at most 3 decimals.',
  CROSS_ORG_CORRECTION: 'Corrections never move stock between organizations.',
  CROSS_LOT_GAIN_NOT_ALLOWED: 'An upward correction is only allowed on the lot that received the record.',
  MOVEMENT_TYPE_NOT_SUPPORTED: 'This movement type is not available in Release A.',
};

/**
 * Inventory (v3.2 §4.2, §10.3, §11.11, §13.7). Quantities change only through the stored function inv_apply_movement()
 * (SECURITY DEFINER; a DB trigger refuses any direct quantity write by the app role). Every movement is a ledger row.
 */
@Injectable()
export class InventoryService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly settings: SettingsService,
              private readonly actions: AdminActionsService) {}

  // ───────── guards and views ─────────

  /** SPEC-30: inventory management needs a verified aggregator org with capability approved or restricted. */
  async requireInventoryRights(ctx: OrgContext, db: Db = this.prisma) {
    if (ctx.orgType !== 'aggregator') throw Errors.business('ORG_TYPE_MISMATCH', 'Inventory is managed by aggregator organizations.');
    if (ctx.verificationStatus !== 'verified') throw Errors.business('ORG_NOT_VERIFIED', 'Your organization must be verified first.');
    if (!['active', 'restricted'].includes(ctx.orgStatus)) throw Errors.business('ORG_NOT_ACTIVE', 'Your organization is not active.');
    const agg = await db.aggregator.findUnique({ where: { orgId: ctx.orgId } });
    if (!agg || !['approved', 'restricted'].includes(agg.capabilityStatus)) {
      throw Errors.business('CAPABILITY_NOT_APPROVED', 'Your aggregator capability does not allow inventory operations.');
    }
  }

  lotView(l: InventoryLot & { storageLocation?: { name: string } | null }) {
    return { id: l.id, lot_code: l.lotCode, org_id: l.orgId, storage_location_id: l.storageLocationId, storage_location: l.storageLocation?.name,
      source: l.source, uco_grade: l.ucoGrade, quality: l.quality, status: l.status, qty_received: kg(l.qtyReceived),
      qty_returned_in: kg(l.qtyReturnedIn), qty_reserved: kg(l.qtyReserved), qty_sold: kg(l.qtySold), qty_adjusted: kg(l.qtyAdjusted),
      qty_available: kg(l.qtyAvailable), parent_lot_ids: l.parentLotIds, quarantined_by_kind: l.quarantinedByKind,
      quarantine_reason: l.quarantineReason, closed_at: l.closedAt, created_at: l.createdAt };
  }

  movementView(m: Prisma.InventoryMovementGetPayload<object>) {
    return { id: m.id, lot_id: m.lotId, type: m.type, qty_kg: kg(m.qtyKg), collection_record_id: m.collectionRecordId,
      correction_record_id: m.correctionRecordId, correction_origin_lot_id: m.correctionOriginLotId, correction_kind: m.correctionKind,
      reason_code: m.reasonCode, reason: m.reason, deal_item_id: m.dealItemId, dispute_id: m.disputeId, evidence_refs: m.evidenceRefs,
      admin_action_id: m.adminActionId, actor_id: m.actorId, at: m.at };
  }

  private async ownLot(db: Db, ctx: OrgContext, id: string): Promise<InventoryLot> {
    const l = await db.inventoryLot.findUnique({ where: { id } });
    if (!l || l.orgId !== ctx.orgId) throw Errors.notFound();
    return l;
  }

  private async lockLot(tx: Tx, id: string): Promise<InventoryLot> {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM inventory_lots WHERE id = ${id}::uuid FOR UPDATE`;
    if (rows.length === 0) throw Errors.notFound();
    return tx.inventoryLot.findUniqueOrThrow({ where: { id } });
  }

  // ───────── the single quantity writer ─────────

  /** Apply one movement through inv_apply_movement() and audit it (plus any automatic status change and offer closures). */
  async apply(tx: Tx, lotId: string, type: MovementType, qtyKg: string, actorId: string | null, meta: MovementMeta, req?: AppRequest) {
    let row: { movement_id: string; status_before: string; status_after: string; closed_offer_ids: string[] };
    try {
      const rows = await tx.$queryRaw<typeof row[]>`
        SELECT * FROM inv_apply_movement(${lotId}::uuid, ${type}, ${qtyKg}::numeric, ${actorId}::uuid, ${JSON.stringify(meta)}::jsonb)`;
      row = rows[0];
    } catch (e) {
      mapMovementError(e);
    }
    await this.audit.write(tx, { action: `inventory.${type}`, resourceType: 'inventory_lot', resourceId: lotId,
      after: { movement_id: row.movement_id, qty_kg: qtyKg, ...meta }, reason: meta.reason ?? null, makerCheckerId: meta.admin_action_id ?? null }, req);
    if (row.status_before !== row.status_after) {
      const event = row.status_after === 'depleted' ? 'lot.depleted' : 'lot.replenished';
      await this.audit.write(tx, { action: event, resourceType: 'inventory_lot', resourceId: lotId, actorUserId: null,
        before: { status: row.status_before }, after: { status: row.status_after }, reason: `automatic after ${type}` }, req);
    }
    for (const offerId of row.closed_offer_ids ?? []) {
      await this.audit.write(tx, { action: 'offer.closed', resourceType: 'marketplace_offer', resourceId: offerId, actorUserId: null,
        reason: 'lot depleted (system, §11.12)' }, req);
    }
    return { movement_id: row.movement_id, status: row.status_after, closed_offer_ids: row.closed_offer_ids ?? [] };
  }

  /**
   * Reservation primitive (§10.3 "No double-selling"): lock all lots in id order, check status and availability, then reserve.
   * Used by DealPass acceptance (M4); one of two concurrent reservations on the last stock fails with 409 INSUFFICIENT_QUANTITY.
   */
  async reserve(tx: Tx, items: { lot_id: string; qty_kg: string }[], actorId: string, meta: MovementMeta = {}, req?: AppRequest) {
    const ids = [...new Set(items.map((i) => i.lot_id))].sort();
    const locked = await tx.$queryRaw<{ id: string; status: string; qty_available: Prisma.Decimal }[]>`
      SELECT id, status, qty_available FROM inventory_lots WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
    if (locked.length !== ids.length) throw Errors.notFound();
    const need = new Map<string, bigint>();
    for (const i of items) need.set(i.lot_id, (need.get(i.lot_id) ?? 0n) + kgToGrams(i.qty_kg));
    for (const l of locked) {
      if (l.status !== 'active') throw new AppError(409, 'LOT_NOT_ACTIVE', MESSAGES.LOT_NOT_ACTIVE);
      if (kgToGrams(new Prisma.Decimal(l.qty_available).toFixed(3)) < need.get(l.id)!) {
        throw new AppError(409, 'INSUFFICIENT_QUANTITY', MESSAGES.INSUFFICIENT_QUANTITY);
      }
    }
    const out = [];
    for (const i of [...items].sort((a, b) => a.lot_id.localeCompare(b.lot_id))) out.push(await this.apply(tx, i.lot_id, 'reserve', i.qty_kg, actorId, meta, req));
    return out;
  }

  // ───────── storage locations ─────────

  async createStorage(ctx: OrgContext, input: { name: string; address: string; pincode: string; capacity_kg?: string; ownership: 'own' | 'third_party' },
    req: AppRequest) {
    await this.requireInventoryRights(ctx);
    return this.prisma.$transaction(async (tx) => {
      const s = await tx.storageLocation.create({ data: { orgId: ctx.orgId, name: input.name, address: input.address, pincode: input.pincode,
        capacityKg: input.capacity_kg ? new Prisma.Decimal(input.capacity_kg) : null, ownership: input.ownership } });
      await this.audit.write(tx, { action: 'storage_location.created', resourceType: 'storage_location', resourceId: s.id, after: input }, req);
      return this.storageView(s);
    });
  }

  storageView(s: Prisma.StorageLocationGetPayload<object>) {
    return { id: s.id, name: s.name, address: s.address, pincode: s.pincode, capacity_kg: kg(s.capacityKg), ownership: s.ownership,
      archived_at: s.archivedAt };
  }

  async listStorage(ctx: OrgContext) {
    const rows = await this.prisma.storageLocation.findMany({ where: { orgId: ctx.orgId }, orderBy: { createdAt: 'asc' } });
    return rows.map((s) => this.storageView(s));
  }

  async archiveStorage(ctx: OrgContext, id: string, req: AppRequest) {
    await this.requireInventoryRights(ctx);
    return this.prisma.$transaction(async (tx) => {
      const s = await tx.storageLocation.findUnique({ where: { id } });
      if (!s || s.orgId !== ctx.orgId) throw Errors.notFound();
      if (s.archivedAt) return this.storageView(s);
      const open = await tx.inventoryLot.count({ where: { storageLocationId: id, status: { not: 'closed' } } });
      if (open > 0) throw Errors.business('STORAGE_HAS_OPEN_LOTS', 'Close or empty every lot at this location first.');
      const u = await tx.storageLocation.update({ where: { id }, data: { archivedAt: new Date() } });
      await this.audit.write(tx, { action: 'storage_location.archived', resourceType: 'storage_location', resourceId: id }, req);
      return this.storageView(u);
    });
  }

  // ───────── lots ─────────

  async createLot(ctx: OrgContext, userId: string, input: { lot_code?: string; storage_location_id: string; uco_grade?: string; quality?: Record<string, unknown> },
    req: AppRequest) {
    await this.requireInventoryRights(ctx);
    return this.prisma.$transaction(async (tx) => {
      const s = await tx.storageLocation.findUnique({ where: { id: input.storage_location_id } });
      if (!s || s.orgId !== ctx.orgId) throw Errors.notFound();
      if (s.archivedAt) throw Errors.business('STORAGE_ARCHIVED', 'This storage location is archived.');
      const code = input.lot_code ?? `LOT-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
      if (await tx.inventoryLot.findUnique({ where: { orgId_lotCode: { orgId: ctx.orgId, lotCode: code } } })) {
        throw Errors.conflict('LOT_CODE_TAKEN', 'This lot code is already used in your organization.');
      }
      const l = await tx.inventoryLot.create({ data: { orgId: ctx.orgId, lotCode: code, storageLocationId: s.id, source: 'collection',
        ucoGrade: input.uco_grade ?? null, quality: (input.quality ?? {}) as Prisma.InputJsonValue, createdBy: userId } });
      await this.audit.write(tx, { action: 'lot.created', resourceType: 'inventory_lot', resourceId: l.id,
        after: { lot_code: code, storage_location_id: s.id, status: 'active' } }, req);
      return this.lotView({ ...l, storageLocation: s });
    });
  }

  async listLots(ctx: OrgContext, f: { status?: string; storage_location_id?: string; q?: string }) {
    const rows = await this.prisma.inventoryLot.findMany({ where: { orgId: ctx.orgId, ...(f.status ? { status: f.status } : {}),
      ...(f.storage_location_id ? { storageLocationId: f.storage_location_id } : {}),
      ...(f.q ? { lotCode: { contains: f.q, mode: 'insensitive' } } : {}) }, include: { storageLocation: true }, orderBy: { createdAt: 'desc' }, take: 500 });
    return rows.map((l) => this.lotView(l));
  }

  async getLot(ctx: OrgContext, id: string) {
    const l = await this.prisma.inventoryLot.findUnique({ where: { id }, include: { storageLocation: true } });
    if (!l || l.orgId !== ctx.orgId) throw Errors.notFound();
    const pending = await this.prisma.adminAction.findMany({ where: { actionType: ADJUSTMENT_ACTION, targetId: id,
      status: { in: ['pending', 'escalated', 'external_review_required'] } }, orderBy: { makerAt: 'desc' } });
    return { ...this.lotView(l), pending_adjustments: pending.map((a) => ({ admin_action_id: a.id, status: a.status, payload: a.payload, maker_at: a.makerAt })) };
  }

  async movements(ctx: OrgContext, id: string) {
    await this.ownLot(this.prisma, ctx, id);
    const rows = await this.prisma.inventoryMovement.findMany({ where: { lotId: id }, orderBy: { at: 'asc' } });
    return rows.map((m) => this.movementView(m));
  }

  /** Traceability (§10.3): lot ← receipt movements ← collection records ← generator sites. Corrections are shown alongside. */
  async provenance(ctx: OrgContext, id: string) {
    await this.ownLot(this.prisma, ctx, id);
    const rows = await this.prisma.inventoryMovement.findMany({ where: { lotId: id, OR: [{ type: 'receipt' }, { correctionKind: { not: null } }] },
      include: { collectionRecord: { include: { request: { include: { site: true, generatorOrg: true } } } } }, orderBy: { at: 'asc' } });
    return rows.map((m) => ({ movement_id: m.id, type: m.type, qty_kg: kg(m.qtyKg), at: m.at, correction_kind: m.correctionKind,
      correction_origin_lot_id: m.correctionOriginLotId, collection_record_id: m.collectionRecordId,
      collection_request_id: m.collectionRecord?.requestId ?? null, collected_at: m.collectionRecord?.serverReceivedAt ?? null,
      confirmed_at: m.collectionRecord?.request.confirmedAt ?? null, generator_org: m.collectionRecord?.request.generatorOrg.legalName ?? null,
      site: m.collectionRecord ? { name: m.collectionRecord.request.site.name, pincode: m.collectionRecord.request.site.pincode } : null }));
  }

  /** Confirmed collection records of this aggregator that nothing in their request has received yet. */
  async receivableRecords(ctx: OrgContext) {
    const reqs = await this.prisma.collectionRequest.findMany({ where: { aggregatorOrgId: ctx.orgId, status: 'confirmed',
      records: { none: { movements: { some: { type: 'receipt' } } } } },
      include: { site: true, generatorOrg: true, records: { include: { confirmations: true, supersededBy: { select: { id: true } }, void: { select: { id: true } } } } },
      orderBy: { confirmedAt: 'asc' }, take: 500 });
    const out = [];
    for (const r of reqs) {
      const rec = r.records.find((x) => !x.supersededBy && !x.void && x.confirmations.some((c) => c.party === 'generator' && c.decision === 'confirm')
        && !x.confirmations.some((c) => c.decision === 'dispute'));
      if (rec) out.push({ record_id: rec.id, request_id: r.id, qty_kg: kg(rec.qtyKg), confirmed_at: r.confirmedAt, site: r.site.name,
        generator_org: r.generatorOrg.legalName, quality: rec.quality, contamination: rec.contamination });
    }
    return out;
  }

  /** POST /lots/{id}/receive: confirmed records only (C-02), each exactly once (F-14), all-or-nothing. */
  async receive(ctx: OrgContext, userId: string, id: string, recordIds: string[], req: AppRequest) {
    await this.requireInventoryRights(ctx);
    if (new Set(recordIds).size !== recordIds.length) throw Errors.validation({ record_ids: 'duplicate record id' });
    return this.prisma.$transaction(async (tx) => {
      const l = await this.lockLot(tx, id);
      if (l.orgId !== ctx.orgId) throw Errors.notFound();
      const movements = [];
      for (const rid of [...recordIds].sort()) {
        const rec = await tx.collectionRecord.findUnique({ where: { id: rid }, include: { request: true } });
        if (!rec || rec.request.aggregatorOrgId !== ctx.orgId) throw Errors.notFound();
        movements.push({ record_id: rid, ...(await this.apply(tx, id, 'receipt', rec.qtyKg.toFixed(3), userId, { collection_record_id: rid }, req)) });
      }
      const lot = await tx.inventoryLot.findUniqueOrThrow({ where: { id }, include: { storageLocation: true } });
      return { lot: this.lotView(lot), receipts: movements };
    });
  }

  // ───────── adjustments (§10.3, P-08, §5.4) ─────────

  async adjust(ctx: OrgContext, userId: string, id: string,
    input: { direction: 'loss' | 'gain'; qty_kg: string; reason_code: string; reason: string; evidence_file_ids: string[] }, req: AppRequest) {
    await this.requireInventoryRights(ctx);
    const qty = kgToGrams(input.qty_kg);
    if (qty <= 0n) throw Errors.business('INVALID_QUANTITY', MESSAGES.INVALID_QUANTITY);
    const lot = await this.ownLot(this.prisma, ctx, id);
    if (lot.status === 'closed') throw new AppError(409, 'LOT_CLOSED', MESSAGES.LOT_CLOSED);
    for (const fid of input.evidence_file_ids) {
      const f = await this.prisma.file.findFirst({ where: { id: fid, orgId: ctx.orgId, purpose: 'evidence', uploadStatus: 'verified' } });
      if (!f) throw Errors.notFound();
    }
    const base = kgToGrams(lot.qtyReceived.toFixed(3)) + kgToGrams(lot.qtyReturnedIn.toFixed(3));
    const bps = await this.settings.getInt('inventory_adjustment_threshold_bps');
    const withinThreshold = base > 0n && qty * 10000n <= base * BigInt(bps); // SPEC-26
    const type: MovementType = input.direction === 'loss' ? 'adjust_loss' : 'adjust_gain';
    if (input.direction === 'loss' && kgToGrams(lot.qtyAvailable.toFixed(3)) < qty) {
      throw new AppError(409, 'INSUFFICIENT_QUANTITY', MESSAGES.INSUFFICIENT_QUANTITY);
    }
    if (withinThreshold) {
      return this.prisma.$transaction(async (tx) => {
        const m = await this.apply(tx, id, type, input.qty_kg, userId, { reason_code: input.reason_code, reason: input.reason,
          evidence_refs: input.evidence_file_ids }, req);
        // "Up to P-08 they apply and are flagged" (§10.3): reviewers see every direct adjustment.
        await raiseFlag(tx, this.audit, { ruleCode: 'inventory_adjustment', severity: 'low', resourceType: 'inventory_movement', resourceId: m.movement_id,
          orgId: ctx.orgId, details: { lot_id: id, type, qty_kg: input.qty_kg, threshold_bps: bps } }, req);
        return { status: 201, body: { applied: true, movement_id: m.movement_id, lot_status: m.status } };
      });
    }
    if (ctx.roleCode !== 'org_owner') {
      throw Errors.forbidden('Adjustments above the approval threshold must be requested by the organization owner (§5.4).');
    }
    const a = await this.actions.propose(ADJUSTMENT_ACTION, { org_id: ctx.orgId, lot_id: id, direction: input.direction, qty_kg: input.qty_kg,
      reason_code: input.reason_code, reason: input.reason, evidence_refs: input.evidence_file_ids }, input.reason, userId, req);
    return { status: 202, body: { applied: false, admin_action_id: a.id, admin_action_status: a.status } };
  }

  /** Executed by the approved admin action (checker: Compliance or Super Admin). */
  async executeApprovedAdjustment(tx: Tx, p: { org_id: string; lot_id: string; direction: 'loss' | 'gain'; qty_kg: string; reason_code: string;
    reason: string; evidence_refs: string[] }, makerId: string, adminActionId: string, req?: AppRequest) {
    return this.apply(tx, p.lot_id, p.direction === 'loss' ? 'adjust_loss' : 'adjust_gain', p.qty_kg, makerId, { reason_code: p.reason_code,
      reason: p.reason, evidence_refs: p.evidence_refs, admin_action_id: adminActionId }, req);
  }

  async isOrgOwner(db: Db, orgId: string, userId: string): Promise<boolean> {
    return (await db.organizationMember.count({ where: { orgId, userId, roleId: ROLE_OWNER, status: 'active', removedAt: null } })) > 0;
  }

  // ───────── status (§11.11) ─────────

  private async move(tx: Tx, l: InventoryLot, event: 'quarantine' | 'release' | 'close', data: Prisma.InventoryLotUncheckedUpdateInput,
    reason: string, req?: AppRequest) {
    let to: LotState;
    let audit: string;
    try {
      ({ to, audit } = transition(LOT_LIFECYCLE, l.status as LotState, event));
    } catch (e) {
      if (e instanceof InvalidTransitionError) {
        await this.audit.write(this.prisma, { action: 'lot.transition_rejected', resourceType: 'inventory_lot', resourceId: l.id,
          before: { status: l.status }, reason: event }, req);
        throw new AppError(409, 'INVALID_STATE_TRANSITION', e.message);
      }
      throw e;
    }
    const u = await tx.inventoryLot.update({ where: { id: l.id }, data: { ...data, status: to }, include: { storageLocation: true } });
    await this.audit.write(tx, { action: audit, resourceType: 'inventory_lot', resourceId: l.id, before: { status: l.status }, after: { status: to }, reason }, req);
    return this.lotView(u);
  }

  async quarantine(by: { kind: 'aggregator' | 'compliance'; userId: string; ctx?: OrgContext }, id: string, reason: string, req: AppRequest) {
    if (by.ctx) await this.requireInventoryRights(by.ctx);
    return this.prisma.$transaction(async (tx) => {
      const l = await this.lockLot(tx, id);
      if (by.ctx && l.orgId !== by.ctx.orgId) throw Errors.notFound();
      return this.move(tx, l, 'quarantine', { quarantinedByKind: by.kind, quarantinedBy: by.userId, quarantineReason: reason }, reason, req);
    });
  }

  async release(by: { kind: 'aggregator' | 'compliance'; userId: string; ctx?: OrgContext }, id: string, reason: string, req: AppRequest) {
    if (by.ctx) await this.requireInventoryRights(by.ctx);
    return this.prisma.$transaction(async (tx) => {
      const l = await this.lockLot(tx, id);
      if (by.ctx && l.orgId !== by.ctx.orgId) throw Errors.notFound();
      if (by.kind === 'aggregator' && l.status === 'quarantined' && l.quarantinedByKind !== 'aggregator') {
        throw Errors.forbidden('Only Compliance can release a lot that Compliance or the system quarantined (§11.11).');
      }
      // A release that would leave an empty lot active goes straight back through the system rules on the next movement.
      return this.move(tx, l, 'release', { quarantinedByKind: null, quarantinedBy: null, quarantineReason: null }, reason, req);
    });
  }

  async close(by: { kind: 'aggregator' | 'compliance'; userId: string; ctx?: OrgContext }, id: string, reason: string, req: AppRequest) {
    if (by.ctx) await this.requireInventoryRights(by.ctx);
    return this.prisma.$transaction(async (tx) => {
      const l = await this.lockLot(tx, id);
      if (by.ctx && l.orgId !== by.ctx.orgId) throw Errors.notFound();
      if (by.kind === 'aggregator' && l.status === 'quarantined') {
        throw Errors.forbidden('A quarantined lot is closed by Compliance (§11.11, LOT-01).');
      }
      if (!l.qtyAvailable.isZero() || !l.qtyReserved.isZero()) {
        throw Errors.conflict('LOT_NOT_EMPTY', 'A lot can be closed only when available and reserved are both 0.');
      }
      return this.move(tx, l, 'close', { closedAt: new Date() }, reason, req);
    });
  }

  // ───────── staff views and integrity ─────────

  async adminList(f: { status?: string; org_id?: string }) {
    const rows = await this.prisma.inventoryLot.findMany({ where: { ...(f.status ? { status: f.status } : {}), ...(f.org_id ? { orgId: f.org_id } : {}) },
      include: { storageLocation: true }, orderBy: { createdAt: 'desc' }, take: 500 });
    return rows.map((l) => this.lotView(l));
  }

  /** Mass balance per lot (§10.3, O-08): lot columns must equal the sums of its ledger. Returns violations. */
  async massBalanceViolations() {
    return this.prisma.$queryRaw<{ lot_id: string; org_id: string; field: string; lot_value: string; ledger_value: string }[]>`
      WITH s AS (
        SELECT l.id AS lot_id, l.org_id,
          l.qty_received, l.qty_returned_in, l.qty_reserved, l.qty_sold, l.qty_adjusted, l.qty_available,
          COALESCE(SUM(m.qty_kg) FILTER (WHERE m.type = 'receipt'), 0) AS m_received,
          COALESCE(SUM(m.qty_kg) FILTER (WHERE m.type = 'return_in'), 0) AS m_returned,
          COALESCE(SUM(m.qty_kg) FILTER (WHERE m.type = 'reserve'), 0) - COALESCE(SUM(m.qty_kg) FILTER (WHERE m.type IN ('release','dispatch')), 0) AS m_reserved,
          COALESCE(SUM(m.qty_kg) FILTER (WHERE m.type = 'dispatch'), 0) AS m_sold,
          COALESCE(SUM(m.qty_kg) FILTER (WHERE m.type = 'adjust_loss'), 0) - COALESCE(SUM(m.qty_kg) FILTER (WHERE m.type = 'adjust_gain'), 0) AS m_adjusted
        FROM inventory_lots l LEFT JOIN inventory_movements m ON m.lot_id = l.id GROUP BY l.id)
      SELECT lot_id::text, org_id::text, f.field, f.lot_value::text, f.ledger_value::text FROM s,
        LATERAL (VALUES ('qty_received', qty_received, m_received), ('qty_returned_in', qty_returned_in, m_returned),
                        ('qty_reserved', qty_reserved, m_reserved), ('qty_sold', qty_sold, m_sold), ('qty_adjusted', qty_adjusted, m_adjusted),
                        ('qty_available', qty_available, m_received + m_returned - m_reserved - m_sold - m_adjusted)) AS f(field, lot_value, ledger_value)
      WHERE f.lot_value <> f.ledger_value`;
  }

  /** Nightly job: every violation becomes a high-severity flag for reviewers (no automatic correction). */
  async runMassBalanceCheck(): Promise<{ lots_checked: number; violations: number }> {
    const v = await this.massBalanceViolations();
    for (const x of v) {
      await this.prisma.$transaction((tx) => raiseFlag(tx, this.audit, { ruleCode: 'inventory_mass_balance', severity: 'high',
        resourceType: 'inventory_lot', resourceId: x.lot_id, orgId: x.org_id, details: { field: x.field, lot: x.lot_value, ledger: x.ledger_value } }));
    }
    return { lots_checked: await this.prisma.inventoryLot.count(), violations: v.length };
  }
}
