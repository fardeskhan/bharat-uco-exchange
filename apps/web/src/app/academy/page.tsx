'use client';
import { useCallback } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { formatRupees } from '@/lib/format';
import { useLoad } from '@/lib/use-load';
import { EmptyState } from '@/components/kit';
import { Alerts } from '@/components/ui';
import { StatusBadge, statusOf } from '@/components/ds';

// Bharat UCO Academy (Release B, v3.2 §8, §13.4): the catalogue and the student's own enrollments. Personal, not organization-scoped.

interface Course { id: string; slug: string; title: string; summary: string; duration_hours: string | null; price_paise: string }
interface Enrollment { id: string; course_title: string; course_slug: string; status: string; suspension_reason: string | null;
  certificate: { id: string; status: string; verification_code: string } | null }


export default function AcademyPage() {
  const courses = useLoad(useCallback(() => api<Course[]>('/academy/courses'), []));
  const mine = useLoad(useCallback(() => api<Enrollment[]>('/academy/enrollments'), []));
  const ready = !courses.loading && !mine.loading;
  return (
    <div className="space-y-6">
      <div><h1 className="text-[26px] font-bold">Bharat UCO Academy</h1><p className="mt-1 text-[15px] muted">Training for used-cooking-oil aggregators · operated by COSMY Group</p></div>
      <Alerts error={courses.error ?? mine.error} />
      {/* Phase 9: both lists render together, so "My courses" arriving second no longer pushes the catalogue down (CLS 0.12). */}
      {!ready && <p className="muted" role="status">Loading…</p>}
      {ready && (mine.data ?? []).length > 0 && (
        <section className="card card-flush">
          <h2 className="panel-title p-5 pb-3">My courses</h2>
          <div className="overflow-x-auto"><table className="table">
            <thead><tr><th>Course</th><th>Status</th><th>Certificate</th><th /></tr></thead>
            <tbody>{(mine.data ?? []).map((e) => (
              <tr key={e.id}>
                <td className="font-semibold">{e.course_title}</td>
                <td><StatusBadge domain="enrollment" status={e.status} />{e.suspension_reason && <div className="text-xs muted">{e.suspension_reason}</div>}</td>
                <td>{e.certificate ? <Link className="underline" href={`/verify/${e.certificate.verification_code}`}
                  aria-label={`Verify certificate ${e.certificate.verification_code} (${statusOf('certificate', e.certificate.status).label})`}>{statusOf('certificate', e.certificate.status).label}</Link> : '—'}</td>
                <td>{['active', 'completed'].includes(e.status) ? <Link className="btn btn-sm" href={`/academy/learn/${e.id}`}>Open</Link>
                  : e.status === 'pending_payment' ? <Link className="btn btn-secondary btn-sm" href={`/academy/${e.course_slug}`}>Complete payment</Link> : null}</td>
              </tr>))}</tbody>
          </table></div>
        </section>)}
      {ready && <section className="space-y-3">
        <h2 className="panel-title">Courses</h2>
        {courses.data && courses.data.length === 0 && <EmptyState icon="layers" title="No courses yet">Courses appear here once COSMY Group publishes them.</EmptyState>}
        <div className="grid gap-4 md:grid-cols-2">
          {(courses.data ?? []).map((c) => (
            <Link key={c.id} href={`/academy/${c.slug}`} className="card block space-y-2 hover:shadow-md">
              <h3 className="text-lg font-bold">{c.title}</h3>
              <p className="text-sm muted">{c.summary}</p>
              <p className="text-sm"><strong>{BigInt(c.price_paise) === 0n ? 'Free' : formatRupees(c.price_paise)}</strong>{c.duration_hours && <span className="muted"> · {c.duration_hours} h</span>}</p>
            </Link>))}
        </div>
      </section>}
    </div>
  );
}
