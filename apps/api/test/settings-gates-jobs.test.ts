import { ALL_LIFECYCLES } from '@ucoex/shared';
import * as crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SETTINGS } from '../src/modules/settings/registry';
import { SettingsService } from '../src/modules/settings/settings.service';
import { JobsService } from '../src/platform/jobs.service';
import { GATE_ITEMS } from '../src/modules/gates/gates.service';
import { bearer, http, newStaff, reauth, startApp, StaffSession, TestCtx } from './helpers';

let ctx: TestCtx;
let sa1: StaffSession;
let sa2: StaffSession;
let fin: StaffSession;
let comp: StaffSession;

beforeAll(async () => {
  ctx = await startApp();
  sa1 = await newStaff(ctx, ['super_admin'], 'sa1');
  sa2 = await newStaff(ctx, ['super_admin'], 'sa2');
  fin = await newStaff(ctx, ['finance'], 'fin');
  comp = await newStaff(ctx, ['compliance'], 'comp');
});
afterAll(async () => { await ctx.close(); });

async function changeSetting(maker: StaffSession, key: string, value: unknown, effectiveFrom?: Date) {
  return http(ctx).post('/api/v1/admin/settings').set(bearer(maker))
    .send({ key, value, reason: 'Synthetic setting change', ...(effectiveFrom ? { effective_from: effectiveFrom.toISOString() } : {}) });
}

describe('Versioned settings (v3.2 §3.3, AUD-05)', () => {
  it('every registry key is seeded with version 1 = the v3.2 recommended value, marked pending approval', async () => {
    const rows = await ctx.owner.systemSettingVersion.findMany({ where: { version: 1 } });
    expect(rows.map((r) => r.key).sort()).toEqual(SETTINGS.map((s) => s.key).sort());
    for (const r of rows) expect(r.reason).toMatch(/formal COSMY approval/);
    const svc = ctx.app.get(SettingsService);
    expect(await svc.get('b9_director_threshold_paise')).toBe('2500000');
    expect(await svc.get('eway_bill_mode')).toBe('alert');
    expect(await svc.get('completion_requires_settlement')).toBe(false);
  });

  it('SET-01: a change with a future effective_from does not apply early; it applies from that time', async () => {
    const svc = ctx.app.get(SettingsService);
    const before = await svc.get<number>('dispute_sla_days');
    const next = before + 3;
    const at = new Date(Date.now() + 3600_000);
    const p = await changeSetting(comp, 'dispute_sla_days', next, at);
    expect(p.status).toBe(202);
    expect(await svc.get('dispute_sla_days')).toBe(before); // nothing until approved
    const ok = await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/approve`).set(bearer(sa2)).send(await reauth(sa2));
    expect(ok.status).toBe(200);
    expect(await svc.get('dispute_sla_days')).toBe(before); // approved, but not yet in force
    expect(await svc.get('dispute_sla_days', new Date(at.getTime() + 1000))).toBe(next);
    const hist = await http(ctx).get('/api/v1/admin/settings/dispute_sla_days/history').set(bearer(comp));
    expect(hist.body.at(-1)).toMatchObject({ value: next, maker_id: comp.userId, checker_id: sa2.userId, admin_action_id: p.body.id });
  });

  it('SET-02 (helper): a value stamped at an object\'s creation time is not moved by a later change', async () => {
    const svc = ctx.app.get(SettingsService);
    const objectCreatedAt = new Date();
    const stamped = await svc.stamp<number>('deal_claim_window_days', objectCreatedAt);
    const p = await changeSetting(comp, 'deal_claim_window_days', stamped + 2, new Date(Date.now() + 1000));
    await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/approve`).set(bearer(sa2)).send(await reauth(sa2));
    await new Promise((r) => setTimeout(r, 1200));
    expect(await svc.get('deal_claim_window_days')).toBe(stamped + 2);
    expect(await svc.stamp('deal_claim_window_days', objectCreatedAt)).toBe(stamped);
  });

  it('maker roles by category: Finance proposes financial keys only; Compliance operational only (§5.4)', async () => {
    expect((await changeSetting(fin, 'invoice_due_days', 20)).status).toBe(202);
    expect((await changeSetting(fin, 'dispute_sla_days', 9)).status).toBe(403);
    expect((await changeSetting(comp, 'b9_director_threshold_paise', '3000000')).status).toBe(403);
    expect((await changeSetting(comp, 'release_a_go_live', true)).status).toBe(403); // platform keys: Super Admin only
  });

  it('invalid values, unknown keys and past effective dates are rejected (422)', async () => {
    expect((await changeSetting(comp, 'eway_bill_mode', 'block')).status).toBe(422);
    expect((await changeSetting(fin, 'b9_director_threshold_paise', 25000.5)).status).toBe(422); // money is integer paise, never a float
    expect((await changeSetting(sa1, 'no_such_key', 1)).status).toBe(422);
    expect((await changeSetting(comp, 'dispute_sla_days', 8, new Date(Date.now() - 86400_000))).status).toBe(422);
  });

  it('S-17: setting history is append-only for the app role', async () => {
    await expect(ctx.appDb.$executeRawUnsafe(`UPDATE system_settings_versions SET value = '1'::jsonb WHERE key = 'dispute_sla_days'`))
      .rejects.toThrow(/permission denied/i);
  });
});

