import * as crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startApp, TestCtx } from './helpers';
import { addVersion, bareDeal, dealWorld, DealWorld } from './helpers-m4';

// M4 Increment 2 — database integrity controls added for the Increment 1 review findings (DB3-01, DB3-02, DB3-05; TEST-01 to
// TEST-04). These are database-constraint tests, so the fixtures are written directly (owner client) and each control is then
// exercised as the restricted app role, and where relevant also as the owner.
let ctx: TestCtx;
let w: DealWorld;

beforeAll(async () => {
  ctx = await startApp();
  w = await dealWorld(ctx, 'm4i');
});
afterAll(async () => { await ctx.close(); });

async function twoDeals() {
  const a = await bareDeal(ctx, w);
  const va = await addVersion(ctx, w, a.id);
  const b = await bareDeal(ctx, w);
  const vb = await addVersion(ctx, w, b.id);
  return { a, va, b, vb };
}

describe('deal_confirmations: every reference stays inside its deal (DB3-02, TEST-01)', () => {
  it('a confirmation naming another deal\'s version is refused, for the app role and the owner', async () => {
    const { a, vb } = await twoDeals();
    const data = { dealId: a.id, dealVersionId: vb.id, orgId: w.buyer.id, userId: w.buyerOwner.userId, type: 'terms_accept', dealStatusAtAction: 'negotiating' };
    await expect(ctx.appDb.dealConfirmation.create({ data })).rejects.toThrow(/CONFIRMATION_GUARD: the version must belong to the same deal/);
    await expect(ctx.owner.dealConfirmation.create({ data })).rejects.toThrow(/CONFIRMATION_GUARD/);
  });

  it('a claim waiver naming another deal\'s determination is refused', async () => {
    const { a, va, b, vb } = await twoDeals();
    const detB = await ctx.owner.dealQuantityDetermination.create({ data: { dealId: b.id, method: 'tolerance_rule', finalQtyKg: '998.000', basisVersionId: vb.id,
      pricePaisePerKg: 6000n } });
    await expect(ctx.appDb.dealConfirmation.create({ data: { dealId: a.id, dealVersionId: va.id, orgId: w.buyer.id, userId: w.buyerOwner.userId,
      type: 'claim_waiver', determinationId: detB.id, dealStatusAtAction: 'quantity_final' } }))
      .rejects.toThrow(/CONFIRMATION_GUARD: the determination must belong to the same deal/);
  });

  it('only the buyer or the seller organisation can confirm on a deal', async () => {
    const { a, va } = await twoDeals();
    await expect(ctx.appDb.dealConfirmation.create({ data: { dealId: a.id, dealVersionId: va.id, orgId: w.outsider.id, userId: w.outsiderOwner.userId,
      type: 'terms_accept', dealStatusAtAction: 'negotiating' } })).rejects.toThrow(/CONFIRMATION_GUARD: only the buyer or the seller/);
    // The same insert for a party succeeds (the guard is not a blanket refusal).
    const ok = await ctx.appDb.dealConfirmation.create({ data: { dealId: a.id, dealVersionId: va.id, orgId: w.seller.id, userId: w.sellerOwner.userId,
      type: 'terms_accept', dealStatusAtAction: 'negotiating' } });
    expect(ok.id).toBeTruthy();
  });

  it('a party may confirm a quantity more than once on a version; other confirmation types stay once per version and org', async () => {
    const { a, va } = await twoDeals();
    const base = { dealId: a.id, dealVersionId: va.id, orgId: w.buyer.id, userId: w.buyerOwner.userId, dealStatusAtAction: 'received' };
    await ctx.appDb.dealConfirmation.create({ data: { ...base, type: 'quantity_confirm', confirmedValues: { qty_kg: '960.000' } } });
    await ctx.appDb.dealConfirmation.create({ data: { ...base, type: 'quantity_confirm', confirmedValues: { qty_kg: '970.000' } } });
    await ctx.appDb.dealConfirmation.create({ data: { ...base, type: 'receipt' } });
    // Prisma names the violated unique index by its columns (deal_confirmations_one_per_version is the only unique on these three).
    await expect(ctx.appDb.dealConfirmation.create({ data: { ...base, type: 'receipt' } }))
      .rejects.toThrow(/Unique constraint failed on the fields: \(`deal_version_id`,`org_id`,`type`\)/);
  });

  it('TEST-04: confirmations are immutable for the owner role too (APPEND_ONLY trigger)', async () => {
    const { a, va } = await twoDeals();
    const c = await ctx.appDb.dealConfirmation.create({ data: { dealId: a.id, dealVersionId: va.id, orgId: w.buyer.id, userId: w.buyerOwner.userId,
      type: 'terms_accept', dealStatusAtAction: 'negotiating' } });
    await expect(ctx.owner.$executeRawUnsafe(`UPDATE deal_confirmations SET type = 'terms_reject' WHERE id = '${c.id}'`)).rejects.toThrow(/APPEND_ONLY/);
    await expect(ctx.owner.$executeRawUnsafe(`DELETE FROM deal_confirmations WHERE id = '${c.id}'`)).rejects.toThrow(/APPEND_ONLY/);
  });
});

