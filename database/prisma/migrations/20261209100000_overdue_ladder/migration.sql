-- B8 overdue-commission ladder (v3.2 §9.10 line "Overdue commission ladder": reminders at D+0, D+7, D+15, then restrict new
-- offers and deals at the B8 day; P0 manual restriction exists, this is the P1 automation). Additive.
-- Automatic restriction is OFF by default: B8 is RECOMMENDED and needs CA approval (G2). Until COSMY Group turns
-- overdue_auto_restriction_enabled on (Super Admin or Finance maker, different checker), the job sends reminders only and lists
-- restriction candidates; staff restrict manually. Restriction never touches existing deals (§9.10 rule 4).

CREATE TABLE commission_overdue_notices (
  id          UUID PRIMARY KEY,
  invoice_id  UUID NOT NULL REFERENCES commission_invoices(id),
  org_id      UUID NOT NULL REFERENCES organizations(id),
  stage       TEXT NOT NULL CHECK (stage IN ('d0', 'd7', 'd15', 'restricted')),
  days_overdue INT NOT NULL CHECK (days_overdue >= 0),
  outstanding_paise BIGINT NOT NULL CHECK (outstanding_paise > 0),
  notification_count INT NOT NULL DEFAULT 0,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT commission_overdue_notices_once UNIQUE (invoice_id, stage)
);
CREATE INDEX commission_overdue_notices_org_idx ON commission_overdue_notices (org_id, at);
SELECT ucoex_make_append_only('commission_overdue_notices');

INSERT INTO system_settings_versions (id, key, version, value, effective_from, reason)
VALUES (gen_random_uuid(), 'overdue_auto_restriction_enabled', 1, 'false'::jsonb, TIMESTAMPTZ '2026-01-01 00:00:00+00',
        'Seed: OFF pending formal COSMY approval — B8 (RECOMMENDED, CA approval required). Reminders run; restriction stays manual until enabled');
INSERT INTO system_settings (key, value, current_version, updated_at)
VALUES ('overdue_auto_restriction_enabled', 'false'::jsonb, 1, now());

SELECT ucoex_apply_grants();
