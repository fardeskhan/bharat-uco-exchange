import { api } from './api';

/** Private upload (§16.10): presigned PUT, then the API verifies type and hash. Returns the verified file id. */
export async function uploadFile(orgId: string, purpose: 'kyc' | 'evidence', file: File): Promise<string> {
  const u = await api<{ file_id: string; upload_url: string }>('/files/upload-url', { method: 'POST', orgId,
    body: JSON.stringify({ purpose, mime: file.type, size_bytes: file.size }) });
  const put = await fetch(u.upload_url, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file });
  if (!put.ok) throw new Error('The upload failed. Try again.');
  await api(`/files/${u.file_id}/complete`, { method: 'POST', orgId });
  return u.file_id;
}
