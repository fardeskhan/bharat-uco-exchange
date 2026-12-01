import { Injectable } from '@nestjs/common';
import type { Prisma } from '@ucoex/database';
import { AuditService } from '../../platform/audit.service';
import { AppError, Errors } from '../../platform/errors';
import { PrismaService } from '../../platform/prisma.service';
import type { AppRequest } from '../../platform/request';
import { AcademyService } from './academy.service';

// Academy Admin (v3.2 §5.3 "Academy Admin", §17 "Academy: courses / enrollments"): course, module, lesson and question-bank editing;
// publish and archive; enrollment suspend / reinstate (reason); extra attempts and progress resets (reason, audited). Price changes, terms
// versions and revocations are maker-checker (AcademyActions). There is no endpoint that issues a certificate (§8.2).

/** Text lessons are stored as plain text: tags are stripped on the server, and the web renders text, never HTML (§8.1 "sanitized"). */
export function sanitizeText(s: string): string {
  return s.replace(/<[^>]*>/g, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
}

@Injectable()
export class AcademyAdminService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly academy: AcademyService) {}

  async courses() {
    const rows = await this.prisma.academyCourse.findMany({ orderBy: { createdAt: 'desc' }, include: { modules: { include: { lessons: true } }, quizzes: { include: { questions: true } } } });
    return rows.map((c) => ({ id: c.id, slug: c.slug, title: c.title, status: c.status, price_paise: c.pricePaise.toString(), price_version: c.priceVersion,
      modules: c.modules.length, lessons: c.modules.reduce((s, m) => s + m.lessons.length, 0),
      quizzes: c.quizzes.map((q) => ({ id: q.id, title: q.title, is_final: q.isFinal, questions_per_attempt: q.questionsPerAttempt,
        bank: q.questions.filter((x) => x.active).length })) }));
  }

  async createCourse(userId: string, input: { slug: string; title: string; summary?: string; syllabus?: string; duration_hours?: string; price_paise: string;
    gst_mode?: 'inclusive' | 'exclusive' | 'exempt'; pass_mark_pct?: number; max_attempts?: number; cooldown_hours?: number }, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      if (await tx.academyCourse.count({ where: { slug: input.slug } })) throw new AppError(409, 'SLUG_TAKEN', 'This slug is in use.');
      const id = crypto.randomUUID();
      const c = await tx.academyCourse.create({ data: { id, slug: input.slug, title: input.title, summary: input.summary ?? '', syllabus: input.syllabus ?? '',
        durationHours: input.duration_hours ?? null, pricePaise: BigInt(input.price_paise), gstMode: input.gst_mode ?? 'inclusive', passMarkPct: input.pass_mark_pct ?? null,
        maxAttempts: input.max_attempts ?? null, cooldownHours: input.cooldown_hours ?? null, createdBy: userId } });
      // The initial price is version 1 of the price history (later changes are maker-checker).
      await tx.academyCoursePriceHistory.create({ data: { id: crypto.randomUUID(), courseId: id, pricePaise: c.pricePaise, priceVersion: 1, makerId: userId } });
      await this.audit.write(tx, { action: 'course.created', resourceType: 'academy_course', resourceId: id, after: { slug: c.slug, price_paise: input.price_paise } }, req);
      return { id, status: c.status };
    });
  }

  async setStatus(id: string, to: 'published' | 'archived', req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.academyCourse.findUnique({ where: { id }, include: { modules: { include: { lessons: true } }, quizzes: { include: { questions: true } } } });
      if (!c) throw Errors.notFound();
      if (to === 'published') {
        if (c.status !== 'draft') throw new AppError(409, 'INVALID_STATE_TRANSITION', `The course is ${c.status}.`);
        const final = c.quizzes.find((q) => q.isFinal);
        if (!c.modules.some((m) => m.lessons.length) || !final || final.questions.filter((q) => q.active).length < final.questionsPerAttempt) {
          throw Errors.business('COURSE_INCOMPLETE', 'A course is published with at least one lesson and a final assessment whose bank has enough questions.');
        }
      } else if (c.status !== 'published') throw new AppError(409, 'INVALID_STATE_TRANSITION', `The course is ${c.status}.`);
      await tx.academyCourse.update({ where: { id }, data: { status: to, ...(to === 'published' ? { publishedAt: new Date() } : {}) } });
      await this.audit.write(tx, { action: `course.${to}`, resourceType: 'academy_course', resourceId: id, before: { status: c.status } }, req);
      return { id, status: to };
    });
  }

  async addModule(courseId: string, title: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      if (!(await tx.academyCourse.count({ where: { id: courseId } }))) throw Errors.notFound();
      const pos = (await tx.academyModule.count({ where: { courseId } })) + 1;
      const m = await tx.academyModule.create({ data: { id: crypto.randomUUID(), courseId, position: pos, title } });
      await this.audit.write(tx, { action: 'course.module_added', resourceType: 'academy_course', resourceId: courseId, after: { module_id: m.id } }, req);
      return { id: m.id, position: pos };
    });
  }

  async addLesson(moduleId: string, input: { title: string; type: 'text' | 'pdf' | 'video'; body?: string; file_id?: string; est_minutes: number; required?: boolean },
    req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      if (!(await tx.academyModule.count({ where: { id: moduleId } }))) throw Errors.notFound();
      if (input.type === 'text' && !input.body) throw Errors.validation({ body: 'Required for a text lesson' });
      if (input.type !== 'text') {
        const f = input.file_id ? await tx.file.findFirst({ where: { id: input.file_id, bucket: 'academy', purpose: 'academy_content', uploadStatus: 'verified' } }) : null;
        if (!f) throw Errors.validation({ file_id: 'A verified academy content upload' });
      }
      const pos = (await tx.academyLesson.count({ where: { moduleId } })) + 1;
      const l = await tx.academyLesson.create({ data: { id: crypto.randomUUID(), moduleId, position: pos, title: input.title, type: input.type,
        bodySanitized: input.body ? sanitizeText(input.body) : null, fileId: input.file_id ?? null, estMinutes: input.est_minutes, required: input.required ?? true } });
      await this.audit.write(tx, { action: 'course.lesson_added', resourceType: 'academy_lesson', resourceId: l.id, after: { module_id: moduleId, type: l.type } }, req);
      return { id: l.id, position: pos };
    });
  }

  async addQuiz(courseId: string, input: { title: string; is_final: boolean; questions_per_attempt: number; time_limit_min: number; module_id?: string; lesson_id?: string },
    req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      if (!(await tx.academyCourse.count({ where: { id: courseId } }))) throw Errors.notFound();
      if (input.is_final && (await tx.academyQuiz.count({ where: { courseId, isFinal: true } }))) throw new AppError(409, 'FINAL_EXISTS', 'The course already has a final assessment.');
      const q = await tx.academyQuiz.create({ data: { id: crypto.randomUUID(), courseId, title: input.title, isFinal: input.is_final, questionsPerAttempt: input.questions_per_attempt,
        timeLimitMin: input.time_limit_min, moduleId: input.module_id ?? null, lessonId: input.lesson_id ?? null } });
      await this.audit.write(tx, { action: 'course.quiz_added', resourceType: 'academy_quiz', resourceId: q.id, after: { is_final: q.isFinal } }, req);
      return { id: q.id };
    });
  }

  async addQuestion(quizId: string, input: { stem: string; options: { id: string; text: string }[]; correct_option_ids: string[] }, req: AppRequest) {
    const ids = input.options.map((o) => o.id);
    if (new Set(ids).size !== ids.length || input.correct_option_ids.some((c) => !ids.includes(c))) throw Errors.validation({ correct_option_ids: 'Must name options of this question' });
    return this.prisma.$transaction(async (tx) => {
      if (!(await tx.academyQuiz.count({ where: { id: quizId } }))) throw Errors.notFound();
      const q = await tx.academyQuestion.create({ data: { id: crypto.randomUUID(), quizId, stem: sanitizeText(input.stem),
        options: input.options.map((o) => ({ id: o.id, text: sanitizeText(o.text) })) as Prisma.InputJsonValue, correctOptionIds: input.correct_option_ids } });
      await this.audit.write(tx, { action: 'question.added', resourceType: 'academy_question', resourceId: q.id, after: { quiz_id: quizId } }, req);
      return { id: q.id };
    });
  }

  async deactivateQuestion(id: string, req: AppRequest) {
    const r = await this.prisma.academyQuestion.updateMany({ where: { id, active: true }, data: { active: false } });
    if (!r.count) throw Errors.notFound();
    await this.audit.write(this.prisma, { action: 'question.deactivated', resourceType: 'academy_question', resourceId: id }, req);
    return { id, active: false };
  }

  async enrollments(courseId?: string) {
    const rows = await this.prisma.academyEnrollment.findMany({ where: courseId ? { courseId } : {}, orderBy: { createdAt: 'desc' }, take: 300,
      include: { course: { select: { title: true } }, certificate: { select: { id: true, status: true, verificationCode: true } } } });
    const users = await this.prisma.user.findMany({ where: { id: { in: rows.map((r) => r.userId) } }, select: { id: true, name: true } });
    const name = new Map(users.map((u) => [u.id, u.name]));
    return rows.map((e) => ({ id: e.id, user_id: e.userId, student: name.get(e.userId) ?? null, course: e.course.title, status: e.status,
      price_paise: e.pricePaiseSnapshot.toString(), activated_at: e.activatedAt, first_accessed_at: e.firstAccessedAt, completed_at: e.completedAt,
      suspension_reason: e.suspensionReason, certificate: e.certificate }));
  }

  async suspend(id: string, reason: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      if (!(await this.academy.suspend(tx, id, reason, req))) throw new AppError(409, 'INVALID_STATE_TRANSITION', 'Only an active or completed enrollment can be suspended.');
      return { id, status: 'suspended' };
    });
  }

  async reinstate(id: string, reason: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      // Not while a full refund is pending or a chargeback is open (§8.5 rule 4): those restore through their own outcome.
      const blocking = await tx.coursePaymentRefund.count({ where: { transaction: { enrollmentId: id }, kind: 'full', status: { in: ['approved', 'processing', 'failed'] } } })
        + await tx.coursePaymentTransaction.count({ where: { enrollmentId: id, status: 'disputed' } });
      if (blocking) throw Errors.business('REFUND_OR_DISPUTE_PENDING', 'A full refund or a chargeback is pending on this enrollment.');
      if (!(await this.academy.reinstate(tx, id, reason, req))) throw new AppError(409, 'INVALID_STATE_TRANSITION', 'The enrollment is not suspended.');
      return { id, status: 'reinstated' };
    });
  }

  async grantAttempt(userId: string, enrollmentId: string, quizId: string, reason: string, req: AppRequest) {
    const g = await this.prisma.academyAttemptGrant.create({ data: { id: crypto.randomUUID(), enrollmentId, quizId, grantedBy: userId, reason } });
    await this.audit.write(this.prisma, { action: 'attempt.extra_granted', resourceType: 'academy_enrollment', resourceId: enrollmentId, after: { quiz_id: quizId }, reason }, req);
    return { id: g.id };
  }

  async resetProgress(enrollmentId: string, lessonId: string, reason: string, req: AppRequest) {
    const r = await this.prisma.academyLessonProgress.updateMany({ where: { enrollmentId, lessonId }, data: { completedAt: null, videoSeconds: 0, firstOpenedAt: new Date(), resetAt: new Date() } });
    if (!r.count) throw Errors.notFound();
    await this.audit.write(this.prisma, { action: 'progress.reset', resourceType: 'academy_enrollment', resourceId: enrollmentId, after: { lesson_id: lessonId }, reason }, req);
    return { ok: true };
  }

  async certificates(code?: string) {
    const rows = await this.prisma.academyCertificate.findMany({ where: code ? { verificationCode: code } : {}, orderBy: { issuedAt: 'desc' }, take: 200 });
    return rows.map((c) => ({ id: c.id, enrollment_id: c.enrollmentId, holder: c.holderNameSnapshot, course: c.courseTitleSnapshot, code: c.verificationCode,
      status: c.status, issued_at: c.issuedAt, revoked_at: c.revokedAt }));
  }

  async certificateSuspend(id: string, reason: string, req: AppRequest) {
    const c = await this.prisma.academyCertificate.findUnique({ where: { id } });
    if (!c || c.status !== 'valid') throw new AppError(409, 'INVALID_STATE_TRANSITION', 'Only a valid certificate can be suspended.');
    await this.prisma.academyCertificate.update({ where: { id }, data: { status: 'suspended', statusBeforeSuspension: 'valid', suspendedAt: new Date() } });
    await this.audit.write(this.prisma, { action: 'certificate.suspended', resourceType: 'academy_certificate', resourceId: id, reason }, req);
    return { id, status: 'suspended' };
  }

  async certificateReinstate(id: string, reason: string, req: AppRequest) {
    const c = await this.prisma.academyCertificate.findUnique({ where: { id }, include: { enrollment: true } });
    if (!c || c.status !== 'suspended') throw new AppError(409, 'INVALID_STATE_TRANSITION', 'The certificate is not suspended.');
    if (c.enrollment.status === 'suspended') throw Errors.business('ENROLLMENT_SUSPENDED', 'Reinstate the enrollment; the certificate follows it.');
    await this.prisma.academyCertificate.update({ where: { id }, data: { status: 'valid', statusBeforeSuspension: null, suspendedAt: null } });
    await this.audit.write(this.prisma, { action: 'certificate.reinstated', resourceType: 'academy_certificate', resourceId: id, reason }, req);
    return { id, status: 'valid' };
  }
}
