-- M5 commission finance (v3.2 §9.8–9.12, §11.15, §11.16, §11.20, §12 "Commission (Category C)").
-- Invoices and lines, coverage and its releases, credit notes, write-offs, payments and allocations, credit refunds; the full
-- commission_post_entry() (every §9.8 entry type) and commission_obligation_transition() (§11.15). The ledger stays the source of
-- truth: it is written only by commission_post_entry(); obligation balances and status only by these SECURITY DEFINER functions.

-- ───── B26: the invoicing entity is COSMY input (CORP-01) + CA validation. Seeded EMPTY: issuing an invoice fails closed. ─────
INSERT INTO system_settings_versions (id, key, version, value, effective_from, reason)
VALUES (gen_random_uuid(), 'commission_invoicing_entity', 1, 'null'::jsonb, TIMESTAMPTZ '2026-01-01 00:00:00+00',
        'Seed: B26 BLOCKED pending formal COSMY approval — COSMY Group input (CORP-01) and CA validation. Invoices cannot be issued until COSMY Group sets the entity (legal_name, gstin, pan, state, address)');
INSERT INTO system_settings (key, value, current_version, updated_at)
VALUES ('commission_invoicing_entity', 'null'::jsonb, 1, now());

-- ───── Invoices (§11.16) and the gapless number sequence per financial year ─────
CREATE TABLE commission_invoice_counters (
  fy      TEXT PRIMARY KEY CHECK (fy ~ '^[0-9]{4}-[0-9]{2}$'),
  last_no INTEGER NOT NULL CHECK (last_no >= 0)
);

CREATE TABLE commission_invoices (
  id                     UUID PRIMARY KEY,
  org_id                 UUID NOT NULL REFERENCES organizations(id),
  issuing_entity         JSONB,
  fy                     TEXT CHECK (fy IS NULL OR fy ~ '^[0-9]{4}-[0-9]{2}$'),
  invoice_no             INTEGER CHECK (invoice_no IS NULL OR invoice_no > 0),
  invoice_date           DATE,
  due_date               DATE,
  subtotal_paise         BIGINT NOT NULL DEFAULT 0,
  gst_paise              BIGINT NOT NULL DEFAULT 0,
  total_paise            BIGINT NOT NULL DEFAULT 0,
  currency               TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  status                 TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'discarded', 'issued', 'partially_paid', 'paid', 'cancelled')),
  supply_type            TEXT CHECK (supply_type IS NULL OR supply_type IN ('intra_state', 'inter_state')),
  external_ref           TEXT CHECK (external_ref IS NULL OR length(external_ref) BETWEEN 1 AND 100),
  pdf_file_id            UUID REFERENCES files(id),
  replaces_invoice_id    UUID REFERENCES commission_invoices(id),
  cancellation_ref       TEXT CHECK (cancellation_ref IS NULL OR length(cancellation_ref) BETWEEN 1 AND 100),
  cancel_admin_action_id UUID REFERENCES admin_actions(id),
  created_by             UUID NOT NULL REFERENCES users(id),
  issued_by              UUID REFERENCES users(id),
  issued_at              TIMESTAMPTZ,
  cancelled_at           TIMESTAMPTZ,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ,
  CONSTRAINT commission_invoices_number_uq UNIQUE (fy, invoice_no),
  CONSTRAINT commission_invoices_issued_fields CHECK (status IN ('draft', 'discarded') OR (fy IS NOT NULL AND invoice_no IS NOT NULL
    AND invoice_date IS NOT NULL AND due_date IS NOT NULL AND issued_by IS NOT NULL AND issued_at IS NOT NULL AND issuing_entity IS NOT NULL
    AND external_ref IS NOT NULL AND supply_type IS NOT NULL)),
  CONSTRAINT commission_invoices_cancel_fields CHECK (status <> 'cancelled' OR (cancel_admin_action_id IS NOT NULL AND cancellation_ref IS NOT NULL AND cancelled_at IS NOT NULL)),
  CONSTRAINT commission_invoices_total CHECK (total_paise = subtotal_paise + gst_paise)
);
CREATE INDEX commission_invoices_org_idx ON commission_invoices (org_id, status);