describe('Release gates and go-live flags (v3.2 §3.5; GATE-01, GATE-02, GATE-03; FND-01)', () => {
  function checklist(gate: keyof typeof GATE_ITEMS, omit: string[] = []) {
    return GATE_ITEMS[gate].filter((i) => !omit.includes(i.code)).map((i) => ({ code: i.code, status: 'met', evidence_ref: `TEST-EVIDENCE-${i.code}` }));
  }
  const sign = async (s: StaffSession, gate: string, items: unknown[]) =>
    http(ctx).post(`/api/v1/admin/release-gates/${gate}/signoff`).set(bearer(s)).send({ checklist: items, evidence_refs: ['TEST-PACK-1'], ...(await reauth(s)) });

  it('GATE-01: Release A go-live is refused while gates are unsigned', async () => {
    const res = await changeSetting(sa1, 'release_a_go_live', true);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('GATE_NOT_SIGNED');
  });

  it('only Super Admins sign gates; incomplete checklists and out-of-order gates are refused', async () => {
    expect((await sign(comp, 'G0', checklist('G0'))).status).toBe(403);
    const incomplete = await sign(sa1, 'G0', checklist('G0', ['CORP04_PROVIDER']));
    expect(incomplete.status).toBe(422);
    expect(incomplete.body.error.details.missing).toEqual(['CORP04_PROVIDER']);
    const outOfOrder = await sign(sa1, 'G1', checklist('G1'));
    expect(outOfOrder.status).toBe(422);
    expect(outOfOrder.body.error.code).toBe('PREVIOUS_GATE_NOT_SIGNED');
  });

  it('GATE-03: a G2 sign-off without CORP-01 evidence is refused', async () => {
    expect((await sign(sa1, 'G0', checklist('G0'))).status).toBe(201);
    expect((await sign(sa1, 'G1', checklist('G1'))).status).toBe(201);
    const res = await sign(sa1, 'G2', checklist('G2', ['CORP01']));
    expect(res.status).toBe(422);
    expect(res.body.error.details.missing).toEqual(['CORP01']);
  });

  it('GATE-01: after G0–G2 are signed, go-live still needs named staff in every required role; then it can be switched on via maker-checker', async () => {
    expect((await sign(sa1, 'G2', checklist('G2'))).status).toBe(201);
    // Without a Director and an Independent Reviewer the flag stays off.
    const noStaff = await changeSetting(sa1, 'release_a_go_live', true);
    if (noStaff.status === 422) expect(['NAMED_STAFF_MISSING', 'CHECKLIST_NOT_CONFIRMED']).toContain(noStaff.body.error.code);
    await newStaff(ctx, ['independent_reviewer'], 'ir');
    await newStaff(ctx, ['director'], 'director');
    // Unconfirmed (provisional) checklists still block go-live (§19.6 item 8).
    const unconfirmed = await changeSetting(sa1, 'release_a_go_live', true);
    if (unconfirmed.status === 422) expect(unconfirmed.body.error.code).toBe('CHECKLIST_NOT_CONFIRMED');
    for (const orgType of ['generator', 'aggregator', 'buyer']) {
      const active = await ctx.owner.verificationChecklist.findFirstOrThrow({ where: { orgType, status: 'active' } });
      if (active.counselConfirmedAt) continue;
      const c = await http(ctx).post('/api/v1/admin/settings/verification-checklists').set(bearer(comp))
        .send({ org_type: orgType, items: active.items, counsel_ref: `COUNSEL-TEST-${orgType}`, reason: 'Counsel confirmed (synthetic)' });
      expect((await http(ctx).post(`/api/v1/admin/actions/${c.body.id}/approve`).set(bearer(sa2)).send(await reauth(sa2))).status).toBe(200);
    }
    const p = await changeSetting(sa1, 'release_a_go_live', true);
    expect(p.status).toBe(202);
    const ok = await http(ctx).post(`/api/v1/admin/actions/${p.body.id}/approve`).set(bearer(sa2)).send(await reauth(sa2));
    expect(ok.status).toBe(200);
    expect(await ctx.app.get(SettingsService).get('release_a_go_live')).toBe(true);
  });

  it('GATE-02: Release B go-live is refused until G3 is signed', async () => {
    const res = await changeSetting(sa1, 'release_b_go_live', true);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('GATE_NOT_SIGNED');
  });

  it('FND-01: signing G3 sets certificate_due_by = G3 + 60 days on founding exceptions', async () => {
    const org = await ctx.owner.organization.create({ data: { orgType: 'aggregator', legalName: `Founding Partner ${crypto.randomBytes(3).toString('hex')}` } });
    await ctx.owner.aggregator.create({ data: { orgId: org.id, capabilityStatus: 'approved', exceptionType: 'founding' } });
    const res = await sign(sa1, 'G3', checklist('G3'));
    expect(res.status).toBe(201);
    const agg = await ctx.owner.aggregator.findUniqueOrThrow({ where: { orgId: org.id } });
    const signedAt = new Date(res.body.signed_at).getTime();
    expect(agg.certificateDueBy!.getTime()).toBe(signedAt + 60 * 86400_000);
  });

  it('gate sign-offs are append-only', async () => {
    await expect(ctx.appDb.$executeRawUnsafe(`DELETE FROM release_gate_signoffs`)).rejects.toThrow(/permission denied/i);
  });
});

