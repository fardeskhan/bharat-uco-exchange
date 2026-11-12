-- AlterTable
ALTER TABLE "users" ADD COLUMN     "totp_last_step" BIGINT;

-- CreateTable
CREATE TABLE "user_recovery_codes" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "code_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "used_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),

    CONSTRAINT "user_recovery_codes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "user_recovery_codes_code_hash_key" ON "user_recovery_codes"("code_hash");

-- CreateIndex
CREATE INDEX "user_recovery_codes_user_id_idx" ON "user_recovery_codes"("user_id");

-- AddForeignKey
ALTER TABLE "user_recovery_codes" ADD CONSTRAINT "user_recovery_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- IMPL-27: a TOTP time-step is never negative; the app only ever moves it forward (atomic conditional update).
ALTER TABLE users ADD CONSTRAINT users_totp_last_step_check CHECK (totp_last_step IS NULL OR totp_last_step >= 0);

-- IMPL-28: recovery codes are single-use and only ever move one way: unused → used, or unused → revoked.
-- Identity fields are immutable and rows are never deleted by the app role.
ALTER TABLE user_recovery_codes ADD CONSTRAINT user_recovery_codes_state_check CHECK (NOT (used_at IS NOT NULL AND revoked_at IS NOT NULL));
CREATE FUNCTION ucoex_recovery_codes_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'APPEND_ONLY: recovery codes are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.code_hash IS DISTINCT FROM OLD.code_hash OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (OLD.used_at IS NOT NULL AND NEW.used_at IS DISTINCT FROM OLD.used_at)
     OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at) THEN
    RAISE EXCEPTION 'WRITE_ONCE: a recovery code is used or revoked once and never restored' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER user_recovery_codes_guard BEFORE UPDATE OR DELETE ON user_recovery_codes
  FOR EACH ROW EXECUTE FUNCTION ucoex_recovery_codes_guard();

SELECT ucoex_apply_grants();