-- Issued invoices never change their identity, number, dates, entity or amounts (§11.16 "no editing after issue").
CREATE FUNCTION ucoex_commission_invoices_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'APPEND_ONLY: invoices are never deleted' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF OLD.status NOT IN ('draft') AND (NEW.org_id, NEW.fy, NEW.invoice_no, NEW.invoice_date, NEW.due_date, NEW.issuing_entity, NEW.subtotal_paise,
      NEW.gst_paise, NEW.total_paise, NEW.external_ref, NEW.supply_type, NEW.issued_by, NEW.issued_at, NEW.replaces_invoice_id, NEW.created_by)
      IS DISTINCT FROM (OLD.org_id, OLD.fy, OLD.invoice_no, OLD.invoice_date, OLD.due_date, OLD.issuing_entity, OLD.subtotal_paise,
      OLD.gst_paise, OLD.total_paise, OLD.external_ref, OLD.supply_type, OLD.issued_by, OLD.issued_at, OLD.replaces_invoice_id, OLD.created_by) THEN
    RAISE EXCEPTION 'INVOICE_GUARD: an issued invoice is never edited (§11.16)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status IN ('discarded', 'cancelled') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'INVOICE_GUARD: % is final', OLD.status USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER commission_invoices_guard BEFORE UPDATE OR DELETE ON commission_invoices FOR EACH ROW EXECUTE FUNCTION ucoex_commission_invoices_guard();

CREATE TABLE commission_invoice_lines (
  id            UUID PRIMARY KEY,
  invoice_id    UUID NOT NULL REFERENCES commission_invoices(id),
  obligation_id UUID NOT NULL REFERENCES commission_obligations(id),
  kind          TEXT NOT NULL CHECK (kind IN ('primary', 'supplementary')),
  amount_paise  BIGINT NOT NULL CHECK (amount_paise > 0),
  gst_paise     BIGINT NOT NULL CHECK (gst_paise >= 0),
  tax_treatment JSONB NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'released')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  released_at   TIMESTAMPTZ,
  CONSTRAINT commission_invoice_lines_release CHECK ((status = 'released') = (released_at IS NOT NULL))
);
-- §9.10: an obligation can be on only one active primary line (no duplicate invoices).
CREATE UNIQUE INDEX commission_invoice_lines_primary_uq ON commission_invoice_lines (obligation_id) WHERE status = 'active' AND kind = 'primary';
CREATE INDEX commission_invoice_lines_invoice_idx ON commission_invoice_lines (invoice_id);
-- Lines are released, never edited or deleted; and only external obligations are invoiced (§9.10 [v3.2] internal obligations).
CREATE FUNCTION ucoex_commission_invoice_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'APPEND_ONLY: invoice lines are released, never deleted' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM commission_obligations o WHERE o.id = NEW.obligation_id AND o.treatment = 'external') THEN
      RAISE EXCEPTION 'INTERNAL_OBLIGATION: internal obligations are never invoiced (§9.10)' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.invoice_id, NEW.obligation_id, NEW.kind, NEW.amount_paise, NEW.gst_paise, NEW.tax_treatment, NEW.created_at)
     IS DISTINCT FROM (OLD.invoice_id, OLD.obligation_id, OLD.kind, OLD.amount_paise, OLD.gst_paise, OLD.tax_treatment, OLD.created_at)
     OR (OLD.status = 'released' AND NEW.status <> 'released') THEN
    RAISE EXCEPTION 'LINE_GUARD: a line is only ever released' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER commission_invoice_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON commission_invoice_lines FOR EACH ROW EXECUTE FUNCTION ucoex_commission_invoice_lines_guard();

