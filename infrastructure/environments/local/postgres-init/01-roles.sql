-- Local development roles. Two roles, as v3.2 §0.2 and §9.12 require:
--   ucoex_owner: owns the schema and runs migrations.
--   ucoex_app:   the application role. No UPDATE/DELETE on append-only tables (granted per table by
--                ucoex_apply_grants(), defined in the migrations).
-- Passwords below are local-only placeholders; real environments use the provider's secret manager.
CREATE ROLE ucoex_owner LOGIN PASSWORD 'owner_local_only' CREATEDB;
CREATE ROLE ucoex_app LOGIN PASSWORD 'app_local_only';

CREATE DATABASE ucoex OWNER ucoex_owner;
CREATE DATABASE ucoex_test OWNER ucoex_owner;

\connect ucoex
REVOKE ALL ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO ucoex_owner;
GRANT USAGE ON SCHEMA public TO ucoex_app;

\connect ucoex_test
REVOKE ALL ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO ucoex_owner;
GRANT USAGE ON SCHEMA public TO ucoex_app;
