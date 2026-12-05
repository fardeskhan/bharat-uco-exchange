'use client';
import { ChangeEvent, FormEvent, Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useConfirm } from '@/components/ds';
import { useRouter, useSearchParams } from 'next/navigation';
import { api, json } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { can } from '@/lib/permissions';
import { useSession } from '@/lib/session';
import { DOCUMENT_ACCEPT, requireFiles, uploadFile } from '@/lib/upload';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { orgHref } from '@/lib/use-org';
import { Icon } from '@/components/icons';
import { INDIAN_STATES, OrgType, rememberedType, rememberType, RoleOptions, ROLE_OPTIONS, StepCard } from '@/components/onboarding';

// Business onboarding (reference screens 03–06), after sign-in with a verified email:
//   type → business details (POST /orgs) → KYC upload (checklist, documents, agreement, submit-verification) → status.
// The step follows the organization's real verification_status, so returning users resume where they left off.

interface Org { id: string; legal_name: string; org_type: string; gstin: string | null; verification_status: string; status: string }
interface ChecklistItem { code: string; label: string; doc_type: string | null; required: string }
interface Checklist { version: number; counsel_confirmed: boolean; items: ChecklistItem[];
  agreement: { current_version: string; accepted_current: boolean } }
interface Doc { id: string; doc_type: string; status: string; review_note: string | null; created_at: string }

const EDITABLE = ['draft', 'info_requested', 'expired'];

function Onboarding() {
  const router = useRouter();
  const params = useSearchParams();
  const session = useSession();
  const orgId = params.get('org');
  const membership = session.me?.organizations.find((o) => o.org_id === orgId) ?? null;
  const go = (q: string) => router.replace(`/onboarding${q}`, { scroll: false });

  if (!session.me) return <p className="muted">{session.error ?? 'Loading…'}</p>;
  if (!session.me.email_verified) {
    return <StepCard step={1} total={3} title="Verify your email" subtitle="Open the link we emailed you, then sign in again."><Link className="btn btn-block" href="/login">Sign in</Link></StepCard>;
  }
  if (!orgId) return <NewBusiness onCreated={async (id) => { await session.reload(); go(`?org=${id}`); }} />;
  if (!membership) return <StepCard step={2} total={3} title="Organization not found" subtitle="It is not one of your memberships."><Link className="btn btn-block" href="/dashboard">Go to dashboard</Link></StepCard>;
  if (!can(membership, 'org:manage')) {
    return <StepCard step={3} total={3} title="Owner action" subtitle="Only the organization owner manages verification."><Link className="btn btn-block" href={orgHref('/dashboard', orgId)}>Go to dashboard</Link></StepCard>;
  }
  return <Verification orgId={orgId} onSubmitted={() => void session.reload()} />;
}

