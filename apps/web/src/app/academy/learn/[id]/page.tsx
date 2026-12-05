'use client';
import { useCallback, useState } from 'react';
import { useParams } from 'next/navigation';
import { api, json, saveFile } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useLoad } from '@/lib/use-load';
import { Alerts } from '@/components/ui';
import { StatusBadge, useConfirm } from '@/components/ds';

// Learning (v3.2 §8.1, §8.4, §11.7, §11.8): lessons from the server (text is shown as text, video through short-lived signed links, PDFs
// downloaded through the API and stamped with the student's name and e-mail), completion
// only after the minimum time, and a server-scored assessment whose correct answers never reach the browser.

interface Outline { id: string; title: string; lessons: { id: string; title: string; type: string; est_minutes: number; completed: boolean }[] }
interface Enrollment { id: string; status: string; course: { title: string }; suspension_reason: string | null; outline: Outline[];
  quizzes: { id: string; title: string; is_final: boolean; time_limit_min: number; questions: number;
    attempts: { id: string; attempt_no: number; status: string; score_pct: string | null; passed: boolean | null }[] }[];
  certificate: { id: string; status: string; verificationCode: string } | null }
interface Lesson { id: string; title: string; type: string; body: string | null; media_url: string | null; pdf_download: string | null;
  watermark: string | null; est_minutes: number; completed_at: string | null }
interface Attempt { attempt_id: string; deadline_at: string; questions: { id: string; stem: string; options: { id: string; text: string }[] }[] }

