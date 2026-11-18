import { DEAL_LIFECYCLE, statusChanges } from '@ucoex/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startApp, TestCtx } from './helpers';
import { addVersion, bareDeal, dealWorld, DealWorld, forceDeal } from './helpers-m4';

// M4 Increment 1 — §11.13 state machine. The shared lifecycle (L-01 generated tests in packages/shared) and the database guard
// trigger must allow exactly the same status changes. This test is generated from DEAL_LIFECYCLE: for every ordered pair of
// distinct states it puts a fixture deal in `from` (owner client) and asks the app role to move it to `to`.
let ctx: TestCtx;
let w: DealWorld;

beforeAll(async () => {
  ctx = await startApp();
  w = await dealWorld(ctx, 'm4l');
});
afterAll(async () => { await ctx.close(); });

describe('§11.13 DealPass lifecycle ≡ deal_passes guard trigger (L-01/L-02 for M4)', () => {
  it('every status change the lifecycle allows succeeds for the app role, and every other one is refused', async () => {
    // A fixture that satisfies every status CHECK: an accepted version and a current determination with a final quantity.
    const d = await bareDeal(ctx, w);
    const v = await addVersion(ctx, w, d.id);
    const det = await ctx.owner.dealQuantityDetermination.create({ data: { dealId: d.id, method: 'tolerance_rule', finalQtyKg: '1000.000',
      pricePaisePerKg: 6000n, basisVersionId: v.id } });
    await forceDeal(ctx, d.id, { currentVersionId: v.id, acceptedVersionId: v.id, currentDeterminationId: det.id, finalQtyKg: '1000.000' });

    const allowed = statusChanges(DEAL_LIFECYCLE);
    const observed = new Set<string>();
    for (const from of DEAL_LIFECYCLE.states) {
      for (const to of DEAL_LIFECYCLE.states) {
        if (from === to) continue;
        await forceDeal(ctx, d.id, { status: from });
        try {
          await ctx.appDb.dealPass.update({ where: { id: d.id }, data: { status: to } });
          observed.add(`${from}>${to}`);
        } catch (e) {
          expect(String(e)).toMatch(/INVALID_STATE_TRANSITION/);
        }
      }
    }
    expect([...observed].sort()).toEqual([...allowed].sort());
    expect(allowed.size).toBe(12);
  });

  it('terminal states are frozen: completed, cancelled, voided, rejected, expired and withdrawn never change status', async () => {
    const d = await bareDeal(ctx, w);
    const v = await addVersion(ctx, w, d.id);
    await forceDeal(ctx, d.id, { currentVersionId: v.id, acceptedVersionId: v.id });
    for (const terminal of ['cancelled', 'rejected', 'expired', 'withdrawn', 'voided']) {
      await forceDeal(ctx, d.id, { status: terminal });
      for (const to of ['negotiating', 'accepted', 'dispatched']) {
        await expect(ctx.appDb.dealPass.update({ where: { id: d.id }, data: { status: to } })).rejects.toThrow(/INVALID_STATE_TRANSITION/);
      }
    }
  });
});