function NewBusiness({ onCreated }: { onCreated: (id: string) => Promise<void> }) {
  const params = useSearchParams();
  const pre = params.get('type');
  const [type, setType] = useState<OrgType | null>(pre === 'aggregator' || pre === 'buyer' || pre === 'generator' ? pre : null);
  const [stage, setStage] = useState<'type' | 'details'>(type ? 'details' : 'type');
  const [noGstin, setNoGstin] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => { if (!type) { const t = rememberedType(); if (t) { setType(t); setStage('details'); } } }, [type]);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body: Record<string, string> = { org_type: String(f.get('org_type')) };
    for (const k of ['legal_name', 'gstin', 'gstin_exemption_reason', 'pan', 'state', 'city', 'district', 'pincode', 'address_line1']) {
      const v = String(f.get(k) ?? '').trim();
      if (v) body[k] = k === 'gstin' || k === 'pan' ? v.toUpperCase() : v;
    }
    if (body.city && !body.district) body.district = body.city;
    void run('create-org', async (key) => {
      const org = await api<{ id: string }>('/orgs', { method: 'POST', idempotencyKey: key, ...json(body) });
      rememberType(body.org_type as OrgType);
      await onCreated(org.id);
    }, 'Business details saved.');
  }

  if (stage === 'type') {
    return (
      <StepCard step={1} total={3} title="Choose Account Type" subtitle="Choose your business role to continue">
        <RoleOptions value={type} onChange={setType} />
        <button type="button" className="btn btn-block mt-6 h-11" disabled={!type} onClick={() => setStage('details')}>Continue <Icon name="arrowRight" size={17} /></button>
      </StepCard>);
  }
  return (
    <StepCard step={2} total={3} title="Business Details" subtitle="Provide your business information" onBack={() => setStage('type')}>
      <form onSubmit={submit} className="space-y-4">
        <div><label className="label" htmlFor="legal_name">Business Legal Name *</label><input className="input" id="legal_name" name="legal_name" required minLength={2} placeholder="e.g. GreenFuel Aggregators Pvt. Ltd." /></div>
        {noGstin ? (
          <div><label className="label" htmlFor="gstin_exemption_reason">Why is there no GSTIN? *</label><input className="input" id="gstin_exemption_reason" name="gstin_exemption_reason" required minLength={5} /></div>
        ) : (
          <div><label className="label" htmlFor="gstin">GSTIN *</label><input className="input uppercase" id="gstin" name="gstin" required pattern="[0-9]{2}[A-Za-z]{5}[0-9]{4}[A-Za-z][1-9A-Za-z][Zz][0-9A-Za-z]" placeholder="27AAACO1234F1Z5" /></div>
        )}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={noGstin} onChange={(e) => setNoGstin(e.target.checked)} />My business is not registered for GST</label>
        <div><label className="label" htmlFor="pan">PAN</label><input className="input uppercase" id="pan" name="pan" pattern="[A-Za-z]{5}[0-9]{4}[A-Za-z]" placeholder="ABCDE1234F" /></div>
        <div><label className="label" htmlFor="org_type">Business Type *</label>
          <select className="input" id="org_type" name="org_type" required value={type ?? 'aggregator'} onChange={(e) => setType(e.target.value as OrgType)}>
            {ROLE_OPTIONS.map((r) => <option key={r.type} value={r.type}>{r.title}</option>)}</select></div>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="label" htmlFor="state">State *</label>
            <select className="input" id="state" name="state" required defaultValue="Maharashtra">{INDIAN_STATES.map((s) => <option key={s}>{s}</option>)}</select></div>
          <div><label className="label" htmlFor="city">City *</label><input className="input" id="city" name="city" required placeholder="Aurangabad" /></div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="label" htmlFor="district">District</label><input className="input" id="district" name="district" placeholder="Chhatrapati Sambhajinagar" /></div>
          <div><label className="label" htmlFor="pincode">Pincode</label><input className="input" id="pincode" name="pincode" pattern="[1-9][0-9]{5}" inputMode="numeric" /></div>
        </div>
        {error && <p className="error text-sm" role="alert">{error}</p>}
        <button className="btn btn-block h-11" disabled={busy}>{busy ? 'Saving…' : 'Continue'} {!busy && <Icon name="arrowRight" size={17} />}</button>
        <p className="text-center text-xs muted">COSMY Group verification confirms that COSMY Group checked your documents. It is not a government licence.</p>
      </form>
    </StepCard>
  );
}

