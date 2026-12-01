import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, StreamableFile } from '@nestjs/common';
import { z } from 'zod';
import { Auth, Idempotent, Public, Staff } from '../../platform/decorators';
import { Errors } from '../../platform/errors';
import { RateLimitService } from '../../platform/rate-limit.service';
import { clientIp, type AppRequest, type AuthContext } from '../../platform/request';
import { parseBody } from '../../platform/validation';
import { AdminActionsService } from '../admin/actions/admin-actions.service';
import { FilesService } from '../files/files.service';
import { AcademyAdminService } from './academy-admin.service';
import { AcademyService } from './academy.service';

const uuid = z.string().uuid();
const reason = z.string().trim().min(5).max(1000);
const CheckoutBody = z.object({ course_terms_version_id: uuid, refund_policy_version_id: uuid }).strict();
const ProgressBody = z.object({ complete: z.boolean().optional(), position_seconds: z.number().int().min(0).max(36000).optional() }).strict();
const SubmitBody = z.object({ answers: z.record(uuid, z.array(z.string().max(40)).max(8)) }).strict();

// §13.4 Academy (participant). Public catalogue; everything else is the signed-in student's own data.
@Controller('academy')
export class AcademyController {
  constructor(private readonly academy: AcademyService) {}

  @Public() @Get('courses')
  courses() { return this.academy.catalogue(); }

  @Public() @Get('courses/:slug')
  course(@Param('slug') slug: string) {
    if (!/^[a-z0-9-]{3,80}$/.test(slug)) throw Errors.notFound();
    return this.academy.course(slug);
  }

  @Post('courses/:id/checkout') @Idempotent() @HttpCode(200)
  checkout(@Param('id', ParseUUIDPipe) id: string, @Auth() auth: AuthContext, @Body() body: unknown, @Headers('idempotency-key') key: string | undefined, @Req() req: AppRequest) {
    return this.academy.checkout(auth.userId, id, parseBody(CheckoutBody, body), key, req);
  }

  @Get('enrollments')
  enrollments(@Auth() auth: AuthContext) { return this.academy.myEnrollments(auth.userId); }

  @Get('enrollments/:id')
  enrollment(@Param('id', ParseUUIDPipe) id: string, @Auth() auth: AuthContext) { return this.academy.enrollment(auth.userId, id); }

  @Get('lessons/:id')
  lesson(@Param('id', ParseUUIDPipe) id: string, @Auth() auth: AuthContext, @Req() req: AppRequest) { return this.academy.lesson(auth.userId, id, req); }

  @Get('lessons/:id/pdf')
  async lessonPdf(@Param('id', ParseUUIDPipe) id: string, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const f = await this.academy.lessonPdf(auth.userId, id, req);
    return new StreamableFile(f.pdf, { type: 'application/pdf', disposition: `attachment; filename="${f.filename}"` });
  }

  @Post('lessons/:id/progress') @HttpCode(200)
  progress(@Param('id', ParseUUIDPipe) id: string, @Auth() auth: AuthContext, @Body() body: unknown, @Req() req: AppRequest) {
    return this.academy.progress(auth.userId, id, parseBody(ProgressBody, body), req);
  }

  @Post('quizzes/:id/attempts') @Idempotent() @HttpCode(201)
  start(@Param('id', ParseUUIDPipe) id: string, @Auth() auth: AuthContext, @Req() req: AppRequest) { return this.academy.startAttempt(auth.userId, id, req); }

  @Post('attempts/:id/submit') @Idempotent() @HttpCode(200)
  submit(@Param('id', ParseUUIDPipe) id: string, @Auth() auth: AuthContext, @Body() body: unknown, @Req() req: AppRequest) {
    return this.academy.submit(auth.userId, id, parseBody(SubmitBody, body).answers, req);
  }

  @Get('certificates/:id/pdf')
  async certificate(@Param('id', ParseUUIDPipe) id: string, @Auth() auth: AuthContext) {
    const f = await this.academy.certificateFile(auth.userId, id);
    return new StreamableFile(f.pdf, { type: 'application/pdf', disposition: `attachment; filename="${f.filename}"` });
  }
}

