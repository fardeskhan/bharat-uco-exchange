-- CreateTable
CREATE TABLE "storage_locations" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "pincode" TEXT NOT NULL,
    "capacity_kg" DECIMAL(14,3),
    "ownership" TEXT NOT NULL,
    "archived_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6),

    CONSTRAINT "storage_locations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_lots" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "lot_code" TEXT NOT NULL,
    "storage_location_id" UUID NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'collection',
    "uco_grade" TEXT,
    "quality" JSONB,
    "qty_received" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qty_returned_in" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qty_reserved" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qty_sold" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qty_adjusted" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qty_available" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'active',
    "parent_lot_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "quarantined_by_kind" TEXT,
    "quarantined_by" UUID,
    "quarantine_reason" TEXT,
    "closed_at" TIMESTAMPTZ(6),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6),

    CONSTRAINT "inventory_lots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_movements" (
    "id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "qty_kg" DECIMAL(14,3) NOT NULL,
    "collection_record_id" UUID,
    "correction_record_id" UUID,
    "correction_origin_lot_id" UUID,
    "correction_kind" TEXT,
    "reason_code" TEXT,
    "reason" TEXT,
    "deal_item_id" UUID,
    "dispute_id" UUID,
    "evidence_refs" UUID[] DEFAULT ARRAY[]::UUID[],
    "admin_action_id" UUID,
    "actor_id" UUID,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_movements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collection_losses" (
    "id" UUID NOT NULL,
    "aggregator_org_id" UUID NOT NULL,
    "collection_record_id" UUID NOT NULL,
    "correction_record_id" UUID NOT NULL,
    "origin_lot_id" UUID NOT NULL,
    "qty_kg" DECIMAL(14,3) NOT NULL,
    "reason_code" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "dispute_id" UUID NOT NULL,
    "admin_action_id" UUID NOT NULL,
    "fraud_flag_id" UUID,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collection_losses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketplace_offers" (
    "id" UUID NOT NULL,
    "seller_org_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "qty_offered" DECIMAL(14,3) NOT NULL,
    "min_order_kg" DECIMAL(14,3),
    "indicative_price_paise_per_kg" BIGINT NOT NULL,
    "quality" JSONB,
    "delivery_terms" TEXT,
    "district" TEXT,
    "valid_until" TIMESTAMPTZ(6) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "created_by" UUID NOT NULL,
    "published_at" TIMESTAMPTZ(6),
    "closed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6),

    CONSTRAINT "marketplace_offers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "storage_locations_org_id_idx" ON "storage_locations"("org_id");

-- CreateIndex
CREATE INDEX "inventory_lots_org_id_status_idx" ON "inventory_lots"("org_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_lots_org_id_lot_code_key" ON "inventory_lots"("org_id", "lot_code");

-- CreateIndex
CREATE INDEX "inventory_movements_lot_id_at_idx" ON "inventory_movements"("lot_id", "at");

-- CreateIndex
CREATE INDEX "inventory_movements_collection_record_id_idx" ON "inventory_movements"("collection_record_id");

-- CreateIndex
CREATE INDEX "collection_losses_aggregator_org_id_idx" ON "collection_losses"("aggregator_org_id");

-- CreateIndex
CREATE INDEX "marketplace_offers_status_district_idx" ON "marketplace_offers"("status", "district");

-- CreateIndex
CREATE INDEX "marketplace_offers_lot_id_idx" ON "marketplace_offers"("lot_id");

-- AddForeignKey
ALTER TABLE "storage_locations" ADD CONSTRAINT "storage_locations_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_lots" ADD CONSTRAINT "inventory_lots_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_lots" ADD CONSTRAINT "inventory_lots_storage_location_id_fkey" FOREIGN KEY ("storage_location_id") REFERENCES "storage_locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "inventory_lots"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_collection_record_id_fkey" FOREIGN KEY ("collection_record_id") REFERENCES "collection_records"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "marketplace_offers" ADD CONSTRAINT "marketplace_offers_seller_org_id_fkey" FOREIGN KEY ("seller_org_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketplace_offers" ADD CONSTRAINT "marketplace_offers_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "inventory_lots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────────────────────── M3 controls (v3.2 §10.3, §10.5, §11.11, §11.12, §12, TM-C8, TM-C9, TM-C13) ─────────────────────────────

ALTER TABLE storage_locations ADD CONSTRAINT storage_locations_ownership_check CHECK (ownership IN ('own','third_party'));
ALTER TABLE storage_locations ADD CONSTRAINT storage_locations_capacity_check CHECK (capacity_kg IS NULL OR capacity_kg > 0);

-- Lots: §11.11 states, §10.3 sources, the two quantity CHECKs of §12, and zero-quantity rules for depleted/closed.
ALTER TABLE inventory_lots ADD CONSTRAINT inventory_lots_status_check CHECK (status IN ('active','quarantined','depleted','closed'));
ALTER TABLE inventory_lots ADD CONSTRAINT inventory_lots_source_check CHECK (source IN ('collection','return','split','merge','transfer'));
ALTER TABLE inventory_lots ADD CONSTRAINT inventory_lots_nonneg_check
  CHECK (qty_available >= 0 AND qty_reserved >= 0 AND qty_received >= 0 AND qty_returned_in >= 0 AND qty_sold >= 0);
ALTER TABLE inventory_lots ADD CONSTRAINT inventory_lots_balance_check
  CHECK (qty_available = qty_received + qty_returned_in - qty_reserved - qty_sold - qty_adjusted);
ALTER TABLE inventory_lots ADD CONSTRAINT inventory_lots_empty_states_check
  CHECK (status NOT IN ('depleted','closed') OR (qty_available = 0 AND qty_reserved = 0));
ALTER TABLE inventory_lots ADD CONSTRAINT inventory_lots_quarantine_check
  CHECK (quarantined_by_kind IS NULL OR quarantined_by_kind IN ('aggregator','compliance','system'));
ALTER TABLE inventory_lots ALTER COLUMN parent_lot_ids SET NOT NULL;

-- Movements: the ledger (append-only, §12 🔒).
ALTER TABLE inventory_movements ALTER COLUMN evidence_refs SET NOT NULL;
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_type_check CHECK (type IN
  ('receipt','reserve','release','dispatch','return_in','adjust_loss','adjust_gain','transfer_out','transfer_in','split','merge'));
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_qty_check CHECK (qty_kg > 0);
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_receipt_check CHECK (type <> 'receipt' OR collection_record_id IS NOT NULL);
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_correction_kind_check
  CHECK (correction_kind IS NULL OR correction_kind IN ('same_lot','cross_lot'));
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_correction_check
  CHECK (correction_kind IS NULL OR (dispute_id IS NOT NULL AND admin_action_id IS NOT NULL AND correction_record_id IS NOT NULL
    AND correction_origin_lot_id IS NOT NULL AND collection_record_id IS NOT NULL AND reason_code IS NOT NULL));
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_cross_lot_check
  CHECK (correction_kind IS DISTINCT FROM 'cross_lot' OR (lot_id <> correction_origin_lot_id AND type = 'adjust_loss'));
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_adjust_reason_check
  CHECK (type NOT IN ('adjust_loss','adjust_gain') OR (reason_code IS NOT NULL AND reason IS NOT NULL));
-- F-14: a collection record is received at most once.
CREATE UNIQUE INDEX inventory_movements_one_receipt_per_record ON inventory_movements (collection_record_id) WHERE type = 'receipt';
SELECT ucoex_make_append_only('inventory_movements');

ALTER TABLE collection_losses ADD CONSTRAINT collection_losses_qty_check CHECK (qty_kg > 0);
SELECT ucoex_make_append_only('collection_losses');

-- Offers (§11.12).
ALTER TABLE marketplace_offers ADD CONSTRAINT marketplace_offers_status_check CHECK (status IN ('draft','published','paused','expired','closed'));
ALTER TABLE marketplace_offers ADD CONSTRAINT marketplace_offers_qty_check
  CHECK (qty_offered > 0 AND (min_order_kg IS NULL OR (min_order_kg > 0 AND min_order_kg <= qty_offered)));
ALTER TABLE marketplace_offers ADD CONSTRAINT marketplace_offers_price_check CHECK (indicative_price_paise_per_kg > 0);

-- Lot quantities are written only by inv_apply_movement() (SECURITY DEFINER, runs as the owner). The app role may create a lot
-- with zero quantities and change its descriptive fields and §11.11 status, but never a quantity. Enforced by trigger so that
-- later grant refreshes cannot reopen it (TM-C8, TM-C13).
CREATE FUNCTION ucoex_inventory_lots_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'ucoex_app' THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'APPEND_ONLY: lots are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
      IF NEW.qty_received <> 0 OR NEW.qty_returned_in <> 0 OR NEW.qty_reserved <> 0 OR NEW.qty_sold <> 0
         OR NEW.qty_adjusted <> 0 OR NEW.qty_available <> 0 THEN
        RAISE EXCEPTION 'LOT_QUANTITY_GUARD: a lot is created empty; quantities change only through inv_apply_movement()'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
    ELSIF NEW.qty_received IS DISTINCT FROM OLD.qty_received OR NEW.qty_returned_in IS DISTINCT FROM OLD.qty_returned_in
       OR NEW.qty_reserved IS DISTINCT FROM OLD.qty_reserved OR NEW.qty_sold IS DISTINCT FROM OLD.qty_sold
       OR NEW.qty_adjusted IS DISTINCT FROM OLD.qty_adjusted OR NEW.qty_available IS DISTINCT FROM OLD.qty_available
       OR NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.lot_code IS DISTINCT FROM OLD.lot_code OR NEW.source IS DISTINCT FROM OLD.source THEN
      RAISE EXCEPTION 'LOT_QUANTITY_GUARD: quantities, owner, code and source change only through inv_apply_movement()'
        USING ERRCODE = 'insufficient_privilege';
    ELSIF NEW.status IS DISTINCT FROM OLD.status AND (NEW.status = 'depleted' OR OLD.status = 'depleted' OR OLD.status = 'closed') THEN
      RAISE EXCEPTION 'LOT_STATUS_GUARD: depleted is set by the system and closed is terminal (§11.11)'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER inventory_lots_guard BEFORE INSERT OR UPDATE OR DELETE ON inventory_lots
  FOR EACH ROW EXECUTE FUNCTION ucoex_inventory_lots_guard();

-- inv_apply_movement(): the single writer of lot quantities (§10.3). Locks the lot, validates the movement against §11.11 and
-- §10.3/§10.5, updates the quantities (the CHECKs are the last line of defence), writes the ledger row, sets depleted/active,
-- and closes the lot's open offers when it becomes depleted (§11.12). Errors are raised with the API error code as message.
CREATE FUNCTION inv_apply_movement(p_lot_id UUID, p_type TEXT, p_qty NUMERIC, p_actor UUID, p_meta JSONB DEFAULT '{}'::jsonb)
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
      SELECT r.qty_kg, q.aggregator_org_id INTO v_rec_qty, v_rec_org
        FROM collection_records r JOIN collection_requests q ON q.id = r.request_id WHERE r.id = v_record;
      IF v_rec_qty IS NULL OR v_rec_org IS DISTINCT FROM l.org_id THEN
        RAISE EXCEPTION 'RECORD_NOT_FOUND' USING ERRCODE = 'P0001';
      END IF;
      -- Derived status must be `confirmed` (§11.10, §13.7): generator confirmation, no dispute, not voided, not superseded.
      IF NOT EXISTS (SELECT 1 FROM collection_confirmations c WHERE c.record_id = v_record AND c.party = 'generator' AND c.decision = 'confirm')
         OR EXISTS (SELECT 1 FROM collection_confirmations c WHERE c.record_id = v_record AND c.decision = 'dispute')
         OR EXISTS (SELECT 1 FROM collection_record_voids v WHERE v.record_id = v_record)
         OR EXISTS (SELECT 1 FROM collection_records s WHERE s.supersedes_id = v_record) THEN
        RAISE EXCEPTION 'RECORD_NOT_CONFIRMED' USING ERRCODE = 'P0001';
      END IF;
      -- No record anywhere in the supersede chain may already have been received (§12, XLOT-10).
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
REVOKE ALL ON FUNCTION inv_apply_movement(UUID, TEXT, NUMERIC, UUID, JSONB) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ucoex_app') THEN
    GRANT EXECUTE ON FUNCTION inv_apply_movement(UUID, TEXT, NUMERIC, UUID, JSONB) TO ucoex_app;
  END IF;
END $$;

SELECT ucoex_apply_grants();
