-- SPEC-44 (approved 23–28 Nov 2026, DEC-IMPL-1): a system-opened quantity dispute closes by recorded bilateral agreement once
-- both parties confirmed the same quantity and the mutual_agreement determination is posted. That closure gets its own
-- disposition, distinct from a merits decision (upheld / rejected / adjusted / voided / insufficient_evidence).
ALTER TABLE disputes DROP CONSTRAINT disputes_outcome_check;
ALTER TABLE disputes ADD CONSTRAINT disputes_outcome_check
  CHECK (outcome IS NULL OR outcome IN ('upheld','rejected','adjusted','voided','insufficient_evidence','mutual_agreement'));

SELECT ucoex_apply_grants();