// §8.2 public verification: holder name, course title, issue date and status only. 30 lookups per minute per IP; no search by name.
@Controller('public/certificates')
export class PublicCertificatesController {
  constructor(private readonly academy: AcademyService, private readonly limiter: RateLimitService) {}

  @Public() @Get('verify/:code')
  async verify(@Param('code') code: string, @Req() req: AppRequest) {
    await this.limiter.hit(`ip:certificate:${clientIp(req)}`, 30);
    return this.academy.verify(code.toUpperCase());
  }
}

const CourseBody = z.object({ slug: z.string().regex(/^[a-z0-9][a-z0-9-]{2,79}$/), title: z.string().trim().min(3).max(200), summary: z.string().max(2000).optional(),
  syllabus: z.string().max(20000).optional(), duration_hours: z.string().regex(/^\d{1,4}(\.\d)?$/).optional(), price_paise: z.string().regex(/^\d{1,12}$/),
  gst_mode: z.enum(['inclusive', 'exclusive', 'exempt']).optional(), pass_mark_pct: z.number().int().min(1).max(100).optional(),
  max_attempts: z.number().int().min(1).max(20).optional(), cooldown_hours: z.number().int().min(0).max(720).optional() }).strict();
const ModuleBody = z.object({ title: z.string().trim().min(1).max(200) }).strict();
const LessonBody = z.object({ title: z.string().trim().min(1).max(200), type: z.enum(['text', 'pdf', 'video']), body: z.string().max(100000).optional(),
  file_id: uuid.optional(), est_minutes: z.number().int().min(1).max(600), required: z.boolean().optional() }).strict();
const QuizBody = z.object({ title: z.string().trim().min(1).max(200), is_final: z.boolean(), questions_per_attempt: z.number().int().min(1).max(100),
  time_limit_min: z.number().int().min(1).max(300), module_id: uuid.optional(), lesson_id: uuid.optional() }).strict();
const QuestionBody = z.object({ stem: z.string().trim().min(3).max(2000), options: z.array(z.object({ id: z.string().regex(/^[a-z0-9]{1,8}$/),
  text: z.string().trim().min(1).max(500) }).strict()).min(2).max(8), correct_option_ids: z.array(z.string()).min(1).max(8) }).strict();
const nonEmpty = (o: object) => Object.keys(o).length > 0;
const CourseEdit = z.object({ title: z.string().trim().min(3).max(200).optional(), summary: z.string().max(2000).optional(), syllabus: z.string().max(20000).optional(),
  duration_hours: z.string().regex(/^\d{1,4}(\.\d)?$/).nullable().optional(), gst_mode: z.enum(['inclusive', 'exclusive', 'exempt']).optional(),
  pass_mark_pct: z.number().int().min(1).max(100).nullable().optional(), max_attempts: z.number().int().min(1).max(20).nullable().optional(),
  cooldown_hours: z.number().int().min(0).max(720).nullable().optional() }).strict().refine(nonEmpty, 'Nothing to change');
const LessonEdit = z.object({ title: z.string().trim().min(1).max(200).optional(), body: z.string().max(100000).optional(), file_id: uuid.optional(),
  est_minutes: z.number().int().min(1).max(600).optional(), required: z.boolean().optional() }).strict().refine(nonEmpty, 'Nothing to change');
const QuizEdit = z.object({ title: z.string().trim().min(1).max(200).optional(), questions_per_attempt: z.number().int().min(1).max(100).optional(),
  time_limit_min: z.number().int().min(1).max(300).optional() }).strict().refine(nonEmpty, 'Nothing to change');
const MoveBody = z.object({ direction: z.enum(['up', 'down']) }).strict();
const UploadBody = z.object({ mime: z.string(), size_bytes: z.number().int().positive() }).strict();
const PriceBody = z.object({ price_paise: z.string().regex(/^\d{1,12}$/), reason }).strict();
const TermsBody = z.object({ course_id: uuid.nullable(), kind: z.enum(['course_terms', 'refund_policy']), body: z.string().trim().min(20).max(50000),
  counsel_ref: z.string().trim().min(3).max(200).nullable().default(null), reason }).strict();
