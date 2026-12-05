import { Inject, Injectable, forwardRef } from '@nestjs/common';
import type { AcademyEnrollment, Prisma } from '@ucoex/database';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { AuditService } from '../../platform/audit.service';
import { APP_CONFIG, AppConfig, webBaseUrl } from '../../platform/config';
import { AppError, Errors } from '../../platform/errors';
import { renderPdf } from '../../platform/pdf';
import { watermarkPdf } from '../../platform/pdf-watermark';
import { qrModules } from '../../platform/qr';
import { PrismaService, Tx } from '../../platform/prisma.service';
import type { AppRequest } from '../../platform/request';
import { AcademyPaymentsService } from '../academy-payments/academy-payments.service';
import { FilesService } from '../files/files.service';
import { SettingsService } from '../settings/settings.service';

// Release B: Bharat UCO Academy learning (v3.2 §8.1–8.2, §8.4, §11.6–11.9, §13.4). Every access, completion, score and certificate is
// decided on the server: lessons only for active or completed enrollments; completion only after the minimum time; quiz answers
// never leave the server; certificates only by the system rule. Course payments are Category A and never touch commission.

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CERTIFICATE_WORDING = 'Bharat UCO Academy Completion Certificate, issued by COSMY Group. This certificate confirms completion of a COSMY Group '
  + 'training programme. It is not a government licence, registration or statutory certification, and it does not by itself authorise anyone '
  + 'to collect, transport, store or trade used cooking oil.';
/** The layout new certificates are issued with (2 = with the QR code, §8.2). Issued certificates keep their own. */
const CERTIFICATE_LAYOUT = 2;
const ACCESS = ['active', 'completed'];
const MIN_READ_SHARE = 0.5; // §8.1: default 50% of the estimated time
const VIDEO_DONE_SHARE = 0.9;

export function verificationCode(): string {
  const b = randomBytes(16);
  return Array.from(b, (x) => CROCKFORD[x % 32]).join('');
}

interface Snapshot { questions: { id: string; stem: string; options: { id: string; text: string }[] }[] }

