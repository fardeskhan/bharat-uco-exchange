import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClientError, errorMessage } from '../src/lib/errors';
import { checkFile, requireFiles, uploadFile } from '../src/lib/upload';

let calls: string[];
let failPut = false;

beforeEach(() => {
  calls = [];
  failPut = false;
  let n = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push(`${init.method ?? 'GET'} ${url.replace(/^https?:\/\/[^/]+/, '')}`);
    if (url.endsWith('/files/upload-url')) { n++; return new Response(JSON.stringify({ file_id: `f${n}`, upload_url: `https://s3.test/put/${n}` }), { status: 201 }); }
    if (url.startsWith('https://s3.test/')) return new Response(null, { status: failPut ? 500 : 200 });
    if (url.endsWith('/complete')) return new Response(JSON.stringify({ status: 'verified' }), { status: 200 });
    throw new Error(`unexpected ${url}`);
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

const png = (name = 'scale.png', size = 100) => new File([new Uint8Array(size)], name, { type: 'image/png' });

describe('uploads', () => {
  it('refuses missing, wrongly typed or oversized files before anything is uploaded', () => {
    expect(() => requireFiles([])).toThrow(ClientError);
    expect(() => requireFiles([new File(['x'], 'a.exe', { type: 'application/x-msdownload' })])).toThrow(/not an accepted file type/);
    expect(() => checkFile(png('big.png', 8 * 1024 * 1024 + 1))).toThrow(/larger than 8 MB/);
    expect(() => requireFiles([png(), new File(['%PDF-'], 'slip.pdf', { type: 'application/pdf' })], { accept: 'image/png' })).toThrow(/slip\.pdf/);
    expect(calls).toEqual([]);
  });

  it('reuses the verified upload when the same file is submitted again (no orphaned second copy)', async () => {
    const f = png();
    const a = await uploadFile('org-1', 'evidence', f);
    const b = await uploadFile('org-1', 'evidence', f);
    expect(a).toBe(b);
    expect(calls.filter((c) => c.endsWith('/files/upload-url'))).toHaveLength(1);
    // a different org is a different upload (files are org-scoped)
    await uploadFile('org-2', 'evidence', f);
    expect(calls.filter((c) => c.endsWith('/files/upload-url'))).toHaveLength(2);
  });

  it('retries a failed upload from scratch', async () => {
    const f = png();
    failPut = true;
    const err = await uploadFile('org-1', 'evidence', f).catch((e) => e);
    expect(errorMessage(err)).toMatch(/Uploading "scale.png" failed/);
    failPut = false;
    await expect(uploadFile('org-1', 'evidence', f)).resolves.toBe('f2');
  });
});