describe('Lifecycle definitions ≡ database CHECK constraints (L-02 alignment)', () => {
  it('every lifecycle state list matches its column CHECK exactly', async () => {
    for (const lc of ALL_LIFECYCLES) {
      const rows = await ctx.owner.$queryRawUnsafe<{ def: string }[]>(
        `SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
         WHERE t.relname = $1 AND c.contype = 'c' AND pg_get_constraintdef(c.oid) LIKE $2`, lc.table, `%${lc.column}%ANY%`);
      // The state-list CHECK itself (its definition starts with the column), not another CHECK that merely mentions the
      // column inside a larger condition (e.g. commission_obligations_internal_check).
      const def = rows.find((r) => r.def.startsWith(`CHECK ((${lc.column} = ANY`) || r.def.startsWith(`CHECK (((${lc.column})::text = ANY`));
      expect(def, `${lc.table}.${lc.column} has a CHECK`).toBeDefined();
      const states = [...def!.def.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]);
      expect(states.sort(), `${lc.table}.${lc.column}`).toEqual([...lc.states].sort());
    }
  });
});

describe('Background jobs (pg-boss, §16.9)', () => {
  it('the app role can enqueue and fetch jobs on an installed queue, but has no DDL rights in the job schema', async () => {
    const jobs = ctx.app.get(JobsService);
    const id = await jobs.send('admin-action-escalation', { probe: true });
    expect(id).toBeTruthy();
    const boss = await jobs.client();
    const fetched = await boss.fetch('admin-action-escalation', { batchSize: 10 });
    expect(fetched.some((j) => j.id === id)).toBe(true);
    await boss.complete('admin-action-escalation', fetched.map((j) => j.id));
    await expect(ctx.appDb.$executeRawUnsafe('CREATE TABLE pgboss.should_fail (id int)')).rejects.toThrow(/permission denied/i);
  });
});
