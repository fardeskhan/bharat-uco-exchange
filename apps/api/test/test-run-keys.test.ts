import { afterAll, describe, expect, it } from 'vitest';
import { createOrg, http, newStaff, newUser, startApp, TestCtx } from './helpers';
import { testEnv } from './env';

// Test-harness regression (5 Dec 2026). All test files of one run share one database, but every startApp() used to get a fresh random
// FIELD_ENCRYPTION_KEY and IDENTIFIER_HASH_PEPPER. A read that spans other files' rows (GET /admin/orgs lists every verified organisation and
// decrypts each PAN) then failed with "Unsupported state or unable to authenticate data" (500), but only when another file had left a
// verified organisation behind: phase8-console-reads passed alone and failed in some full runs. The keys are now generated once per run
// (global-setup) and shared by every app instance, as one deployment has one key. Production key handling is unchanged.

const apps: TestCtx[] = [];
afterAll(async () => { for (const c of apps) await c.close(); });

describe('Test run keys', () => {
  it('every app instance in a run gets the same encryption key and identifier pepper', () => {
    const a = testEnv();
    const b = testEnv();
    expect(a.FIELD_ENCRYPTION_KEY).toBe(b.FIELD_ENCRYPTION_KEY);
    expect(a.IDENTIFIER_HASH_PEPPER).toBe(b.IDENTIFIER_HASH_PEPPER);
    expect(Buffer.from(a.FIELD_ENCRYPTION_KEY, 'base64')).toHaveLength(32);
    expect(a.FIELD_ENCRYPTION_KEY).not.toBe(a.IDENTIFIER_HASH_PEPPER);
  });

  it('a verified organisation written by one app instance (another test file) can be read by the next', async () => {
    // "File A": creates an organisation with an encrypted PAN and leaves it verified.
    const first = await startApp();
    apps.push(first);
    const owner = await newUser(first, 'keysa');
    const org = await createOrg(first, owner, 'buyer');
    await first.owner.organization.update({ where: { id: org.id }, data: { verificationStatus: 'verified', gstinExemptionReason: 'Synthetic: below the GST threshold' } });
    await first.close();
    apps.pop();

    // "File B": a new app instance, as the next test file starts one, lists every verified organisation.
    const second = await startApp();
    apps.push(second);
    const compliance = await newStaff(second, ['compliance'], 'keysb');
    const r = await http(second).get('/api/v1/admin/orgs?verification_status=verified').set('Authorization', `Bearer ${compliance.token}`);
    expect(r.status).toBe(200);
    const row = (r.body as { id: string; pan_masked: string | null }[]).find((o) => o.id === org.id);
    expect(row?.pan_masked).toMatch(/^•{5}\w{4}Z$/); // decrypted with the run's key and masked, not an error
  });
});
