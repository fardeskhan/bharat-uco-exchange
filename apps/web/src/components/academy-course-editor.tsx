'use client';
import { FormEvent, useCallback, useState } from 'react';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useLoad } from '@/lib/use-load';
import { Alerts } from './ui';
import { Badge, useConfirm } from './ds';
import { sentenceCase } from '@/lib/format';

// Academy authoring (v3.2 §8.1, §8.4, §17 "Academy: courses"; DEC-RB-AUTH-1, pending formal COSMY Group approval). Everything is
// enforced on the server: an archived course is frozen; assessment rules freeze once learners have attempted; a question that has been
// served in an attempt is replaced, never edited, so every attempt keeps the key it was served with. Answer keys are shown to the
// Academy Admin only; learners never receive them.

interface Opt { id: string; text: string }
interface Question { id: string; stem: string; options: Opt[]; correct_option_ids: string[]; active: boolean; served: boolean; replaces_question_id: string | null }
interface Quiz { id: string; title: string; is_final: boolean; questions_per_attempt: number; time_limit_min: number; attempts: number; questions: Question[] }
interface Lesson { id: string; position: number; title: string; type: string; body: string | null; est_minutes: number; required: boolean }
interface Detail {
  id: string; slug: string; title: string; summary: string; syllabus: string; duration_hours: string | null; gst_mode: string; pass_mark_pct: number | null;
  max_attempts: number | null; cooldown_hours: number | null; status: string; enrollments: number; attempts: number;
  modules: { id: string; position: number; title: string; lessons: Lesson[] }[]; quizzes: Quiz[];
}

const send = (p: string, method: 'POST' | 'PATCH', body: unknown = {}) => api<Record<string, unknown>>(p, { method, body: JSON.stringify(body) });
const A = '/admin/academy';
const intOrNull = (v: FormDataEntryValue | null) => (String(v ?? '').trim() === '' ? null : Number(v));

/** Parses "a: text" lines into options; a leading * marks a correct option. */
function parseOptions(raw: string): { options: Opt[]; correct: string[] } {
  const options: Opt[] = [];
  const correct: string[] = [];
  raw.split('\n').map((l) => l.trim()).filter(Boolean).forEach((l, i) => {
    const star = l.startsWith('*');
    const text = (star ? l.slice(1) : l).replace(/^[a-z0-9]{1,8}:\s*/i, '').trim();
    const id = String.fromCharCode(97 + i);
    options.push({ id, text });
    if (star) correct.push(id);
  });
  return { options, correct };
}
const formatOptions = (q: Question) => q.options.map((o) => `${q.correct_option_ids.includes(o.id) ? '*' : ''}${o.id}: ${o.text}`).join('\n');

