import { api, json } from './api';
import { ClientError } from './errors';

// Private uploads (§16.10): presigned PUT, then the API verifies type, size, magic bytes and hash. The limits below mirror
// the API (files.service MIME table) so a bad file is refused before anything is uploaded; the API still re-checks.

export type UploadPurpose = 'kyc' | 'evidence';

const MAX_BYTES: Record<string, number> = {
  'application/pdf': 10 * 1024 * 1024,
  'image/jpeg': 8 * 1024 * 1024,
  'image/png': 8 * 1024 * 1024,
  'image/webp': 8 * 1024 * 1024,
};
export const DOCUMENT_ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp';
export const PHOTO_ACCEPT = 'image/jpeg,image/png,image/webp';

/** Checks one file against the API's type and size limits. */
export function checkFile(file: File, accept = DOCUMENT_ACCEPT): void {
  const allowed = accept.split(',');
  if (!allowed.includes(file.type) || !MAX_BYTES[file.type]) {
    throw new ClientError(`"${file.name}" is not an accepted file type (${allowed.map((t) => t.split('/')[1].toUpperCase()).join(', ')}).`);
  }
  if (file.size <= 0 || file.size > MAX_BYTES[file.type]) {
    throw new ClientError(`"${file.name}" is empty or larger than ${MAX_BYTES[file.type] / 1024 / 1024} MB.`);
  }
}

/** The non-empty files chosen in a form's file input. */
export function filesIn(form: HTMLFormElement, name: string): File[] {
  const el = form.elements.namedItem(name) as HTMLInputElement | null;
  return Array.from(el?.files ?? []).filter((f) => f.size > 0);
}

/**
 * Validates every file before any upload starts, so one bad file doesn't leave the others uploaded but unused.
 * `min` is how many files the action needs.
 */
export function requireFiles(files: File[], { min = 1, accept = DOCUMENT_ACCEPT, what = 'evidence file' } = {}): File[] {
  if (files.length < min) throw new ClientError(min === 1 ? `Attach at least one ${what}.` : `Attach at least ${min} ${what}s.`);
  files.forEach((f) => checkFile(f, accept));
  return files;
}

// A verified upload is reused when the same File is submitted again for the same org and purpose (for example after the
// API refused the action and the user fixed another field), instead of uploading a second, orphaned copy.
const uploaded = new WeakMap<File, Map<string, Promise<string>>>();

/** Uploads one file and returns its verified file id. */
export function uploadFile(orgId: string, purpose: UploadPurpose, file: File): Promise<string> {
  const slot = `${orgId}|${purpose}`;
  const byFile = uploaded.get(file) ?? new Map<string, Promise<string>>();
  uploaded.set(file, byFile);
  const existing = byFile.get(slot);
  if (existing) return existing;
  const p = (async () => {
    checkFile(file);
    const u = await api<{ file_id: string; upload_url: string }>('/files/upload-url', { method: 'POST', orgId,
      ...json({ purpose, mime: file.type, size_bytes: file.size }) });
    const put = await fetch(u.upload_url, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file });
    if (!put.ok) throw new ClientError(`Uploading "${file.name}" failed. Try again.`);
    await api(`/files/${u.file_id}/complete`, { method: 'POST', orgId });
    return u.file_id;
  })();
  byFile.set(slot, p);
  p.catch(() => byFile.delete(slot)); // a failed upload is retried next time
  return p;
}

/** Uploads files one after another (in order) and returns their ids. Validate first with requireFiles. */
export async function uploadFiles(orgId: string, purpose: UploadPurpose, files: File[]): Promise<string[]> {
  const ids: string[] = [];
  for (const f of files) ids.push(await uploadFile(orgId, purpose, f));
  return ids;
}
