import * as crypto from 'node:crypto';
import type { PrismaClient } from '@ucoex/database';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startApp, TestCtx } from './helpers';
import { addVersion, bareDeal, dealWorld, DealWorld, forceDeal, hex } from './helpers-m4';

// M4 Increment 1 — database controls (v3.2 §9.4, §9.8, §9.12, §11.13, §11.15, §12; AD-1–AD-3; SPEC-35, SPEC-40; S-17).
// The app-role client (ucoex_app) is used to prove each control holds below the API. Synthetic data only.
let ctx: TestCtx;
let w: DealWorld;

beforeAll(async () => {
  ctx = await startApp();
  w = await dealWorld(ctx, 'm4s');
});
afterAll(async () => { await ctx.close(); });

async function receivedDeal() {
  const d = await bareDeal(ctx, w);
  const v = await addVersion(ctx, w, d.id);
  await forceDeal(ctx, d.id, { currentVersionId: v.id, acceptedVersionId: v.id, status: 'received', acceptedAt: new Date(), receivedAt: new Date() });
  return { deal: d, version: v };
}

const det = (db: PrismaClient, dealId: string, data: Record<string, unknown> = {}) =>
  db.dealQuantityDetermination.create({ data: { dealId, method: 'tolerance_rule', finalQtyKg: '998.000', pricePaisePerKg: 6000n, ...data } });

const obligation = (dealId: string, side: 'buyer' | 'seller', obligorOrgId: string) =>
  ctx.appDb.commissionObligation.create({ data: { dealId, side, obligorOrgId, treatment: 'external', ruleSnapshot: { rate_bps: 100 } } });

async function postEntry(db: PrismaClient, obligationId: string, type: string, amount: bigint, meta: Record<string, unknown>) {
  const r = await db.$queryRawUnsafe<{ id: string }[]>('SELECT commission_post_entry($1::uuid, $2, $3::bigint, $4::jsonb)::text AS id',
    obligationId, type, amount.toString(), JSON.stringify(meta));
  return r[0].id;
}

describe('deal_passes: SPEC-40 and the §11.13 guard', () => {
  it('SPEC-40: a deal whose buyer is its seller is refused by the database, whoever writes it', async () => {
    for (const db of [ctx.owner, ctx.appDb]) {
      await expect(db.dealPass.create({ data: { dealCode: `DP-${hex(5)}`, buyerOrgId: w.seller.id, sellerOrgId: w.seller.id,
        offerId: w.offerId, createdBy: w.sellerOwner.userId } })).rejects.toThrow(/deal_passes_parties_check/);
    }
  });

  it('the app role creates deals only in negotiating, cannot change the parties and cannot delete a deal', async () => {
    const d = await bareDeal(ctx, w, ctx.appDb);
    expect(d.status).toBe('negotiating');
    await expect(ctx.appDb.dealPass.create({ data: { dealCode: `DP-${hex(5)}`, buyerOrgId: w.buyer.id, sellerOrgId: w.seller.id,
      offerId: w.offerId, createdBy: w.buyerOwner.userId, status: 'accepted' } })).rejects.toThrow(/DEAL_GUARD/);
    await expect(ctx.appDb.dealPass.update({ where: { id: d.id }, data: { buyerOrgId: w.outsider.id } })).rejects.toThrow(/DEAL_GUARD/);
    await expect(ctx.appDb.$executeRawUnsafe(`DELETE FROM deal_passes WHERE id = '${d.id}'`)).rejects.toThrow(/permission denied/);
  });

  it('a status change outside §11.13 is refused for the app role (negotiating → dispatched)', async () => {
    const d = await bareDeal(ctx, w);
    await expect(ctx.appDb.dealPass.update({ where: { id: d.id }, data: { status: 'dispatched' } })).rejects.toThrow(/INVALID_STATE_TRANSITION/);
  });

  it('accepted needs an accepted version and quantity_final needs a current determination (CHECKs)', async () => {
    const d = await bareDeal(ctx, w);
    await expect(forceDeal(ctx, d.id, { status: 'accepted' })).rejects.toThrow(/deal_passes_accepted_version_check/);
    const { deal } = await receivedDeal();
    await expect(forceDeal(ctx, deal.id, { status: 'quantity_final' })).rejects.toThrow(/deal_passes_determination_check/);
  });

  it('claim_window_ends_at is set once (§9.7), and the determination pointer must be the tip of this deal\'s chain (D2)', async () => {
    const { deal } = await receivedDeal();
    const t = new Date(Date.now() + 7 * 86400_000);
    await ctx.appDb.dealPass.update({ where: { id: deal.id }, data: { claimWindowEndsAt: t } });
    await expect(ctx.appDb.dealPass.update({ where: { id: deal.id }, data: { claimWindowEndsAt: new Date(t.getTime() + 86400_000) } }))
      .rejects.toThrow(/DEAL_GUARD/);
    const d1 = await det(ctx.appDb, deal.id);
    const d2 = await det(ctx.appDb, deal.id, { supersedesId: d1.id, method: 'mutual_agreement', finalQtyKg: '990.000' });
    await expect(ctx.appDb.dealPass.update({ where: { id: deal.id }, data: { currentDeterminationId: d1.id } })).rejects.toThrow(/D2/);
    const other = await receivedDeal();
    const foreign = await det(ctx.appDb, other.deal.id);
    await expect(ctx.appDb.dealPass.update({ where: { id: deal.id }, data: { currentDeterminationId: foreign.id } })).rejects.toThrow(/D2/);
    await ctx.appDb.dealPass.update({ where: { id: deal.id }, data: { currentDeterminationId: d2.id, finalQtyKg: '990.000', status: 'quantity_final' } });
  });

  it('SPEC-38 schema: a cancel-request flag carries both the time and the requesting org', async () => {
    const d = await bareDeal(ctx, w);
    await expect(forceDeal(ctx, d.id, { cancelRequestedAt: new Date() })).rejects.toThrow(/deal_passes_cancel_request_check/);
  });
});

