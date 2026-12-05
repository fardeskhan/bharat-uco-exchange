-- Release B: Bharat UCO Academy (v3.2 §8, §11.4–11.9, §11.17, §12 Academy and course payments, §13.4). Additive. Synthetic data only.
-- Course payments are Category A (COSMY revenue) and never touch commission or deal settlement (§7.1). Checkout is fail closed:
-- refused unless the current terms and refund-policy versions are counsel-approved (G3-L1) and a gateway is configured (B21).

-- ───── catalogue and terms ─────
CREATE TABLE academy_courses (
  id                UUID PRIMARY KEY,
  slug              TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{2,79}$'),
  title             TEXT NOT NULL CHECK (length(title) BETWEEN 3 AND 200),
  summary           TEXT NOT NULL DEFAULT '',
  syllabus          TEXT NOT NULL DEFAULT '',
  duration_hours    NUMERIC(6,1),
  price_paise       BIGINT NOT NULL CHECK (price_paise >= 0),
  gst_mode          TEXT NOT NULL DEFAULT 'inclusive' CHECK (gst_mode IN ('inclusive', 'exclusive', 'exempt')),
  price_version     INT NOT NULL DEFAULT 1 CHECK (price_version >= 1),
  status            TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  pass_mark_pct     INT CHECK (pass_mark_pct BETWEEN 1 AND 100),
  max_attempts      INT CHECK (max_attempts BETWEEN 1 AND 20),
  cooldown_hours    INT CHECK (cooldown_hours BETWEEN 0 AND 720),
  created_by        UUID NOT NULL REFERENCES users(id),
  published_at      TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ
);

