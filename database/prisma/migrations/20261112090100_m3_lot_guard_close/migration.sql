-- §11.11 allows `depleted → closed` by the aggregator. The first version of the lot guard refused every status change away
-- from `depleted` for the app role; only the system (inv_apply_movement) may move depleted → active, but closing is allowed.
CREATE OR REPLACE FUNCTION ucoex_inventory_lots_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
    ELSIF NEW.status IS DISTINCT FROM OLD.status AND (NEW.status = 'depleted' OR OLD.status = 'closed'
       OR (OLD.status = 'depleted' AND NEW.status <> 'closed')) THEN
      RAISE EXCEPTION 'LOT_STATUS_GUARD: depleted is set by the system and closed is terminal (§11.11)'
        USING ERRCODE = 'insufficient_privilege';
    ELSIF OLD.status = 'closed' THEN
      RAISE EXCEPTION 'LOT_STATUS_GUARD: a closed lot cannot be changed' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