describe('deal_versions and deal_confirmations 🔒 (§9.1, §9.12, S-17)', () => {
  it('versions are append-only, belong to one deal and carry a dealpass-hash-v1 SHA-256', async () => {
    const { deal, version } = await receivedDeal();
    await expect(ctx.appDb.$executeRawUnsafe(`UPDATE deal_versions SET price_paise_per_kg = 1 WHERE id = '${version.id}'`)).rejects.toThrow(/permission denied/);
    await expect(ctx.owner.$executeRawUnsafe(`UPDATE deal_versions SET price_paise_per_kg = 1 WHERE id = '${version.id}'`)).rejects.toThrow(/APPEND_ONLY/);
    await expect(ctx.owner.$executeRawUnsafe(`DELETE FROM deal_versions WHERE id = '${version.id}'`)).rejects.toThrow(/APPEND_ONLY/);
    const other = await bareDeal(ctx, w);
    await expect(addVersion(ctx, w, other.id, { kind: 'counter', versionNo: 2, parentVersionId: version.id })).rejects.toThrow(/VERSION_GUARD/);
    await expect(addVersion(ctx, w, deal.id, { kind: 'counter', versionNo: 2 })).rejects.toThrow(/deal_versions_parent_check/);
    await expect(addVersion(ctx, w, other.id, { contentHash: 'not-a-hash' })).rejects.toThrow(/deal_versions_hash_check/);
    await expect(addVersion(ctx, w, other.id, { qtyKg: '0.000' })).rejects.toThrow(/deal_versions_values_check/);
    await expect(ctx.owner.$executeRawUnsafe(`INSERT INTO deal_versions (id, deal_id, version_no, kind, parent_version_id, terms, qty_kg, tolerance_bps,
      price_paise_per_kg, taxable_value_paise, gst_fields, buyer_commission_rule_snapshot, seller_commission_rule_snapshot,
      est_buyer_commission_paise, est_seller_commission_paise, expires_at, content_hash, hash_version)
      VALUES (gen_random_uuid(), '${deal.id}', 9, 'admin_adjustment', '${version.id}', '{}', 1, 0, 1, 1, '{}', '{}', '{}', 0, 0, now(),
      '${hex(32)}', 'dealpass-hash-v1')`)).rejects.toThrow(/deal_versions_admin_check/);
  });

  it('confirmations: one per version, org and type; a cancel request needs a reason (B19); a claim waiver names its determination', async () => {
    const { deal, version } = await receivedDeal();
    const base = { dealId: deal.id, dealVersionId: version.id, orgId: w.buyer.id, userId: w.buyerOwner.userId, dealStatusAtAction: 'negotiating' };
    const c = await ctx.appDb.dealConfirmation.create({ data: { ...base, type: 'terms_accept', contentHashSeen: version.contentHash } });
    await expect(ctx.appDb.dealConfirmation.create({ data: { ...base, type: 'terms_accept' } })).rejects.toThrow(/deal_confirmations_one_per_version|Unique/);
    await expect(ctx.appDb.dealConfirmation.create({ data: { ...base, type: 'cancel_request' } })).rejects.toThrow(/deal_confirmations_cancel_reason_check/);
    await expect(ctx.appDb.dealConfirmation.create({ data: { ...base, type: 'claim_waiver' } })).rejects.toThrow(/deal_confirmations_waiver_check/);
    const d1 = await det(ctx.appDb, deal.id);
    await ctx.appDb.dealConfirmation.create({ data: { ...base, type: 'claim_waiver', determinationId: d1.id, dealStatusAtAction: 'quantity_final' } });
    await expect(ctx.appDb.dealConfirmation.create({ data: { ...base, type: 'claim_waiver', determinationId: d1.id, dealStatusAtAction: 'quantity_final' } }))
      .rejects.toThrow(/deal_confirmations_one_waiver|Unique/);
    await expect(ctx.appDb.$executeRawUnsafe(`UPDATE deal_confirmations SET type = 'terms_reject' WHERE id = '${c.id}'`)).rejects.toThrow(/permission denied/);
  });
});