-- ───── Credit notes, write-offs (🔒 append-only) ─────
CREATE TABLE commission_credit_notes (
  id              UUID PRIMARY KEY,
  invoice_id      UUID NOT NULL REFERENCES commission_invoices(id),
  line_id         UUID NOT NULL REFERENCES commission_invoice_lines(id),
  amount_paise    BIGINT NOT NULL CHECK (amount_paise > 0),
  gst_paise       BIGINT NOT NULL CHECK (gst_paise >= 0),
  tax_treatment   JSONB NOT NULL,
  external_ref    TEXT NOT NULL CHECK (length(external_ref) BETWEEN 1 AND 100),
  reason          TEXT NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
  admin_action_id UUID REFERENCES admin_actions(id),
  issued_by       UUID NOT NULL REFERENCES users(id),
  issued_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX commission_credit_notes_line_idx ON commission_credit_notes (line_id);

CREATE TABLE commission_line_writeoffs (
  id                   UUID PRIMARY KEY,
  line_id              UUID NOT NULL REFERENCES commission_invoice_lines(id),
  kind                 TEXT NOT NULL CHECK (kind IN ('apply', 'reverse')),
  reverses_writeoff_id UUID UNIQUE REFERENCES commission_line_writeoffs(id),
  amount_paise         BIGINT NOT NULL CHECK (amount_paise >= 0),
  gst_paise            BIGINT NOT NULL CHECK (gst_paise >= 0),
  accounting_treatment TEXT NOT NULL CHECK (accounting_treatment IN ('bad_debt_expense', 'provision_utilised', 'other')),
  gst_treatment        TEXT NOT NULL CHECK (gst_treatment IN ('output_gst_retained', 'credit_note_issued', 'per_ca_note')),
  admin_action_id      UUID NOT NULL REFERENCES admin_actions(id),
  director_id          UUID REFERENCES users(id),
  at                   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT commission_line_writeoffs_kind CHECK ((kind = 'apply' AND reverses_writeoff_id IS NULL) OR (kind = 'reverse' AND reverses_writeoff_id IS NOT NULL)),
  CONSTRAINT commission_line_writeoffs_amount CHECK (amount_paise + gst_paise > 0)
);
CREATE INDEX commission_line_writeoffs_line_idx ON commission_line_writeoffs (line_id);

-- ───── Payments and allocations (§9.9) ─────
CREATE TABLE commission_payments (
  id                UUID PRIMARY KEY,
  payer_org_id      UUID NOT NULL REFERENCES organizations(id),
  amount_paise      BIGINT NOT NULL CHECK (amount_paise > 0),
  currency          TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  received_on       DATE NOT NULL,
  method            TEXT NOT NULL CHECK (method IN ('neft', 'rtgs', 'imps', 'upi', 'cheque', 'other_bank_transfer')),
  bank_reference    TEXT NOT NULL CHECK (length(bank_reference) BETWEEN 3 AND 64),
  evidence_file_id  UUID REFERENCES files(id),
  note              TEXT CHECK (note IS NULL OR length(note) <= 500),
  recorded_by       UUID NOT NULL REFERENCES users(id),
  verified_by       UUID REFERENCES users(id),
  verified_at       TIMESTAMPTZ,
  rejected_reason   TEXT CHECK (rejected_reason IS NULL OR length(rejected_reason) BETWEEN 5 AND 500),
  status            TEXT NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded', 'verified', 'rejected', 'reversed')),
  unallocated_paise BIGINT NOT NULL DEFAULT 0 CHECK (unallocated_paise >= 0 AND unallocated_paise <= amount_paise),
  reversed_at       TIMESTAMPTZ,
  reverse_admin_action_id UUID REFERENCES admin_actions(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ,
  -- §12: duplicate receipts are refused; the verifier is never the recorder (maker-checker, §5.4).
  CONSTRAINT commission_payments_dedupe UNIQUE (payer_org_id, bank_reference, received_on),
  CONSTRAINT commission_payments_verifier CHECK (verified_by IS NULL OR verified_by <> recorded_by),
  CONSTRAINT commission_payments_verified_fields CHECK (status = 'recorded' OR verified_by IS NOT NULL),
  CONSTRAINT commission_payments_rejected_fields CHECK (status <> 'rejected' OR rejected_reason IS NOT NULL),
  CONSTRAINT commission_payments_reversed_fields CHECK (status <> 'reversed' OR (reversed_at IS NOT NULL AND reverse_admin_action_id IS NOT NULL)),
  CONSTRAINT commission_payments_unverified_unallocated CHECK (status = 'verified' OR status = 'reversed' OR unallocated_paise = 0)
);
CREATE INDEX commission_payments_status_idx ON commission_payments (status, created_at);
CREATE INDEX commission_payments_payer_idx ON commission_payments (payer_org_id, received_on);
CREATE FUNCTION ucoex_commission_payments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'APPEND_ONLY: payments are never deleted' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF (NEW.payer_org_id, NEW.amount_paise, NEW.received_on, NEW.method, NEW.bank_reference, NEW.recorded_by, NEW.created_at)
     IS DISTINCT FROM (OLD.payer_org_id, OLD.amount_paise, OLD.received_on, OLD.method, OLD.bank_reference, OLD.recorded_by, OLD.created_at)
     OR (OLD.status IN ('rejected', 'reversed') AND NEW.status IS DISTINCT FROM OLD.status)
     OR (OLD.verified_by IS NOT NULL AND NEW.verified_by IS DISTINCT FROM OLD.verified_by) THEN
    RAISE EXCEPTION 'PAYMENT_GUARD: a payment record changes only its status and allocation cache' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER commission_payments_guard BEFORE UPDATE OR DELETE ON commission_payments FOR EACH ROW EXECUTE FUNCTION ucoex_commission_payments_guard();

CREATE TABLE commission_payment_allocations (
  id                     UUID PRIMARY KEY,
  payment_id             UUID NOT NULL REFERENCES commission_payments(id),
  invoice_id             UUID NOT NULL REFERENCES commission_invoices(id),
  line_id                UUID NOT NULL REFERENCES commission_invoice_lines(id),
  kind                   TEXT NOT NULL CHECK (kind IN ('apply', 'reverse')),
  amount_paise           BIGINT NOT NULL CHECK (amount_paise > 0),
  reverses_allocation_id UUID UNIQUE REFERENCES commission_payment_allocations(id),
  admin_action_id        UUID REFERENCES admin_actions(id),
  created_by             UUID NOT NULL REFERENCES users(id),
  at                     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT commission_payment_allocations_kind CHECK ((kind = 'apply' AND reverses_allocation_id IS NULL)
    OR (kind = 'reverse' AND reverses_allocation_id IS NOT NULL AND admin_action_id IS NOT NULL))
);
CREATE INDEX commission_payment_allocations_payment_idx ON commission_payment_allocations (payment_id);
CREATE INDEX commission_payment_allocations_line_idx ON commission_payment_allocations (line_id);

-- ───── Credit refunds (§11.20) ─────
CREATE TABLE commission_credit_refunds (
  id                          UUID PRIMARY KEY,
  obligation_id               UUID NOT NULL REFERENCES commission_obligations(id),
  line_id                     UUID NOT NULL REFERENCES commission_invoice_lines(id),
  payer_org_id                UUID NOT NULL REFERENCES organizations(id),
  amount_paise                BIGINT NOT NULL CHECK (amount_paise > 0),
  payee_bank_verification_ref TEXT NOT NULL CHECK (length(payee_bank_verification_ref) BETWEEN 3 AND 200),
  status                      TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'rejected', 'paid', 'failed', 'cancelled')),
  admin_action_id             UUID REFERENCES admin_actions(id),
  bank_reference              TEXT CHECK (bank_reference IS NULL OR length(bank_reference) BETWEEN 3 AND 64),
  paid_on                     DATE,
  failed_at                   TIMESTAMPTZ,
  failure_reason              TEXT CHECK (failure_reason IS NULL OR length(failure_reason) BETWEEN 5 AND 500),
  requested_by                UUID NOT NULL REFERENCES users(id),
  created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                  TIMESTAMPTZ,
  CONSTRAINT commission_credit_refunds_paid CHECK (status NOT IN ('paid', 'failed') OR (bank_reference IS NOT NULL AND paid_on IS NOT NULL)),
  CONSTRAINT commission_credit_refunds_failed CHECK (status <> 'failed' OR (failed_at IS NOT NULL AND failure_reason IS NOT NULL))
);
CREATE INDEX commission_credit_refunds_obligation_idx ON commission_credit_refunds (obligation_id, status);

