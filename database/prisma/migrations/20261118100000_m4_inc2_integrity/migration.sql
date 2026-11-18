-- M4 Increment 2 — integrity controls carried forward from the Increment 1 source review (DB3-01, DB3-02, DB3-05) and the
-- B6 setting needed by the receipt path. No table or column changes; triggers, one function and one seeded setting only.

-- ───── deal_confirmations 🔒: every reference stays inside the deal (DB3-02) ─────
-- A confirmation's version, its determination (claim waivers) and its org must all belong to the same deal: a party can never
-- confirm, accept or waive against another deal's version or determination, and only the buyer or seller org can confirm.
CREATE FUNCTION ucoex_deal_confirmations_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM deal_versions v WHERE v.id = NEW.deal_version_id AND v.deal_id = NEW.deal_id) THEN
    RAISE EXCEPTION 'CONFIRMATION_GUARD: the version must belong to the same deal' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.determination_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM deal_quantity_determinations d WHERE d.id = NEW.determination_id AND d.deal_id = NEW.deal_id) THEN
    RAISE EXCEPTION 'CONFIRMATION_GUARD: the determination must belong to the same deal' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM deal_passes p WHERE p.id = NEW.deal_id AND NEW.org_id IN (p.buyer_org_id, p.seller_org_id)) THEN
    RAISE EXCEPTION 'CONFIRMATION_GUARD: only the buyer or the seller organization confirms on a deal' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER deal_confirmations_insert_guard BEFORE INSERT ON deal_confirmations
  FOR EACH ROW EXECUTE FUNCTION ucoex_deal_confirmations_insert_guard();

-- A party may confirm a quantity more than once on the same version (§13.8 quantity/confirm: the figures are agreed when both
-- confirm the same one against the same current determination); every other confirmation stays once per version and org.
DROP INDEX deal_confirmations_one_per_version;
CREATE UNIQUE INDEX deal_confirmations_one_per_version ON deal_confirmations (deal_version_id, org_id, type)
  WHERE type NOT IN ('claim_waiver', 'quantity_confirm');

-- ───── deal_items: traceability stays consistent (DB3-01, DB3-05) ─────
-- INSERT: the version belongs to the deal, and the lot belongs to the deal's seller.
-- UPDATE: identity and quantity are frozen; the reserve and dispatch movement links are write-once and must point at a movement
--         of the right type, on the item's own lot, for exactly the item's quantity, that names this item.
-- (DELETE and TRUNCATE are already revoked from the app role by ucoex_apply_grants().)
CREATE FUNCTION ucoex_deal_items_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM deal_versions v WHERE v.id = NEW.deal_version_id AND v.deal_id = NEW.deal_id) THEN
      RAISE EXCEPTION 'DEAL_ITEM_GUARD: the version must belong to the same deal' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM deal_passes p JOIN inventory_lots l ON l.org_id = p.seller_org_id
                    WHERE p.id = NEW.deal_id AND l.id = NEW.lot_id) THEN
      RAISE EXCEPTION 'DEAL_ITEM_GUARD: the lot must belong to the deal''s seller' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.reserve_movement_id IS NOT NULL OR NEW.dispatch_movement_id IS NOT NULL THEN
      RAISE EXCEPTION 'DEAL_ITEM_GUARD: movement links are set after the movement is written' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.deal_id IS DISTINCT FROM OLD.deal_id OR NEW.deal_version_id IS DISTINCT FROM OLD.deal_version_id
     OR NEW.lot_id IS DISTINCT FROM OLD.lot_id OR NEW.qty_kg IS DISTINCT FROM OLD.qty_kg OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'DEAL_ITEM_GUARD: a deal item''s deal, version, lot and quantity are immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.reserve_movement_id IS NOT NULL AND NEW.reserve_movement_id IS DISTINCT FROM OLD.reserve_movement_id THEN
    RAISE EXCEPTION 'DEAL_ITEM_GUARD: reserve_movement_id is write-once' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.dispatch_movement_id IS NOT NULL AND NEW.dispatch_movement_id IS DISTINCT FROM OLD.dispatch_movement_id THEN
    RAISE EXCEPTION 'DEAL_ITEM_GUARD: dispatch_movement_id is write-once' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.reserve_movement_id IS DISTINCT FROM OLD.reserve_movement_id
     AND NOT EXISTS (SELECT 1 FROM inventory_movements m WHERE m.id = NEW.reserve_movement_id AND m.type = 'reserve'
                       AND m.lot_id = NEW.lot_id AND m.qty_kg = NEW.qty_kg AND m.deal_item_id = NEW.id) THEN
    RAISE EXCEPTION 'DEAL_ITEM_GUARD: the reserve movement must be this item''s reservation on its lot' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.dispatch_movement_id IS DISTINCT FROM OLD.dispatch_movement_id
     AND NOT EXISTS (SELECT 1 FROM inventory_movements m WHERE m.id = NEW.dispatch_movement_id AND m.type = 'dispatch'
                       AND m.lot_id = NEW.lot_id AND m.deal_item_id = NEW.id) THEN
    RAISE EXCEPTION 'DEAL_ITEM_GUARD: the dispatch movement must be this item''s dispatch from its lot' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER deal_items_guard BEFORE INSERT OR UPDATE ON deal_items FOR EACH ROW EXECUTE FUNCTION ucoex_deal_items_guard();

-- ───── B6: provisional accrual during a quantity dispute ─────
-- v3.2 §3.1 B6 = "Yes, on min(dispatched, received)" (RECOMMENDED, G0). Seeded as version 1 = the recommended value, like every
-- other decision value (AUD-05); changes go through maker-checker.
INSERT INTO system_settings_versions (id, key, version, value, effective_from, reason)
VALUES (gen_random_uuid(), 'provisional_accrual_on_quantity_dispute', 1, 'true'::jsonb, TIMESTAMPTZ '2026-01-01 00:00:00+00',
        'Seed: B6 RECOMMENDED value (provisional undisputed_minimum determination when receipt is outside tolerance), pending formal COSMY approval');
INSERT INTO system_settings (key, value, current_version, updated_at)
VALUES ('provisional_accrual_on_quantity_dispute', 'true'::jsonb, 1, now());

SELECT ucoex_apply_grants();