const ReasonBody = z.object({ reason }).strict();
const GrantBody = z.object({ quiz_id: uuid, reason }).strict();
const ResetBody = z.object({ lesson_id: uuid, reason }).strict();

// §13.12 Academy administration. Content: `academy:manage`; enrollments: `academy:enrollment`; certificates: `academy:certificate`.
@Controller('admin/academy')
export class AdminAcademyController {
  constructor(private readonly admin: AcademyAdminService, private readonly actions: AdminActionsService, private readonly files: FilesService) {}

  @Get('courses') @Staff('academy:manage')
  courses() { return this.admin.courses(); }

  @Post('courses') @Staff('academy:manage')
  create(@Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) { return this.admin.createCourse(auth.userId, parseBody(CourseBody, body), req); }

  @Post('courses/:id/publish') @Staff('academy:manage') @HttpCode(200)
  publish(@Param('id', ParseUUIDPipe) id: string, @Req() req: AppRequest) { return this.admin.setStatus(id, 'published', req); }

  @Post('courses/:id/archive') @Staff('academy:manage') @HttpCode(200)
  archive(@Param('id', ParseUUIDPipe) id: string, @Req() req: AppRequest) { return this.admin.setStatus(id, 'archived', req); }

  @Post('courses/:id/modules') @Staff('academy:manage')
  module(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: AppRequest) { return this.admin.addModule(id, parseBody(ModuleBody, body).title, req); }

  @Post('modules/:id/lessons') @Staff('academy:manage')
  lesson(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: AppRequest) { return this.admin.addLesson(id, parseBody(LessonBody, body), req); }

  @Post('courses/:id/quizzes') @Staff('academy:manage')
  quiz(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: AppRequest) { return this.admin.addQuiz(id, parseBody(QuizBody, body), req); }

  @Post('quizzes/:id/questions') @Staff('academy:manage')
  question(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: AppRequest) { return this.admin.addQuestion(id, parseBody(QuestionBody, body), req); }

  @Post('questions/:id/deactivate') @Staff('academy:manage') @HttpCode(200)
  deactivate(@Param('id', ParseUUIDPipe) id: string, @Req() req: AppRequest) { return this.admin.deactivateQuestion(id, req); }

  // Authoring (DEC-RB-AUTH-1): edit, reorder, replace, reactivate, unpublish.
  @Get('courses/:id') @Staff('academy:manage')
  detail(@Param('id', ParseUUIDPipe) id: string) { return this.admin.courseDetail(id); }

  @Patch('courses/:id') @Staff('academy:manage')
  editCourse(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: AppRequest) { return this.admin.updateCourse(id, parseBody(CourseEdit, body), req); }

  @Post('courses/:id/unpublish') @Staff('academy:manage') @HttpCode(200)
  unpublish(@Param('id', ParseUUIDPipe) id: string, @Req() req: AppRequest) { return this.admin.unpublish(id, req); }

  @Patch('modules/:id') @Staff('academy:manage')
  editModule(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: AppRequest) { return this.admin.renameModule(id, parseBody(ModuleBody, body).title, req); }

  @Post('modules/:id/move') @Staff('academy:manage') @HttpCode(200)
  moveModule(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: AppRequest) { return this.admin.moveModule(id, parseBody(MoveBody, body).direction, req); }

  @Patch('lessons/:id') @Staff('academy:manage')
  editLesson(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: AppRequest) { return this.admin.updateLesson(id, parseBody(LessonEdit, body), req); }

  @Post('lessons/:id/move') @Staff('academy:manage') @HttpCode(200)
  moveLesson(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: AppRequest) { return this.admin.moveLesson(id, parseBody(MoveBody, body).direction, req); }

  @Patch('quizzes/:id') @Staff('academy:manage')
  editQuiz(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: AppRequest) { return this.admin.updateQuiz(id, parseBody(QuizEdit, body), req); }

