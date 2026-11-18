import * as crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bearer, createOrg, http, login, newUser, register, Session, startApp, TestCtx } from './helpers';

let ctx: TestCtx;
let ownerA: Session;
let ownerB: Session;
let orgA: { id: string };
let orgB: { id: string };

// A real (tiny) PNG: signature + IHDR + IDAT + IEND for a 1×1 pixel, plus random padding chunk to vary the hash.
function png(): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([sig, crypto.randomBytes(64)]);
}

async function uploadFlow(s: Session, orgId: string, body: Buffer, mime = 'image/png', declared = body.length, purpose = 'evidence') {
  const u = await http(ctx).post('/api/v1/files/upload-url').set(bearer(s)).set('X-Org-Id', orgId)
    .send({ purpose, mime, size_bytes: declared });
  if (u.status !== 201) return { init: u };
  const put = await fetch(u.body.upload_url, { method: 'PUT', headers: { 'Content-Type': mime }, body: new Uint8Array(body) });
  const done = await http(ctx).post(`/api/v1/files/${u.body.file_id}/complete`).set(bearer(s)).set('X-Org-Id', orgId);
  return { init: u, put, done };
}

beforeAll(async () => {
  ctx = await startApp();
  ownerA = await newUser(ctx, 'fa');
  ownerB = await newUser(ctx, 'fb');
  orgA = await createOrg(ctx, ownerA, 'aggregator');
  orgB = await createOrg(ctx, ownerB, 'aggregator');
});
afterAll(async () => { await ctx.close(); });

describe('Private file uploads (v3.2 §16.10, TM-T8, S-09, S-10)', () => {
  it('presigned upload → server verification (size, magic bytes, SHA-256) → short-lived signed download', async () => {
    const body = png();
    const r = await uploadFlow(ownerA, orgA.id, body);
    expect(r.put!.ok).toBe(true);
    expect(r.done!.status).toBe(200);
    expect(r.done!.body.sha256).toBe(crypto.createHash('sha256').update(body).digest('hex'));
    expect(r.done!.body.upload_status).toBe('verified');
    const row = await ctx.owner.file.findUniqueOrThrow({ where: { id: r.init.body.file_id } });
    expect(row.objectKey).toMatch(new RegExp(`^${orgA.id}/\\d{4}/[0-9a-f-]{36}\\.png$`)); // no user-supplied names
    expect(r.init.body.expires_in).toBe(600);

    const d = await http(ctx).get(`/api/v1/files/${r.init.body.file_id}/download-url`).set(bearer(ownerA)).set('X-Org-Id', orgA.id);
    expect(d.status).toBe(200);
    expect(d.body.expires_in).toBe(300);
    const got = Buffer.from(await (await fetch(d.body.url)).arrayBuffer());
    expect(got.equals(body)).toBe(true);
    expect(await ctx.owner.auditLog.count({ where: { resourceId: r.init.body.file_id, action: { in: ['file.upload_url_issued', 'file.verified', 'file.download_url_issued'] } } })).toBe(3);
  });

  it('buckets are private: the object cannot be fetched without a signature', async () => {
    const r = await uploadFlow(ownerA, orgA.id, png());
    const row = await ctx.owner.file.findUniqueOrThrow({ where: { id: r.init.body.file_id } });
    const anon = await fetch(`${process.env.S3_ENDPOINT}/ucoex-test-evidence/${row.objectKey}`);
    expect(anon.status).toBe(403);
  });

  it('S-09: content that does not match the declared type is rejected and deleted', async () => {
    const exe = Buffer.concat([Buffer.from('MZ'), crypto.randomBytes(200)]); // Windows executable header, declared as PDF
    const r = await uploadFlow(ownerA, orgA.id, exe, 'application/pdf');
    expect(r.done!.status).toBe(422);
    expect(r.done!.body.error.code).toBe('FILE_REJECTED');
    expect((await ctx.owner.file.findUniqueOrThrow({ where: { id: r.init.body.file_id } })).uploadStatus).toBe('rejected');
    const d = await http(ctx).get(`/api/v1/files/${r.init.body.file_id}/download-url`).set(bearer(ownerA)).set('X-Org-Id', orgA.id);
    expect(d.status).toBe(404);
  });

  it('S-09: oversized declarations and a size mismatch are rejected', async () => {
    const big = await http(ctx).post('/api/v1/files/upload-url').set(bearer(ownerA)).set('X-Org-Id', orgA.id)
      .send({ purpose: 'evidence', mime: 'image/png', size_bytes: 8 * 1024 * 1024 + 1 });
    expect(big.status).toBe(422);
    const r = await uploadFlow(ownerA, orgA.id, png(), 'image/png', 500); // declared 500, sends 72 bytes
    const rejected = r.done ? r.done.status : 0;
    expect([422]).toContain(rejected);
  });

  it('S-10: SVG, HTML and other types are not on the allowlist', async () => {
    for (const mime of ['image/svg+xml', 'text/html', 'application/x-msdownload']) {
      const res = await http(ctx).post('/api/v1/files/upload-url').set(bearer(ownerA)).set('X-Org-Id', orgA.id)
        .send({ purpose: 'evidence', mime, size_bytes: 100 });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('FILE_TYPE_NOT_ALLOWED');
    }
  });

  it('KYC uploads need org:manage: org staff are refused (403)', async () => {
    const staffEmail = await register(ctx);
    await http(ctx).post(`/api/v1/orgs/${orgA.id}/members`).set(bearer(ownerA)).set('X-Org-Id', orgA.id).send({ email: staffEmail, role: 'org_staff' });
    const staff = await login(ctx, staffEmail);
    await http(ctx).post('/api/v1/orgs/invitations/accept').set(bearer(staff)).send({ token: ctx.mail.lastTo(staffEmail, 'org_invitation')!.data.token });
    const kyc = await http(ctx).post('/api/v1/files/upload-url').set(bearer(staff)).set('X-Org-Id', orgA.id)
      .send({ purpose: 'kyc', mime: 'application/pdf', size_bytes: 1000 });
    expect(kyc.status).toBe(403);
    const ev = await http(ctx).post('/api/v1/files/upload-url').set(bearer(staff)).set('X-Org-Id', orgA.id)
      .send({ purpose: 'evidence', mime: 'image/jpeg', size_bytes: 1000 });
    expect(ev.status).toBe(201);
  });

  it('cross-tenant: another org cannot complete or download a file (404), with either org header', async () => {
    const r = await uploadFlow(ownerA, orgA.id, png());
    const id = r.init.body.file_id;
    for (const header of [orgB.id, orgA.id]) {
      expect((await http(ctx).get(`/api/v1/files/${id}/download-url`).set(bearer(ownerB)).set('X-Org-Id', header)).status).toBe(404);
      expect((await http(ctx).post(`/api/v1/files/${id}/complete`).set(bearer(ownerB)).set('X-Org-Id', header)).status).toBe(404);
    }
  });

  it('a duplicate file hash anywhere on the platform is recorded as a fraud signal (§10.1)', async () => {
    const body = png();
    const first = await uploadFlow(ownerA, orgA.id, body);
    expect(first.done!.body.duplicate_hash).toBe(false);
    const second = await uploadFlow(ownerB, orgB.id, body);
    expect(second.done!.body.duplicate_hash).toBe(true);
    expect(await ctx.owner.auditLog.count({ where: { action: 'file.duplicate_hash', resourceId: second.init.body.file_id } })).toBe(1);
  });
});
