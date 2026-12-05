import { Injectable } from '@nestjs/common';
import type { Prisma } from '@ucoex/database';
import { AuditService } from '../../platform/audit.service';
import { AppError, Errors } from '../../platform/errors';
import { PrismaService, Tx } from '../../platform/prisma.service';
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
      await this.editableCourse(tx, courseId);
      const pos = (await tx.academyModule.count({ where: { courseId } })) + 1;
      const m = await tx.academyModule.create({ data: { id: crypto.randomUUID(), courseId, position: pos, title } });
      await this.audit.write(tx, { action: 'course.module_added', resourceType: 'academy_course', resourceId: courseId, after: { module_id: m.id } }, req);
      return { id: m.id, position: pos };
    });
  }

  async addLesson(moduleId: string, input: { title: string; type: 'text' | 'pdf' | 'video'; body?: string; file_id?: string; est_minutes: number; required?: boolean },
    req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const mod = await tx.academyModule.findUnique({ where: { id: moduleId } });
      if (!mod) throw Errors.notFound();
      await this.editableCourse(tx, mod.courseId);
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
      await this.editableCourse(tx, courseId);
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
      const quiz = await tx.academyQuiz.findUnique({ where: { id: quizId } });
      if (!quiz) throw Errors.notFound();
      await this.editableCourse(tx, quiz.courseId);
      const q = await tx.academyQuestion.create({ data: { id: crypto.randomUUID(), quizId, stem: sanitizeText(input.stem),
        options: input.options.map((o) => ({ id: o.id, text: sanitizeText(o.text) })) as Prisma.InputJsonValue, correctOptionIds: input.correct_option_ids } });
      await this.audit.write(tx, { action: 'question.added', resourceType: 'academy_question', resourceId: q.id, after: { quiz_id: quizId } }, req);
      return { id: q.id };
    });
  }

  async deactivateQuestion(id: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const q = await tx.academyQuestion.findUnique({ where: { id }, include: { quiz: true } });
      if (!q || !q.active) throw Errors.notFound();
      const c = await this.editableCourse(tx, q.quiz.courseId);
      // A published assessment must keep enough active questions to serve an attempt (else learners would be locked out).
      if (c.status === 'published' && (await tx.academyQuestion.count({ where: { quizId: q.quizId, active: true } })) - 1 < q.quiz.questionsPerAttempt) {
        throw Errors.business('BANK_BELOW_MINIMUM', 'A published assessment needs at least as many active questions as it serves per attempt; add or replace instead.');
      }
      await tx.academyQuestion.update({ where: { id }, data: { active: false, updatedAt: new Date() } });
      await this.audit.write(tx, { action: 'question.deactivated', resourceType: 'academy_question', resourceId: id }, req);
      return { id, active: false };
    });
  }

  // ───────── authoring: editing, ordering, question replacement and publication controls (§8.1, §8.4, §17) ─────────
  // DEC-RB-AUTH-1 (pending formal COSMY Group approval): what may change once learners are involved —
  //   * an archived course is frozen;
  //   * titles, summaries, syllabus, lesson text and files, estimated minutes and ordering may change on a published course;
  //   * pass mark, attempt limit and cooldown change only while no attempt exists on the course; an assessment's questions per
  //     attempt and time limit only while it has no attempts (the database enforces the latter);
  //   * the GST mode and whether a lesson is required change only while the course has no enrollments;
  //   * a question served in any attempt is never edited: it is replaced (old deactivated, new one names it), so scored and
  //     in-progress attempts keep the key they were served with (the database enforces this);
  //   * a published course returns to draft only while it has no enrollments; otherwise it is archived.

  private async editableCourse(tx: Tx, courseId: string) {
    const rows = await tx.$queryRaw<{ id: string; status: string }[]>`SELECT id, status FROM academy_courses WHERE id = ${courseId}::uuid FOR UPDATE`;
    const c = rows[0];
    if (!c) throw Errors.notFound();
    if (c.status === 'archived') throw new AppError(409, 'COURSE_ARCHIVED', 'An archived course is not edited.');
    return c;
  }

  private async courseAttempts(tx: Tx, courseId: string) {
    return tx.academyQuizAttempt.count({ where: { quiz: { courseId } } });
  }

  /** The author's view of one course, answer keys included (`academy:manage` only; students never receive keys). */
  async courseDetail(id: string) {
    const c = await this.prisma.academyCourse.findUnique({ where: { id }, include: { modules: { include: { lessons: true } },
      quizzes: { include: { questions: { orderBy: { createdAt: 'asc' } } }, orderBy: { createdAt: 'asc' } } } });
    if (!c) throw Errors.notFound();
    const [enrollments, attempts] = await Promise.all([
      this.prisma.academyEnrollment.count({ where: { courseId: id } }),
      this.prisma.academyQuizAttempt.findMany({ where: { quiz: { courseId: id } }, select: { quizId: true, questionsSnapshot: true } }),
    ]);
    const served = new Set<string>();
    const perQuiz = new Map<string, number>();
    for (const a of attempts) {
      perQuiz.set(a.quizId, (perQuiz.get(a.quizId) ?? 0) + 1);
      for (const q of (a.questionsSnapshot as { questions?: { id: string }[] }).questions ?? []) served.add(q.id);
    }
    return { id: c.id, slug: c.slug, title: c.title, summary: c.summary, syllabus: c.syllabus, duration_hours: c.durationHours?.toString() ?? null,
      gst_mode: c.gstMode, pass_mark_pct: c.passMarkPct, max_attempts: c.maxAttempts, cooldown_hours: c.cooldownHours, status: c.status,
      price_paise: c.pricePaise.toString(), price_version: c.priceVersion, enrollments, attempts: attempts.length,
      modules: c.modules.sort((a, b) => a.position - b.position).map((m) => ({ id: m.id, position: m.position, title: m.title,
        lessons: m.lessons.sort((a, b) => a.position - b.position).map((l) => ({ id: l.id, position: l.position, title: l.title, type: l.type,
          body: l.bodySanitized, file_id: l.fileId, est_minutes: l.estMinutes, required: l.required })) })),
      quizzes: c.quizzes.map((q) => ({ id: q.id, title: q.title, is_final: q.isFinal, questions_per_attempt: q.questionsPerAttempt, time_limit_min: q.timeLimitMin,
        module_id: q.moduleId, attempts: perQuiz.get(q.id) ?? 0,
        questions: q.questions.map((x) => ({ id: x.id, stem: x.stem, options: x.options, correct_option_ids: x.correctOptionIds, active: x.active,
          served: served.has(x.id), replaces_question_id: x.replacesQuestionId })) })) };
  }

  async updateCourse(id: string, input: { title?: string; summary?: string; syllabus?: string; duration_hours?: string | null;
    gst_mode?: 'inclusive' | 'exclusive' | 'exempt'; pass_mark_pct?: number | null; max_attempts?: number | null; cooldown_hours?: number | null }, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      await this.editableCourse(tx, id);
      const before = await tx.academyCourse.findUniqueOrThrow({ where: { id } });
      const assessment = (['pass_mark_pct', 'max_attempts', 'cooldown_hours'] as const).filter((k) => k in input);
      if (assessment.length && (await this.courseAttempts(tx, id))) {
        throw new AppError(409, 'ASSESSMENT_IN_USE', 'Learners have attempted this course; the pass mark, attempt limit and cooldown stay as they are.');
      }
      if (input.gst_mode !== undefined && input.gst_mode !== before.gstMode && (await tx.academyEnrollment.count({ where: { courseId: id } }))) {
        throw new AppError(409, 'ENROLLMENTS_EXIST', 'The GST mode changes only before anyone enrolls.');
      }
      const data = { ...(input.title !== undefined ? { title: input.title } : {}), ...(input.summary !== undefined ? { summary: sanitizeText(input.summary) } : {}),
        ...(input.syllabus !== undefined ? { syllabus: sanitizeText(input.syllabus) } : {}), ...('duration_hours' in input ? { durationHours: input.duration_hours ?? null } : {}),
        ...(input.gst_mode !== undefined ? { gstMode: input.gst_mode } : {}), ...('pass_mark_pct' in input ? { passMarkPct: input.pass_mark_pct ?? null } : {}),
        ...('max_attempts' in input ? { maxAttempts: input.max_attempts ?? null } : {}), ...('cooldown_hours' in input ? { cooldownHours: input.cooldown_hours ?? null } : {}) };
      await tx.academyCourse.update({ where: { id }, data: { ...data, updatedAt: new Date() } });
      await this.audit.write(tx, { action: 'course.updated', resourceType: 'academy_course', resourceId: id, before: { title: before.title, gst_mode: before.gstMode,
        pass_mark_pct: before.passMarkPct, max_attempts: before.maxAttempts, cooldown_hours: before.cooldownHours }, after: { fields: Object.keys(input) } }, req);
      return { id, updated: Object.keys(input) };
    });
  }

  /** Published → draft, to correct a premature publication; only while nobody has enrolled (otherwise archive it). */
  async unpublish(id: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const c = await this.editableCourse(tx, id);
      if (c.status !== 'published') throw new AppError(409, 'INVALID_STATE_TRANSITION', `The course is ${c.status}.`);
      if (await tx.academyEnrollment.count({ where: { courseId: id } })) throw new AppError(409, 'ENROLLMENTS_EXIST', 'Learners have enrolled: archive the course instead.');
      await tx.academyCourse.update({ where: { id }, data: { status: 'draft', publishedAt: null, updatedAt: new Date() } });
      await this.audit.write(tx, { action: 'course.unpublished', resourceType: 'academy_course', resourceId: id, before: { status: 'published' } }, req);
      return { id, status: 'draft' };
    });
  }

  async renameModule(id: string, title: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const m = await tx.academyModule.findUnique({ where: { id } });
      if (!m) throw Errors.notFound();
      await this.editableCourse(tx, m.courseId);
      await tx.academyModule.update({ where: { id }, data: { title, updatedAt: new Date() } });
      await this.audit.write(tx, { action: 'course.module_updated', resourceType: 'academy_course', resourceId: m.courseId, before: { module_id: id, title: m.title }, after: { title } }, req);
      return { id, title };
    });
  }

  /** Swaps a module with its neighbour (positions stay 1..n; the unique position key holds at every step). */
  async moveModule(id: string, direction: 'up' | 'down', req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const m = await tx.academyModule.findUnique({ where: { id } });
      if (!m) throw Errors.notFound();
      await this.editableCourse(tx, m.courseId);
      const other = await tx.academyModule.findFirst({ where: { courseId: m.courseId, position: direction === 'up' ? { lt: m.position } : { gt: m.position } },
        orderBy: { position: direction === 'up' ? 'desc' : 'asc' } });
      if (!other) throw Errors.business('ALREADY_AT_EDGE', `The module is already ${direction === 'up' ? 'first' : 'last'}.`);
      const now = new Date();
      await tx.academyModule.update({ where: { id: m.id }, data: { position: 1_000_000 + m.position } });
      await tx.academyModule.update({ where: { id: other.id }, data: { position: m.position, updatedAt: now } });
      await tx.academyModule.update({ where: { id: m.id }, data: { position: other.position, updatedAt: now } });
      await this.audit.write(tx, { action: 'course.module_moved', resourceType: 'academy_course', resourceId: m.courseId,
        before: { module_id: id, position: m.position }, after: { position: other.position } }, req);
      return { id, position: other.position };
    });
  }

  async updateLesson(id: string, input: { title?: string; body?: string; file_id?: string; est_minutes?: number; required?: boolean }, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const l = await tx.academyLesson.findUnique({ where: { id }, include: { module: true } });
      if (!l) throw Errors.notFound();
      await this.editableCourse(tx, l.module.courseId);
      if (input.body !== undefined && l.type !== 'text') throw Errors.validation({ body: 'Only a text lesson has a body' });
      if (input.file_id !== undefined) {
        if (l.type === 'text') throw Errors.validation({ file_id: 'A text lesson has no file' });
        const f = await tx.file.findFirst({ where: { id: input.file_id, bucket: 'academy', purpose: 'academy_content', uploadStatus: 'verified' } });
        if (!f) throw Errors.validation({ file_id: 'A verified academy content upload' });
      }
      if (input.body !== undefined && !sanitizeText(input.body)) throw Errors.validation({ body: 'Required for a text lesson' });
      if (input.required !== undefined && input.required !== l.required && (await tx.academyEnrollment.count({ where: { courseId: l.module.courseId } }))) {
        throw new AppError(409, 'ENROLLMENTS_EXIST', 'Whether a lesson is required changes only before anyone enrolls (it decides completion).');
      }
      await tx.academyLesson.update({ where: { id }, data: { ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.body !== undefined ? { bodySanitized: sanitizeText(input.body) } : {}), ...(input.file_id !== undefined ? { fileId: input.file_id } : {}),
        ...(input.est_minutes !== undefined ? { estMinutes: input.est_minutes } : {}), ...(input.required !== undefined ? { required: input.required } : {}),
        updatedAt: new Date() } });
      await this.audit.write(tx, { action: 'course.lesson_updated', resourceType: 'academy_lesson', resourceId: id,
        before: { title: l.title, file_id: l.fileId, est_minutes: l.estMinutes, required: l.required }, after: { fields: Object.keys(input) } }, req);
      return { id, updated: Object.keys(input) };
    });
  }

  async moveLesson(id: string, direction: 'up' | 'down', req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const l = await tx.academyLesson.findUnique({ where: { id }, include: { module: true } });
      if (!l) throw Errors.notFound();
      await this.editableCourse(tx, l.module.courseId);
      const other = await tx.academyLesson.findFirst({ where: { moduleId: l.moduleId, position: direction === 'up' ? { lt: l.position } : { gt: l.position } },
        orderBy: { position: direction === 'up' ? 'desc' : 'asc' } });
      if (!other) throw Errors.business('ALREADY_AT_EDGE', `The lesson is already ${direction === 'up' ? 'first' : 'last'} in its module.`);
      const now = new Date();
      await tx.academyLesson.update({ where: { id: l.id }, data: { position: 1_000_000 + l.position } });
      await tx.academyLesson.update({ where: { id: other.id }, data: { position: l.position, updatedAt: now } });
      await tx.academyLesson.update({ where: { id: l.id }, data: { position: other.position, updatedAt: now } });
      await this.audit.write(tx, { action: 'course.lesson_moved', resourceType: 'academy_lesson', resourceId: id,
        before: { position: l.position }, after: { position: other.position } }, req);
      return { id, position: other.position };
    });
  }

  async updateQuiz(id: string, input: { title?: string; questions_per_attempt?: number; time_limit_min?: number }, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const q = await tx.academyQuiz.findUnique({ where: { id } });
      if (!q) throw Errors.notFound();
      const c = await this.editableCourse(tx, q.courseId);
      const shape = input.questions_per_attempt !== undefined || input.time_limit_min !== undefined;
      if (shape && (await tx.academyQuizAttempt.count({ where: { quizId: id } }))) {
        throw new AppError(409, 'ASSESSMENT_IN_USE', 'Learners have attempted this assessment; its questions per attempt and time limit stay as they are.');
      }
      if (input.questions_per_attempt !== undefined && c.status === 'published'
        && (await tx.academyQuestion.count({ where: { quizId: id, active: true } })) < input.questions_per_attempt) {
        throw Errors.business('BANK_BELOW_MINIMUM', 'A published assessment needs at least as many active questions as it serves per attempt.');
      }
      await tx.academyQuiz.update({ where: { id }, data: { ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.questions_per_attempt !== undefined ? { questionsPerAttempt: input.questions_per_attempt } : {}),
        ...(input.time_limit_min !== undefined ? { timeLimitMin: input.time_limit_min } : {}), updatedAt: new Date() } });
      await this.audit.write(tx, { action: 'course.quiz_updated', resourceType: 'academy_quiz', resourceId: id,
        before: { title: q.title, questions_per_attempt: q.questionsPerAttempt, time_limit_min: q.timeLimitMin }, after: { fields: Object.keys(input) } }, req);
      return { id, updated: Object.keys(input) };
    });
  }

  private checkOptions(input: { options: { id: string }[]; correct_option_ids: string[] }) {
    const ids = input.options.map((o) => o.id);
    if (new Set(ids).size !== ids.length || input.correct_option_ids.some((c) => !ids.includes(c))) throw Errors.validation({ correct_option_ids: 'Must name options of this question' });
  }

  private async servedQuestion(tx: Tx, q: { id: string; quizId: string }) {
    const r = await tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM academy_quiz_attempts a WHERE a.quiz_id = ${q.quizId}::uuid
      AND a.questions_snapshot -> 'questions' @> jsonb_build_array(jsonb_build_object('id', ${q.id}::text))`;
    return Number(r[0]?.n ?? 0) > 0;
  }

  /** Edits a question in place, only if it has never been served in an attempt (else QUESTION_IN_USE: replace it). */
  async updateQuestion(id: string, input: { stem: string; options: { id: string; text: string }[]; correct_option_ids: string[] }, req: AppRequest) {
    this.checkOptions(input);
    return this.prisma.$transaction(async (tx) => {
      const q = await tx.academyQuestion.findUnique({ where: { id }, include: { quiz: true } });
      if (!q) throw Errors.notFound();
      await this.editableCourse(tx, q.quiz.courseId);
      if (await this.servedQuestion(tx, q)) {
        throw new AppError(409, 'QUESTION_IN_USE', 'This question has been served in an attempt; replace it so past and open attempts keep their key.');
      }
      await tx.academyQuestion.update({ where: { id }, data: { stem: sanitizeText(input.stem),
        options: input.options.map((o) => ({ id: o.id, text: sanitizeText(o.text) })) as Prisma.InputJsonValue, correctOptionIds: input.correct_option_ids, updatedAt: new Date() } });
      await this.audit.write(tx, { action: 'question.updated', resourceType: 'academy_question', resourceId: id, after: { quiz_id: q.quizId } }, req);
      return { id };
    });
  }

  /** Deactivates the question and adds its corrected version, which names it; open attempts are still scored on the old key. */
  async replaceQuestion(id: string, input: { stem: string; options: { id: string; text: string }[]; correct_option_ids: string[] }, req: AppRequest) {
    this.checkOptions(input);
    return this.prisma.$transaction(async (tx) => {
      const q = await tx.academyQuestion.findUnique({ where: { id }, include: { quiz: true, replacedBy: { select: { id: true } } } });
      if (!q) throw Errors.notFound();
      await this.editableCourse(tx, q.quiz.courseId);
      if (q.replacedBy) throw new AppError(409, 'ALREADY_REPLACED', 'This question has already been replaced; edit its replacement.');
      const nq = await tx.academyQuestion.create({ data: { id: crypto.randomUUID(), quizId: q.quizId, stem: sanitizeText(input.stem),
        options: input.options.map((o) => ({ id: o.id, text: sanitizeText(o.text) })) as Prisma.InputJsonValue, correctOptionIds: input.correct_option_ids,
        replacesQuestionId: q.id } });
      await tx.academyQuestion.update({ where: { id: q.id }, data: { active: false, updatedAt: new Date() } });
      await this.audit.write(tx, { action: 'question.replaced', resourceType: 'academy_question', resourceId: q.id, after: { replacement_id: nq.id, quiz_id: q.quizId } }, req);
      return { id: nq.id, replaces_question_id: q.id };
    });
  }

  async reactivateQuestion(id: string, req: AppRequest) {
    return this.prisma.$transaction(async (tx) => {
      const q = await tx.academyQuestion.findUnique({ where: { id }, include: { quiz: true, replacedBy: { select: { id: true } } } });
      if (!q) throw Errors.notFound();
      await this.editableCourse(tx, q.quiz.courseId);
      if (q.active) throw new AppError(409, 'INVALID_STATE_TRANSITION', 'The question is active.');
      if (q.replacedBy) throw new AppError(409, 'ALREADY_REPLACED', 'A replaced question stays inactive; its replacement is the live version.');
      await tx.academyQuestion.update({ where: { id }, data: { active: true, updatedAt: new Date() } });
      await this.audit.write(tx, { action: 'question.reactivated', resourceType: 'academy_question', resourceId: id }, req);
      return { id, active: true };
    });
  }

  async enrollments(courseId?: string) {
    const rows = await this.prisma.academyEnrollment.findMany({ where: courseId ? { courseId } : {}, orderBy: { createdAt: 'desc' }, take: 300,
      include: { course: { select: { title: true } }, certificate: { select: { id: true, status: true, verificationCode: true } } } });
    const users = await this.prisma.user.findMany({ where: { id: { in: rows.map((r) => r.userId) } }, select: { id: true, name: true } });
    const name = new Map(users.map((u) => [u.id, u.name]));
    return rows.map((e) => ({ id: e.id, user_id: e.userId, student: name.get(e.userId) ?? null, course_id: e.courseId, course: e.course.title, status: e.status,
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