function Verification({ orgId, onSubmitted }: { orgId: string; onSubmitted: () => void }) {
  const o = { orgId };
  const org = useLoad(useCallback(() => api<Org>(`/orgs/${orgId}`, { orgId }), [orgId]));
  const checklist = useLoad(useCallback(() => api<Checklist>(`/orgs/${orgId}/verification-checklist`, { orgId }), [orgId]));
  const docs = useLoad(useCallback(() => api<Doc[]>(`/orgs/${orgId}/documents`, { orgId }), [orgId]));
  const reload = useCallback(async () => { await Promise.all([org.reload(), checklist.reload(), docs.reload()]); }, [org, checklist, docs]);
  const { busy, error, notice, run, setError } = useAction(reload);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [uploading, setUploading] = useState<string | null>(null);
  const [agree, setAgree] = useState(false);

  if (org.error || checklist.error) return <StepCard step={3} total={3} title="KYC & Verification"><p className="error">{org.error ?? checklist.error}</p></StepCard>;
  if (!org.data || !checklist.data) return <p className="muted">Loading…</p>;
  const st = org.data.verification_status;
  if (!EDITABLE.includes(st)) return <Status org={org.data} />;

  const needed = checklist.data.items.filter((i) => i.doc_type && (i.required === 'always' || (i.required === 'if_gstin' && org.data!.gstin)));
  const latest = (t: string) => [...(docs.data ?? [])].filter((d) => d.doc_type === t).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  const missing = needed.filter((i) => !latest(i.doc_type!) || latest(i.doc_type!)!.status === 'rejected');
  const agreed = checklist.data.agreement.accepted_current;

  async function onFile(e: ChangeEvent<HTMLInputElement>, docType: string) {
    const input = e.currentTarget;
    const files = Array.from(input.files ?? []);
    input.value = '';
    try { requireFiles(files, { accept: DOCUMENT_ACCEPT, what: 'PDF, JPEG, PNG or WebP file' }); } catch (err) { setError(errorMessage(err)); return; }
    setUploading(docType);
    await run(`doc-${docType}`, async (k) => {
      const fileId = await uploadFile(orgId, 'kyc', files[0]);
      await api(`/orgs/${orgId}/documents`, { method: 'POST', ...o, idempotencyKey: k, ...json({ file_id: fileId, doc_type: docType }) });
    }, `${files[0].name} uploaded.`);
    setUploading(null);
  }

  async function submit() {
    if (missing.length) { setError(`Upload ${missing.map((m) => m.label).join(', ')} first.`); return; }
    if (!agreed && !agree) { setError('Accept the participant agreement to continue.'); return; }
    if (!(await confirm({ title: 'Submit for COSMY Group verification?', confirmLabel: 'Submit for verification',
      description: 'Legal details lock until COSMY Group responds.' }))) return;
    void run('submit', async () => {
      if (!agreed) await api(`/orgs/${orgId}/agreement`, { method: 'POST', ...o, ...json({ version: checklist.data!.agreement.current_version }) });
      await api(`/orgs/${orgId}/submit-verification`, { method: 'POST', ...o });
      onSubmitted();
    }, 'Submitted for COSMY Group review.');
  }

  return (
    <StepCard step={3} total={3} title="KYC & Verification" subtitle="Upload required business documents" wide>
      {confirmDialog}
      {st === 'info_requested' && <p className="mb-4 rounded-lg p-3 text-sm" style={{ background: 'var(--warning-soft)', color: 'var(--warning)' }}>COSMY Group asked for more information. See the notes below, upload the corrected documents and submit again.</p>}
      {st === 'expired' && <p className="mb-4 rounded-lg p-3 text-sm" style={{ background: 'var(--warning-soft)', color: 'var(--warning)' }}>A document has expired. Upload a current one and submit again.</p>}
      <ul className="space-y-3">
        {needed.map((i) => {
          const d = latest(i.doc_type!);
          const ok = d && d.status !== 'rejected';
          return (
            <li key={i.code} className="flex items-center gap-4 rounded-xl border p-4" style={{ borderColor: ok ? '#bfe3cb' : 'var(--border)' }}>
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg" style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}><Icon name="file" size={22} /></span>
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{i.label} *</p>
                <p className="text-xs muted">Upload PDF, JPEG, PNG or WebP (max 10 MB)</p>
                {d && <p className="mt-1 flex items-center gap-1 text-sm" style={{ color: d.status === 'rejected' ? 'var(--danger)' : 'var(--brand)' }}>
                  <Icon name="file" size={14} />{d.status === 'rejected' ? 'Rejected — upload again' : d.status === 'accepted' ? 'Accepted by COSMY Group' : 'Uploaded'}</p>}
                {d?.review_note && <p className="mt-1 text-sm">COSMY Group: {d.review_note}</p>}
              </div>
              <label className={`btn btn-secondary btn-sm cursor-pointer ${busy ? 'pointer-events-none opacity-60' : ''}`}>
                {uploading === i.doc_type ? 'Uploading…' : d ? 'Replace' : <><Icon name="upload" size={15} />Upload</>}
                <input type="file" className="sr-only" accept={DOCUMENT_ACCEPT} onChange={(e) => void onFile(e, i.doc_type!)} aria-label={`Upload ${i.label}`} />
              </label>
              {ok && <span className="flex h-6 w-6 items-center justify-center rounded-full" style={{ background: 'var(--brand)' }}><Icon name="check" size={14} style={{ color: '#fff' }} /></span>}
            </li>);
        })}
      </ul>
      {!checklist.data.counsel_confirmed && <p className="mt-3 text-xs muted">Checklist v{checklist.data.version} is provisional (pending legal review). Pilot use only.</p>}
      {agreed ? <p className="mt-4 text-sm">Participant agreement {checklist.data.agreement.current_version} accepted.</p> : (
        <label className="mt-4 flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
          <span>I accept the participant agreement ({checklist.data.agreement.current_version}) on behalf of {org.data.legal_name}.</span></label>)}
      {error && <p className="mt-3 error text-sm" role="alert">{error}</p>}
      {notice && <p className="mt-3 text-sm" role="status" style={{ color: 'var(--brand)' }}>{notice}</p>}
      <button type="button" className="btn btn-block mt-5 h-11" disabled={busy} onClick={submit}>Continue <Icon name="arrowRight" size={17} /></button>
    </StepCard>
  );
}