CREATE TABLE academy_terms_versions (
  id                  UUID PRIMARY KEY,
  course_id           UUID REFERENCES academy_courses(id),
  kind                TEXT NOT NULL CHECK (kind IN ('course_terms', 'refund_policy')),
  version             INT NOT NULL CHECK (version >= 1),
  body                TEXT NOT NULL CHECK (length(body) >= 20),
  counsel_approved_at TIMESTAMPTZ,
  counsel_ref         TEXT,
  admin_action_id     UUID REFERENCES admin_actions(id),
  effective_from      TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by          UUID NOT NULL REFERENCES users(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT academy_terms_versions_counsel_check CHECK ((counsel_approved_at IS NULL) = (counsel_ref IS NULL))
);
CREATE UNIQUE INDEX academy_terms_versions_key ON academy_terms_versions (kind, COALESCE(course_id, '00000000-0000-0000-0000-000000000000'::uuid), version);
SELECT ucoex_make_append_only('academy_terms_versions');

CREATE TABLE academy_course_price_history (
  id            UUID PRIMARY KEY,
  course_id     UUID NOT NULL REFERENCES academy_courses(id),
  price_paise   BIGINT NOT NULL CHECK (price_paise >= 0),
  price_version INT NOT NULL,
  maker_id      UUID NOT NULL REFERENCES users(id),
  checker_id    UUID REFERENCES users(id),
  admin_action_id UUID REFERENCES admin_actions(id),
  effective_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT academy_price_history_version_key UNIQUE (course_id, price_version)
);
SELECT ucoex_make_append_only('academy_course_price_history');

-- Price and the published state are written only through the services: the app role may not change price_paise or price_version
-- except together with a price-history row of the same version (maker-checker, §8.4 "Course fee changes").
CREATE FUNCTION ucoex_academy_courses_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'ucoex_app' THEN RETURN COALESCE(NEW, OLD); END IF;
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACADEMY_GUARD: courses are archived, never deleted' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF TG_OP = 'UPDATE' AND (NEW.price_paise IS DISTINCT FROM OLD.price_paise OR NEW.price_version IS DISTINCT FROM OLD.price_version) THEN
    IF NEW.price_version <> OLD.price_version + 1 OR NOT EXISTS (SELECT 1 FROM academy_course_price_history h
        WHERE h.course_id = NEW.id AND h.price_version = NEW.price_version AND h.price_paise = NEW.price_paise AND h.admin_action_id IS NOT NULL) THEN
      RAISE EXCEPTION 'ACADEMY_GUARD: a price changes only with its approved price-history version' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER academy_courses_guard BEFORE UPDATE OR DELETE ON academy_courses FOR EACH ROW EXECUTE FUNCTION ucoex_academy_courses_guard();

-- ───── content ─────
CREATE TABLE academy_modules (
  id         UUID PRIMARY KEY,
  course_id  UUID NOT NULL REFERENCES academy_courses(id),
  position   INT NOT NULL CHECK (position >= 1),
  title      TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT academy_modules_position_key UNIQUE (course_id, position)
);

CREATE TABLE academy_lessons (
  id             UUID PRIMARY KEY,
  module_id      UUID NOT NULL REFERENCES academy_modules(id),
  position       INT NOT NULL CHECK (position >= 1),
  title          TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  type           TEXT NOT NULL CHECK (type IN ('text', 'pdf', 'video')),
  body_sanitized TEXT,
  file_id        UUID REFERENCES files(id),
  video_ref      TEXT,
  est_minutes    INT NOT NULL DEFAULT 5 CHECK (est_minutes BETWEEN 1 AND 600),
  required       BOOLEAN NOT NULL DEFAULT true,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT academy_lessons_position_key UNIQUE (module_id, position),
  CONSTRAINT academy_lessons_content_check CHECK ((type = 'text' AND body_sanitized IS NOT NULL) OR (type IN ('pdf', 'video') AND file_id IS NOT NULL))
);

CREATE TABLE academy_quizzes (
  id                    UUID PRIMARY KEY,
  course_id             UUID NOT NULL REFERENCES academy_courses(id),
  module_id             UUID REFERENCES academy_modules(id),
  lesson_id             UUID REFERENCES academy_lessons(id),
  title                 TEXT NOT NULL,
  is_final              BOOLEAN NOT NULL DEFAULT false,
  questions_per_attempt INT NOT NULL CHECK (questions_per_attempt BETWEEN 1 AND 100),
  time_limit_min        INT NOT NULL DEFAULT 30 CHECK (time_limit_min BETWEEN 1 AND 300),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX academy_quizzes_one_final ON academy_quizzes (course_id) WHERE is_final;

-- correct_option_ids is never serialized to clients (§8.4); the API maps questions through an allow-list and a test asserts it.
CREATE TABLE academy_questions (
  id                 UUID PRIMARY KEY,
  quiz_id            UUID NOT NULL REFERENCES academy_quizzes(id),
  stem               TEXT NOT NULL CHECK (length(stem) BETWEEN 3 AND 2000),
  options            JSONB NOT NULL CHECK (jsonb_typeof(options) = 'array' AND jsonb_array_length(options) BETWEEN 2 AND 8),
  correct_option_ids TEXT[] NOT NULL CHECK (cardinality(correct_option_ids) >= 1),
  active             BOOLEAN NOT NULL DEFAULT true,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX academy_questions_quiz_idx ON academy_questions (quiz_id, active);

-- ───── enrollments, progress, attempts, certificates ─────
CREATE TABLE academy_enrollments (
  id                         UUID PRIMARY KEY,
  user_id                    UUID NOT NULL REFERENCES users(id),
  course_id                  UUID NOT NULL REFERENCES academy_courses(id),
  status                     TEXT NOT NULL DEFAULT 'pending_payment'
                               CHECK (status IN ('pending_payment', 'active', 'completed', 'suspended', 'revoked', 'refunded', 'cancelled')),
  status_before_suspension   TEXT CHECK (status_before_suspension IN ('active', 'completed')),
  price_paise_snapshot       BIGINT NOT NULL CHECK (price_paise_snapshot >= 0),
  price_version              INT NOT NULL,
  course_terms_version_id    UUID NOT NULL REFERENCES academy_terms_versions(id),
  refund_policy_version_id   UUID NOT NULL REFERENCES academy_terms_versions(id),
  terms_accepted_at          TIMESTAMPTZ NOT NULL,
  activated_at               TIMESTAMPTZ,
  first_accessed_at          TIMESTAMPTZ,
  completed_at               TIMESTAMPTZ,
  suspended_at               TIMESTAMPTZ,
  suspension_reason          TEXT,
  revoked_at                 TIMESTAMPTZ,
  revocation_admin_action_id UUID REFERENCES admin_actions(id),
  refunded_at                TIMESTAMPTZ,
  cancelled_at               TIMESTAMPTZ,
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                 TIMESTAMPTZ,
  CONSTRAINT academy_enrollments_suspension_check CHECK (status <> 'suspended' OR status_before_suspension IS NOT NULL),
  CONSTRAINT academy_enrollments_revoked_check CHECK (status <> 'revoked' OR revocation_admin_action_id IS NOT NULL)
);
CREATE UNIQUE INDEX academy_enrollments_one_live ON academy_enrollments (user_id, course_id) WHERE status NOT IN ('cancelled', 'refunded', 'revoked');

-- §11.6: the app role may make only these status changes; first_accessed_at is set once.
CREATE FUNCTION ucoex_academy_enrollments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'ucoex_app' THEN RETURN COALESCE(NEW, OLD); END IF;
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'ACADEMY_GUARD: enrollments are never deleted' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.course_id IS DISTINCT FROM OLD.course_id
     OR NEW.price_paise_snapshot IS DISTINCT FROM OLD.price_paise_snapshot OR NEW.price_version IS DISTINCT FROM OLD.price_version
     OR NEW.course_terms_version_id IS DISTINCT FROM OLD.course_terms_version_id OR NEW.refund_policy_version_id IS DISTINCT FROM OLD.refund_policy_version_id
     OR (OLD.first_accessed_at IS NOT NULL AND NEW.first_accessed_at IS DISTINCT FROM OLD.first_accessed_at) THEN
    RAISE EXCEPTION 'ACADEMY_GUARD: the enrollment snapshot and first access are fixed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status, NEW.status) IN (
      ('pending_payment', 'active'), ('pending_payment', 'cancelled'), ('active', 'completed'),
      ('active', 'suspended'), ('completed', 'suspended'), ('suspended', 'active'), ('suspended', 'completed'),
      ('active', 'refunded'), ('completed', 'refunded'), ('suspended', 'refunded'),
      ('active', 'revoked'), ('completed', 'revoked'), ('suspended', 'revoked')) THEN
    RAISE EXCEPTION 'ENROLLMENT_TRANSITION_INVALID: % -> %', OLD.status, NEW.status USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER academy_enrollments_guard BEFORE UPDATE OR DELETE ON academy_enrollments FOR EACH ROW EXECUTE FUNCTION ucoex_academy_enrollments_guard();

CREATE TABLE academy_lesson_progress (
  id                UUID PRIMARY KEY,
  enrollment_id     UUID NOT NULL REFERENCES academy_enrollments(id),
  lesson_id         UUID NOT NULL REFERENCES academy_lessons(id),
  first_opened_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_heartbeat_at TIMESTAMPTZ,
  video_seconds     INT NOT NULL DEFAULT 0 CHECK (video_seconds >= 0),
  completed_at      TIMESTAMPTZ,
  reset_at          TIMESTAMPTZ,
  CONSTRAINT academy_lesson_progress_key UNIQUE (enrollment_id, lesson_id)
);

CREATE TABLE academy_quiz_attempts (
  id                 UUID PRIMARY KEY,
  enrollment_id      UUID NOT NULL REFERENCES academy_enrollments(id),
  quiz_id            UUID NOT NULL REFERENCES academy_quizzes(id),
  attempt_no         INT NOT NULL CHECK (attempt_no >= 1),
  questions_snapshot JSONB NOT NULL,
  answers            JSONB,
  status             TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'submitted', 'expired')),
  started_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  deadline_at        TIMESTAMPTZ NOT NULL,
  submitted_at       TIMESTAMPTZ,
  score_pct          NUMERIC(5,2),
  passed             BOOLEAN,
  extra_granted      BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT academy_quiz_attempts_key UNIQUE (enrollment_id, quiz_id, attempt_no),
  CONSTRAINT academy_quiz_attempts_scored_check CHECK ((status = 'in_progress') = (score_pct IS NULL))
);