@Injectable()
export class AcademyService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly settings: SettingsService,
    private readonly files: FilesService, @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(forwardRef(() => AcademyPaymentsService)) private readonly payments: AcademyPaymentsService) {}

  // ───────── catalogue (public) ─────────

  private outline(course: { modules: { id: string; position: number; title: string; lessons: { id: string; position: number; title: string; type: string;
    estMinutes: number; required: boolean }[] }[] }) {
    return course.modules.sort((a, b) => a.position - b.position).map((m) => ({ id: m.id, position: m.position, title: m.title,
      lessons: m.lessons.sort((a, b) => a.position - b.position).map((l) => ({ id: l.id, position: l.position, title: l.title, type: l.type,
        est_minutes: l.estMinutes, required: l.required })) }));
  }

  async catalogue() {
    const rows = await this.prisma.academyCourse.findMany({ where: { status: 'published' }, orderBy: { publishedAt: 'desc' } });
    return rows.map((c) => ({ id: c.id, slug: c.slug, title: c.title, summary: c.summary, duration_hours: c.durationHours?.toString() ?? null,
      price_paise: c.pricePaise.toString(), gst_mode: c.gstMode, wording: CERTIFICATE_WORDING }));
  }

  async course(slug: string) {
    const c = await this.prisma.academyCourse.findFirst({ where: { slug, status: 'published' },
      include: { modules: { include: { lessons: true } } } });
    if (!c) throw Errors.notFound();
    const terms = await this.currentTerms(this.prisma, c.id);
    return { id: c.id, slug: c.slug, title: c.title, summary: c.summary, syllabus: c.syllabus, duration_hours: c.durationHours?.toString() ?? null,
      price_paise: c.pricePaise.toString(), price_version: c.priceVersion, gst_mode: c.gstMode, outline: this.outline(c), wording: CERTIFICATE_WORDING,
      terms: terms.course ? { id: terms.course.id, version: terms.course.version, body: terms.course.body, counsel_approved: Boolean(terms.course.counselApprovedAt) } : null,
      refund_policy: terms.refund ? { id: terms.refund.id, version: terms.refund.version, body: terms.refund.body, counsel_approved: Boolean(terms.refund.counselApprovedAt) } : null };
  }

  /** The versions in force: course-specific first, else global; the latest effective. */
  async currentTerms(db: Tx | PrismaService, courseId: string) {
    const pick = async (kind: string) => (await db.academyTermsVersion.findFirst({ where: { kind, courseId, effectiveFrom: { lte: new Date() } },
      orderBy: { version: 'desc' } })) ?? db.academyTermsVersion.findFirst({ where: { kind, courseId: null, effectiveFrom: { lte: new Date() } }, orderBy: { version: 'desc' } });
    return { course: await pick('course_terms'), refund: await pick('refund_policy') };
  }

  // ───────── checkout and enrollment (§13.4) ─────────

  /** POST /academy/courses/{id}/checkout: enrollment (pending_payment) at the server's price; free → active; paid → gateway order. */
  async checkout(userId: string, courseId: string, input: { course_terms_version_id: string; refund_policy_version_id: string }, idemKey: string | undefined,
    req: AppRequest) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.emailVerifiedAt || user.status !== 'active') throw Errors.business('EMAIL_NOT_VERIFIED', 'Verify your e-mail address before enrolling.');
    const result = await this.prisma.$transaction(async (tx) => {
      const c = await tx.academyCourse.findUnique({ where: { id: courseId } });
      if (!c || c.status !== 'published') throw Errors.notFound();
      const terms = await this.currentTerms(tx, c.id);
      if (!terms.course || !terms.refund) throw Errors.business('TERMS_NOT_AVAILABLE', 'The course terms and refund policy are not published yet.');
      // §8.4 launch gate: counsel-approved versions only (local and test may bypass with ACADEMY_ALLOW_UNAPPROVED_TERMS).
      const bypass = this.config.ACADEMY_ALLOW_UNAPPROVED_TERMS === 'true' && ['local', 'test'].includes(this.config.APP_ENV);
      if (!bypass && (!terms.course.counselApprovedAt || !terms.refund.counselApprovedAt)) {
        throw Errors.business('TERMS_NOT_APPROVED', 'Enrolment opens once the course terms and refund policy are approved by counsel.');
      }
      if (input.course_terms_version_id !== terms.course.id || input.refund_policy_version_id !== terms.refund.id) {
        throw new AppError(409, 'TERMS_CHANGED', 'The terms have changed. Review the current version and accept it again.');
      }
      const live = await tx.academyEnrollment.findFirst({ where: { userId, courseId, status: { notIn: ['cancelled', 'refunded', 'revoked'] } } });
      if (live && live.status !== 'pending_payment') throw new AppError(409, 'ALREADY_ENROLLED', 'You are already enrolled in this course.');
      if (!live) {
        const refunded = await tx.academyEnrollment.count({ where: { userId, courseId, status: 'refunded' } });
        if (refunded && c.pricePaise === 0n) {
          // B12 reenrol_after_full_refund = paid_only: a free re-enrolment after a full refund needs the admin path.
          if ((await this.settings.get<string>('reenrol_after_full_refund', new Date(), tx)) === 'paid_only') {
            throw Errors.business('REENROL_PAID_ONLY', 'Re-enrolment after a full refund is a paid enrolment.');
          }
        }
      }
      const now = new Date();
      const e = live ?? await tx.academyEnrollment.create({ data: { id: crypto.randomUUID(), userId, courseId, pricePaiseSnapshot: c.pricePaise,
        priceVersion: c.priceVersion, courseTermsVersionId: terms.course.id, refundPolicyVersionId: terms.refund.id, termsAcceptedAt: now } });
      if (!live) {
        await this.audit.write(tx, { action: 'enrollment.created', resourceType: 'academy_enrollment', resourceId: e.id,
          after: { course_id: c.id, price_paise: c.pricePaise.toString(), price_version: c.priceVersion, terms: terms.course.id, refund_policy: terms.refund.id } }, req);
      }
      if (e.pricePaiseSnapshot === 0n) {
        await this.activate(tx, e.id, 'free', req);
        return { enrollment_id: e.id, status: 'active', payment: null as null | Record<string, unknown> };
      }
      return { enrollment_id: e.id, status: e.status, payment: null as null | Record<string, unknown>, pay: { amount: e.pricePaiseSnapshot, priceVersion: e.priceVersion } };
    });
    if ('pay' in result && result.pay) {
      // The gateway call is outside the enrollment transaction; the order row is created atomically with its gateway id.
      const order = await this.payments.createOrder(userId, result.enrollment_id, result.pay.amount, result.pay.priceVersion, idemKey, req);
      return { enrollment_id: result.enrollment_id, status: 'pending_payment', payment: order };
    }
    return { enrollment_id: result.enrollment_id, status: result.status, payment: null };
  }

  /** pending_payment → active (§11.6). Conditional, so a second capture can never activate twice. Called by payments too. */
  async activate(tx: Tx, enrollmentId: string, source: string, req?: AppRequest): Promise<boolean> {
    const r = await tx.academyEnrollment.updateMany({ where: { id: enrollmentId, status: 'pending_payment' }, data: { status: 'active', activatedAt: new Date() } });
    if (r.count === 1) {
      await this.audit.write(tx, { action: 'enrollment.activated', resourceType: 'academy_enrollment', resourceId: enrollmentId, after: { source } }, req);
    }
    return r.count === 1;
  }

  private async ownEnrollment(db: Tx | PrismaService, userId: string, id: string) {
    const e = await db.academyEnrollment.findUnique({ where: { id } });
    if (!e || e.userId !== userId) throw Errors.notFound();
    return e;
  }

  private requireAccess(e: AcademyEnrollment) {
    if (!ACCESS.includes(e.status)) {
      throw new AppError(403, 'NO_ACCESS', e.status === 'suspended' ? `Access is suspended: ${e.suspensionReason ?? 'under review'}.` : 'This enrollment does not give access.');
    }
  }

  async myEnrollments(userId: string) {
    const rows = await this.prisma.academyEnrollment.findMany({ where: { userId }, include: { course: true, certificate: true }, orderBy: { createdAt: 'desc' } });
    return rows.map((e) => ({ id: e.id, course_id: e.courseId, course_title: e.course.title, course_slug: e.course.slug, status: e.status,
      activated_at: e.activatedAt, completed_at: e.completedAt, suspension_reason: e.status === 'suspended' ? e.suspensionReason : null,
      certificate: e.certificate ? { id: e.certificate.id, status: e.certificate.status, verification_code: e.certificate.verificationCode } : null }));
  }

  async enrollment(userId: string, id: string) {
    const e = await this.ownEnrollment(this.prisma, userId, id);
    const c = await this.prisma.academyCourse.findUniqueOrThrow({ where: { id: e.courseId }, include: { modules: { include: { lessons: true } }, quizzes: true } });
    const progress = await this.prisma.academyLessonProgress.findMany({ where: { enrollmentId: e.id } });
    const attempts = await this.prisma.academyQuizAttempt.findMany({ where: { enrollmentId: e.id }, orderBy: { startedAt: 'asc' } });
    const done = new Map(progress.map((p) => [p.lessonId, p]));
    return { id: e.id, status: e.status, course: { id: c.id, title: c.title, slug: c.slug }, suspension_reason: e.status === 'suspended' ? e.suspensionReason : null,
      outline: this.outline(c).map((m) => ({ ...m, lessons: m.lessons.map((l) => ({ ...l, completed: Boolean(done.get(l.id)?.completedAt) })) })),
      quizzes: c.quizzes.map((q) => ({ id: q.id, title: q.title, is_final: q.isFinal, time_limit_min: q.timeLimitMin, questions: q.questionsPerAttempt,
        attempts: attempts.filter((a) => a.quizId === q.id).map((a) => ({ id: a.id, attempt_no: a.attemptNo, status: a.status, score_pct: a.scorePct?.toString() ?? null,
          passed: a.passed })) })),
      certificate: await this.prisma.academyCertificate.findUnique({ where: { enrollmentId: e.id }, select: { id: true, status: true, verificationCode: true, issuedAt: true } }) };
  }

  // ───────── lessons and progress (§8.1, §11.7) ─────────

  private async lessonFor(tx: Tx | PrismaService, userId: string, lessonId: string) {
    const lesson = await tx.academyLesson.findUnique({ where: { id: lessonId }, include: { module: true } });
    if (!lesson) throw Errors.notFound();
    const e = await tx.academyEnrollment.findFirst({ where: { userId, courseId: lesson.module.courseId, status: { notIn: ['cancelled', 'refunded', 'revoked'] } } });
    if (!e) throw Errors.notFound();
    this.requireAccess(e);
    return { lesson, e };
  }

  /** GET /academy/lessons/{id}: content plus a 5-minute signed media URL; sets first_accessed_at once (B12) and first_opened_at. */
  async lesson(userId: string, lessonId: string, req: AppRequest) {
    const { lesson, e } = await this.prisma.$transaction(async (tx) => {
      const r = await this.lessonFor(tx, userId, lessonId);
      if (!r.e.firstAccessedAt) {
        await tx.academyEnrollment.updateMany({ where: { id: r.e.id, firstAccessedAt: null }, data: { firstAccessedAt: new Date() } });
        await this.audit.write(tx, { action: 'enrollment.first_access', resourceType: 'academy_enrollment', resourceId: r.e.id }, req);
      }
      await tx.academyLessonProgress.upsert({ where: { enrollmentId_lessonId: { enrollmentId: r.e.id, lessonId } }, update: {},
        create: { id: crypto.randomUUID(), enrollmentId: r.e.id, lessonId } });
      return r;
    });
    // §8.4: a PDF is never handed out as a raw storage link; it is downloaded through the API, watermarked for this student.
    const media = lesson.fileId && lesson.type === 'video' ? await this.files.academyContentUrl(lesson.fileId) : null;
    const p = await this.prisma.academyLessonProgress.findUniqueOrThrow({ where: { enrollmentId_lessonId: { enrollmentId: e.id, lessonId } } });
    return { id: lesson.id, title: lesson.title, type: lesson.type, body: lesson.bodySanitized, media_url: media?.url ?? null, media_expires_in: media?.expires_in ?? null,
      pdf_download: lesson.type === 'pdf' ? `/academy/lessons/${lesson.id}/pdf` : null,
      est_minutes: lesson.estMinutes, required: lesson.required, first_opened_at: p.firstOpenedAt, completed_at: p.completedAt,
      watermark: lesson.type === 'pdf' ? 'Your copy is stamped with your name and e-mail; downloads are personal (§8.4).' : null };
  }

  /** GET /academy/lessons/{id}/pdf: the lesson PDF stamped with the student's name, e-mail and download time on every page (§8.4). */
  async lessonPdf(userId: string, lessonId: string, req: AppRequest) {
    const { lesson } = await this.prisma.$transaction((tx) => this.lessonFor(tx, userId, lessonId));
    if (lesson.type !== 'pdf' || !lesson.fileId) throw Errors.notFound();
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true, email: true } });
    const src = await this.files.academyContentBytes(lesson.fileId);
    const at = new Date();
    const pdf = await watermarkPdf(src.bytes, { name: user.name, email: user.email, at });
    await this.audit.write(this.prisma, { action: 'lesson.pdf_downloaded', resourceType: 'academy_lesson', resourceId: lessonId,
      after: { watermarked: true, bytes: pdf.length } }, req);
    return { pdf, filename: `lesson-${lessonId.slice(0, 8)}.pdf` };
  }

  /** POST /academy/lessons/{id}/progress: video heartbeat {position_seconds} or {complete: true} for text/PDF (§8.1 rules). */
  async progress(userId: string, lessonId: string, input: { complete?: boolean; position_seconds?: number }, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const { lesson, e } = await this.lessonFor(tx, userId, lessonId);
      await tx.$queryRaw`SELECT id FROM academy_enrollments WHERE id = ${e.id}::uuid FOR UPDATE`;
      const p = await tx.academyLessonProgress.findUnique({ where: { enrollmentId_lessonId: { enrollmentId: e.id, lessonId } } });
      if (!p) throw Errors.business('LESSON_NOT_OPENED', 'Open the lesson first.');
      if (p.completedAt) return { lesson_id: lessonId, completed: true, completed_at: p.completedAt };
      const now = new Date();
      const openedSec = (now.getTime() - p.firstOpenedAt.getTime()) / 1000;
      const estSec = lesson.estMinutes * 60;
      let complete = false;
      if (lesson.type === 'video') {
        const pos = Math.floor(input.position_seconds ?? -1);
        // Monotonic and consistent with wall-clock time (a deterrent, not proof).
        if (pos < p.videoSeconds || pos > openedSec * 1.1 + 15) throw Errors.business('PROGRESS_REJECTED', 'This progress is not consistent with the time spent.');
        await tx.academyLessonProgress.update({ where: { id: p.id }, data: { videoSeconds: pos, lastHeartbeatAt: now } });
        complete = pos >= estSec * VIDEO_DONE_SHARE;
      } else {
        if (!input.complete) throw Errors.validation({ complete: 'true' });
        if (openedSec < estSec * MIN_READ_SHARE) {
          const mins = Math.ceil((estSec * MIN_READ_SHARE) / 60);
          throw Errors.business('MIN_TIME_NOT_REACHED', `Spend at least ${mins} minute${mins === 1 ? '' : 's'} on this lesson before marking it complete.`);
        }
        complete = true;
      }
      if (complete) {
        await tx.academyLessonProgress.update({ where: { id: p.id }, data: { completedAt: now } });
        await this.audit.write(tx, { action: 'lesson.completed', resourceType: 'academy_lesson', resourceId: lessonId, after: { enrollment_id: e.id } }, req);
        await this.maybeComplete(tx, e.id, req);
      }
      return { lesson_id: lessonId, completed: complete, completed_at: complete ? now : null };
    });
  }

  // ───────── quizzes (§8.1 quiz engine, §11.8) ─────────

  private async limits(tx: Tx, courseId: string) {
    const c = await tx.academyCourse.findUniqueOrThrow({ where: { id: courseId } });
    const at = new Date();
    return { pass: c.passMarkPct ?? await this.settings.getInt('academy_pass_mark_pct', at, tx), max: c.maxAttempts ?? await this.settings.getInt('academy_max_attempts', at, tx),
      cooldown: c.cooldownHours ?? await this.settings.getInt('academy_cooldown_hours', at, tx) };
  }

  /** POST /academy/quizzes/{id}/attempts: the server picks N questions, shuffles them and their options, and stores the snapshot. */
  async startAttempt(userId: string, quizId: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const quiz = await tx.academyQuiz.findUnique({ where: { id: quizId } });
      if (!quiz) throw Errors.notFound();
      const e = await tx.academyEnrollment.findFirst({ where: { userId, courseId: quiz.courseId, status: { notIn: ['cancelled', 'refunded', 'revoked'] } } });
      if (!e) throw Errors.notFound();
      this.requireAccess(e);
      await tx.$queryRaw`SELECT id FROM academy_enrollments WHERE id = ${e.id}::uuid FOR UPDATE`; // §8.4: counted under the enrollment lock
      const prior = await tx.academyQuizAttempt.findMany({ where: { enrollmentId: e.id, quizId }, orderBy: { attemptNo: 'desc' } });
      const open = prior.find((a) => a.status === 'in_progress' && a.deadlineAt > new Date());
      if (open) throw new AppError(409, 'ATTEMPT_IN_PROGRESS', 'Finish the attempt in progress first.');
      if (prior.some((a) => a.passed)) throw new AppError(409, 'ALREADY_PASSED', 'You have already passed this assessment.');
      const lim = await this.limits(tx, quiz.courseId);
      const grant = await tx.academyAttemptGrant.findFirst({ where: { enrollmentId: e.id, quizId, usedAttemptId: null } });
      if (prior.length >= lim.max && !grant) throw Errors.business('ATTEMPTS_EXHAUSTED', 'No attempts are left for this assessment.');
      const last = prior[0];
      if (last && lim.cooldown > 0 && !grant) {
        const until = new Date((last.submittedAt ?? last.deadlineAt).getTime() + lim.cooldown * 3600_000);
        if (until > new Date()) throw Errors.business('COOLDOWN', `You can try again after ${until.toISOString()}.`);
      }
      const bank = await tx.academyQuestion.findMany({ where: { quizId, active: true } });
      if (bank.length < quiz.questionsPerAttempt) throw Errors.business('QUESTION_BANK_TOO_SMALL', 'This assessment is not ready yet.');
      const shuffle = <T,>(xs: T[]) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
      const picked = shuffle(bank).slice(0, quiz.questionsPerAttempt);
      const snapshot: Snapshot = { questions: picked.map((q) => ({ id: q.id, stem: q.stem,
        options: shuffle(q.options as { id: string; text: string }[]).map((o) => ({ id: o.id, text: o.text })) })) };
      const now = new Date();
      const a = await tx.academyQuizAttempt.create({ data: { id: crypto.randomUUID(), enrollmentId: e.id, quizId, attemptNo: (last?.attemptNo ?? 0) + 1,
        questionsSnapshot: snapshot as unknown as Prisma.InputJsonValue, deadlineAt: new Date(now.getTime() + quiz.timeLimitMin * 60_000), extraGranted: Boolean(grant) } });
      if (grant) await tx.academyAttemptGrant.update({ where: { id: grant.id }, data: { usedAttemptId: a.id } });
      await this.audit.write(tx, { action: 'attempt.started', resourceType: 'academy_quiz_attempt', resourceId: a.id, after: { quiz_id: quizId, attempt_no: a.attemptNo } }, req);
      // Only stems and options leave the server (§8.4 "Quiz answer protection").
      return { attempt_id: a.id, attempt_no: a.attemptNo, deadline_at: a.deadlineAt, questions: snapshot.questions };
    });
  }

  private async score(tx: Tx, attemptId: string, answers: Record<string, string[]>, status: 'submitted' | 'expired', req?: AppRequest) {
    const a = await tx.academyQuizAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    const snap = a.questionsSnapshot as unknown as Snapshot;
    const keys = await tx.academyQuestion.findMany({ where: { id: { in: snap.questions.map((q) => q.id) } }, select: { id: true, correctOptionIds: true } });
    const key = new Map(keys.map((k) => [k.id, [...k.correctOptionIds].sort().join(',')]));
    const wrong: string[] = [];
    let right = 0;
    for (const q of snap.questions) {
      if ([...(answers[q.id] ?? [])].sort().join(',') === key.get(q.id)) right++; else wrong.push(q.id);
    }
    const pct = snap.questions.length ? Math.round((right * 10000) / snap.questions.length) / 100 : 0;
    const e = await tx.academyEnrollment.findUniqueOrThrow({ where: { id: a.enrollmentId } });
    const lim = await this.limits(tx, e.courseId);
    const passed = pct >= lim.pass;
    await tx.academyQuizAttempt.update({ where: { id: a.id }, data: { answers: answers as Prisma.InputJsonValue, status, submittedAt: new Date(),
      scorePct: pct.toFixed(2), passed } });
    await this.audit.write(tx, { action: status === 'submitted' ? 'attempt.submitted' : 'attempt.expired', resourceType: 'academy_quiz_attempt', resourceId: a.id,
      after: { score_pct: pct, passed } }, req);
    if (passed) await this.maybeComplete(tx, e.id, req);
    return { attempt_id: a.id, status, score_pct: pct.toFixed(2), passed, pass_mark_pct: lim.pass, wrong_question_ids: wrong };
  }

  /** POST /academy/attempts/{id}/submit: scored on the server; a late submission is refused (the job expires it). */
  async submit(userId: string, attemptId: string, answers: Record<string, string[]>, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM academy_quiz_attempts WHERE id = ${attemptId}::uuid FOR UPDATE`;
      const a = await tx.academyQuizAttempt.findUnique({ where: { id: attemptId }, include: { enrollment: true } });
      if (!a || a.enrollment.userId !== userId) throw Errors.notFound();
      if (a.status !== 'in_progress') throw new AppError(409, 'ATTEMPT_CLOSED', 'This attempt is already scored.');
      if (new Date() > a.deadlineAt) throw Errors.business('ATTEMPT_DEADLINE_PASSED', 'The time for this attempt is over.');
      this.requireAccess(a.enrollment);
      return this.score(tx, a.id, answers, 'submitted', req);
    });
  }

  /** Job: in-progress attempts past their deadline are scored on the answers given so far (none) and become expired (§11.8). */
  async runAttemptExpiry(now: Date) {
    const due = await this.prisma.academyQuizAttempt.findMany({ where: { status: 'in_progress', deadlineAt: { lt: now } }, select: { id: true } });
    for (const d of due) await this.prisma.$transaction((tx) => this.score(tx, d.id, {}, 'expired'));
    return { expired: due.length };
  }

  // ───────── completion and certificate (§8.2, §11.9) ─────────

  /** active → completed and the certificate, only when every required lesson is complete and the final assessment is passed. */
  async maybeComplete(tx: Tx, enrollmentId: string, req?: AppRequest) {
    const e = await tx.academyEnrollment.findUniqueOrThrow({ where: { id: enrollmentId }, include: { course: true } });
    if (e.status !== 'active') return false;
    const required = await tx.academyLesson.findMany({ where: { required: true, module: { courseId: e.courseId } }, select: { id: true } });
    const doneN = await tx.academyLessonProgress.count({ where: { enrollmentId, lessonId: { in: required.map((l) => l.id) }, completedAt: { not: null } } });
    const final = await tx.academyQuiz.findFirst({ where: { courseId: e.courseId, isFinal: true } });
    if (!final || doneN < required.length) return false;
    if (!(await tx.academyQuizAttempt.count({ where: { enrollmentId, quizId: final.id, passed: true } }))) return false;
    const r = await tx.academyEnrollment.updateMany({ where: { id: enrollmentId, status: 'active' }, data: { status: 'completed', completedAt: new Date() } });
    if (r.count !== 1) return false;
    await this.audit.write(tx, { action: 'enrollment.completed', resourceType: 'academy_enrollment', resourceId: enrollmentId }, req);
    const user = await tx.user.findUniqueOrThrow({ where: { id: e.userId } });
    const id = crypto.randomUUID();
    const code = verificationCode();
    const issuedAt = new Date();
    const pdf = this.certificatePdf({ holder: user.name, course: e.course.title, issuedAt, code, layout: CERTIFICATE_LAYOUT });
    await tx.academyCertificate.create({ data: { id, enrollmentId, userId: e.userId, verificationCode: code, holderNameSnapshot: user.name,
      courseTitleSnapshot: e.course.title, issuedAt, pdfSha256: createHash('sha256').update(pdf).digest('hex'), pdfLayout: CERTIFICATE_LAYOUT } });
    await this.audit.write(tx, { action: 'certificate.issued', resourceType: 'academy_certificate', resourceId: id, after: { enrollment_id: enrollmentId } }, req);
    return true;
  }

  /**
   * Deterministic: the same certificate always renders the same bytes, so the stored SHA-256 proves a download is authentic.
   * Layout 1: text only (certificates issued before the QR code). Layout 2: the same text plus a QR code of the verification URL.
   */
  certificatePdf(c: { holder: string; course: string; issuedAt: Date; code: string; layout: number }): Buffer {
    const day = new Date(c.issuedAt.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
    const url = `${webBaseUrl(this.config)}/verify/${c.code}`;
    // Top right of page 1, clear of the text column; the page is white, so the margin around it is the QR quiet zone.
    const qr = c.layout >= 2 ? { qr: { modules: qrModules(url), x: 425, top: 792, size: 120 } } : {};
    return renderPdf(`Certificate ${c.code}`, [
      { text: 'Bharat UCO Academy', bold: true, size: 18 }, { text: '' },
      { text: 'Completion Certificate', bold: true, size: 14 }, { text: '' },
      { text: 'This is to certify that', size: 11 }, { text: c.holder, bold: true, size: 16 },
      { text: 'has completed the course', size: 11 }, { text: c.course, bold: true, size: 13 }, { text: '' },
      { text: `Issued on ${day} (IST). Verification code ${c.code}.` },
      { text: `Verify at ${url} — the verification page is the authority, not this PDF.` }, { text: '' },
      ...CERTIFICATE_WORDING.match(/.{1,95}(\s|$)/g)!.map((t) => ({ text: t.trim(), size: 8 })),
    ], qr);
  }

  async certificateFile(userId: string, certificateId: string) {
    const c = await this.prisma.academyCertificate.findUnique({ where: { id: certificateId } });
    if (!c || c.userId !== userId) throw Errors.notFound();
    if (c.status === 'revoked') throw Errors.business('CERTIFICATE_REVOKED', 'This certificate has been revoked.');
    const pdf = this.certificatePdf({ holder: c.holderNameSnapshot, course: c.courseTitleSnapshot, issuedAt: c.issuedAt, code: c.verificationCode, layout: c.pdfLayout });
    if (createHash('sha256').update(pdf).digest('hex') !== c.pdfSha256) throw new AppError(500, 'CERTIFICATE_INTEGRITY', 'The certificate could not be reproduced.');
    return { pdf, filename: `certificate-${c.verificationCode}.pdf` };
  }

  /** GET /public/certificates/verify/{code}: holder name, course, issue date and status only (§8.2). Rate limited by the caller. */
  async verify(code: string) {
    if (!/^[0-9A-HJKMNP-TV-Z]{16}$/.test(code)) throw Errors.notFound();
    const c = await this.prisma.academyCertificate.findUnique({ where: { verificationCode: code } });
    if (!c) throw Errors.notFound();
    return { holder_name: c.holderNameSnapshot, course_title: c.courseTitleSnapshot, issued_on: new Date(c.issuedAt.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10),
      status: c.status === 'valid' ? 'Valid' : c.status === 'suspended' ? 'Suspended – under review' : 'Revoked',
      revoked_on: c.status === 'revoked' && c.revokedAt ? new Date(c.revokedAt.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10) : null };
  }

  // ───────── suspension and restoration (§11.6, §11.9, §8.5) — used by admin and by payments ─────────

  async suspend(tx: Tx, enrollmentId: string, reason: string, req?: AppRequest) {
    const e = await tx.academyEnrollment.findUniqueOrThrow({ where: { id: enrollmentId } });
    if (!ACCESS.includes(e.status)) return false;
    await tx.academyEnrollment.update({ where: { id: e.id }, data: { status: 'suspended', statusBeforeSuspension: e.status, suspendedAt: new Date(), suspensionReason: reason } });
    await this.audit.write(tx, { action: 'enrollment.suspended', resourceType: 'academy_enrollment', resourceId: e.id, before: { status: e.status }, reason }, req);
    const c = await tx.academyCertificate.findUnique({ where: { enrollmentId } });
    if (c?.status === 'valid') {
      await tx.academyCertificate.update({ where: { id: c.id }, data: { status: 'suspended', statusBeforeSuspension: 'valid', suspendedAt: new Date() } });
      await this.audit.write(tx, { action: 'certificate.suspended', resourceType: 'academy_certificate', resourceId: c.id, reason }, req);
    }
    return true;
  }

  async reinstate(tx: Tx, enrollmentId: string, reason: string, req?: AppRequest) {
    const e = await tx.academyEnrollment.findUniqueOrThrow({ where: { id: enrollmentId } });
    if (e.status !== 'suspended' || !e.statusBeforeSuspension) return false;
    await tx.academyEnrollment.update({ where: { id: e.id }, data: { status: e.statusBeforeSuspension, statusBeforeSuspension: null, suspendedAt: null, suspensionReason: null } });
    await this.audit.write(tx, { action: 'enrollment.reinstated', resourceType: 'academy_enrollment', resourceId: e.id, after: { status: e.statusBeforeSuspension }, reason }, req);
    const c = await tx.academyCertificate.findUnique({ where: { enrollmentId } });
    if (c?.status === 'suspended') {
      await tx.academyCertificate.update({ where: { id: c.id }, data: { status: 'valid', statusBeforeSuspension: null, suspendedAt: null } });
      await this.audit.write(tx, { action: 'certificate.reinstated', resourceType: 'academy_certificate', resourceId: c.id, reason }, req);
    }
    return true;
  }

  /** A processed full refund or a lost chargeback: enrollment refunded and certificate revoked (terminal, §8.5 rules 3 and 5). */
  async finaliseRefund(tx: Tx, enrollmentId: string, link: { refundId?: string; disputeRef?: string }, req?: AppRequest) {
    const e = await tx.academyEnrollment.findUniqueOrThrow({ where: { id: enrollmentId } });
    if (['active', 'completed', 'suspended'].includes(e.status)) {
      await tx.academyEnrollment.update({ where: { id: e.id }, data: { status: 'refunded', refundedAt: new Date(), statusBeforeSuspension: null } });
      await this.audit.write(tx, { action: 'enrollment.refunded', resourceType: 'academy_enrollment', resourceId: e.id, after: link }, req);
    }
    const c = await tx.academyCertificate.findUnique({ where: { enrollmentId } });
    if (c && c.status !== 'revoked') {
      await tx.academyCertificate.update({ where: { id: c.id }, data: { status: 'revoked', revokedAt: new Date(), refundId: link.refundId ?? null,
        paymentDisputeRef: link.disputeRef ?? null, revokeReason: link.refundId ? 'full refund processed' : 'chargeback lost' } });
      await this.audit.write(tx, { action: 'certificate.revoked', resourceType: 'academy_certificate', resourceId: c.id, after: link }, req);
    }
  }

  /** Release B: `random` is exported for the aggregator application prerequisite (§8.3). */
  async validCertificateFor(userId: string) {
    return this.prisma.academyCertificate.findFirst({ where: { userId, status: 'valid' } });
  }
}