describe('deal_quantity_determinations 🔒: D1 and D4 enforced by the database (§9.4)', () => {
  it('D1: one root per deal, no fork, no superseding across deals', async () => {
    const { deal } = await receivedDeal();
    const root = await det(ctx.appDb, deal.id);
    await expect(det(ctx.appDb, deal.id)).rejects.toThrow(/dqd_one_root_per_deal|Unique/);
    await det(ctx.appDb, deal.id, { supersedesId: root.id, method: 'mutual_agreement' });
    await expect(det(ctx.appDb, deal.id, { supersedesId: root.id, method: 'mutual_agreement' })).rejects.toThrow(/supersedes_id|Unique/);
    const other = await receivedDeal();
    await expect(det(ctx.appDb, other.deal.id, { supersedesId: root.id, method: 'mutual_agreement' })).rejects.toThrow(/D1/);
  });

  it('D4: one determination per admin action; admin-only methods need an action; provisional ⇔ undisputed_minimum', async () => {
    const a = await receivedDeal();
    const b = await receivedDeal();
    const actionId = crypto.randomUUID();
    await det(ctx.owner, a.deal.id, { method: 'dispute_resolution', adminActionId: actionId });
    await expect(det(ctx.owner, b.deal.id, { method: 'dispute_resolution', adminActionId: actionId })).rejects.toThrow(/admin_action_id|Unique/);
    const c = await receivedDeal();
    await expect(det(ctx.appDb, c.deal.id, { method: 'dispute_resolution' })).rejects.toThrow(/dqd_admin_check/);
    await expect(det(ctx.appDb, c.deal.id, { method: 'appeal_outcome' })).rejects.toThrow(/dqd_admin_check/);
    await expect(det(ctx.appDb, c.deal.id, { method: 'undisputed_minimum' })).rejects.toThrow(/dqd_provisional_check/);
    await expect(det(ctx.appDb, c.deal.id, { isProvisional: true })).rejects.toThrow(/dqd_provisional_check/);
    await expect(det(ctx.appDb, c.deal.id, { method: 'price_adjustment' })).rejects.toThrow(/dqd_price_adjustment_check/);
    await expect(det(ctx.appDb, c.deal.id, { basisVersionId: a.version.id })).rejects.toThrow(/DETERMINATION_GUARD/);
  });

  it('a determination is never edited or deleted, by the app role or the owner', async () => {
    const { deal } = await receivedDeal();
    const d = await det(ctx.appDb, deal.id);
    await expect(ctx.appDb.$executeRawUnsafe(`UPDATE deal_quantity_determinations SET final_qty_kg = 1 WHERE id = '${d.id}'`)).rejects.toThrow(/permission denied/);
    await expect(ctx.owner.$executeRawUnsafe(`UPDATE deal_quantity_determinations SET final_qty_kg = 1 WHERE id = '${d.id}'`)).rejects.toThrow(/APPEND_ONLY/);
    await expect(ctx.owner.$executeRawUnsafe(`DELETE FROM deal_quantity_determinations WHERE id = '${d.id}'`)).rejects.toThrow(/APPEND_ONLY/);
  });
});

