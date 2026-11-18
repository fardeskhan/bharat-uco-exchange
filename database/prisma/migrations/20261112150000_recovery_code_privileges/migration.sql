-- C1 (M4 approval condition): least privilege for user_recovery_codes, enforced by grants as well as by the trigger.
-- The app role needs INSERT (issue), SELECT (consume/count) and UPDATE of the two state columns only. It never deletes
-- a code and never changes user_id, code_hash or created_at. Because every later migration re-runs ucoex_apply_grants()
-- (which grants table-wide UPDATE/DELETE), the restriction is folded into that function so it survives each refresh.
CREATE OR REPLACE FUNCTION ucoex_apply_grants() RETURNS void LANGUAGE plpgsql AS $$
DECLARE t TEXT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ucoex_app') THEN
    RAISE NOTICE 'role ucoex_app not present; grants skipped';
    RETURN;
  END IF;
  EXECUTE 'GRANT USAGE ON SCHEMA public TO ucoex_app';
  EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ucoex_app';
  EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ucoex_app';
  FOR t IN SELECT table_name FROM ucoex_append_only_tables LOOP
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON %I FROM ucoex_app', t);
  END LOOP;
  EXECUTE 'REVOKE DELETE, TRUNCATE ON admin_actions FROM ucoex_app';
  -- Catalogues and migration metadata are read-only for the application.
  EXECUTE 'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON roles, permissions, role_permissions, ucoex_append_only_tables FROM ucoex_app';
  IF EXISTS (SELECT 1 FROM pg_tables WHERE tablename = '_prisma_migrations') THEN
    EXECUTE 'REVOKE ALL ON _prisma_migrations FROM ucoex_app';
  END IF;
  -- IMPL-28 / C1: recovery codes — no delete, update only the single-use state columns.
  IF EXISTS (SELECT 1 FROM pg_tables WHERE tablename = 'user_recovery_codes') THEN
    EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON user_recovery_codes FROM ucoex_app';
    EXECUTE 'GRANT UPDATE (used_at, revoked_at) ON user_recovery_codes TO ucoex_app';
  END IF;
END $$;

SELECT ucoex_apply_grants();