  @Patch('questions/:id') @Staff('academy:manage')
  editQuestion(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: AppRequest) { return this.admin.updateQuestion(id, parseBody(QuestionBody, body), req); }

  @Post('questions/:id/replace') @Staff('academy:manage')
  replaceQuestion(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: AppRequest) { return this.admin.replaceQuestion(id, parseBody(QuestionBody, body), req); }

  @Post('questions/:id/reactivate') @Staff('academy:manage') @HttpCode(200)
  reactivate(@Param('id', ParseUUIDPipe) id: string, @Req() req: AppRequest) { return this.admin.reactivateQuestion(id, req); }

  @Post('content/upload-url') @Staff('academy:manage')
  upload(@Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) { return this.files.academyUploadUrl(auth.userId, parseBody(UploadBody, body), req); }

  @Post('content/:fileId/complete') @Staff('academy:manage') @HttpCode(200)
  complete(@Param('fileId', ParseUUIDPipe) id: string, @Auth() auth: AuthContext, @Req() req: AppRequest) { return this.files.academyComplete(id, auth.userId, req); }

  @Post('courses/:id/price') @Staff('academy:manage') @HttpCode(202)
  price(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const b = parseBody(PriceBody, body);
    return this.actions.propose('academy.price_change', { course_id: id, price_paise: b.price_paise }, b.reason, auth.userId, req);
  }

  @Post('terms-versions') @Staff('academy:manage') @HttpCode(202)
  terms(@Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const { reason: r, ...p } = parseBody(TermsBody, body);
    return this.actions.propose('academy.terms_version', p, r, auth.userId, req);
  }

  @Get('enrollments') @Staff('academy:enrollment')
  enrollments(@Query('course_id') courseId?: string) {
    if (courseId && !uuid.safeParse(courseId).success) throw Errors.validation();
    return this.admin.enrollments(courseId);
  }

  @Post('enrollments/:id/suspend') @Staff('academy:enrollment') @HttpCode(200)
  suspend(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: AppRequest) { return this.admin.suspend(id, parseBody(ReasonBody, body).reason, req); }

  @Post('enrollments/:id/reinstate') @Staff('academy:enrollment') @HttpCode(200)
  reinstate(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: AppRequest) { return this.admin.reinstate(id, parseBody(ReasonBody, body).reason, req); }

  @Post('enrollments/:id/revoke') @Staff('academy:enrollment') @HttpCode(202)
  revoke(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.actions.propose('academy.enrollment_revoke', { enrollment_id: id }, parseBody(ReasonBody, body).reason, auth.userId, req);
  }

  @Post('enrollments/:id/extra-attempt') @Staff('academy:enrollment') @HttpCode(201)
  grant(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    const b = parseBody(GrantBody, body);
    return this.admin.grantAttempt(auth.userId, id, b.quiz_id, b.reason, req);
  }

  @Post('enrollments/:id/reset-progress') @Staff('academy:enrollment') @HttpCode(200)
  reset(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(ResetBody, body);
    return this.admin.resetProgress(id, b.lesson_id, b.reason, req);
  }

  @Get('certificates') @Staff('academy:certificate')
  certificates(@Query('code') code?: string) { return this.admin.certificates(code?.toUpperCase()); }

  @Post('certificates/:id/suspend') @Staff('academy:certificate') @HttpCode(200)
  certSuspend(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: AppRequest) { return this.admin.certificateSuspend(id, parseBody(ReasonBody, body).reason, req); }

  @Post('certificates/:id/reinstate') @Staff('academy:certificate') @HttpCode(200)
  certReinstate(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: AppRequest) { return this.admin.certificateReinstate(id, parseBody(ReasonBody, body).reason, req); }

  @Post('certificates/:enrollmentId/revoke') @Staff('academy:certificate') @HttpCode(202)
  certRevoke(@Param('enrollmentId', ParseUUIDPipe) id: string, @Body() body: unknown, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.actions.propose('academy.certificate_revoke', { enrollment_id: id }, parseBody(ReasonBody, body).reason, auth.userId, req);
  }
}