export function AcademyCourseEditor({ courseId, onClose, onChanged }: { courseId: string; onClose: () => void; onChanged: () => void }) {
  const detail = useLoad(useCallback(() => api<Detail>(`${A}/courses/${courseId}`), [courseId]));
  const [msg, setMsg] = useState<{ error?: string; notice?: string }>({});
  const [editing, setEditing] = useState<string | null>(null);
  const d = detail.data;
  const frozen = d?.status === 'archived';
  const { confirm, askForm, dialog } = useConfirm();
  const titleField = (label: string, defaultValue?: string) => ({ name: 'title', label, defaultValue, minLength: 1, maxLength: 200 });

  async function archive() {
    if (!d || !(await confirm({ title: `Archive ${d.title}?`, tone: 'danger', confirmLabel: 'Archive course',
      description: 'The course leaves the catalogue and is frozen: it cannot be edited or published again.' }))) return;
    void act(() => send(`${A}/courses/${d.id}/archive`, 'POST'), 'Archived.');
  }
  async function addModule() {
    if (!d) return;
    const v = await askForm({ title: 'Add a module', confirmLabel: 'Add module', fields: [titleField('Module title')] });
    if (v) void act(() => send(`${A}/courses/${d.id}/modules`, 'POST', { title: v.title }), 'Module added.');
  }
  async function renameModule(m: { id: string; title: string }) {
    const v = await askForm({ title: 'Rename module', confirmLabel: 'Rename', fields: [titleField('Module title', m.title)] });
    if (v && v.title !== m.title) void act(() => send(`${A}/modules/${m.id}`, 'PATCH', { title: v.title }), 'Module renamed.');
  }
  async function addTextLesson(m: { id: string; title: string }) {
    const v = await askForm({ title: `Add a text lesson to ${m.title}`, confirmLabel: 'Add lesson', fields: [titleField('Lesson title'),
      { name: 'body', label: 'Lesson text', kind: 'textarea', hint: 'Plain text; tags are removed.' },
      { name: 'est', label: 'Estimated minutes', defaultValue: '5', inputMode: 'numeric', pattern: /^[1-9]\d{0,2}$/, patternMessage: 'Enter whole minutes from 1 to 600.',
        check: (x) => (Number(x) > 600 ? 'Enter whole minutes from 1 to 600.' : null) }] });
    if (v) void act(() => send(`${A}/modules/${m.id}/lessons`, 'POST', { title: v.title, type: 'text', body: v.body, est_minutes: Number(v.est) }), 'Lesson added.');
  }
  async function addFinal() {
    if (!d) return;
    const v = await askForm({ title: 'Add the final assessment', confirmLabel: 'Add assessment', fields: [
      { name: 'n', label: 'Questions per attempt', defaultValue: '10', inputMode: 'numeric', pattern: /^[1-9]\d?$|^100$/, patternMessage: 'Enter a whole number from 1 to 100.' },
      { name: 'lim', label: 'Time limit (minutes)', defaultValue: '30', inputMode: 'numeric', pattern: /^[1-9]\d{0,2}$/, patternMessage: 'Enter whole minutes from 1 to 300.',
        check: (x) => (Number(x) > 300 ? 'Enter whole minutes from 1 to 300.' : null) }] });
    if (v) void act(() => send(`${A}/courses/${d.id}/quizzes`, 'POST', { title: 'Final assessment', is_final: true, questions_per_attempt: Number(v.n), time_limit_min: Number(v.lim) }), 'Final assessment added.');
  }

  async function act(fn: () => Promise<unknown>, done: string) {
    setMsg({});
    try { await fn(); setMsg({ notice: done }); setEditing(null); await detail.reload(); onChanged(); }
    catch (e) { setMsg({ error: errorMessage(e) }); }
  }

  function saveCourse(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!d) return;
    const f = new FormData(e.currentTarget);
    const body: Record<string, unknown> = {};
    const text = (k: string, cur: string) => { const v = String(f.get(k) ?? ''); if (v !== cur) body[k] = v; };
    text('title', d.title); text('summary', d.summary); text('syllabus', d.syllabus);
    const dur = String(f.get('duration_hours') ?? '').trim() || null;
    if (dur !== d.duration_hours) body.duration_hours = dur;
    // Disabled (locked) fields are absent from the form data and are never sent.
    const gst = f.get('gst_mode');
    if (gst !== null && String(gst) !== d.gst_mode) body.gst_mode = String(gst);
    for (const k of ['pass_mark_pct', 'max_attempts', 'cooldown_hours'] as const) {
      if (f.get(k) === null) continue;
      const v = intOrNull(f.get(k));
      if (v !== d[k]) body[k] = v;
    }
    if (!Object.keys(body).length) { setMsg({ notice: 'Nothing changed.' }); return; }
    void act(() => send(`${A}/courses/${courseId}`, 'PATCH', body), 'Course saved.');
  }

  /** PDF lesson: upload to the private academy bucket (verified by the server), then add the lesson that references it. */
  async function addFileLesson(form: HTMLFormElement, moduleId: string) {
    const f = new FormData(form);
    const file = f.get('file');
    if (!(file instanceof File) || file.size === 0) { setMsg({ error: 'Choose a PDF file.' }); return; }
    if (file.type !== 'application/pdf') { setMsg({ error: 'Only PDF files (video upload is not available yet).' }); return; }
    const type = 'pdf';
    await act(async () => {
      const u = await send(`${A}/content/upload-url`, 'POST', { mime: file.type, size_bytes: file.size }) as { file_id: string; upload_url: string };
      const put = await fetch(u.upload_url, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file });
      if (!put.ok) throw new Error('The upload failed. Try again.');
      await send(`${A}/content/${u.file_id}/complete`, 'POST');
      await send(`${A}/modules/${moduleId}/lessons`, 'POST', { title: String(f.get('title')).trim(), type, file_id: u.file_id, est_minutes: Number(f.get('est_minutes')) || 10 });
    }, 'PDF lesson added.');
  }

  function saveLesson(e: FormEvent<HTMLFormElement>, l: Lesson) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body: Record<string, unknown> = {};
    if (String(f.get('title')) !== l.title) body.title = String(f.get('title'));
    if (l.type === 'text' && String(f.get('body')) !== (l.body ?? '')) body.body = String(f.get('body'));
    const fileId = String(f.get('file_id') ?? '').trim();
    if (l.type !== 'text' && fileId) body.file_id = fileId;
    if (Number(f.get('est_minutes')) !== l.est_minutes) body.est_minutes = Number(f.get('est_minutes'));
    const req = f.get('required') === 'on';
    if (d && d.enrollments === 0 && req !== l.required) body.required = req; // fixed once learners have enrolled
    if (!Object.keys(body).length) { setEditing(null); return; }
    void act(() => send(`${A}/lessons/${l.id}`, 'PATCH', body), 'Lesson saved.');
  }

  function saveQuestion(e: FormEvent<HTMLFormElement>, q: Question | null, quizId: string) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const { options, correct } = parseOptions(String(f.get('options') ?? ''));
    const body = { stem: String(f.get('stem') ?? '').trim(), options, correct_option_ids: correct };
    if (options.length < 2 || !correct.length) { setMsg({ error: 'Give at least two options, one per line, and mark the correct ones with *.' }); return; }
    if (!q) void act(() => send(`${A}/quizzes/${quizId}/questions`, 'POST', body), 'Question added.');
    else if (q.served) void act(() => send(`${A}/questions/${q.id}/replace`, 'POST', body), 'Question replaced: the old version is inactive; past attempts keep their key.');
    else void act(() => send(`${A}/questions/${q.id}`, 'PATCH', body), 'Question saved.');
  }

  function saveQuiz(e: FormEvent<HTMLFormElement>, q: Quiz) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body: Record<string, unknown> = {};
    if (String(f.get('title')) !== q.title) body.title = String(f.get('title'));
    const per = f.get('questions_per_attempt');
    const lim = f.get('time_limit_min');
    if (per !== null && Number(per) !== q.questions_per_attempt) body.questions_per_attempt = Number(per);
    if (lim !== null && Number(lim) !== q.time_limit_min) body.time_limit_min = Number(lim);
    if (!Object.keys(body).length) { setEditing(null); return; }
    void act(() => send(`${A}/quizzes/${q.id}`, 'PATCH', body), 'Assessment saved.');
  }

  if (!d) return <section className="card"><Alerts error={detail.error} />{!detail.error && <p className="muted">Loading the course…</p>}</section>;
  const lockedAssessment = d.attempts > 0;
  const lockedEnrol = d.enrollments > 0;

  return (
    <section className="card space-y-5" aria-label={`Edit ${d.title}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{d.title} <Badge tone={d.status === 'published' ? 'success' : 'neutral'}>{sentenceCase(d.status)}</Badge></h2>
        <div className="space-x-1">
          {d.status === 'draft' && <button className="btn btn-sm" onClick={() => act(() => send(`${A}/courses/${d.id}/publish`, 'POST'), 'Published.')}>Publish</button>}
          {d.status === 'published' && !lockedEnrol && <button className="btn btn-secondary btn-sm" onClick={() => act(() => send(`${A}/courses/${d.id}/unpublish`, 'POST'), 'Back to draft.')}>Unpublish</button>}
          {d.status === 'published' && <button className="btn btn-secondary btn-sm" onClick={() => void archive()}>Archive</button>}
          <button className="btn btn-secondary btn-sm" onClick={onClose}>Close</button>
        </div>
      </div>
      {dialog}
      <Alerts error={msg.error} notice={msg.notice} />
      <p className="text-sm muted">{d.enrollments} enrolments · {d.attempts} assessment attempts.{frozen ? ' Archived courses are frozen.' : ''}
        {lockedAssessment ? ' Pass mark, attempts and cooldown are fixed now that learners have attempted.' : ''}
        {lockedEnrol ? ' GST mode and required lessons are fixed now that learners have enrolled.' : ''}</p>

      <form className="grid gap-2 sm:grid-cols-2" onSubmit={saveCourse}>
        <fieldset disabled={frozen} className="contents">
          <label className="text-sm sm:col-span-2">Title<input className="input" name="title" defaultValue={d.title} required minLength={3} maxLength={200} /></label>
          <label className="text-sm sm:col-span-2">Summary<textarea className="input" name="summary" defaultValue={d.summary} rows={2} maxLength={2000} /></label>
          <label className="text-sm sm:col-span-2">Syllabus<textarea className="input" name="syllabus" defaultValue={d.syllabus} rows={3} maxLength={20000} /></label>
          <label className="text-sm">Duration (hours)<input className="input" name="duration_hours" defaultValue={d.duration_hours ?? ''} pattern="\d{1,4}(\.\d)?" /></label>
          <label className="text-sm">GST mode<select className="input" name="gst_mode" defaultValue={d.gst_mode} disabled={lockedEnrol}>
            <option value="inclusive">Inclusive</option><option value="exclusive">Exclusive</option><option value="exempt">Exempt</option></select></label>
          <label className="text-sm">Pass mark %<input className="input" name="pass_mark_pct" type="number" min={1} max={100} defaultValue={d.pass_mark_pct ?? ''} disabled={lockedAssessment} placeholder="Platform default" /></label>
          <label className="text-sm">Max attempts<input className="input" name="max_attempts" type="number" min={1} max={20} defaultValue={d.max_attempts ?? ''} disabled={lockedAssessment} placeholder="Platform default" /></label>
          <label className="text-sm">Cooldown (hours)<input className="input" name="cooldown_hours" type="number" min={0} max={720} defaultValue={d.cooldown_hours ?? ''} disabled={lockedAssessment} placeholder="Platform default" /></label>
          <div className="sm:col-span-2"><button className="btn btn-sm">Save course</button> <span className="text-xs muted">The price changes only through a Price… proposal.</span></div>
        </fieldset>
      </form>

      <div className="space-y-3">
        <div className="flex items-center justify-between"><h3 className="font-semibold">Outline</h3>
          {!frozen && <button className="btn btn-secondary btn-sm" onClick={() => void addModule()}>+ Module</button>}
        </div>
        {d.modules.map((m, mi) => (
          <div key={m.id} className="rounded border p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold">{m.position}. {m.title}</span>
              {!frozen && <span className="space-x-1 whitespace-nowrap">
                <button className="btn btn-secondary btn-sm" aria-label={`Move module ${m.title} up`} disabled={mi === 0} onClick={() => act(() => send(`${A}/modules/${m.id}/move`, 'POST', { direction: 'up' }), 'Module moved.')}>↑</button>
                <button className="btn btn-secondary btn-sm" aria-label={`Move module ${m.title} down`} disabled={mi === d.modules.length - 1} onClick={() => act(() => send(`${A}/modules/${m.id}/move`, 'POST', { direction: 'down' }), 'Module moved.')}>↓</button>
                <button className="btn btn-secondary btn-sm" onClick={() => void renameModule(m)}>Rename</button>
                <button className="btn btn-secondary btn-sm" onClick={() => void addTextLesson(m)}>+ Text lesson</button>
                <button className="btn btn-secondary btn-sm" onClick={() => setEditing(editing === `file:${m.id}` ? null : `file:${m.id}`)}>+ PDF lesson</button>
              </span>}
            </div>
            {editing === `file:${m.id}` && <form className="grid gap-2 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void addFileLesson(e.currentTarget, m.id); }}>
              <input className="input" name="title" required maxLength={200} placeholder="Lesson title" aria-label="File lesson title" />
              <input className="input" name="est_minutes" type="number" min={1} max={600} defaultValue={10} aria-label="Estimated minutes" />
              <input className="input sm:col-span-2" name="file" type="file" required accept="application/pdf" aria-label="Lesson PDF" />
              <p className="text-xs muted sm:col-span-2">Up to 10 MB. Learners download it stamped with their name and e-mail (§8.4). Video upload is not available yet.</p>
              <div><button className="btn btn-sm">Upload and add</button></div>
            </form>}
            <ol className="space-y-1 text-sm">{m.lessons.map((l, li) => (
              <li key={l.id} className="space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>{l.position}. {l.title} <span className="muted">· {l.type === 'pdf' ? 'PDF' : sentenceCase(l.type)} · {l.est_minutes} min{l.required ? '' : ' · optional'}</span></span>
                  {!frozen && <span className="space-x-1 whitespace-nowrap">
                    <button className="btn btn-secondary btn-sm" aria-label={`Move lesson ${l.title} up`} disabled={li === 0} onClick={() => act(() => send(`${A}/lessons/${l.id}/move`, 'POST', { direction: 'up' }), 'Lesson moved.')}>↑</button>
                    <button className="btn btn-secondary btn-sm" aria-label={`Move lesson ${l.title} down`} disabled={li === m.lessons.length - 1} onClick={() => act(() => send(`${A}/lessons/${l.id}/move`, 'POST', { direction: 'down' }), 'Lesson moved.')}>↓</button>
                    <button className="btn btn-secondary btn-sm" onClick={() => setEditing(editing === l.id ? null : l.id)}>Edit</button>
                  </span>}
                </div>
                {editing === l.id && <form className="grid gap-2" onSubmit={(e) => saveLesson(e, l)}>
                  <input className="input" name="title" defaultValue={l.title} required maxLength={200} aria-label="Lesson title" />
                  {l.type === 'text'
                    ? <textarea className="input" name="body" defaultValue={l.body ?? ''} rows={6} aria-label="Lesson text (plain text; tags are removed)" />
                    : <input className="input" name="file_id" placeholder="Replacement file id (verified academy upload)" aria-label="Replacement file id" />}
                  <label className="text-sm">Estimated minutes <input className="input" name="est_minutes" type="number" min={1} max={600} defaultValue={l.est_minutes} /></label>
                  <label className="text-sm"><input type="checkbox" name="required" defaultChecked={l.required} disabled={lockedEnrol} /> Required for completion</label>
                  <div><button className="btn btn-sm">Save lesson</button></div>
                </form>}
              </li>))}</ol>
          </div>))}
      </div>

      <div className="space-y-3">
        <div className="flex items-center justify-between"><h3 className="font-semibold">Assessments</h3>
          {!frozen && !d.quizzes.some((q) => q.is_final) && <button className="btn btn-secondary btn-sm" onClick={() => void addFinal()}>+ Final assessment</button>}
        </div>
        {d.quizzes.map((q) => (
          <div key={q.id} className="rounded border p-3 space-y-2">
            <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => saveQuiz(e, q)}>
              <fieldset disabled={frozen} className="contents">
                <label className="text-sm">Title<input className="input" name="title" defaultValue={q.title} required maxLength={200} /></label>
                <label className="text-sm">Questions per attempt<input className="input" name="questions_per_attempt" type="number" min={1} max={100} defaultValue={q.questions_per_attempt} disabled={q.attempts > 0} /></label>
                <label className="text-sm">Time limit (min)<input className="input" name="time_limit_min" type="number" min={1} max={300} defaultValue={q.time_limit_min} disabled={q.attempts > 0} /></label>
                <button className="btn btn-secondary btn-sm">Save</button>
              </fieldset>
            </form>
            <p className="text-xs muted">{q.is_final ? 'Final assessment' : 'Quiz'} · {q.questions.filter((x) => x.active).length} active questions · {q.attempts} attempts. Options: one per line, * marks a correct option.</p>
            <ul className="space-y-2 text-sm">{q.questions.map((x) => {
              const replaced = q.questions.some((y) => y.replaces_question_id === x.id); // a replaced question stays inactive and read-only
              return (
              <li key={x.id} className={x.active ? '' : 'opacity-60'}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>{x.stem} <span className="muted">({x.options.length} options{x.served ? ' · served' : ''}{x.replaces_question_id ? ' · replacement' : ''}{replaced ? ' · replaced' : x.active ? '' : ' · inactive'})</span></span>
                  {!frozen && !replaced && <span className="space-x-1 whitespace-nowrap">
                    <button className="btn btn-secondary btn-sm" onClick={() => setEditing(editing === x.id ? null : x.id)}>{x.served ? 'Replace' : 'Edit'}</button>
                    {x.active
                      ? <button className="btn btn-secondary btn-sm" onClick={() => act(() => send(`${A}/questions/${x.id}/deactivate`, 'POST'), 'Question deactivated.')}>Deactivate</button>
                      : <button className="btn btn-secondary btn-sm" onClick={() => act(() => send(`${A}/questions/${x.id}/reactivate`, 'POST'), 'Question reactivated.')}>Reactivate</button>}
                  </span>}
                </div>
                {editing === x.id && <form className="grid gap-2" onSubmit={(e) => saveQuestion(e, x, q.id)}>
                  {x.served && <p className="text-xs muted">Learners have been served this question. Saving creates a replacement and deactivates this version; attempts keep the key they were served with.</p>}
                  <input className="input" name="stem" defaultValue={x.stem} required minLength={3} maxLength={2000} aria-label="Question" />
                  <textarea className="input" name="options" defaultValue={formatOptions(x)} rows={4} aria-label="Options" />
                  <div><button className="btn btn-sm">{x.served ? 'Save as replacement' : 'Save question'}</button></div>
                </form>}
              </li>);
            })}</ul>
            {!frozen && (editing === `new:${q.id}`
              ? <form className="grid gap-2" onSubmit={(e) => saveQuestion(e, null, q.id)}>
                  <input className="input" name="stem" required minLength={3} maxLength={2000} placeholder="Question" aria-label="New question" />
                  <textarea className="input" name="options" rows={4} placeholder={'*Correct option\nWrong option\nAnother wrong option'} aria-label="New question options" />
                  <div><button className="btn btn-sm">Add question</button></div>
                </form>
              : <button className="btn btn-secondary btn-sm" onClick={() => setEditing(`new:${q.id}`)}>+ Question</button>)}
          </div>))}
      </div>
    </section>
  );
}
