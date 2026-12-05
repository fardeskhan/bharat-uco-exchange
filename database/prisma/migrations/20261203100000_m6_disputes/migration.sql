-- M6: disputes and appeals (v3.2 §11.18, §10.4, §10.5, §12 disputes / dispute_evidence / dispute_appeals / dispute_notices, §13.10,
-- §13.12, P-04, P-05, P-06, B10). Additive. Synthetic data only. Nothing here decides a dispute on a deadline (AUD-03): the jobs
-- set flags; a merits decision is always a maker-checker resolution with evidence, and it can be appealed.

-- ───── disputes: workflow columns ─────
ALTER TABLE disputes
  ADD COLUMN requested_from_org_id UUID REFERENCES organizations(id),
  ADD COLUMN claimed_at TIMESTAMPTZ,
  ADD COLUMN sla_breached_at TIMESTAMPTZ,
  ADD COLUMN party_response_missed_at TIMESTAMPTZ,
  ADD COLUMN resolution JSONB,
  ADD COLUMN closed_at TIMESTAMPTZ;

-- §11.18 as a database control: the status changes the app role may make, and the fields that never change after creation.
-- Like the other guards (e.g. inventory_lots), it binds the restricted application role; the schema owner is not the application.
CREATE FUNCTION ucoex_disputes_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'ucoex_app' THEN RETURN COALESCE(NEW, OLD); END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DISPUTE_GUARD: disputes are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.subject_type IS DISTINCT FROM OLD.subject_type OR NEW.subject_id IS DISTINCT FROM OLD.subject_id
     OR NEW.category IS DISTINCT FROM OLD.category OR NEW.raised_by_org_id IS DISTINCT FROM OLD.raised_by_org_id
     OR NEW.raised_by_user_id IS DISTINCT FROM OLD.raised_by_user_id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'DISPUTE_GUARD: subject, category, raiser and creation time are fixed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status, NEW.status) IN (
      ('open', 'under_review'), ('open', 'withdrawn'), ('open', 'closed'),
      ('under_review', 'awaiting_party'), ('awaiting_party', 'under_review'), ('under_review', 'determination_pending'),
      ('determination_pending', 'under_review'), ('determination_pending', 'resolved'),
      ('under_review', 'withdrawn'), ('awaiting_party', 'withdrawn'), ('under_review', 'closed'), ('awaiting_party', 'closed'),
      ('resolved', 'appealed'), ('resolved', 'closed'), ('appealed', 'closed')) THEN
    RAISE EXCEPTION 'DISPUTE_TRANSITION_INVALID: % -> %', OLD.status, NEW.status USING ERRCODE = 'P0001';
  END IF;
  -- A merits outcome is set only by a resolution (→ resolved) and changed only by an appeal decision (appealed → closed).
  IF NEW.outcome IS DISTINCT FROM OLD.outcome AND NOT (
      (NEW.status = 'resolved' AND OLD.status = 'determination_pending')
      OR (OLD.status = 'appealed' AND NEW.status = 'closed')
      OR (NEW.status = 'closed' AND NEW.outcome = 'mutual_agreement')) THEN
    RAISE EXCEPTION 'DISPUTE_GUARD: the outcome is set by a resolution or an appeal decision' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER disputes_guard BEFORE UPDATE OR DELETE ON disputes FOR EACH ROW EXECUTE FUNCTION ucoex_disputes_guard();

-- ───── evidence and comments (🔒 append-only). `internal` notes are staff-only and never shown to parties ─────
CREATE TABLE dispute_evidence (
  id          UUID PRIMARY KEY,
  dispute_id  UUID NOT NULL REFERENCES disputes(id),
  kind        TEXT NOT NULL CHECK (kind IN ('evidence', 'response', 'info_request', 'notice', 'notice_response', 'internal_note', 'appeal')),
  org_id      UUID REFERENCES organizations(id),
  user_id     UUID NOT NULL REFERENCES users(id),
  file_id     UUID REFERENCES files(id),
  comment     TEXT CHECK (comment IS NULL OR length(comment) <= 4000),
  internal    BOOLEAN NOT NULL DEFAULT false,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT dispute_evidence_content_check CHECK (file_id IS NOT NULL OR comment IS NOT NULL),
  CONSTRAINT dispute_evidence_internal_check CHECK (NOT internal OR (kind = 'internal_note' AND org_id IS NULL))
);
CREATE INDEX dispute_evidence_dispute_idx ON dispute_evidence (dispute_id, at);
SELECT ucoex_make_append_only('dispute_evidence');