describe('commission ledger 🔒 and obligations (AD-1, §9.8, §9.12, §11.15, S-17)', () => {
  it('the app role holds only SELECT on commission_ledger: a direct INSERT, UPDATE or DELETE is permission denied', async () => {
    const privs = await ctx.owner.$queryRawUnsafe<{ p: string }[]>(
      `SELECT privilege_type AS p FROM information_schema.role_table_grants WHERE grantee = 'ucoex_app' AND table_name = 'commission_ledger' ORDER BY 1`);
    expect(privs.map((r) => r.p)).toEqual(['SELECT']);
    const { deal } = await receivedDeal();
    const o = await obligation(deal.id, 'buyer', w.buyer.id);
    await expect(ctx.appDb.$executeRawUnsafe(`INSERT INTO commission_ledger (id, obligation_id, deal_id, side, obligor_org_id, entry_type, amount_paise)
      VALUES (gen_random_uuid(), '${o.id}', '${deal.id}', 'buyer', '${w.buyer.id}', 'accrual', 100)`)).rejects.toThrow(/permission denied/);
  });

  it('commission_post_entry(): accrual moves pending → accrued and the caches; a reversal is the exact negation, once', async () => {
    const { deal } = await receivedDeal();
    const d1 = await det(ctx.appDb, deal.id);
    const o = await obligation(deal.id, 'buyer', w.buyer.id);
    const acc = await postEntry(ctx.appDb, o.id, 'accrual', 59880n, { determination_id: d1.id, basis_paise: '5988000',
      tax_treatment: { rate_bps: null, sac: null, supply_type: null } });
    let ob = await ctx.owner.commissionObligation.findUniqueOrThrow({ where: { id: o.id } });
    expect([ob.status, ob.accruedPaise, ob.balancePaise]).toEqual(['accrued', 59880n, 59880n]);
    // One live accrual basis (D3): a second accrual is refused until the first is reversed.
    await expect(postEntry(ctx.appDb, o.id, 'accrual', 100n, { determination_id: d1.id })).rejects.toThrow(/UNREVERSED_ACCRUAL/);
    await expect(postEntry(ctx.appDb, o.id, 'reversal', -59879n, { reverses_entry_id: acc })).rejects.toThrow(/REVERSAL_NOT_EXACT/);
    const rev = await postEntry(ctx.appDb, o.id, 'reversal', -59880n, { reverses_entry_id: acc });
    await expect(postEntry(ctx.appDb, o.id, 'reversal', -59880n, { reverses_entry_id: acc })).rejects.toThrow(/ALREADY_REVERSED/);
    await expect(postEntry(ctx.appDb, o.id, 'reversal', 59880n, { reverses_entry_id: rev })).rejects.toThrow(/REVERSAL_TARGET_INVALID/);
    ob = await ctx.owner.commissionObligation.findUniqueOrThrow({ where: { id: o.id } });
    expect([ob.status, ob.accruedPaise, ob.balancePaise]).toEqual(['accrued', 0n, 0n]);
    const rows = await ctx.owner.commissionLedgerEntry.findMany({ where: { obligationId: o.id }, orderBy: { at: 'asc' } });
    expect(rows.map((r) => [r.entryType, r.amountPaise, r.reversesEntryId])).toEqual([['accrual', 59880n, null], ['reversal', -59880n, acc]]);
    expect(rows[1].taxTreatment).toEqual(rows[0].taxTreatment); // §9.8: a reversal keeps the treatment of what it reverses
  });

  it('M5 entry types without their document or approved action, foreign determinations and closed obligations are refused by the posting function', async () => {
    const { deal } = await receivedDeal();
    const other = await receivedDeal();
    const foreign = await det(ctx.appDb, other.deal.id);
    const o = await obligation(deal.id, 'seller', w.seller.id);
    // Since M5 these entry types exist, but only with their allocation, invoice line or maker-checker action (§9.8, §12 authority).
    const refusals: Record<string, RegExp> = { payment: /ALLOCATION_MISMATCH/, waiver: /INVALID_WAIVER/, invoice_gst: /INVALID_GST_ENTRY/,
      adjustment: /INVALID_ADJUSTMENT/, write_off: /INVALID_WRITE_OFF/ };
    for (const [t, code] of Object.entries(refusals)) {
      await expect(postEntry(ctx.appDb, o.id, t, -1n, {})).rejects.toThrow(code);
    }
    expect(await ctx.owner.commissionLedgerEntry.count({ where: { obligationId: o.id } })).toBe(0);
    await expect(postEntry(ctx.appDb, o.id, 'accrual', 100n, { determination_id: foreign.id })).rejects.toThrow(/DETERMINATION_MISMATCH/);
    await expect(postEntry(ctx.appDb, o.id, 'accrual', 0n, { determination_id: foreign.id })).rejects.toThrow(/INVALID_AMOUNT/);
    await ctx.appDb.commissionObligation.update({ where: { id: o.id }, data: { status: 'reversed' } }); // cancelled before accrual
    const d1 = await det(ctx.appDb, deal.id);
    await expect(postEntry(ctx.appDb, o.id, 'accrual', 100n, { determination_id: d1.id })).rejects.toThrow(/OBLIGATION_CLOSED/);
    await expect(ctx.appDb.commissionObligation.update({ where: { id: o.id }, data: { status: 'pending' } })).rejects.toThrow(/OBLIGATION_GUARD/);
  });

  it('the app role cannot write obligation balances, snapshot or status directly, nor create one already accrued', async () => {
    const { deal } = await receivedDeal();
    const o = await obligation(deal.id, 'buyer', w.buyer.id);
    await expect(ctx.appDb.commissionObligation.update({ where: { id: o.id }, data: { accruedPaise: 1n } })).rejects.toThrow(/OBLIGATION_GUARD/);
    await expect(ctx.appDb.commissionObligation.update({ where: { id: o.id }, data: { ruleSnapshot: { rate_bps: 1 } } })).rejects.toThrow(/OBLIGATION_GUARD/);
    await expect(ctx.appDb.commissionObligation.update({ where: { id: o.id }, data: { status: 'accrued' } })).rejects.toThrow(/OBLIGATION_GUARD/);
    await expect(ctx.appDb.commissionObligation.create({ data: { dealId: deal.id, side: 'seller', obligorOrgId: w.seller.id, treatment: 'external',
      ruleSnapshot: {}, status: 'accrued' } })).rejects.toThrow(/OBLIGATION_GUARD/);
    await expect(obligation(deal.id, 'buyer', w.buyer.id)).rejects.toThrow(/Unique|deal_id/); // one per deal and side
    await expect(ctx.appDb.$executeRawUnsafe(`DELETE FROM commission_obligations WHERE id = '${o.id}'`)).rejects.toThrow(/permission denied/);
  });

  it('the database keeps one accrual per obligation and determination, and ledger rows are immutable even for the owner', async () => {
    const { deal } = await receivedDeal();
    const d1 = await det(ctx.appDb, deal.id);
    const o = await obligation(deal.id, 'buyer', w.buyer.id);
    const acc = await postEntry(ctx.appDb, o.id, 'accrual', 500n, { determination_id: d1.id });
    await expect(ctx.owner.$executeRawUnsafe(`INSERT INTO commission_ledger (id, obligation_id, deal_id, side, obligor_org_id, entry_type, amount_paise,
      determination_id) VALUES (gen_random_uuid(), '${o.id}', '${deal.id}', 'buyer', '${w.buyer.id}', 'accrual', 500, '${d1.id}')`))
      .rejects.toThrow(/\(obligation_id, determination_id\).*already exists/); // commission_ledger_one_accrual_per_determination
    await expect(ctx.owner.$executeRawUnsafe(`INSERT INTO commission_ledger (id, obligation_id, deal_id, side, obligor_org_id, entry_type, amount_paise)
      VALUES (gen_random_uuid(), '${o.id}', '${deal.id}', 'buyer', '${w.buyer.id}', 'reversal', 500)`)).rejects.toThrow(/commission_ledger_reversal_check/);
    await expect(ctx.owner.$executeRawUnsafe(`UPDATE commission_ledger SET amount_paise = 1 WHERE id = '${acc}'`)).rejects.toThrow(/APPEND_ONLY/);
    await expect(ctx.owner.$executeRawUnsafe(`DELETE FROM commission_ledger WHERE id = '${acc}'`)).rejects.toThrow(/APPEND_ONLY/);
  });
});