describe('deal_items: traceability consistency (DB3-01, DB3-05, TEST-02)', () => {
  it('an item\'s version must be of the same deal, and its lot must belong to the deal\'s seller', async () => {
    const { a, va, vb } = await twoDeals();
    await expect(ctx.appDb.dealItem.create({ data: { dealId: a.id, dealVersionId: vb.id, lotId: w.lotId, qtyKg: '10.000' } }))
      .rejects.toThrow(/DEAL_ITEM_GUARD: the version must belong to the same deal/);
    const foreignLoc = await ctx.owner.storageLocation.create({ data: { orgId: w.outsider.id, name: 'Other store', address: '3 Test Road', pincode: '431001', ownership: 'own' } });
    const foreignLot = await ctx.owner.inventoryLot.create({ data: { orgId: w.outsider.id, lotCode: `LOT-${crypto.randomBytes(4).toString('hex')}`,
      storageLocationId: foreignLoc.id, createdBy: w.outsiderOwner.userId } });
    await expect(ctx.appDb.dealItem.create({ data: { dealId: a.id, dealVersionId: va.id, lotId: foreignLot.id, qtyKg: '10.000' } }))
      .rejects.toThrow(/DEAL_ITEM_GUARD: the lot must belong to the deal's seller/);
    await expect(ctx.owner.dealItem.create({ data: { dealId: a.id, dealVersionId: va.id, lotId: foreignLot.id, qtyKg: '10.000' } }))
      .rejects.toThrow(/DEAL_ITEM_GUARD/);
  });

  it('identity and quantity are frozen; movement links are write-once and must be the item\'s own movement', async () => {
    const { a, va } = await twoDeals();
    await expect(ctx.appDb.dealItem.create({ data: { dealId: a.id, dealVersionId: va.id, lotId: w.lotId, qtyKg: '10.000',
      reserveMovementId: crypto.randomUUID() } })).rejects.toThrow(/movement links are set after the movement is written/);
    const item = await ctx.appDb.dealItem.create({ data: { dealId: a.id, dealVersionId: va.id, lotId: w.lotId, qtyKg: '10.000' } });
    await expect(ctx.appDb.dealItem.update({ where: { id: item.id }, data: { qtyKg: '11.000' } })).rejects.toThrow(/immutable/);
    await expect(ctx.appDb.dealItem.update({ where: { id: item.id }, data: { reserveMovementId: crypto.randomUUID() } }))
      .rejects.toThrow(/the reserve movement must be this item's reservation/);
    await expect(ctx.appDb.dealItem.update({ where: { id: item.id }, data: { dispatchMovementId: crypto.randomUUID() } }))
      .rejects.toThrow(/the dispatch movement must be this item's dispatch/);
    await expect(ctx.appDb.$executeRawUnsafe(`DELETE FROM deal_items WHERE id = '${item.id}'`)).rejects.toThrow(/permission denied/);
  });
});

describe('TRUNCATE is refused to the app role on append-only and protected tables (DB2-02, TEST-03)', () => {
  for (const table of ['deal_versions', 'deal_confirmations', 'deal_quantity_determinations', 'commission_ledger', 'audit_logs',
    'deal_passes', 'deal_items', 'commission_obligations', 'commission_rules']) {
    it(`TRUNCATE ${table}`, async () => {
      await expect(ctx.appDb.$executeRawUnsafe(`TRUNCATE ${table} CASCADE`)).rejects.toThrow(/permission denied/);
    });
  }
});