-- ───── aggregator treatment notices (§10.5, P-06): required before a cross-lot adjustment or a collection loss ─────
CREATE TABLE dispute_notices (
  id                 UUID PRIMARY KEY,
  dispute_id         UUID NOT NULL REFERENCES disputes(id),
  aggregator_org_id  UUID NOT NULL REFERENCES organizations(id),
  proposed_treatment TEXT NOT NULL CHECK (proposed_treatment IN ('same_lot', 'cross_lot', 'collection_loss')),
  notice             TEXT NOT NULL CHECK (length(notice) BETWEEN 5 AND 4000),
  issued_by          UUID NOT NULL REFERENCES users(id),
  response_due_at    TIMESTAMPTZ NOT NULL,
  at                 TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX dispute_notices_dispute_idx ON dispute_notices (dispute_id);
SELECT ucoex_make_append_only('dispute_notices');

-- ───── appeals (B10): one per party, decided once by an uninvolved Super Admin or Independent Reviewer ─────
CREATE TABLE dispute_appeals (
  id                  UUID PRIMARY KEY,
  dispute_id          UUID NOT NULL REFERENCES disputes(id),
  appellant_org_id    UUID NOT NULL REFERENCES organizations(id),
  appellant_user_id   UUID NOT NULL REFERENCES users(id),
  grounds             TEXT NOT NULL CHECK (length(grounds) BETWEEN 10 AND 4000),
  evidence_refs       UUID[] NOT NULL DEFAULT '{}',
  decided_by          UUID REFERENCES users(id),
  decision            TEXT CHECK (decision IN ('upheld_original', 'changed', 'withdrawn')),
  new_admin_action_id UUID REFERENCES admin_actions(id),
  decided_at          TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT dispute_appeals_one_per_party UNIQUE (dispute_id, appellant_org_id),
  CONSTRAINT dispute_appeals_decided_check CHECK ((decision IS NULL) = (decided_at IS NULL) AND (decided_by IS NULL) = (decided_at IS NULL))
);
CREATE INDEX dispute_appeals_dispute_idx ON dispute_appeals (dispute_id);

CREATE FUNCTION ucoex_dispute_appeals_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'APPEND_ONLY: appeals are never deleted' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF OLD.decided_at IS NOT NULL THEN
    RAISE EXCEPTION 'APPEAL_GUARD: a decided appeal is final' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.dispute_id IS DISTINCT FROM OLD.dispute_id OR NEW.appellant_org_id IS DISTINCT FROM OLD.appellant_org_id
     OR NEW.appellant_user_id IS DISTINCT FROM OLD.appellant_user_id OR NEW.grounds IS DISTINCT FROM OLD.grounds
     OR NEW.evidence_refs IS DISTINCT FROM OLD.evidence_refs OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'APPEAL_GUARD: only the decision is recorded on an appeal' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dispute_appeals_guard BEFORE UPDATE OR DELETE ON dispute_appeals FOR EACH ROW EXECUTE FUNCTION ucoex_dispute_appeals_guard();

-- ───── §10.4: a dispute-resolution correction record is the decision; it needs no generator confirmation to be received ─────
-- inv_apply_movement() is restated with one change in the receipt check: a record with correction_kind = 'dispute_resolution'
-- counts as confirmed. Receipt uniqueness across the supersede chain is unchanged, so a corrected record never adds stock twice.
CREATE OR REPLACE FUNCTION inv_apply_movement(p_lot_id UUID, p_type TEXT, p_qty NUMERIC, p_actor UUID, p_meta JSONB DEFAULT '{}'::jsonb)
RETURNS TABLE (movement_id UUID, status_before TEXT, status_after TEXT, closed_offer_ids UUID[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  l inventory_lots%ROWTYPE;
  v_record UUID := NULLIF(p_meta->>'collection_record_id', '')::uuid;
  v_kind TEXT := NULLIF(p_meta->>'correction_kind', '');
  v_origin UUID := NULLIF(p_meta->>'correction_origin_lot_id', '')::uuid;
  v_origin_org UUID;
  v_rec_qty NUMERIC;
  v_rec_org UUID;
  v_rec_kind TEXT;
  v_id UUID := gen_random_uuid();
  v_status TEXT;
  v_closed UUID[] := '{}';
BEGIN
  IF p_qty IS NULL OR p_qty <= 0 OR p_qty <> round(p_qty, 3) THEN
    RAISE EXCEPTION 'INVALID_QUANTITY' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO l FROM inventory_lots WHERE id = p_lot_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'LOT_NOT_FOUND' USING ERRCODE = 'P0001'; END IF;
  IF l.status = 'closed' THEN RAISE EXCEPTION 'LOT_CLOSED' USING ERRCODE = 'P0001'; END IF;

  IF v_kind IS NOT NULL THEN
    SELECT org_id INTO v_origin_org FROM inventory_lots WHERE id = v_origin;
    IF v_origin_org IS NULL OR v_origin_org <> l.org_id THEN
      RAISE EXCEPTION 'CROSS_ORG_CORRECTION' USING ERRCODE = 'P0001'; -- XLOT-04: never moves stock between orgs
    END IF;
  END IF;

  CASE p_type
    WHEN 'receipt' THEN
      IF l.status NOT IN ('active','depleted') THEN RAISE EXCEPTION 'LOT_NOT_ACTIVE' USING ERRCODE = 'P0001'; END IF;
      SELECT r.qty_kg, q.aggregator_org_id, r.correction_kind INTO v_rec_qty, v_rec_org, v_rec_kind
        FROM collection_records r JOIN collection_requests q ON q.id = r.request_id WHERE r.id = v_record;
      IF v_rec_qty IS NULL OR v_rec_org IS DISTINCT FROM l.org_id THEN
        RAISE EXCEPTION 'RECORD_NOT_FOUND' USING ERRCODE = 'P0001';
      END IF;
      -- Derived status must be `confirmed` (§11.10, §13.7): generator confirmation, or an approved dispute-resolution correction
      -- (§10.4); no open dispute on it, not voided, not superseded.
      IF (v_rec_kind IS DISTINCT FROM 'dispute_resolution'
            AND NOT EXISTS (SELECT 1 FROM collection_confirmations c WHERE c.record_id = v_record AND c.party = 'generator' AND c.decision = 'confirm'))
         OR EXISTS (SELECT 1 FROM collection_confirmations c WHERE c.record_id = v_record AND c.decision = 'dispute')
         OR EXISTS (SELECT 1 FROM collection_record_voids v WHERE v.record_id = v_record)
         OR EXISTS (SELECT 1 FROM collection_records s WHERE s.supersedes_id = v_record) THEN
        RAISE EXCEPTION 'RECORD_NOT_CONFIRMED' USING ERRCODE = 'P0001';
      END IF;
      IF EXISTS (
        WITH RECURSIVE up(id, sup) AS (
            SELECT id, supersedes_id FROM collection_records WHERE id = v_record
            UNION SELECT r.id, r.supersedes_id FROM collection_records r JOIN up ON r.id = up.sup),
          down(id) AS (
            SELECT id FROM collection_records WHERE id = v_record
            UNION SELECT r.id FROM collection_records r JOIN down ON r.supersedes_id = down.id)
        SELECT 1 FROM inventory_movements m
         WHERE m.type = 'receipt' AND m.collection_record_id IN (SELECT id FROM up UNION SELECT id FROM down)) THEN
        RAISE EXCEPTION 'RECORD_ALREADY_RECEIVED' USING ERRCODE = 'P0001';
      END IF;
      IF p_qty <> v_rec_qty THEN RAISE EXCEPTION 'QUANTITY_MISMATCH' USING ERRCODE = 'P0001'; END IF;
      l.qty_received := l.qty_received + p_qty;
      l.qty_available := l.qty_available + p_qty;
    WHEN 'reserve' THEN
      IF l.status <> 'active' THEN RAISE EXCEPTION 'LOT_NOT_ACTIVE' USING ERRCODE = 'P0001'; END IF;
      IF l.qty_available < p_qty THEN RAISE EXCEPTION 'INSUFFICIENT_QUANTITY' USING ERRCODE = 'P0001'; END IF;
      l.qty_available := l.qty_available - p_qty;
      l.qty_reserved := l.qty_reserved + p_qty;
    WHEN 'release' THEN
      IF l.qty_reserved < p_qty THEN RAISE EXCEPTION 'INSUFFICIENT_RESERVED' USING ERRCODE = 'P0001'; END IF;
      l.qty_reserved := l.qty_reserved - p_qty;
      l.qty_available := l.qty_available + p_qty;
    WHEN 'dispatch' THEN
      IF l.qty_reserved < p_qty THEN RAISE EXCEPTION 'INSUFFICIENT_RESERVED' USING ERRCODE = 'P0001'; END IF;
      l.qty_reserved := l.qty_reserved - p_qty;
      l.qty_sold := l.qty_sold + p_qty;
    WHEN 'return_in' THEN
      IF l.status <> 'quarantined' THEN RAISE EXCEPTION 'LOT_NOT_QUARANTINED' USING ERRCODE = 'P0001'; END IF;
      l.qty_returned_in := l.qty_returned_in + p_qty;
      l.qty_available := l.qty_available + p_qty;
    WHEN 'adjust_loss' THEN
      IF l.qty_available < p_qty THEN RAISE EXCEPTION 'INSUFFICIENT_QUANTITY' USING ERRCODE = 'P0001'; END IF;
      l.qty_adjusted := l.qty_adjusted + p_qty;
      l.qty_available := l.qty_available - p_qty;
    WHEN 'adjust_gain' THEN
      IF v_kind = 'cross_lot' THEN RAISE EXCEPTION 'CROSS_LOT_GAIN_NOT_ALLOWED' USING ERRCODE = 'P0001'; END IF; -- XLOT-07
      l.qty_adjusted := l.qty_adjusted - p_qty;
      l.qty_available := l.qty_available + p_qty;
    ELSE
      RAISE EXCEPTION 'MOVEMENT_TYPE_NOT_SUPPORTED' USING ERRCODE = 'P0001'; -- transfer/split/merge are P1 (IMPL-24)
  END CASE;

  v_status := l.status;
  IF l.status = 'active' AND l.qty_available = 0 AND l.qty_reserved = 0 THEN
    v_status := 'depleted';
  ELSIF l.status = 'depleted' AND (l.qty_available > 0 OR l.qty_reserved > 0) THEN
    v_status := 'active';
  END IF;

  UPDATE inventory_lots SET qty_received = l.qty_received, qty_returned_in = l.qty_returned_in, qty_reserved = l.qty_reserved,
         qty_sold = l.qty_sold, qty_adjusted = l.qty_adjusted, qty_available = l.qty_available, status = v_status, updated_at = now()
   WHERE id = p_lot_id;

  INSERT INTO inventory_movements (id, lot_id, type, qty_kg, collection_record_id, correction_record_id, correction_origin_lot_id,
      correction_kind, reason_code, reason, deal_item_id, dispute_id, evidence_refs, admin_action_id, actor_id, at)
  VALUES (v_id, p_lot_id, p_type, p_qty, v_record, NULLIF(p_meta->>'correction_record_id', '')::uuid, v_origin, v_kind,
      NULLIF(p_meta->>'reason_code', ''), NULLIF(p_meta->>'reason', ''), NULLIF(p_meta->>'deal_item_id', '')::uuid,
      NULLIF(p_meta->>'dispute_id', '')::uuid,
      COALESCE(ARRAY(SELECT jsonb_array_elements_text(p_meta->'evidence_refs'))::uuid[], '{}'),
      NULLIF(p_meta->>'admin_action_id', '')::uuid, p_actor, now());

  IF v_status = 'depleted' AND l.status <> 'depleted' THEN
    WITH c AS (
      UPDATE marketplace_offers SET status = 'closed', closed_at = now(), updated_at = now()
       WHERE lot_id = p_lot_id AND status IN ('draft','published','paused') RETURNING id)
    SELECT COALESCE(array_agg(id), '{}') INTO v_closed FROM c;
  END IF;

  RETURN QUERY SELECT v_id, l.status, v_status, v_closed;
END $$;

SELECT ucoex_apply_grants();