-- ───── Coverage and releases (🔒, §9.8) ─────
CREATE TABLE commission_entry_coverage (
  id                      UUID PRIMARY KEY,
  entry_id                UUID NOT NULL REFERENCES commission_ledger(id),
  line_id                 UUID REFERENCES commission_invoice_lines(id),
  credit_note_id          UUID REFERENCES commission_credit_notes(id),
  writeoff_id             UUID REFERENCES commission_line_writeoffs(id),
  credit_refund_id        UUID REFERENCES commission_credit_refunds(id),
  invoice_cancellation_id UUID REFERENCES commission_invoices(id),
  at                      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT commission_entry_coverage_one_document CHECK (num_nonnulls(line_id, credit_note_id, writeoff_id, credit_refund_id, invoice_cancellation_id) = 1)
);
CREATE INDEX commission_entry_coverage_entry_idx ON commission_entry_coverage (entry_id);
CREATE INDEX commission_entry_coverage_line_idx ON commission_entry_coverage (line_id);

CREATE TABLE commission_coverage_releases (
  id              UUID PRIMARY KEY,
  coverage_id     UUID NOT NULL UNIQUE REFERENCES commission_entry_coverage(id),
  reason          TEXT NOT NULL CHECK (reason IN ('invoice_cancelled', 'draft_line_removed')),
  invoice_id      UUID NOT NULL REFERENCES commission_invoices(id),
  admin_action_id UUID REFERENCES admin_actions(id),
  at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- An entry has at most one ACTIVE coverage (a row without a release). Enforced at insert under the entry lock. SECURITY DEFINER
-- only so that the row lock on the ledger works: the app role keeps SELECT-only on commission_ledger.
CREATE FUNCTION ucoex_commission_coverage_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM commission_ledger WHERE id = NEW.entry_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM commission_entry_coverage c WHERE c.entry_id = NEW.entry_id
               AND NOT EXISTS (SELECT 1 FROM commission_coverage_releases r WHERE r.coverage_id = c.id)) THEN
    RAISE EXCEPTION 'ALREADY_COVERED: the entry already has an active covering document (§9.8)' USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER commission_entry_coverage_guard BEFORE INSERT ON commission_entry_coverage FOR EACH ROW EXECUTE FUNCTION ucoex_commission_coverage_guard();

