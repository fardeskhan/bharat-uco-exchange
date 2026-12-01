# Internal administrator account — provisioning runbook

Status, 1 December 2026. One internal account exists **in the local development database only**: `dev@bucoex.com`, display name
"COSMY Group Internal Development Administrator". It was created through the application's own services; no staging or production
account exists, and none is created until the production identity and authorisation policies are formally approved.

## 1. Identity model (what the application actually uses)

- The platform is its own identity provider: `users` (argon2id password hashes), `user_sessions` (rotating refresh-token families),
  TOTP two-factor (`totp_secret_enc`, encrypted), recovery codes (HMAC only). It does **not** use Supabase Auth or any external IdP;
  PostgreSQL is only the database.
- Platform staff authority comes only from `platform_staff_roles` grants. Every staff route also requires a **2FA-verified session**
  (`MFA_REQUIRED` otherwise).
- After the very first role in an environment (local-only `bootstrap-staff.js`), every role grant is the maker-checker action
  `staff.grant_role`: a Super Admin proposes, a **different** Super Admin or an Independent Reviewer approves; the grantee can never be
  maker or checker. Nobody — including this account — can approve their own grant.

## 2. What was done (local)

| Step | How | Result |
|---|---|---|
| Register | `POST /api/v1/auth/register` (the normal sign-up service; the initial password was passed through an environment variable for that one command and is not stored anywhere else) | 201 |
| Verify e-mail | The verification token from the local capture log, `POST /api/v1/auth/verify-email` | verified, status `active` |
| Force a password change | `node database/scripts/require-password-change.js dev@bucoex.com` (local only, audited `user.password_change_required`) | flag set |
| Sign-in check (browser) | Signing in lands on **Set your own password**; every other page redirects there; signed out again | as designed |
| Staff role | **Not granted** (see §3) | none |

No e-mail was sent to `bucoex.com`: local mail is in capture mode. Whether COSMY Group controls the `bucoex.com` domain has not
been verified; until it is, no credential or notice may be sent to it from any shared environment.

## 3. Why no role was granted, and how to grant it

The local database already contains active Super Admins, so the first-role bootstrap does not apply; granting a role directly
would bypass maker-checker. To give the account administrative access (local or, later, an approved environment):

1. The account holder signs in, sets a new password, and enrols TOTP in **Settings** (required before any staff screen opens).
2. Super Admin A (2FA session): `POST /api/v1/admin/staff/{user_id}/roles` `{ "role": "super_admin", "reason": "…" }` → 202, an
   admin action.
3. Super Admin B (a different person, or an Independent Reviewer): approves it in **Admin Console → Approvals** with password +
   TOTP step-up. The grant is audited (`staff.role_granted`, with the admin action id).

What `super_admin` opens (live role grants, `GET /me`): approvals of maker-checker actions, settings (non-sensitive single step;
sensitive by maker-checker), staff management, audit viewer, reports (incl. financial), finance payment verification, dispute
resolution approval and appeal decisions, collection routing, user suspension, operational monitoring.

What it does **not** open, by the spec's separation of duties (§5.3): the maker side of Finance (invoices, payments, waivers,
refunds), Compliance (verification, aggregator review, fraud flags, dispute resolution proposals), and Academy content
administration. Those are separate roles. Granting `finance`, `compliance` and `academy_admin` to the same person is technically
possible (each by its own maker-checker grant) but concentrates duties that §5.4 keeps apart; it is recorded as **DEC-ADMIN-1,
pending formal COSMY Group approval**, and was not done.

## 4. Staging and production

- Staging: after a deployment authorisation, repeat §2 through the staging web app (real e-mail verification once Resend is approved
  for the staging domain; otherwise an operator reads the token from the capture log on the host), then §3 with two named staging
  Super Admins.
- Production: only after G2 and the formally approved identity and authorisation policy (named staff per CORP-03, B17). Use a
  mailbox on a domain COSMY Group controls, never a shared password; the account must change its password and enrol 2FA at first
  sign-in, as here.
- The requested initial password is short and guessable for an administrator; it satisfies the current policy (≥ 10 characters)
  only because the forced change at first sign-in replaces it. Do not reuse it anywhere.
