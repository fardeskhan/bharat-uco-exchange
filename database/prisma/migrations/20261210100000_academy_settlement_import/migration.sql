-- Academy settlement-report import (v3.2 §8.4 item 5: "A nightly full reconciliation compares captured payments against settlement
-- reports (P1: automate the import of settlement reports)"). Additive. Read-only reconciliation: an import never changes a payment,
-- refund or enrollment; it records what the gateway settled and how each line matched, and mismatches raise flags for Finance.
-- One file once (SHA-256). Both tables are append-only.

CREATE TABLE academy_settlement_imports (
  id            UUID PRIMARY KEY,
  source        TEXT NOT NULL CHECK (source IN ('razorpay_recon_csv')),
  file_sha256   TEXT NOT NULL UNIQUE CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  filename      TEXT NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
  lines         INT NOT NULL CHECK (lines >= 0),
  matched       INT NOT NULL CHECK (matched >= 0),
  mismatched    INT NOT NULL CHECK (mismatched >= 0),
  settled_paise BIGINT NOT NULL,
  fees_paise    BIGINT NOT NULL,
  imported_by   UUID NOT NULL REFERENCES users(id),
  imported_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
SELECT ucoex_make_append_only('academy_settlement_imports');

CREATE TABLE academy_settlement_lines (
  id              UUID PRIMARY KEY,
  import_id       UUID NOT NULL REFERENCES academy_settlement_imports(id),
  line_no         INT NOT NULL CHECK (line_no >= 1),
  entity_type     TEXT NOT NULL CHECK (entity_type IN ('payment', 'refund', 'adjustment', 'other')),
  entity_id       TEXT NOT NULL CHECK (length(entity_id) BETWEEN 1 AND 100),
  amount_paise    BIGINT NOT NULL,
  fee_paise       BIGINT NOT NULL DEFAULT 0,
  tax_paise       BIGINT NOT NULL DEFAULT 0,
  settlement_id   TEXT,
  settled_at      TIMESTAMPTZ,
  match_status    TEXT NOT NULL CHECK (match_status IN ('matched', 'amount_mismatch', 'fee_mismatch', 'unknown_entity', 'not_captured', 'not_processed', 'ignored')),
  transaction_id  UUID REFERENCES course_payment_transactions(id),
  refund_id       UUID REFERENCES course_payment_refunds(id),
  detail          TEXT,
  CONSTRAINT academy_settlement_lines_line_key UNIQUE (import_id, line_no)
);
CREATE INDEX academy_settlement_lines_entity_idx ON academy_settlement_lines (entity_type, entity_id);
SELECT ucoex_make_append_only('academy_settlement_lines');

SELECT ucoex_apply_grants();