SELECT ucoex_make_append_only('commission_credit_notes');
SELECT ucoex_make_append_only('commission_line_writeoffs');
SELECT ucoex_make_append_only('commission_payment_allocations');
SELECT ucoex_make_append_only('commission_entry_coverage');
SELECT ucoex_make_append_only('commission_coverage_releases');

-- Ledger constraints from §12 already exist since M4: commission_ledger_authority_check (authority for manual entry types)
-- and commission_ledger_one_entry_per_allocation (R3: one entry per allocation).

-- ───── commission_post_entry(): every §9.8 entry type ─────
-- The single writer of the ledger. Validates each entry type's sign and its reference, posts, and updates the caches
-- (balance = Σ amount + gst; accrued = Σ commission-changing entries) in the caller's transaction. Status changes other than
-- pending → accrued go through commission_obligation_transition(), which the services call after posting.
CREATE OR REPLACE FUNCTION commission_post_entry(p_obligation_id UUID, p_entry_type TEXT, p_amount BIGINT, p_meta JSONB DEFAULT '{}'::jsonb)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  o commission_obligations%ROWTYPE;
  t commission_ledger%ROWTYPE;
  a commission_payment_allocations%ROWTYPE;
  v_id UUID := gen_random_uuid();
  v_det UUID := NULLIF(p_meta->>'determination_id', '')::uuid;
  v_rev UUID := NULLIF(p_meta->>'reverses_entry_id', '')::uuid;
  v_alloc UUID := NULLIF(p_meta->>'allocation_id', '')::uuid;
  v_action UUID := NULLIF(p_meta->>'admin_action_id', '')::uuid;
  v_doc TEXT := NULLIF(p_meta->>'document_ref', '');
  v_gst BIGINT := COALESCE(NULLIF(p_meta->>'gst_paise', '')::bigint, 0);
  v_basis BIGINT := NULLIF(p_meta->>'basis_paise', '')::bigint;
  v_tax JSONB := p_meta->'tax_treatment';
