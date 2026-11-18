import * as crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InventoryService } from '../src/modules/inventory/inventory.service';
import { OffersService } from '../src/modules/marketplace/offers.service';
import { bearer, createOrg, http, newStaff, newUser, Session, StaffSession, startApp, TestCtx } from './helpers';
import { approveAction, verifiedOrg } from './helpers-m1';
import { approvedAggregator, as, collectedRecord, CollectionWorld, collectionWorld, confirmedRecord, evidenceFile, ROLE } from './helpers-m2';

// M3 Inventory (v3.2 §4.2, §10.3, §11.11, §11.12, §12, §13.7). All data synthetic.
const API = '/api/v1';
let ctx: TestCtx;
let w: CollectionWorld;
let storageId: string;
let aggStaff: Session;
let checker: StaffSession;
let inv: InventoryService;

const idem = () => ({ 'Idempotency-Key': crypto.randomUUID() });
const A = () => as(w.aggOwner, w.agg.id);

async function newLot(extra: Record<string, unknown> = {}) {
  const r = await http(ctx).post(`${API}/lots`).set(A()).set(idem()).send({ storage_location_id: storageId, uco_grade: 'A', ...extra });
  if (r.status !== 201) throw new Error(`lot ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as { id: string; lot_code: string };
}
async function receive(lotId: string, recordIds: string[], key = crypto.randomUUID()) {
  return http(ctx).post(`${API}/lots/${lotId}/receive`).set(A()).set('Idempotency-Key', key).send({ record_ids: recordIds });
}
async function lot(id: string) {
  return (await http(ctx).get(`${API}/lots/${id}`).set(A())).body;
}
/** A lot holding `qty` kg from one confirmed collection record. */
async function stockedLot(qty = '100') {
  const l = await newLot();
  const c = await confirmedRecord(ctx, w, qty);
  const r = await receive(l.id, [c.rid]);
  if (r.status !== 201) throw new Error(`receive ${r.status} ${JSON.stringify(r.body)}`);
  return { ...l, rid: c.rid, requestId: c.id };
}
/** Direct call of the stored function as the owner role (test setup for movements whose endpoints arrive in M4/M6). */
async function ownerMove(lotId: string, type: string, qty: string, meta: Record<string, unknown> = {}) {
  return ctx.owner.$queryRawUnsafe(`SELECT * FROM inv_apply_movement($1::uuid, $2, $3::numeric, NULL, $4::jsonb)`, lotId, type, qty, JSON.stringify(meta));
}

beforeAll(async () => {
  ctx = await startApp({ RATE_LIMIT_AUTH_PER_MIN: '10000' });
  w = await collectionWorld(ctx, 'm3');
  checker = await newStaff(ctx, ['compliance'], 'm3chk');
  aggStaff = await newUser(ctx, 'm3aggstaff');
  await ctx.owner.organizationMember.create({ data: { orgId: w.agg.id, userId: aggStaff.userId, roleId: ROLE.staff, status: 'active', joinedAt: new Date() } });
  const s = await http(ctx).post(`${API}/storage-locations`).set(A())
    .send({ name: 'Synthetic Depot 1', address: '9 Synthetic Industrial Area', pincode: '431001', capacity_kg: '20000', ownership: 'own' });
  expect(s.status).toBe(201);
  storageId = s.body.id;
  inv = ctx.app.get(InventoryService);
}, 300000);
afterAll(async () => { await ctx.close(); });

describe('M3 storage and lots', () => {
  it('only aggregators with capability approved/restricted manage inventory (SPEC-30); lot codes are unique per org', async () => {
    const gen = await http(ctx).post(`${API}/storage-locations`).set(as(w.genOwner, w.gen.id))
      .send({ name: 'Kitchen store', address: '1 Synthetic Road', pincode: '431001', ownership: 'own' });
    expect(gen.body.error.code).toBe('ORG_TYPE_MISMATCH');
    const u = await newUser(ctx, 'm3none');
    const noCap = await verifiedOrg(ctx, u, w.compliance, 'aggregator');
    const r = await http(ctx).post(`${API}/storage-locations`).set(as(u, noCap.id))
      .send({ name: 'Depot', address: '2 Synthetic Industrial Area', pincode: '431001', ownership: 'own' });
    expect(r.body.error.code).toBe('CAPABILITY_NOT_APPROVED');
    const l = await newLot({ lot_code: 'SYN-LOT-001' });
    expect(l.lot_code).toBe('SYN-LOT-001');
    const dup = await http(ctx).post(`${API}/lots`).set(A()).set(idem()).send({ storage_location_id: storageId, lot_code: 'SYN-LOT-001' });
    expect(dup.body.error.code).toBe('LOT_CODE_TAKEN');
    const fresh = await lot(l.id);
    expect(fresh).toMatchObject({ status: 'active', qty_available: '0.000', qty_received: '0.000', source: 'collection' });
  });

  it('archived storage takes no new lots; a location with open lots cannot be archived', async () => {
    const s = await http(ctx).post(`${API}/storage-locations`).set(A()).send({ name: 'Temp Depot', address: '3 Synthetic Lane', pincode: '431001', ownership: 'third_party' });
    expect((await http(ctx).post(`${API}/storage-locations/${s.body.id}/archive`).set(A())).status).toBe(200);
    const l = await http(ctx).post(`${API}/lots`).set(A()).set(idem()).send({ storage_location_id: s.body.id });
    expect(l.body.error.code).toBe('STORAGE_ARCHIVED');
    const busy = await http(ctx).post(`${API}/storage-locations/${storageId}/archive`).set(A());
    expect(busy.body.error.code).toBe('STORAGE_HAS_OPEN_LOTS');
  });
});

describe('M3 collection → inventory', () => {
  it('F-13: a generator-confirmed record is received; quantities, movement and provenance are exact', async () => {
    const l = await newLot();
    const c = await confirmedRecord(ctx, w, '48.125');
    const receivable = await http(ctx).get(`${API}/lots/receivable-records`).set(A());
    expect(receivable.body.map((x: { record_id: string }) => x.record_id)).toContain(c.rid);
    const r = await receive(l.id, [c.rid]);
    expect(r.status).toBe(201);
    expect(r.body.lot).toMatchObject({ qty_received: '48.125', qty_available: '48.125', qty_reserved: '0.000', status: 'active' });
    const mv = await http(ctx).get(`${API}/lots/${l.id}/movements`).set(A());
    expect(mv.body).toHaveLength(1);
    expect(mv.body[0]).toMatchObject({ type: 'receipt', qty_kg: '48.125', collection_record_id: c.rid });
    const prov = await http(ctx).get(`${API}/lots/${l.id}/provenance`).set(A());
    expect(prov.body[0]).toMatchObject({ collection_record_id: c.rid, collection_request_id: c.id, site: { name: 'Synthetic Kitchen M3', pincode: '431001' } });
    expect(prov.body[0].generator_org).toMatch(/Synthetic generator/);
    expect((await http(ctx).get(`${API}/lots/receivable-records`).set(A())).body.map((x: { record_id: string }) => x.record_id)).not.toContain(c.rid);
    expect(await ctx.owner.auditLog.count({ where: { action: 'inventory.receipt', resourceId: l.id } })).toBe(1);
  });

  it('C-02 / C-01: unconfirmed, overdue, disputed and superseded records cannot be received (422 RECORD_NOT_CONFIRMED)', async () => {
    const l = await newLot();
    const collected = await collectedRecord(ctx, w);
    const c02 = await receive(l.id, [collected.rid]);
    expect(c02.status).toBe(422);
    expect(c02.body.error.code).toBe('RECORD_NOT_CONFIRMED');
    // C-01: the reminder job marks it overdue; it still can't be received.
    await ctx.app.get((await import('../src/modules/collections/collections.service')).CollectionsService)
      .runConfirmationReminders(new Date(Date.now() + 49 * 3600_000));
    expect((await ctx.owner.collectionRequest.findUniqueOrThrow({ where: { id: collected.id } })).confirmationOverdueAt).not.toBeNull();
    expect((await receive(l.id, [collected.rid])).body.error.code).toBe('RECORD_NOT_CONFIRMED');
    // Disputed after confirmation.
    const disputed = await confirmedRecord(ctx, w);
    await http(ctx).post(`${API}/collections/${disputed.id}/records/${disputed.rid}/dispute`).set(as(w.genOwner, w.gen.id))
      .send({ description: 'Quantity looks wrong to us' });
    expect((await receive(l.id, [disputed.rid])).body.error.code).toBe('RECORD_NOT_CONFIRMED');
    // A superseded original (ordinary correction before confirmation) is never receivable; its successor is.
    const orig = await collectedRecord(ctx, w);
    const photo = await evidenceFile(ctx, w.aggOwner, w.agg.id);
    const sup = await http(ctx).post(`${API}/collections/${orig.id}/records/${orig.rid}/supersede`).set(A()).set(idem())
      .send({ qty: '47.000', unit: 'kg', measurement_method: 'platform_scale', reason: 'Tare not subtracted', evidence: [{ file_id: photo, kind: 'scale_photo' }] });
    await http(ctx).post(`${API}/collections/${orig.id}/records/${sup.body.id}/aggregator-confirm`).set(A());
    await http(ctx).post(`${API}/collections/${orig.id}/records/${sup.body.id}/confirm`).set(as(w.genOwner, w.gen.id));
    expect((await receive(l.id, [orig.rid])).body.error.code).toBe('RECORD_NOT_CONFIRMED');
    expect((await receive(l.id, [sup.body.id])).status).toBe(201);
    expect((await lot(l.id)).qty_received).toBe('47.000');
  });

  it('F-14: a record is received once — second lot, retries with a new key, and concurrent receipts all give one receipt', async () => {
    const l1 = await newLot();
    const l2 = await newLot();
    const c = await confirmedRecord(ctx, w);
    expect((await receive(l1.id, [c.rid])).status).toBe(201);
    const second = await receive(l2.id, [c.rid]);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('RECORD_ALREADY_RECEIVED');
    const c2 = await confirmedRecord(ctx, w);
    const both = await Promise.all([receive(l1.id, [c2.rid]), receive(l2.id, [c2.rid])]);
    expect(both.map((x) => x.status).sort()).toEqual([201, 409]);
    expect(await ctx.owner.inventoryMovement.count({ where: { collectionRecordId: c2.rid, type: 'receipt' } })).toBe(1);
    expect((await receive(l1.id, [crypto.randomUUID()])).status).toBe(404);
    const dupBody = await receive(l1.id, [c.rid, c.rid]);
    expect(dupBody.status).toBe(400);
  });

  it('idempotency: the same receive request with the same key returns the same response and one movement', async () => {
    const l = await newLot();
    const c = await confirmedRecord(ctx, w);
    const key = crypto.randomUUID();
    const a = await receive(l.id, [c.rid], key);
    const b = await receive(l.id, [c.rid], key);
    expect(b.status).toBe(201);
    expect(b.body).toEqual(a.body);
    expect(await ctx.owner.inventoryMovement.count({ where: { lotId: l.id } })).toBe(1);
  });

  it('receipts are all-or-nothing: one bad record rolls back the whole request', async () => {
    const l = await newLot();
    const good = await confirmedRecord(ctx, w);
    const bad = await collectedRecord(ctx, w);
    expect((await receive(l.id, [good.rid, bad.rid])).status).toBe(422);
    expect((await lot(l.id)).qty_received).toBe('0.000');
    expect((await receive(l.id, [good.rid])).status).toBe(201);
  });

  it('XLOT-10: once R is received, a record superseding R (dispute-resolution correction) can never be received', async () => {
    const l = await stockedLot('50');
    const rec = await ctx.owner.collectionRecord.findUniqueOrThrow({ where: { id: l.rid } });
    const dispute = await ctx.owner.dispute.create({ data: { subjectType: 'collection', subjectId: l.requestId, category: 'collection_quantity',
      description: 'Synthetic fixture', slaDueAt: new Date(Date.now() + 86400_000) } });
    const action = await ctx.owner.adminAction.create({ data: { actionType: 'test.fixture', targetType: 'dispute', targetId: dispute.id, payload: {},
      reason: 'Synthetic fixture for XLOT-10', makerId: w.compliance.userId, status: 'approved', checkerId: checker.userId,
      checkerAt: new Date(), executedAt: new Date() } }); // an approved dispute resolution (M6 creates these for real)
    const rPrime = await ctx.owner.collectionRecord.create({ data: { assignmentId: rec.assignmentId, requestId: rec.requestId, qtyKg: '45.000',
      measurementMethod: 'platform_scale', agentUserId: rec.agentUserId, submittedBy: w.compliance.userId, supersedesId: rec.id,
      correctionKind: 'dispute_resolution', createdByDisputeId: dispute.id, adminActionId: action.id } });
    await ctx.owner.collectionConfirmation.create({ data: { recordId: rPrime.id, party: 'generator', decision: 'confirm', userId: w.genOwner.userId } });
    const l2 = await newLot();
    const r = await receive(l2.id, [rPrime.id]);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('RECORD_ALREADY_RECEIVED');
  });

  it('another aggregator cannot receive this aggregator\'s records (404)', async () => {
    const o = await newUser(ctx, 'm3other');
    const other = await approvedAggregator(ctx, o, w.compliance);
    const s = await http(ctx).post(`${API}/storage-locations`).set(as(o, other.id)).send({ name: 'Other Depot', address: '7 Synthetic Lane', pincode: '431001', ownership: 'own' });
    const ol = await http(ctx).post(`${API}/lots`).set(as(o, other.id)).set(idem()).send({ storage_location_id: s.body.id });
    const c = await confirmedRecord(ctx, w);
    const r = await http(ctx).post(`${API}/lots/${ol.body.id}/receive`).set(as(o, other.id)).set(idem()).send({ record_ids: [c.rid] });
    expect(r.status).toBe(404);
  });
});

describe('M3 adjustments (P-08, maker-checker)', () => {
  it('≤ P-08 (2% of inflow) applies directly and is flagged; quantities stay exact to the gram', async () => {
    const l = await stockedLot('100');
    const ev = await evidenceFile(ctx, w.aggOwner, w.agg.id);
    const loss = await http(ctx).post(`${API}/lots/${l.id}/adjustments`).set(as(aggStaff, w.agg.id)).set(idem())
      .send({ direction: 'loss', qty_kg: '1.875', reason_code: 'leakage', reason: 'Drum seal leaked overnight', evidence_file_ids: [ev] });
    expect(loss.status).toBe(201);
    expect(loss.body.applied).toBe(true);
    const gain = await http(ctx).post(`${API}/lots/${l.id}/adjustments`).set(A()).set(idem())
      .send({ direction: 'gain', qty_kg: '0.125', reason_code: 'stock_count', reason: 'Recount found extra oil', evidence_file_ids: [ev] });
    expect(gain.status).toBe(201);
    expect(await lot(l.id)).toMatchObject({ qty_received: '100.000', qty_adjusted: '1.750', qty_available: '98.250' });
    expect(await ctx.owner.fraudFlag.count({ where: { ruleCode: 'inventory_adjustment', orgId: w.agg.id, resourceId: loss.body.movement_id } })).toBe(1);
    const bad = await http(ctx).post(`${API}/lots/${l.id}/adjustments`).set(A()).set(idem())
      .send({ direction: 'loss', qty_kg: '1.2345', reason_code: 'leakage', reason: 'Too precise', evidence_file_ids: [ev] });
    expect(bad.status).toBe(400);
    const noEv = await http(ctx).post(`${API}/lots/${l.id}/adjustments`).set(A()).set(idem())
      .send({ direction: 'loss', qty_kg: '1', reason_code: 'leakage', reason: 'No evidence attached', evidence_file_ids: [] });
    expect(noEv.status).toBe(400);
    const genEv = await evidenceFile(ctx, w.genOwner, w.gen.id);
    expect((await http(ctx).post(`${API}/lots/${l.id}/adjustments`).set(A()).set(idem())
      .send({ direction: 'loss', qty_kg: '1', reason_code: 'leakage', reason: 'Foreign evidence', evidence_file_ids: [genEv] })).status).toBe(404);
  });

  it('TM-C9: above P-08 → owner request becomes an admin action (202); staff 403; nothing moves until a checker approves', async () => {
    const l = await stockedLot('100');
    const ev = await evidenceFile(ctx, w.aggOwner, w.agg.id);
    const body = { direction: 'loss', qty_kg: '10', reason_code: 'stock_count', reason: 'Quarterly count shortfall', evidence_file_ids: [ev] };
    expect((await http(ctx).post(`${API}/lots/${l.id}/adjustments`).set(as(aggStaff, w.agg.id)).set(idem()).send(body)).status).toBe(403);
    const req = await http(ctx).post(`${API}/lots/${l.id}/adjustments`).set(A()).set(idem()).send(body);
    expect(req.status).toBe(202);
    expect(req.body).toMatchObject({ applied: false, admin_action_status: 'pending' });
    expect((await lot(l.id)).qty_available).toBe('100.000');
    expect((await lot(l.id)).pending_adjustments[0].admin_action_id).toBe(req.body.admin_action_id);
    // The maker (a participant) can't approve; a Compliance checker can.
    expect((await http(ctx).post(`${API}/admin/actions/${req.body.admin_action_id}/approve`).set(bearer(w.aggOwner)).send({})).status).toBe(403);
    const ap = await approveAction(ctx, checker, req.body.admin_action_id);
    expect(ap.status).toBe(200);
    expect(await lot(l.id)).toMatchObject({ qty_available: '90.000', qty_adjusted: '10.000' });
    const mv = await ctx.owner.inventoryMovement.findFirstOrThrow({ where: { lotId: l.id, type: 'adjust_loss' } });
    expect(mv.adminActionId).toBe(req.body.admin_action_id);
    expect(mv.actorId).toBe(w.aggOwner.userId);
  });

  it('an approval that no longer fits the lot goes stale (409), and a loss above available is refused up front', async () => {
    const l = await stockedLot('100');
    const ev = await evidenceFile(ctx, w.aggOwner, w.agg.id);
    const req = await http(ctx).post(`${API}/lots/${l.id}/adjustments`).set(A()).set(idem())
      .send({ direction: 'loss', qty_kg: '60', reason_code: 'stock_count', reason: 'Big shortfall found', evidence_file_ids: [ev] });
    expect(req.status).toBe(202);
    await ctx.owner.$transaction(async (tx) => { await inv.reserve(tx as never, [{ lot_id: l.id, qty_kg: '50' }], w.aggOwner.userId); });
    const ap = await approveAction(ctx, checker, req.body.admin_action_id);
    expect(ap.status).toBe(409);
    expect(ap.body.error.code).toBe('STALE_ACTION');
    expect((await lot(l.id)).qty_available).toBe('50.000');
    const tooMuch = await http(ctx).post(`${API}/lots/${l.id}/adjustments`).set(A()).set(idem())
      .send({ direction: 'loss', qty_kg: '51', reason_code: 'leakage', reason: 'More than we have', evidence_file_ids: [ev] });
    expect(tooMuch.body.error.code).toBe('INSUFFICIENT_QUANTITY');
  });
});

describe('M3 concurrency and integrity (TM-C8)', () => {
  it('O-02: two reservations race for the last 500 kg — one succeeds, the other 409 INSUFFICIENT_QUANTITY, never negative', async () => {
    const l = await stockedLot('500');
    const attempt = () => ctx.owner.$transaction(async (tx) => inv.reserve(tx as never, [{ lot_id: l.id, qty_kg: '500' }], w.aggOwner.userId))
      .then(() => 'ok', (e: { code?: string }) => e.code ?? 'error');
    const results = await Promise.all([attempt(), attempt()]);
    expect(results.sort()).toEqual(['INSUFFICIENT_QUANTITY', 'ok']);
    expect(await lot(l.id)).toMatchObject({ qty_available: '0.000', qty_reserved: '500.000', status: 'active' });
  });

  it('ordered locks: crossing multi-lot reservations do not deadlock', async () => {
    const a = await stockedLot('100');
    const b = await stockedLot('100');
    const go = (items: { lot_id: string; qty_kg: string }[]) => ctx.owner.$transaction(async (tx) => inv.reserve(tx as never, items, w.aggOwner.userId));
    await Promise.all([go([{ lot_id: a.id, qty_kg: '10' }, { lot_id: b.id, qty_kg: '10' }]), go([{ lot_id: b.id, qty_kg: '10' }, { lot_id: a.id, qty_kg: '10' }])]);
    expect((await lot(a.id)).qty_reserved).toBe('20.000');
    expect((await lot(b.id)).qty_reserved).toBe('20.000');
  });

  it('the app role cannot write quantities, ownership or the ledger directly; the DB checks balance and states (L-02)', async () => {
    const l = await stockedLot('20');
    await expect(ctx.appDb.$executeRawUnsafe(`UPDATE inventory_lots SET qty_available = qty_available + 5 WHERE id = '${l.id}'`)).rejects.toThrow(/LOT_QUANTITY_GUARD/);
    await expect(ctx.appDb.$executeRawUnsafe(`UPDATE inventory_lots SET org_id = '${w.gen.id}' WHERE id = '${l.id}'`)).rejects.toThrow(/LOT_QUANTITY_GUARD/);
    await expect(ctx.appDb.$executeRawUnsafe(`UPDATE inventory_lots SET status = 'depleted' WHERE id = '${l.id}'`)).rejects.toThrow(/LOT_STATUS_GUARD/);
    await expect(ctx.appDb.$executeRawUnsafe(`UPDATE inventory_movements SET qty_kg = 1 WHERE lot_id = '${l.id}'`)).rejects.toThrow();
    await expect(ctx.appDb.$executeRawUnsafe(`DELETE FROM inventory_lots WHERE id = '${l.id}'`)).rejects.toThrow();
    await expect(ctx.appDb.$executeRawUnsafe(`INSERT INTO inventory_lots (id, org_id, lot_code, storage_location_id, created_by, qty_received, qty_available)
      VALUES (gen_random_uuid(), '${w.agg.id}', 'SYN-SNEAK', '${storageId}', '${w.aggOwner.userId}', 100, 100)`)).rejects.toThrow(/LOT_QUANTITY_GUARD/);
    // Even the owner role cannot break the balance or the state CHECKs.
    await expect(ctx.owner.$executeRawUnsafe(`UPDATE inventory_lots SET qty_available = qty_available + 1 WHERE id = '${l.id}'`)).rejects.toThrow();
    await expect(ctx.owner.$executeRawUnsafe(`UPDATE inventory_lots SET status = 'bogus' WHERE id = '${l.id}'`)).rejects.toThrow();
    await expect(ctx.owner.$executeRawUnsafe(`UPDATE inventory_lots SET status = 'closed' WHERE id = '${l.id}'`)).rejects.toThrow();
    // The function itself refuses unsupported types (P1) and quantities beyond 3 decimals.
    await expect(ownerMove(l.id, 'split', '1')).rejects.toThrow(/MOVEMENT_TYPE_NOT_SUPPORTED/);
    await expect(ownerMove(l.id, 'adjust_loss', '0.0001', { reason_code: 'x_y_z', reason: 'too precise' })).rejects.toThrow(/INVALID_QUANTITY/);
  });

  it('XLOT-04 / XLOT-07: correction movements never cross orgs and gains never go cross-lot', async () => {
    const mine = await stockedLot('30');
    const o = await newUser(ctx, 'm3x');
    const other = await approvedAggregator(ctx, o, w.compliance);
    const s = await http(ctx).post(`${API}/storage-locations`).set(as(o, other.id)).send({ name: 'X Depot', address: '8 Synthetic Lane', pincode: '431001', ownership: 'own' });
    const theirs = await http(ctx).post(`${API}/lots`).set(as(o, other.id)).set(idem()).send({ storage_location_id: s.body.id });
    const meta = { correction_kind: 'cross_lot', correction_origin_lot_id: theirs.body.id, collection_record_id: mine.rid, correction_record_id: mine.rid,
      dispute_id: crypto.randomUUID(), admin_action_id: crypto.randomUUID(), reason_code: 'collection_overstated', reason: 'synthetic' };
    await expect(ownerMove(mine.id, 'adjust_loss', '1', meta)).rejects.toThrow(/CROSS_ORG_CORRECTION/);
    const sameOrg = await stockedLot('30');
    await expect(ownerMove(mine.id, 'adjust_gain', '1', { ...meta, correction_origin_lot_id: sameOrg.id })).rejects.toThrow(/CROSS_LOT_GAIN_NOT_ALLOWED/);
  });

  it('mass balance: after receipts, reservations, dispatch and adjustments every lot matches its ledger (0 violations)', async () => {
    const l = await stockedLot('80');
    await ctx.owner.$transaction(async (tx) => { await inv.reserve(tx as never, [{ lot_id: l.id, qty_kg: '30' }], w.aggOwner.userId); });
    await ownerMove(l.id, 'dispatch', '20');
    await ownerMove(l.id, 'release', '10');
    expect(await lot(l.id)).toMatchObject({ qty_received: '80.000', qty_reserved: '0.000', qty_sold: '20.000', qty_available: '60.000' });
    const staff = await newStaff(ctx, ['support'], 'm3ops');
    const mb = await http(ctx).get(`${API}/admin/inventory/mass-balance`).set(bearer(staff));
    expect(mb.status).toBe(200);
    expect(mb.body.violations).toEqual([]);
    const job = await inv.runMassBalanceCheck();
    expect(job.violations).toBe(0);
  });
});

describe('M3 lot lifecycle (§11.11)', () => {
  it('quarantine blocks receipts and reservations; who quarantined decides who may release', async () => {
    const l = await stockedLot('40');
    const q = await http(ctx).post(`${API}/lots/${l.id}/quarantine`).set(A()).send({ reason: 'Water found in the drum' });
    expect(q.body.status).toBe('quarantined');
    const c = await confirmedRecord(ctx, w);
    expect((await receive(l.id, [c.rid])).body.error.code).toBe('LOT_NOT_ACTIVE');
    await expect(ctx.owner.$transaction(async (tx) => inv.reserve(tx as never, [{ lot_id: l.id, qty_kg: '1' }], w.aggOwner.userId)))
      .rejects.toMatchObject({ code: 'LOT_NOT_ACTIVE' });
    expect((await http(ctx).post(`${API}/lots/${l.id}/release`).set(A()).send({ reason: 'Water drained and checked' })).body.status).toBe('active');
    const cq = await http(ctx).post(`${API}/admin/lots/${l.id}/quarantine`).set(bearer(checker)).send({ reason: 'Compliance hold for testing' });
    expect(cq.body).toMatchObject({ status: 'quarantined', quarantined_by_kind: 'compliance' });
    expect((await http(ctx).post(`${API}/lots/${l.id}/release`).set(A()).send({ reason: 'We want it back' })).status).toBe(403);
    expect((await http(ctx).post(`${API}/admin/lots/${l.id}/release`).set(bearer(checker)).send({ reason: 'Hold lifted after review' })).body.status).toBe('active');
    expect((await http(ctx).post(`${API}/admin/lots/${l.id}/quarantine`).set(bearer(w.aggOwner)).send({ reason: 'participant tries admin' })).status).toBe(403);
  });

  it('depletion is automatic (and closes the lot\'s offers); a receipt replenishes; close needs zero; closed is terminal', async () => {
    const l = await stockedLot('25');
    const offer = await http(ctx).post(`${API}/offers`).set(A())
      .send({ lot_id: l.id, qty_offered: '25', indicative_price_paise_per_kg: '4500', valid_until: new Date(Date.now() + 7 * 86400_000).toISOString() });
    await http(ctx).post(`${API}/offers/${offer.body.id}/publish`).set(A());
    expect((await http(ctx).post(`${API}/lots/${l.id}/close`).set(A()).send({ reason: 'Trying to close a full lot' })).body.error.code).toBe('LOT_NOT_EMPTY');
    await ctx.owner.$transaction(async (tx) => {
      await inv.reserve(tx as never, [{ lot_id: l.id, qty_kg: '25' }], w.aggOwner.userId);
      await inv.apply(tx as never, l.id, 'dispatch', '25', w.aggOwner.userId, {}); // the service path DealPass dispatch uses (M4)
    });
    expect((await lot(l.id)).status).toBe('depleted');
    expect((await http(ctx).get(`${API}/offers/${offer.body.id}`).set(A())).body.status).toBe('closed');
    expect(await ctx.owner.auditLog.count({ where: { action: 'lot.depleted', resourceId: l.id } })).toBe(1);
    const c = await confirmedRecord(ctx, w, '5');
    expect((await receive(l.id, [c.rid])).status).toBe(201);
    expect((await lot(l.id)).status).toBe('active');
    const ev = await evidenceFile(ctx, w.aggOwner, w.agg.id);
    const req = await http(ctx).post(`${API}/lots/${l.id}/adjustments`).set(A()).set(idem())
      .send({ direction: 'loss', qty_kg: '5', reason_code: 'contamination_disposal', reason: 'Disposed of contaminated oil', evidence_file_ids: [ev] });
    await approveAction(ctx, checker, req.body.admin_action_id);
    expect((await lot(l.id)).status).toBe('depleted');
    const closed = await http(ctx).post(`${API}/lots/${l.id}/close`).set(A()).send({ reason: 'Lot finished' });
    expect(closed.body.status).toBe('closed');
    const c2 = await confirmedRecord(ctx, w);
    expect((await receive(l.id, [c2.rid])).body.error.code).toBe('LOT_CLOSED');
    expect((await http(ctx).post(`${API}/lots/${l.id}/quarantine`).set(A()).send({ reason: 'closed lots stay closed' })).body.error.code)
      .toBe('INVALID_STATE_TRANSITION');
  });

  it('LOT-01: a quarantined lot at zero is closed by Compliance, not by the aggregator', async () => {
    const l = await newLot();
    await http(ctx).post(`${API}/lots/${l.id}/quarantine`).set(A()).send({ reason: 'Suspected contamination' });
    expect((await http(ctx).post(`${API}/lots/${l.id}/close`).set(A()).send({ reason: 'Write it off' })).status).toBe(403);
    const ok = await http(ctx).post(`${API}/admin/lots/${l.id}/close`).set(bearer(checker)).send({ reason: 'Written-off quarantined lot' });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('closed');
  });
});

describe('M3 offers and marketplace (§11.12, §13.7)', () => {
  const until = () => new Date(Date.now() + 7 * 86400_000).toISOString();

  it('publish guards: qty ≤ available, lot active, capability approved; edits only in draft/paused', async () => {
    const l = await stockedLot('60');
    const big = await http(ctx).post(`${API}/offers`).set(A()).send({ lot_id: l.id, qty_offered: '61', indicative_price_paise_per_kg: '4500', valid_until: until() });
    expect(big.status).toBe(201);
    expect((await http(ctx).post(`${API}/offers/${big.body.id}/publish`).set(A())).body.error.code).toBe('INSUFFICIENT_QUANTITY');
    const o = await http(ctx).post(`${API}/offers`).set(A())
      .send({ lot_id: l.id, qty_offered: '50', min_order_kg: '10', indicative_price_paise_per_kg: '4650', quality: { ffa_pct: '4.5' }, valid_until: until() });
    await http(ctx).post(`${API}/lots/${l.id}/quarantine`).set(A()).send({ reason: 'Short check' });
    expect((await http(ctx).post(`${API}/offers/${o.body.id}/publish`).set(A())).body.error.code).toBe('LOT_NOT_ACTIVE');
    await http(ctx).post(`${API}/lots/${l.id}/release`).set(A()).send({ reason: 'Check passed' });
    await ctx.owner.aggregator.update({ where: { orgId: w.agg.id }, data: { capabilityStatus: 'restricted' } });
    try {
      expect((await http(ctx).post(`${API}/offers/${o.body.id}/publish`).set(A())).body.error.code).toBe('CAPABILITY_NOT_APPROVED');
    } finally {
      await ctx.owner.aggregator.update({ where: { orgId: w.agg.id }, data: { capabilityStatus: 'approved' } });
    }
    const pub = await http(ctx).post(`${API}/offers/${o.body.id}/publish`).set(A());
    expect(pub.body.status).toBe('published');
    expect((await http(ctx).patch(`${API}/offers/${o.body.id}`).set(A()).send({ qty_offered: '40' })).status).toBe(409);
    expect((await http(ctx).post(`${API}/offers/${o.body.id}/pause`).set(A())).body.status).toBe('paused');
    expect((await http(ctx).patch(`${API}/offers/${o.body.id}`).set(A()).send({ qty_offered: '40' })).body.qty_offered).toBe('40.000');
    expect((await http(ctx).post(`${API}/offers/${o.body.id}/publish`).set(A())).body.status).toBe('published');
    // An offer reserves nothing.
    expect((await lot(l.id)).qty_reserved).toBe('0.000');
  });

  it('buyers browse masked offers; generators and unverified orgs cannot; expiry and close follow §11.12', async () => {
    const l = await stockedLot('70');
    const o = await http(ctx).post(`${API}/offers`).set(A())
      .send({ lot_id: l.id, qty_offered: '70', indicative_price_paise_per_kg: '4400', district: 'Synthetic District', valid_until: until() });
    await http(ctx).post(`${API}/offers/${o.body.id}/publish`).set(A());
    const bOwner = await newUser(ctx, 'm3buyer');
    const buyer = await verifiedOrg(ctx, bOwner, w.compliance, 'buyer');
    const list = await http(ctx).get(`${API}/marketplace/offers?district=Synthetic%20District`).set(as(bOwner, buyer.id));
    expect(list.status).toBe(200);
    const card = list.body.find((x: { id: string }) => x.id === o.body.id);
    expect(card).toMatchObject({ seller: 'Verified aggregator', qty_offered: '70.000', indicative_price_paise_per_kg: '4400' });
    expect(JSON.stringify(card)).not.toContain(w.agg.id);
    expect(JSON.stringify(card)).not.toContain(l.lot_code);
    expect((await http(ctx).get(`${API}/marketplace/offers`).set(as(w.genOwner, w.gen.id))).body.error.code).toBe('ORG_TYPE_MISMATCH');
    // UAT-17 regression: §5.2 — collection agents of an approved aggregator cannot browse offers.
    expect((await http(ctx).get(`${API}/marketplace/offers`).set(as(w.agent, w.agg.id))).status).toBe(403);
    const u = await newUser(ctx, 'm3unv');
    const unv = await createOrg(ctx, u, 'buyer');
    expect((await http(ctx).get(`${API}/marketplace/offers`).set(as(u, unv.id))).body.error.code).toBe('ORG_NOT_VERIFIED');
    // Expiry (system) and close (aggregator).
    const n = await ctx.app.get(OffersService).runExpiry(new Date(Date.now() + 8 * 86400_000));
    expect(n).toBeGreaterThanOrEqual(1);
    expect((await http(ctx).get(`${API}/offers/${o.body.id}`).set(A())).body.status).toBe('expired');
    expect((await http(ctx).get(`${API}/marketplace/offers`).set(as(bOwner, buyer.id))).body.map((x: { id: string }) => x.id)).not.toContain(o.body.id);
    expect((await http(ctx).post(`${API}/offers/${o.body.id}/publish`).set(A())).status).toBe(409);
    expect((await http(ctx).post(`${API}/offers/${o.body.id}/close`).set(A())).body.status).toBe('closed');
  });
});

describe('M3 cross-tenant isolation (S-01)', () => {
  it('another aggregator and the generator get 404 on every lot, storage and offer operation', async () => {
    const l = await stockedLot('15');
    const offer = await http(ctx).post(`${API}/offers`).set(A())
      .send({ lot_id: l.id, qty_offered: '15', indicative_price_paise_per_kg: '4500', valid_until: new Date(Date.now() + 86400_000).toISOString() });
    const o = await newUser(ctx, 'm3spy');
    const spy = await approvedAggregator(ctx, o, w.compliance);
    const probes: [string, string, Record<string, unknown>?][] = [
      ['get', `/lots/${l.id}`], ['get', `/lots/${l.id}/movements`], ['get', `/lots/${l.id}/provenance`],
      ['post', `/lots/${l.id}/receive`, { record_ids: [l.rid] }], ['post', `/lots/${l.id}/quarantine`, { reason: 'not ours at all' }],
      ['post', `/lots/${l.id}/release`, { reason: 'not ours at all' }], ['post', `/lots/${l.id}/close`, { reason: 'not ours at all' }],
      ['post', `/lots/${l.id}/adjustments`, { direction: 'loss', qty_kg: '1', reason_code: 'leakage', reason: 'not ours at all',
        evidence_file_ids: [crypto.randomUUID()] }],
      ['post', `/storage-locations/${storageId}/archive`], ['get', `/offers/${offer.body.id}`], ['post', `/offers/${offer.body.id}/publish`],
      ['post', `/offers/${offer.body.id}/close`], ['patch', `/offers/${offer.body.id}`, { qty_offered: '1' }],
    ];
    const leaks: string[] = [];
    for (const [m, p, b] of probes) {
      const r = m === 'get' ? http(ctx).get(`${API}${p}`) : m === 'patch' ? http(ctx).patch(`${API}${p}`).send(b ?? {}) : http(ctx).post(`${API}${p}`).send(b ?? {});
      const res = await r.set(as(o, spy.id)).set(idem());
      if (res.status !== 404) leaks.push(`${m} ${p} → ${res.status}`);
    }
    const lots = await http(ctx).get(`${API}/lots`).set(as(o, spy.id));
    if (lots.body.some((x: { id: string }) => x.id === l.id)) leaks.push('lot list');
    expect(leaks).toEqual([]);
    // Agents have no inventory rights at all.
    expect((await http(ctx).get(`${API}/lots/${l.id}`).set(as(w.agent, w.agg.id))).status).toBe(403);
  });

  it('a participant cannot reach the admin inventory routes (S-04)', async () => {
    expect((await http(ctx).get(`${API}/admin/lots`).set(bearer(w.aggOwner))).status).toBe(403);
    expect((await http(ctx).get(`${API}/admin/inventory/mass-balance`).set(bearer(w.aggOwner))).status).toBe(403);
  });
});