-- §11.8: an attempt is immutable once scored.
CREATE FUNCTION ucoex_academy_attempts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'APPEND_ONLY: attempts are never deleted' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF OLD.status <> 'in_progress' THEN RAISE EXCEPTION 'ATTEMPT_GUARD: a scored attempt is immutable' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF NEW.questions_snapshot IS DISTINCT FROM OLD.questions_snapshot OR NEW.deadline_at IS DISTINCT FROM OLD.deadline_at
     OR NEW.attempt_no IS DISTINCT FROM OLD.attempt_no OR NEW.enrollment_id IS DISTINCT FROM OLD.enrollment_id THEN
    RAISE EXCEPTION 'ATTEMPT_GUARD: the served questions and the deadline are fixed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER academy_quiz_attempts_guard BEFORE UPDATE OR DELETE ON academy_quiz_attempts FOR EACH ROW EXECUTE FUNCTION ucoex_academy_attempts_guard();

CREATE TABLE academy_attempt_grants (
  id            UUID PRIMARY KEY,
  enrollment_id UUID NOT NULL REFERENCES academy_enrollments(id),
  quiz_id       UUID NOT NULL REFERENCES academy_quizzes(id),
  granted_by    UUID NOT NULL REFERENCES users(id),
  reason        TEXT NOT NULL CHECK (length(reason) >= 5),
  used_attempt_id UUID REFERENCES academy_quiz_attempts(id),
  at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE academy_certificates (
  id                         UUID PRIMARY KEY,
  enrollment_id              UUID NOT NULL UNIQUE REFERENCES academy_enrollments(id),
  user_id                    UUID NOT NULL REFERENCES users(id),
  verification_code          TEXT NOT NULL UNIQUE CHECK (verification_code ~ '^[0-9A-HJKMNP-TV-Z]{16}$'),
  holder_name_snapshot       TEXT NOT NULL,
  course_title_snapshot      TEXT NOT NULL,
  issued_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  pdf_sha256                 TEXT NOT NULL CHECK (pdf_sha256 ~ '^[0-9a-f]{64}$'),
  status                     TEXT NOT NULL DEFAULT 'valid' CHECK (status IN ('valid', 'suspended', 'revoked')),
  status_before_suspension   TEXT CHECK (status_before_suspension IN ('valid')),
  suspended_at               TIMESTAMPTZ,
  revoked_at                 TIMESTAMPTZ,
  revoke_reason              TEXT,
  refund_id                  UUID,
  payment_dispute_ref        TEXT,
  revocation_admin_action_id UUID REFERENCES admin_actions(id),
  CONSTRAINT academy_certificates_revoked_check CHECK (status <> 'revoked' OR refund_id IS NOT NULL OR payment_dispute_ref IS NOT NULL OR revocation_admin_action_id IS NOT NULL)
);

-- §8.2: issued only by the system rule; the app role cannot change who, what, when or the PDF hash, nor delete one.
CREATE FUNCTION ucoex_academy_certificates_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'APPEND_ONLY: certificates are never deleted' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF NEW.enrollment_id IS DISTINCT FROM OLD.enrollment_id OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.verification_code IS DISTINCT FROM OLD.verification_code
     OR NEW.holder_name_snapshot IS DISTINCT FROM OLD.holder_name_snapshot OR NEW.course_title_snapshot IS DISTINCT FROM OLD.course_title_snapshot
     OR NEW.issued_at IS DISTINCT FROM OLD.issued_at OR NEW.pdf_sha256 IS DISTINCT FROM OLD.pdf_sha256 THEN
    RAISE EXCEPTION 'CERTIFICATE_GUARD: an issued certificate is fixed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status = 'revoked' THEN RAISE EXCEPTION 'CERTIFICATE_GUARD: revoked is terminal' USING ERRCODE = 'insufficient_privilege'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER academy_certificates_guard BEFORE UPDATE OR DELETE ON academy_certificates FOR EACH ROW EXECUTE FUNCTION ucoex_academy_certificates_guard();

-- ───── course payments (Category A; Release B increment 2 uses these) ─────
CREATE TABLE course_payment_orders (
  id               UUID PRIMARY KEY,
  enrollment_id    UUID NOT NULL REFERENCES academy_enrollments(id),
  amount_paise     BIGINT NOT NULL CHECK (amount_paise > 0),
  currency         TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  price_version    INT NOT NULL,
  gateway          TEXT NOT NULL CHECK (gateway IN ('razorpay', 'capture')),
  gateway_account  TEXT NOT NULL DEFAULT 'academy' CHECK (gateway_account = 'academy'),
  gateway_order_id TEXT UNIQUE,
  receipt          TEXT NOT NULL,
  purpose          TEXT NOT NULL DEFAULT 'academy' CHECK (purpose = 'academy'),
  status           TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'attempted', 'paid', 'failed', 'expired', 'mismatch_review')),
  idempotency_key  TEXT,
  created_by       UUID NOT NULL REFERENCES users(id),
  expires_at       TIMESTAMPTZ NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ
);
CREATE UNIQUE INDEX course_payment_orders_one_open ON course_payment_orders (enrollment_id) WHERE status IN ('created', 'attempted');

