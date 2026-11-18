-- TM-C4 (v3.2 §15.2): duplicate collection submissions (double tap, offline retry) must not double inventory.
-- Besides the idempotency key, an assignment can carry exactly one ORIGINAL record; every later record of the
-- same assignment must be a correction that supersedes an earlier one (supersedes_id is itself unique).
CREATE UNIQUE INDEX collection_records_one_original_per_assignment
  ON collection_records (assignment_id) WHERE supersedes_id IS NULL;
