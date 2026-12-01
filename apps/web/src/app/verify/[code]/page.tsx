'use client';
import { useCallback } from 'react';
import { useParams } from 'next/navigation';
import { api } from '@/lib/api';
import { useLoad } from '@/lib/use-load';

// Public certificate verification (v3.2 §8.2): the holder's name, course title, issue date and status, and nothing else. This page,
// not the PDF, is the authority. No search by name.

interface Result { holder_name: string; course_title: string; issued_on: string; status: string; revoked_on: string | null }

export default function VerifyPage() {
  const { code } = useParams<{ code: string }>();
  const load = useCallback(() => api<Result>(`/public/certificates/verify/${encodeURIComponent(String(code).toUpperCase())}`), [code]);
  const r = useLoad(load);
  const tone = r.data?.status === 'Valid' ? 'var(--primary, #15803d)' : 'var(--danger, #b91c1c)';
  return (
    <div className="mx-auto max-w-lg space-y-4">
      <h1 className="text-2xl font-bold">Certificate verification</h1>
      <p className="text-sm muted">Bharat UCO Academy · operated by COSMY Group</p>
      {r.loading && <p className="muted">Checking…</p>}
      {r.error && <p className="card error" role="alert">No certificate matches this code.</p>}
      {r.data && (
        <section className="card space-y-2" aria-live="polite">
          <p className="text-xl font-bold" style={{ color: tone }}>{r.data.status}{r.data.revoked_on ? ` on ${r.data.revoked_on}` : ''}</p>
          <p><span className="muted">Holder:</span> <strong>{r.data.holder_name}</strong></p>
          <p><span className="muted">Course:</span> {r.data.course_title}</p>
          <p><span className="muted">Issued on:</span> {r.data.issued_on}</p>
          <p className="text-xs muted">This certificate confirms completion of a COSMY Group training programme. It is not a government licence, registration or
            statutory certification, and it does not by itself authorise anyone to collect, transport, store or trade used cooking oil.</p>
        </section>)}
    </div>
  );
}