CREATE TABLE course_payment_transactions (
  id                    UUID PRIMARY KEY,
  order_id              UUID NOT NULL REFERENCES course_payment_orders(id),
  enrollment_id         UUID NOT NULL REFERENCES academy_enrollments(id),
  gateway_payment_id    TEXT NOT NULL UNIQUE,
  amount_paise          BIGINT NOT NULL CHECK (amount_paise > 0),
  currency              TEXT NOT NULL,
  method                TEXT,
  status                TEXT NOT NULL CHECK (status IN ('authorized', 'captured', 'failed', 'partially_refunded', 'refunded', 'disputed')),
  status_before_dispute TEXT CHECK (status_before_dispute IN ('captured', 'partially_refunded')),
  refunded_amount_paise BIGINT NOT NULL DEFAULT 0,
  is_duplicate          BOOLEAN NOT NULL DEFAULT false,
  dispute_after_refund  BOOLEAN NOT NULL DEFAULT false,
  payment_dispute_ref   TEXT,
  gateway_fee_paise     BIGINT,
  gateway_tax_paise     BIGINT,
  captured_at           TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ,
  CONSTRAINT course_payment_transactions_refund_check CHECK (refunded_amount_paise BETWEEN 0 AND amount_paise)
);

CREATE TABLE course_payment_status_events (
  id               UUID PRIMARY KEY,
  subject          TEXT NOT NULL CHECK (subject IN ('order', 'transaction', 'refund')),
  subject_id       UUID NOT NULL,
  from_status      TEXT,
  to_status        TEXT NOT NULL,
  source           TEXT NOT NULL CHECK (source IN ('checkout', 'verify_endpoint', 'webhook', 'reconcile', 'admin', 'job')),
  gateway_event_id TEXT,
  admin_action_id  UUID REFERENCES admin_actions(id),
  at               TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX course_payment_status_events_subject_idx ON course_payment_status_events (subject, subject_id, at);
SELECT ucoex_make_append_only('course_payment_status_events');

CREATE TABLE course_payment_refunds (
  id                     UUID PRIMARY KEY,
  transaction_id         UUID NOT NULL REFERENCES course_payment_transactions(id),
  kind                   TEXT NOT NULL CHECK (kind IN ('full', 'partial')),
  amount_paise           BIGINT NOT NULL CHECK (amount_paise > 0),
  deduction_paise        BIGINT NOT NULL DEFAULT 0 CHECK (deduction_paise >= 0),
  deduction_reason       TEXT,
  reason_code            TEXT NOT NULL,
  note                   TEXT,
  requested_by           UUID NOT NULL REFERENCES users(id),
  admin_action_id        UUID REFERENCES admin_actions(id),
  approved_by            UUID REFERENCES users(id),
  gateway_refund_id      TEXT UNIQUE,
  status                 TEXT NOT NULL DEFAULT 'requested'
                           CHECK (status IN ('requested', 'approved', 'rejected', 'processing', 'processed', 'failed', 'cancelled')),
  processing_at          TIMESTAMPTZ,
  processed_at           TIMESTAMPTZ,
  failure_reason         TEXT,
  cancel_admin_action_id UUID REFERENCES admin_actions(id),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT course_payment_refunds_approver_check CHECK (approved_by IS NULL OR approved_by <> requested_by),
  CONSTRAINT course_payment_refunds_deduction_check CHECK (deduction_paise = 0 OR (deduction_reason IS NOT NULL AND kind = 'full'))
);
CREATE INDEX course_payment_refunds_txn_idx ON course_payment_refunds (transaction_id);

ALTER TABLE academy_certificates ADD CONSTRAINT academy_certificates_refund_fkey FOREIGN KEY (refund_id) REFERENCES course_payment_refunds(id);

CREATE TABLE gateway_webhook_events (
  id              UUID PRIMARY KEY,
  gateway         TEXT NOT NULL,
  gateway_account TEXT NOT NULL,
  event_id        TEXT NOT NULL,
  event_type      TEXT NOT NULL,
  signature_valid BOOLEAN NOT NULL,
  purpose_tag     TEXT,
  payload         JSONB NOT NULL,
  received_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at    TIMESTAMPTZ,
  process_status  TEXT NOT NULL DEFAULT 'received' CHECK (process_status IN ('received', 'processed', 'ignored', 'failed')),
  error           TEXT,
  CONSTRAINT gateway_webhook_events_key UNIQUE (gateway, event_id)
);

-- Only the processing columns of a stored event may change (§12 "processing columns updatable").
CREATE FUNCTION ucoex_gateway_webhook_events_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'APPEND_ONLY: webhook events are never deleted' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF NEW.gateway IS DISTINCT FROM OLD.gateway OR NEW.event_id IS DISTINCT FROM OLD.event_id OR NEW.event_type IS DISTINCT FROM OLD.event_type
     OR NEW.signature_valid IS DISTINCT FROM OLD.signature_valid OR NEW.payload IS DISTINCT FROM OLD.payload OR NEW.received_at IS DISTINCT FROM OLD.received_at
     OR NEW.purpose_tag IS DISTINCT FROM OLD.purpose_tag OR NEW.gateway_account IS DISTINCT FROM OLD.gateway_account THEN
    RAISE EXCEPTION 'WEBHOOK_GUARD: only processing columns change' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER gateway_webhook_events_guard BEFORE UPDATE OR DELETE ON gateway_webhook_events FOR EACH ROW EXECUTE FUNCTION ucoex_gateway_webhook_events_guard();

-- §8.3 / §11.3: the aggregator application's certificate basis (column since M1) now references a real certificate (Release B path).
ALTER TABLE aggregator_applications ADD CONSTRAINT aggregator_applications_certificate_fkey FOREIGN KEY (certificate_id) REFERENCES academy_certificates(id);

SELECT ucoex_apply_grants();