BEGIN
  SELECT * INTO o FROM commission_obligations WHERE id = p_obligation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'OBLIGATION_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  IF p_amount IS NULL THEN RAISE EXCEPTION 'INVALID_AMOUNT' USING ERRCODE = 'P0001'; END IF;
  IF o.treatment = 'internal' AND p_entry_type NOT IN ('accrual', 'reversal', 'adjustment', 'waiver') THEN
    RAISE EXCEPTION 'INTERNAL_OBLIGATION' USING ERRCODE = 'P0001';
  END IF;

  IF p_entry_type IN ('accrual', 'reversal') THEN
    IF o.status IN ('waived', 'reversed', 'written_off') THEN RAISE EXCEPTION 'OBLIGATION_CLOSED' USING ERRCODE = 'P0001'; END IF;
    v_gst := 0;
    IF p_entry_type = 'accrual' THEN
      IF p_amount <= 0 THEN RAISE EXCEPTION 'INVALID_AMOUNT' USING ERRCODE = 'P0001'; END IF;
      IF v_det IS NULL OR NOT EXISTS (SELECT 1 FROM deal_quantity_determinations d WHERE d.id = v_det AND d.deal_id = o.deal_id) THEN
        RAISE EXCEPTION 'DETERMINATION_MISMATCH' USING ERRCODE = 'P0001';
      END IF;
      IF EXISTS (SELECT 1 FROM commission_ledger x WHERE x.obligation_id = o.id AND x.entry_type = 'accrual'
                   AND NOT EXISTS (SELECT 1 FROM commission_ledger r WHERE r.reverses_entry_id = x.id)) THEN
        RAISE EXCEPTION 'UNREVERSED_ACCRUAL' USING ERRCODE = 'P0001';
      END IF;
      v_rev := NULL;
    ELSE
      SELECT * INTO t FROM commission_ledger WHERE id = v_rev;
      IF NOT FOUND OR t.obligation_id <> o.id OR t.entry_type <> 'accrual' THEN RAISE EXCEPTION 'REVERSAL_TARGET_INVALID' USING ERRCODE = 'P0001'; END IF;
      IF EXISTS (SELECT 1 FROM commission_ledger r WHERE r.reverses_entry_id = t.id) THEN RAISE EXCEPTION 'ALREADY_REVERSED' USING ERRCODE = 'P0001'; END IF;
      IF p_amount <> -t.amount_paise THEN RAISE EXCEPTION 'REVERSAL_NOT_EXACT' USING ERRCODE = 'P0001'; END IF;
      v_tax := t.tax_treatment; -- §9.8: a reversal uses the treatment of the entry it reverses
      v_basis := t.basis_paise;
      IF v_det IS NOT NULL AND NOT EXISTS (SELECT 1 FROM deal_quantity_determinations d WHERE d.id = v_det AND d.deal_id = o.deal_id) THEN
        RAISE EXCEPTION 'DETERMINATION_MISMATCH' USING ERRCODE = 'P0001';
      END IF;
    END IF;
  ELSIF p_entry_type = 'adjustment' THEN
    IF p_amount = 0 OR v_gst <> 0 OR (v_action IS NULL AND v_doc IS NULL) THEN RAISE EXCEPTION 'INVALID_ADJUSTMENT' USING ERRCODE = 'P0001'; END IF;
    IF o.status IN ('waived', 'reversed', 'written_off', 'pending') THEN RAISE EXCEPTION 'OBLIGATION_CLOSED' USING ERRCODE = 'P0001'; END IF;
    v_rev := NULL;
  ELSIF p_entry_type = 'waiver' THEN
    IF p_amount >= 0 OR v_gst <> 0 OR v_action IS NULL THEN RAISE EXCEPTION 'INVALID_WAIVER' USING ERRCODE = 'P0001'; END IF;
    v_rev := NULL;
  ELSIF p_entry_type = 'write_off' THEN
    IF p_amount > 0 OR v_gst > 0 OR p_amount + v_gst >= 0 OR v_action IS NULL OR v_doc IS NULL THEN RAISE EXCEPTION 'INVALID_WRITE_OFF' USING ERRCODE = 'P0001'; END IF;
    v_rev := NULL;
  ELSIF p_entry_type IN ('write_off_reversal', 'invoice_gst_reversal', 'payment_reversal', 'credit_refund_reversal') THEN
    SELECT * INTO t FROM commission_ledger WHERE id = v_rev;
    IF NOT FOUND OR t.obligation_id <> o.id OR t.entry_type <> (CASE p_entry_type WHEN 'write_off_reversal' THEN 'write_off'
        WHEN 'invoice_gst_reversal' THEN 'invoice_gst' WHEN 'payment_reversal' THEN 'payment' ELSE 'credit_refund' END) THEN
      RAISE EXCEPTION 'REVERSAL_TARGET_INVALID' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (SELECT 1 FROM commission_ledger r WHERE r.reverses_entry_id = t.id) THEN RAISE EXCEPTION 'ALREADY_REVERSED' USING ERRCODE = 'P0001'; END IF;
    IF p_amount <> -t.amount_paise OR v_gst <> -t.gst_paise THEN RAISE EXCEPTION 'REVERSAL_NOT_EXACT' USING ERRCODE = 'P0001'; END IF;
    v_tax := t.tax_treatment;
    IF p_entry_type = 'write_off_reversal' AND v_action IS NULL THEN RAISE EXCEPTION 'ADMIN_ACTION_REQUIRED' USING ERRCODE = 'P0001'; END IF;
    IF p_entry_type = 'payment_reversal' THEN
      SELECT * INTO a FROM commission_payment_allocations WHERE id = v_alloc;
      IF NOT FOUND OR a.kind <> 'reverse' OR a.reverses_allocation_id <> t.allocation_id OR a.amount_paise <> p_amount + v_gst THEN
        RAISE EXCEPTION 'ALLOCATION_MISMATCH' USING ERRCODE = 'P0001';
      END IF;
    ELSE
      v_alloc := NULL;
    END IF;
  ELSIF p_entry_type IN ('invoice_gst', 'credit_note_gst') THEN
    IF p_amount <> 0 OR v_doc IS NULL OR (p_entry_type = 'invoice_gst' AND v_gst <= 0) OR (p_entry_type = 'credit_note_gst' AND v_gst >= 0) THEN
      RAISE EXCEPTION 'INVALID_GST_ENTRY' USING ERRCODE = 'P0001';
    END IF;
    v_rev := NULL; v_alloc := NULL;
  ELSIF p_entry_type = 'payment' THEN
    IF p_amount > 0 OR v_gst > 0 OR p_amount + v_gst >= 0 THEN RAISE EXCEPTION 'INVALID_AMOUNT' USING ERRCODE = 'P0001'; END IF;
    SELECT * INTO a FROM commission_payment_allocations WHERE id = v_alloc;
    IF NOT FOUND OR a.kind <> 'apply' OR a.amount_paise <> -(p_amount + v_gst) THEN RAISE EXCEPTION 'ALLOCATION_MISMATCH' USING ERRCODE = 'P0001'; END IF;
    IF NOT EXISTS (SELECT 1 FROM commission_invoice_lines l WHERE l.id = a.line_id AND l.obligation_id = o.id) THEN
      RAISE EXCEPTION 'ALLOCATION_MISMATCH' USING ERRCODE = 'P0001';
    END IF;
    v_rev := NULL;
  ELSIF p_entry_type = 'credit_refund' THEN
    IF p_amount <= 0 OR v_gst <> 0 OR v_doc IS NULL THEN RAISE EXCEPTION 'INVALID_AMOUNT' USING ERRCODE = 'P0001'; END IF;
    v_rev := NULL; v_alloc := NULL;
  ELSE
    RAISE EXCEPTION 'ENTRY_TYPE_NOT_AVAILABLE' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO commission_ledger (id, obligation_id, deal_id, side, obligor_org_id, entry_type, amount_paise, gst_paise, currency,
      basis_paise, tax_treatment, determination_id, reverses_entry_id, allocation_id, document_ref, admin_action_id, reason_code, note, at)
  VALUES (v_id, o.id, o.deal_id, o.side, o.obligor_org_id, p_entry_type, p_amount, v_gst, 'INR', v_basis, v_tax, v_det, v_rev,
      v_alloc, v_doc, v_action, NULLIF(p_meta->>'reason_code', ''), NULLIF(p_meta->>'note', ''), now());

  UPDATE commission_obligations
     SET accrued_paise = accrued_paise + CASE WHEN p_entry_type IN ('accrual', 'reversal', 'adjustment') THEN p_amount ELSE 0 END,
         balance_paise = balance_paise + p_amount + v_gst,
         status = CASE WHEN status = 'pending' AND p_entry_type = 'accrual' THEN 'accrued' ELSE status END,
         updated_at = now()
   WHERE id = o.id;
  RETURN v_id;
