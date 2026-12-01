-- Forced password change at first sign-in (§16.5 account security; internal staff provisioning). Additive.
-- An account provisioned with an initial password is marked password_change_required; until the user sets a new password
-- through POST /auth/password/change (or a password reset), the API refuses every route except signing out, 2FA enrolment,
-- the user's own profile and sessions, and the change itself.
ALTER TABLE users ADD COLUMN password_change_required BOOLEAN NOT NULL DEFAULT false;

SELECT ucoex_apply_grants();
