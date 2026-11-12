import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bearer, createOrg, http, newUser, startApp, TestCtx } from './helpers';

// Regression tests for API defects found in the M3 browser UAT (planning/reports/browser-uat-m3.md). Synthetic data only.
const API = '/api/v1';
let ctx: TestCtx;

beforeAll(async () => { ctx = await startApp({ RATE_LIMIT_AUTH_PER_MIN: '10000' }); });
afterAll(async () => { await ctx.close(); });

describe('Browser UAT regressions', () => {
  it('UAT-03: the owner can discover which participant agreement version to accept, and whether it is accepted', async () => {
    const s = await newUser(ctx, 'uat03');
    const org = await createOrg(ctx, s, 'generator');
    const h = { ...bearer(s), 'X-Org-Id': org.id };
    const before = await http(ctx).get(`${API}/orgs/${org.id}/verification-checklist`).set(h);
    expect(before.status).toBe(200);
    expect(before.body.agreement).toMatchObject({ current_version: 'pilot-draft-1', accepted_version: null, accepted_current: false });
    expect((await http(ctx).post(`${API}/orgs/${org.id}/agreement`).set(h).send({ version: before.body.agreement.current_version })).status).toBe(200);
    const after = await http(ctx).get(`${API}/orgs/${org.id}/verification-checklist`).set(h);
    expect(after.body.agreement).toMatchObject({ accepted_version: 'pilot-draft-1', accepted_current: true });
  });

  it('UAT-05: the owner-only member list carries user_id (needed to pick an agent); non-owners still cannot read it', async () => {
    const owner = await newUser(ctx, 'uat05');
    const org = await createOrg(ctx, owner, 'aggregator');
    const list = await http(ctx).get(`${API}/orgs/${org.id}/members`).set({ ...bearer(owner), 'X-Org-Id': org.id });
    expect(list.status).toBe(200);
    expect(list.body[0]).toMatchObject({ user_id: owner.userId, role: 'org_owner', status: 'active' });
    const stranger = await newUser(ctx, 'uat05x');
    expect((await http(ctx).get(`${API}/orgs/${org.id}/members`).set({ ...bearer(stranger), 'X-Org-Id': org.id })).status).toBe(404);
  });
});
