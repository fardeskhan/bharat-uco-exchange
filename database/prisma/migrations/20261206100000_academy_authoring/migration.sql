-- Release B: Academy authoring (v3.2 §8.1, §8.4, §17 "Academy: courses"). Course, module, lesson, assessment and question editing,
-- ordering and publication controls. Additive. The database keeps assessment integrity even if a service check is missed:
--   * a question that has been served in any attempt is never changed in place (attempts are scored against the question's key,
--     §8.4 server-side scoring); it is replaced, and the replacement records what it replaces;
--   * an assessment's shape (questions per attempt, time limit, final flag, course) is fixed once any attempt exists;
--   * content rows are never deleted by the application (an archived course keeps the outline its certificates refer to).

ALTER TABLE academy_questions ADD COLUMN replaces_question_id UUID REFERENCES academy_questions(id);
ALTER TABLE academy_questions ADD COLUMN updated_at TIMESTAMPTZ;
ALTER TABLE academy_questions ADD CONSTRAINT academy_questions_not_self CHECK (replaces_question_id IS DISTINCT FROM id);
CREATE UNIQUE INDEX academy_questions_replaced_once ON academy_questions (replaces_question_id); -- NULLs are distinct: only real replacements count
ALTER TABLE academy_modules ADD COLUMN updated_at TIMESTAMPTZ;
ALTER TABLE academy_lessons ADD COLUMN updated_at TIMESTAMPTZ;
ALTER TABLE academy_quizzes ADD COLUMN updated_at TIMESTAMPTZ;

CREATE FUNCTION ucoex_academy_questions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'ucoex_app' THEN RETURN COALESCE(NEW, OLD); END IF;
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACADEMY_GUARD: questions are deactivated, never deleted' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF NEW.replaces_question_id IS DISTINCT FROM OLD.replaces_question_id THEN
    RAISE EXCEPTION 'ACADEMY_GUARD: what a question replaces is fixed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.stem IS DISTINCT FROM OLD.stem OR NEW.options IS DISTINCT FROM OLD.options OR NEW.correct_option_ids IS DISTINCT FROM OLD.correct_option_ids
      OR NEW.quiz_id IS DISTINCT FROM OLD.quiz_id)
     AND EXISTS (SELECT 1 FROM academy_quiz_attempts a WHERE a.quiz_id = OLD.quiz_id
                 AND a.questions_snapshot -> 'questions' @> jsonb_build_array(jsonb_build_object('id', OLD.id::text))) THEN
    RAISE EXCEPTION 'ACADEMY_GUARD: a question served in an attempt is never changed; replace it' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER academy_questions_guard BEFORE UPDATE OR DELETE ON academy_questions FOR EACH ROW EXECUTE FUNCTION ucoex_academy_questions_guard();

CREATE FUNCTION ucoex_academy_quizzes_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'ucoex_app' THEN RETURN COALESCE(NEW, OLD); END IF;
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACADEMY_GUARD: assessments are never deleted' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF (NEW.questions_per_attempt IS DISTINCT FROM OLD.questions_per_attempt OR NEW.time_limit_min IS DISTINCT FROM OLD.time_limit_min
      OR NEW.is_final IS DISTINCT FROM OLD.is_final OR NEW.course_id IS DISTINCT FROM OLD.course_id)
     AND EXISTS (SELECT 1 FROM academy_quiz_attempts a WHERE a.quiz_id = OLD.id) THEN
    RAISE EXCEPTION 'ACADEMY_GUARD: an assessment with attempts keeps its shape' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER academy_quizzes_guard BEFORE UPDATE OR DELETE ON academy_quizzes FOR EACH ROW EXECUTE FUNCTION ucoex_academy_quizzes_guard();

CREATE FUNCTION ucoex_academy_content_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'ucoex_app' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'ACADEMY_GUARD: course content is never deleted' USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER academy_modules_no_delete BEFORE DELETE ON academy_modules FOR EACH ROW EXECUTE FUNCTION ucoex_academy_content_no_delete();
CREATE TRIGGER academy_lessons_no_delete BEFORE DELETE ON academy_lessons FOR EACH ROW EXECUTE FUNCTION ucoex_academy_content_no_delete();

SELECT ucoex_apply_grants();