export default function LearnPage() {
  const { id } = useParams<{ id: string }>();
  const e = useLoad(useCallback(() => api<Enrollment>(`/academy/enrollments/${id}`), [id]));
  const [lesson, setLesson] = useState<Lesson | null>(null);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [msg, setMsg] = useState<{ error?: string; notice?: string }>({});
  const { confirm, dialog: confirmDialog } = useConfirm();
  const run = async (fn: () => Promise<void>) => { setMsg({}); try { await fn(); } catch (err) { setMsg({ error: errorMessage(err) }); } };

  const openLesson = (lid: string) => run(async () => { setAttempt(null); setLesson(await api<Lesson>(`/academy/lessons/${lid}`)); });
  const complete = () => run(async () => {
    const r = await api<{ completed: boolean }>(`/academy/lessons/${lesson!.id}/progress`, { method: 'POST', ...json({ complete: true }) });
    if (r.completed) {
      setLesson((l) => (l ? { ...l, completed_at: new Date().toISOString() } : l));
      setMsg({ notice: 'Lesson complete.' });
      await e.reload();
    }
  });
  const start = (q: { id: string; title: string; time_limit_min: number; questions: number }) => run(async () => {
    if (!(await confirm({ title: `Start ${q.title}?`, confirmLabel: 'Start attempt',
      description: `${q.questions} question${q.questions === 1 ? '' : 's'}. The ${q.time_limit_min}-minute timer starts now and this counts as an attempt.` }))) return;
    const qid = q.id;
    setLesson(null); setAnswers({});
    setAttempt(await api<Attempt>(`/academy/quizzes/${qid}/attempts`, { method: 'POST', idempotencyKey: true }));
  });
  const submit = () => run(async () => {
    const open = attempt!.questions.filter((q) => !answers[q.id]?.length).length;
    if (open > 0 && !(await confirm({ title: `Submit with ${open} unanswered question${open === 1 ? '' : 's'}?`, confirmLabel: 'Submit anyway',
      description: 'Unanswered questions score zero. You cannot change your answers after submitting.' }))) return;
    const r = await api<{ passed: boolean; score_pct: string; pass_mark_pct: number }>(`/academy/attempts/${attempt!.attempt_id}/submit`,
      { method: 'POST', idempotencyKey: true, ...json({ answers }) });
    setAttempt(null);
    setMsg(r.passed ? { notice: `Passed with ${r.score_pct}%.` } : { error: `Score ${r.score_pct}% — the pass mark is ${r.pass_mark_pct}%.` });
    await e.reload();
  });

  const d = e.data;
  if (!d) return <div className="space-y-4"><Alerts error={e.error} />{e.loading && <p className="muted">Loading…</p>}</div>;
  return (
    <div className="space-y-6">
      {confirmDialog}
      <div><h1 className="text-[26px] font-bold">{d.course.title}</h1><p className="mt-2"><StatusBadge domain="enrollment" status={d.status} /></p></div>
      <Alerts error={msg.error ?? (d.status === 'suspended' ? `Access is suspended: ${d.suspension_reason ?? 'under review'}.` : null)} notice={msg.notice} />
      {d.certificate && (
        <section className="card flex flex-wrap items-center justify-between gap-3">
          <p className="flex flex-wrap items-center gap-2">Certificate <strong>{d.certificate.verificationCode}</strong> <StatusBadge domain="certificate" status={d.certificate.status} /></p>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => run(async () => {
            await saveFile(`/academy/certificates/${d.certificate!.id}/pdf`, `certificate-${d.certificate!.verificationCode}.pdf`);
            setMsg({ notice: 'Certificate downloaded.' });
          })}>
            Download PDF</button>
        </section>)}
      <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
        <aside className="card space-y-3">
          {d.outline.map((m) => (
            <div key={m.id}><h2 className="text-sm font-semibold">{m.title}</h2>
              <ul className="mt-1 space-y-1 text-sm">{m.lessons.map((l) => (
                <li key={l.id}><button type="button" className={`text-left underline-offset-2 hover:underline ${lesson?.id === l.id ? 'font-semibold' : ''}`}
                  aria-current={lesson?.id === l.id ? 'true' : undefined} onClick={() => openLesson(l.id)}>
                  {l.completed && <span className="text-green-700" aria-hidden="true">✓ </span>}{l.title}{l.completed && <span className="sr-only"> (completed)</span>}</button>
                  {' '}<span className="muted">· {l.est_minutes} min</span></li>))}</ul></div>))}
          {d.quizzes.map((q) => (
            <div key={q.id} className="border-t pt-3 text-sm" style={{ borderColor: 'var(--border)' }}>
              <p className="font-semibold">{q.title}{q.is_final && !/final/i.test(q.title) ? ' (final)' : ''}</p>
              <p className="muted">{q.questions} question{q.questions === 1 ? '' : 's'} · {q.time_limit_min} min</p>
              {q.attempts.map((a) => <p key={a.id} className="text-xs">Attempt {a.attempt_no}: {a.score_pct ?? '—'}% {a.passed ? 'passed' : a.status === 'in_progress' ? 'in progress' : 'not passed'}</p>)}
              {!attempt && !q.attempts.some((a) => a.passed) && <button type="button" className="btn btn-sm mt-1" onClick={() => start(q)}>Start attempt</button>}
            </div>))}
        </aside>
        <section className="card min-h-[240px] space-y-3" aria-label="Lesson or assessment">
          {!lesson && !attempt && <p className="muted">Choose a lesson or start the assessment.</p>}
          {lesson && (<>
            <h2 className="text-xl font-bold">{lesson.title}</h2>
            {lesson.body && <p className="whitespace-pre-wrap">{lesson.body}</p>}
            {lesson.type === 'video' && lesson.media_url && <video controls className="w-full" src={lesson.media_url} />}
            {lesson.pdf_download && (<div className="space-y-1">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => run(async () => {
                const name = `${lesson.title.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'lesson'}.pdf`;
                await saveFile(lesson.pdf_download!, name);
                setMsg({ notice: `${name} downloaded.` });
              })}>
                Download the PDF</button>
              {lesson.watermark && <p className="text-xs muted">{lesson.watermark}</p>}
            </div>)}
            {lesson.completed_at ? <p className="text-sm muted">Completed.</p>
              : lesson.type !== 'video' && <button type="button" className="btn" onClick={complete}>Mark complete</button>}
          </>)}
          {attempt && (<>
            <p className="text-sm muted">Submit before {new Date(attempt.deadline_at).toLocaleTimeString('en-IN')}.</p>
            {attempt.questions.map((q, i) => (
              <fieldset key={q.id} className="space-y-1"><legend className="font-medium">{i + 1}. {q.stem}</legend>
                {q.options.map((o) => (
                  <label key={o.id} className="flex items-center gap-2 text-sm"><input type="radio" name={q.id} checked={answers[q.id]?.[0] === o.id}
                    onChange={() => setAnswers({ ...answers, [q.id]: [o.id] })} />{o.text}</label>))}
              </fieldset>))}
            <button type="button" className="btn" onClick={submit}>Submit answers</button>
          </>)}
        </section>
      </div>
    </div>
  );
}