describe('commission_rules (AD-2, SPEC-35): fail closed in the database', () => {
  const rule = (data: Record<string, unknown> = {}) => ({ side: 'buyer', scope: 'default', rateBps: 100, effectiveFrom: new Date('2027-01-01T00:00:00Z'),
    status: 'pending_approval', testOnly: true, createdBy: w.buyerOwner.userId, ...data });

  it('a non-test rule cannot exist without both a commercial and a CA validation reference', async () => {
    await expect(ctx.appDb.commissionRule.create({ data: rule({ testOnly: false }) })).rejects.toThrow(/commission_rules_validation_check/);
    await expect(ctx.appDb.commissionRule.create({ data: rule({ testOnly: false, commercialValidationRef: 'COM-REF-1' }) }))
      .rejects.toThrow(/commission_rules_validation_check/);
  });

  it('the app role cannot create an active rule, activate one without its maker-checker action, change proposed terms or delete', async () => {
    await expect(ctx.appDb.commissionRule.create({ data: rule({ status: 'active', adminActionId: crypto.randomUUID() }) })).rejects.toThrow(/RULE_GUARD/);
    // Scoped to this file's own buyer org so no other test file's active rule (same run database) shares the exclusion key.
    const r = await ctx.appDb.commissionRule.create({ data: rule({ scope: 'org', orgId: w.buyer.id, effectiveFrom: new Date('2031-01-01T00:00:00Z') }) });
    await expect(ctx.appDb.commissionRule.update({ where: { id: r.id }, data: { rateBps: 5000 } })).rejects.toThrow(/RULE_GUARD/);
    await expect(ctx.appDb.commissionRule.update({ where: { id: r.id }, data: { status: 'active', adminActionId: crypto.randomUUID() } }))
      .rejects.toThrow(/RULE_GUARD/);
    const action = await ctx.owner.adminAction.create({ data: { actionType: 'commission.rule_activate', targetType: 'commission_rule', targetId: r.id,
      payload: {}, reason: 'schema test fixture', makerId: w.buyerOwner.userId, status: 'pending' } });
    try {
      await ctx.appDb.commissionRule.update({ where: { id: r.id }, data: { status: 'active', adminActionId: action.id } });
    } finally {
      await ctx.owner.adminAction.update({ where: { id: action.id }, data: { status: 'rejected' } }); // never leave a pending fixture action
    }
    await expect(ctx.appDb.commissionRule.update({ where: { id: r.id }, data: { status: 'draft' } })).rejects.toThrow(/RULE_GUARD/);
    await expect(ctx.appDb.$executeRawUnsafe(`DELETE FROM commission_rules WHERE id = '${r.id}'`)).rejects.toThrow(/permission denied/);
  });

  it('two active rules for the same side, scope and org may not overlap in time (exclusion constraint, §12)', async () => {
    // Org scope on a fixture org of its own, so no other test's rule shares the key.
    const base = rule({ scope: 'org', orgId: w.outsider.id, status: 'active', adminActionId: crypto.randomUUID(), effectiveFrom: new Date('2040-01-01T00:00:00Z'),
      effectiveTo: new Date('2041-01-01T00:00:00Z') });
    await ctx.owner.commissionRule.create({ data: base });
    await expect(ctx.owner.commissionRule.create({ data: { ...base, adminActionId: crypto.randomUUID(), effectiveFrom: new Date('2040-06-01T00:00:00Z') } }))
      .rejects.toThrow(/commission_rules_no_overlap/);
    await ctx.owner.commissionRule.create({ data: { ...base, adminActionId: crypto.randomUUID(), effectiveFrom: new Date('2041-01-01T00:00:00Z'),
      effectiveTo: null } }); // adjacent window: allowed
  });
});