function Status({ org }: { org: Org }) {
  const st = org.verification_status;
  const steps: { label: string; state: 'done' | 'current' | 'todo' | 'bad' }[] = [
    { label: 'Documents Submitted', state: 'done' },
    { label: 'Under Review', state: st === 'pending_review' ? 'current' : 'done' },
    { label: 'Verification', state: st === 'verified' ? 'done' : st === 'rejected' || st === 'revoked' ? 'bad' : 'todo' },
    { label: 'Account Activation', state: st === 'verified' && org.status === 'active' ? 'done' : 'todo' },
  ];
  const title = st === 'verified' ? 'Verification Complete' : st === 'rejected' ? 'Verification Not Approved' : st === 'revoked' ? 'Verification Revoked' : 'Verification in Progress';
  return (
    <section className="card w-full max-w-[460px] p-6 text-center md:p-8" style={{ boxShadow: 'var(--shadow-lg)' }}>
      <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-full"
        style={{ background: st === 'verified' ? 'var(--brand-soft)' : st === 'rejected' || st === 'revoked' ? 'var(--danger-soft)' : 'var(--warning-soft)',
          color: st === 'verified' ? 'var(--brand)' : st === 'rejected' || st === 'revoked' ? 'var(--danger)' : 'var(--warning)' }}>
        <Icon name={st === 'verified' ? 'check' : st === 'rejected' || st === 'revoked' ? 'x' : 'clock'} size={32} /></span>
      <h1 className="mt-5 text-[24px] font-bold">{title}</h1>
      <p className="mt-2 muted">{st === 'verified' ? `${org.legal_name} is verified by COSMY Group. You can start using the platform.`
        : st === 'rejected' ? 'COSMY Group could not verify this business. The reason and any re-application date are on your organization page.'
        : st === 'revoked' ? 'COSMY Group revoked this verification. See your organization page for details.'
        : 'Your business details and documents are under review by COSMY Group. You will be notified by email when the review is complete.'}</p>
      <ol className="mx-auto mt-6 max-w-[280px] space-y-0 text-left">
        {steps.map((s, i) => (
          <li key={s.label} className="relative flex items-center gap-3 pb-5 last:pb-0">
            {i < steps.length - 1 && <span className="absolute left-[9px] top-5 h-full w-0.5" style={{ background: s.state === 'done' ? 'var(--brand)' : 'var(--border-strong)' }} />}
            <span className="relative z-10 flex h-5 w-5 items-center justify-center rounded-full border-2"
              style={{ background: s.state === 'done' ? 'var(--brand)' : '#fff', borderColor: s.state === 'todo' ? 'var(--border-strong)' : s.state === 'bad' ? 'var(--danger)' : 'var(--brand)' }}>
              {s.state === 'done' && <Icon name="check" size={11} style={{ color: '#fff' }} />}
              {s.state === 'current' && <span className="h-2 w-2 rounded-full" style={{ background: 'var(--brand)' }} />}
            </span>
            <span className={`text-sm ${s.state === 'current' ? 'font-bold' : s.state === 'todo' ? 'muted' : 'font-medium'}`}>{s.label}</span>
          </li>))}
      </ol>
      <Link className="btn btn-block mt-7" href={orgHref(st === 'verified' ? '/dashboard' : '/org', org.id)}>{st === 'verified' ? 'Go to dashboard' : 'View organization'} <Icon name="arrowRight" size={17} /></Link>
      <p className="mt-4 text-xs muted">We&apos;ll notify you by email when anything changes.</p>
    </section>
  );
}

export default function OnboardingPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><Onboarding /></Suspense>;
}