END $$;

-- ───── commission_obligation_transition(): §11.15 status changes after M4, and the active primary line ─────
CREATE FUNCTION commission_obligation_transition(p_obligation_id UUID, p_to TEXT, p_line_id UUID DEFAULT NULL, p_set_line BOOLEAN DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  o commission_obligations%ROWTYPE;
  ok BOOLEAN;
BEGIN
  SELECT * INTO o FROM commission_obligations WHERE id = p_obligation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'OBLIGATION_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  ok := (o.status = p_to) OR (o.status, p_to) IN (
    ('accrued', 'invoiced'), ('invoiced', 'accrued'), ('invoiced', 'due'), ('due', 'accrued'),
    ('due', 'partially_paid'), ('due', 'paid'), ('partially_paid', 'paid'), ('partially_paid', 'due'),
    ('paid', 'due'), ('paid', 'partially_paid'),
    ('due', 'written_off'), ('partially_paid', 'written_off'), ('written_off', 'due'), ('written_off', 'partially_paid'),
    ('accrued', 'waived'), ('invoiced', 'waived'), ('due', 'waived'), ('partially_paid', 'waived'), ('pending', 'waived'),
    ('accrued', 'reversed'), ('invoiced', 'reversed'), ('due', 'reversed'), ('partially_paid', 'reversed'), ('paid', 'reversed'));
  IF NOT ok THEN RAISE EXCEPTION 'OBLIGATION_TRANSITION_INVALID: % -> %', o.status, p_to USING ERRCODE = 'P0001'; END IF;
  UPDATE commission_obligations
     SET status = p_to,
         active_invoice_line_id = CASE WHEN p_set_line THEN p_line_id ELSE active_invoice_line_id END,
         updated_at = now()
   WHERE id = o.id;
END $$;
REVOKE ALL ON FUNCTION commission_obligation_transition(UUID, TEXT, UUID, BOOLEAN) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ucoex_app') THEN
    GRANT EXECUTE ON FUNCTION commission_obligation_transition(UUID, TEXT, UUID, BOOLEAN) TO ucoex_app;
    GRANT EXECUTE ON FUNCTION commission_post_entry(UUID, TEXT, BIGINT, JSONB) TO ucoex_app;
  END IF;
END $$;

SELECT ucoex_apply_grants();
