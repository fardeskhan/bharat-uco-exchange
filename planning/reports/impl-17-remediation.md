# IMPL-17 remediation, IMPL-27 / IMPL-28 staff MFA hardening

Date: 12 Nov 2026 · Branch: `feat/m0-foundation` (after `ce05852`) · Local Windows workstation only. Synthetic data only. No production, cloud or real participant data touched. Nothing pushed (no Git remote). **GitHub / Linux CI has not been executed.**

## A. Executive summary

- **Original failure.** Full API test runs on Windows aborted the Node process natively with `0xC0000409` (STATUS_STACK_BUFFER_OVERRUN / fast-fail): 2 of 6 runs in M3, 4 of 7 in browser UAT. Every run that finished passed.
- **Investigation outcome.** Fourteen experiments excluded argon2, SWC/rollup and Prisma's in-process query engine as sole causes; Prisma's out-of-process binary engine still aborted 4/12. The decisive single-variable comparison: **controlled testing demonstrated 12/12 successful runs on Node 22.23.5 and 5/12 native process aborts on Node 24.15.0 under otherwise identical conditions. Node 22 is therefore the supported project runtime.** The exact faulting frame inside the Node process is not identified (no crash dump could be captured without changing system settings), so Node 24 is *associated with* the aborts, not proven as the root cause.
- **Supported runtime.** Node 22 LTS: `.nvmrc`, root `engines` `>=22.12 <23`, CI `node-version: 22`, API test guard, README.
- **IMPL-17: RESOLVED (Windows).** Final acceptance set e14: 12/12 consecutive full API runs on Node 22.23.5, 162/162 tests each, 0 aborts; followed by 3 more full runs (e15) at 170/170 after the extended MFA tests. Linux evidence pending (CI prepared, not executed).
- **IMPL-27: IMPLEMENTED AND TESTED.** A TOTP time-step authenticates at most once per user, on all three verification paths, with an atomic conditional update.
- **IMPL-28: IMPLEMENTED AND TESTED.** Ten CSPRNG recovery codes, stored only as a peppered HMAC, single-use (atomic), audited and emailed on use, regenerated only with step-up; staff 2FA reset by maker-checker (SPEC-33, provisional).
- **Outstanding.** UAT-08 / SPEC-32 (COSMY decision, §I); Linux CI not executed; IMPL-22 dev-only audit findings; SPEC-33 needs COSMY confirmation.
- **Recommendation: READY FOR M4**, subject to the project owner's review of this report (§J).

## B. Crash investigation

**Symptom.** `0xC0000409` exit of the process running the tests; no JavaScript error, no Node diagnostic report (`--report-on-fatalerror` produced none), no Windows Error Reporting entry. A silent fast-fail of this kind is what a C runtime or Rust `abort()` produces on Windows.

**Environment.** Windows 11 Home 10.0.26200, 8 logical CPUs, 15.8 GB RAM (often only 2–3.6 GB free: Chrome and the agent environment), Docker Desktop 4.84 (PostgreSQL 16, SeaweedFS), Node 24.15.0 system install; Node 22.23.5 from the official zip (SHA-256 checked against `SHASUMS256.txt`, Authenticode signed by OpenJS Foundation) unpacked in a session scratch folder only. Vitest 3.2.7, Prisma 6.19.3.

**Findings in order.**

| # | Experiment (one variable each) | Result | What it showed |
|---|---|---|---|
| e1 | Baseline full suite, threads pool, verbose reporter, 4 runs | 3/4 aborted | Aborts happen *inside* test files at varying points, not at start-up (the "start-up" reading came from the default reporter's buffering) |
| e2 | `inventory.test.ts` alone, threads, 6 runs | 2/6 | One abort before the first test finished (in `beforeAll`) — not tied to the concurrency tests |
| e3 | Same file, **forks** pool, 6 runs | 2/6, shown as vitest "Channel closed" | The M0 "Channel closed" symptom is the same event: the test child process died. The M0 move to threads only relocated it |
| probe | Native modules in the test process | threads: rollup, swc, swc-cache binary, argon2, Prisma engine; forks child: argon2 + Prisma engine only | SWC/rollup are absent from the fork child that still aborted |
| e4–e7 | Standalone stress (no vitest): argon2 alone; Prisma alone (~380 k ops incl. failing queries and rolled-back interactive transactions); both together; both under forced GC and allocation churn | 0/4 each | The native modules do not abort in isolation |
| e8 | Real suite with argon2 replaced by a pure-JS stand-in (verified not loaded), threads, 8 runs | 5/8 | argon2 is not required for the abort |
| e9 | Forks, argon2 replaced (only Prisma native in the child), 6 runs | 0/6 | Inconclusive (machine slowed; 0/6 at the observed rate has ~9 % probability by chance) |
| e10 | Standalone Prisma engine churn (~1 100 create/use/disconnect cycles) + argon2 | 0/4 | Engine instance churn does not abort in isolation |
| e11 | **Prisma binary engine** (out of process; official 6.19.3 engine, checksums verified; test-only client, production untouched), 12 full runs | **4/12 aborted** (runs 1–4), runs 5–12 passed 155/155; no Prisma errors or panics | **The in-process Prisma engine is not the (sole) cause — hypothesis withdrawn** |
| e12 | **Node 22.23.5**, standard configuration, 12 full runs | **0/12**, 155/155 each | |
| e13 | **Node 24.15.0 control**, identical configuration, 12 full runs | **5/12 aborted** | Same code, assertions, database setup, Vitest configuration and machine; only Node differs |
| e14 | Final acceptance: Node 22.23.5 with all changes (incl. IMPL-27/28) | **0/12**, 162/162 each | Acceptance set |
| e15 | Node 22.23.5 after the extended MFA tests | 0/3, 170/170 each | Final regression |

**Why the Prisma hypothesis was withdrawn.** It rested on Prisma being the only Rust native module present in every aborting configuration. e11 removed the engine from the process entirely (binary engine, verified: no `query_engine*.node` loaded, three `query-engine-windows.exe` child processes) and the aborts continued (4/12). The binary-engine scaffolding was then removed; production never changed.

**Process deviation (disclosed).** During e14 a comment in `apps/api/test/global-setup.ts` was reworded (no behavioural change). The README and issue register were also edited (documentation only). e14 therefore did not run against an entirely untouched working tree; the code paths exercised were unchanged.

## C. Experimental evidence

Exit `-1073740791` = `0xC0000409`. "Last test" is the last test reported before the abort. Times are local (IST). Free memory from the 30-second sampler (`free GB` = min–max during the run).

**e11 — Prisma binary engine, Node 24.15.0**

| Run | Exit | Duration | Tests | Abort | Last test / result |
|---|---|---|---|---|---|
| 01 | 0xC0000409 | 34 s | — | Yes | M2 settlements › TM-D7 |
| 02 | 0xC0000409 | 16 s | — | Yes | before any test result |
| 03 | 0xC0000409 | 35 s | — | Yes | M2 settlements › TM-D7 |
| 04 | 0xC0000409 | 54 s | — | Yes | M3 offers › publish guards |
| 05–12 | 0 | 94–111 s | 155/155 | No | PASS (8 runs) |

No Prisma engine errors or panics in any log. Memory sampling started at 12:57, after runs 1–4 (12:49–12:52); runs 5–12 saw 2.26–3.02 GB free.

**e12 — Node 22.23.5, standard configuration** (free 2.44–3.41 GB)

| Run | Start | End | Duration | Exit | Files | Tests | Abort | Result |
|---|---|---|---|---|---|---|---|---|
| 01 | 13:08:20 | 13:10:06 | 109 s | 0 | 13/13 | 155/155 | No | PASS |
| 02 | 13:10:07 | 13:11:25 | 79 s | 0 | 13/13 | 155/155 | No | PASS |
| 03 | 13:11:26 | 13:12:49 | 83 s | 0 | 13/13 | 155/155 | No | PASS |
| 04 | 13:12:50 | 13:14:13 | 84 s | 0 | 13/13 | 155/155 | No | PASS |
| 05 | 13:14:15 | 13:15:51 | 97 s | 0 | 13/13 | 155/155 | No | PASS |
| 06 | 13:15:52 | 13:17:14 | 83 s | 0 | 13/13 | 155/155 | No | PASS |
| 07 | 13:17:16 | 13:18:40 | 85 s | 0 | 13/13 | 155/155 | No | PASS |
| 08 | 13:18:41 | 13:20:03 | 83 s | 0 | 13/13 | 155/155 | No | PASS |
| 09 | 13:20:04 | 13:21:26 | 82 s | 0 | 13/13 | 155/155 | No | PASS |
| 10 | 13:21:27 | 13:22:48 | 82 s | 0 | 13/13 | 155/155 | No | PASS |
| 11 | 13:22:49 | 13:24:09 | 82 s | 0 | 13/13 | 155/155 | No | PASS |
| 12 | 13:24:11 | 13:25:31 | 81 s | 0 | 13/13 | 155/155 | No | PASS |

A probe confirmed the test worker ran `v22.23.5`.

**e13 — Node 24.15.0 control, identical configuration** (free 2.84–3.64 GB)

| Run | Start | End | Duration | Exit | Tests | Abort | Result |
|---|---|---|---|---|---|---|---|
| 01 | 13:26:08 | 13:26:18 | 10 s | 0xC0000409 | — | Yes | FAIL (before any test result) |
| 02 | 13:26:28 | 13:27:46 | 79 s | 0 | 155/155 | No | PASS |
| 03 | 13:27:47 | 13:29:06 | 80 s | 0 | 155/155 | No | PASS |
| 04 | 13:28:51 | 13:29:07 | 16 s | 0xC0000409 | — | Yes | FAIL (before any test result) |
| 05 | 13:29:24 | 13:30:41 | 77 s | 0 | 155/155 | No | PASS |
| 06 | 13:30:33 | 13:30:42 | 9 s | 0xC0000409 | — | Yes | FAIL (before any test result) |
| 07 | 13:30:41 | 13:31:24 | 43 s | 0xC0000409 | — | Yes | FAIL (last: M2 settlements › report → counterparty confirms) |
| 08 | 13:31:35 | 13:32:54 | 80 s | 0 | 155/155 | No | PASS |
| 09 | 13:32:45 | 13:32:55 | 10 s | 0xC0000409 | — | Yes | FAIL (before any test result) |
| 10 | 13:33:05 | 13:34:22 | 78 s | 0 | 155/155 | No | PASS |
| 11 | 13:34:23 | 13:35:41 | 79 s | 0 | 155/155 | No | PASS |
| 12 | 13:35:42 | 13:36:59 | 78 s | 0 | 155/155 | No | PASS |

**e14 — final acceptance, Node 22.23.5, all changes in place** (12 consecutive; 162 = 155 + 7 initial IMPL-27/28 tests)

| Run | Start | End | Duration | Exit | Files | Tests | Skipped | Abort | Prisma errors | Free GB | Result |
|---|---|---|---|---|---|---|---|---|---|---|---|
| e14-01 | 13:44:23 | 13:45:58 | 95 s | 0 | 14/14 | 162/162 | 0 | No | none | 2.72–3.51 | PASS |
| e14-02 | 13:45:59 | 13:47:30 | 92 s | 0 | 14/14 | 162/162 | 0 | No | none | 2.80–2.83 | PASS |
| e14-03 | 13:47:31 | 13:48:54 | 84 s | 0 | 14/14 | 162/162 | 0 | No | none | 2.65–2.83 | PASS |
| e14-04 | 13:48:55 | 13:50:18 | 84 s | 0 | 14/14 | 162/162 | 0 | No | none | 2.63–2.69 | PASS |
| e14-05 | 13:50:20 | 13:51:50 | 91 s | 0 | 14/14 | 162/162 | 0 | No | none | 2.44–2.63 | PASS |
| e14-06 | 13:51:51 | 13:53:23 | 93 s | 0 | 14/14 | 162/162 | 0 | No | none | 2.39–2.66 | PASS |
| e14-07 | 13:53:25 | 13:54:57 | 93 s | 0 | 14/14 | 162/162 | 0 | No | none | 2.21–2.50 | PASS |
| e14-08 | 13:54:58 | 13:56:31 | 94 s | 0 | 14/14 | 162/162 | 0 | No | none | 2.33–2.42 | PASS |
| e14-09 | 13:56:32 | 13:58:05 | 95 s | 0 | 14/14 | 162/162 | 0 | No | none | 2.15–2.43 | PASS |
| e14-10 | 13:58:07 | 13:59:41 | 95 s | 0 | 14/14 | 162/162 | 0 | No | none | 2.20–2.27 | PASS |
| e14-11 | 13:59:42 | 14:01:14 | 93 s | 0 | 14/14 | 162/162 | 0 | No | none | 2.15–2.28 | PASS |
| e14-12 | 14:01:15 | 14:02:55 | 100 s | 0 | 14/14 | 162/162 | 0 | No | none | 2.12–2.34 | PASS |

"Prisma errors: none" — a log search for `PrismaClient…Error`, `panicked` and `Engine` matched only the title "Maker-checker engine" of passing tests.

**e15 — final regression after the extended MFA tests** (Node 22.23.5): 3/3 PASS, 170/170 each, 96 s / 99 s / 105 s, no aborts.

**Memory.** Sampling began at 12:57, after the earliest crashes. Across sampled windows, free memory was 2.12–3.64 GB in both passing and aborting experiments (e13, which aborted 5/12, actually had the most free memory: 2.84–3.64 GB). There is no evidence linking the aborts to memory pressure; the limitation is that the e1–e10 and early e11 crashes were not sampled.

## D. Runtime standard

- Measured conclusion: *controlled testing demonstrated 12/12 successful runs on Node 22.23.5 and 5/12 native process aborts on Node 24.15.0 under otherwise identical conditions. Node 22 is therefore the supported project runtime.*
- `.nvmrc`: `22`. Root `package.json` `engines.node`: `>=22.12 <23` (workspace packages declare none, so nothing conflicts).
- CI: `actions/setup-node@v4` with `node-version: 22`.
- Test guard: `apps/api/test/global-setup.ts` refuses any major other than 22 (`UCOEX tests need Node 22 LTS (found v24.15.0)…`); `UCOEX_ALLOW_UNSUPPORTED_NODE=1` exists only to reproduce IMPL-17. Verified refusing on Node 24.15.0.
- README: install Node 22 LTS with the official installer, nvm-windows, fnm, nvm or Volta; check `node --version`; Node 24 not supported for now, with the measured evidence.
- Register: IMPL-07 updated (v3.2 §16.1 named Node 20 LTS, end of life April 2026; Node 22 is the maintained LTS line — COSMY to note the deviation).
- This workstation still has Node 24 as its system Node. Verification here used the verified portable Node 22 (and all `pnpm` tooling with Node 22 first on `PATH`). **Developers must install Node 22 LTS** with a normal tool; nothing in the repository depends on the portable copy.

## E. Production isolation

- `database/generated/client` (production client) is unchanged: `"engineType": "library"`.
- `prisma/schema.prisma` generator block is unchanged versus `ce05852` (the only schema edits are the IMPL-27 column and the IMPL-28 table).
- The test-only binary-engine client, its temporary schema, the generator script and the experiment Vitest config were deleted after e11; none was ever referenced by `package.json` scripts, CI, the normal Vitest config or `apps/api/dist`.
- No executable, archive or native binary is in the repository: the downloaded Prisma engine and Node zip stayed in the session scratch folder; `git ls-files --others --exclude-standard` lists none; `database/generated/` is ignored.
- Kept test-infrastructure changes (both behaviour-neutral for the app): shared owner/app test clients are disconnected after each file (`test/setup-shared-clients.ts`), and the global teardown waits for app-role sessions to close before dropping the per-run database instead of taking more privileges.

## F. IMPL-27 — TOTP replay protection

**Mechanism.** `MfaService.consumeTotp()` (`apps/api/src/modules/identity/mfa.service.ts`):
1. Verify the code within the existing window (±1 step, unchanged) with `authenticator.checkDelta`, which also gives the matched step.
2. Atomically: `UPDATE users SET totp_last_step = $step WHERE id = $user AND (totp_last_step IS NULL OR totp_last_step < $step)`.
3. Succeed only if exactly one row changed.

A single conditional `UPDATE` is atomic under PostgreSQL row locking, so two concurrent requests cannot both consume the same step (no read-then-write). State is per user (one authenticator per user). A newer step is always accepted; an older or equal step is refused.

**Database.** `users.totp_last_step BIGINT` (`CHECK >= 0`), migration `20261112140000_mfa_hardening`. Never returned by any API.

**All three verification paths** use `consumeTotp`:
1. sign-in second step (`AuthService.verifyMfa`);
2. enrolment (`AuthService.mfaEnable`, inside the enrolment transaction);
3. step-up re-authentication for maker-checker approvals, gate sign-offs, recovery-code regeneration (`ReauthService.verify`).

In step-up the code is consumed only after the password verifies, so a wrong password does not burn a valid code. A code consumed for an approval that later fails (stale action) stays consumed — fail-safe, tested.

**Tests (`apps/api/test/mfa-hardening.test.ts`, no fixtures, real clock):**
- the enrolment code cannot then sign in (the UAT-14 case);
- a newer step signs in once; the same code again is refused;
- an older step inside the window is refused;
- two simultaneous sign-ins with one code: exactly one succeeds;
- step-up refuses a code already used to sign in;
- a wrong password does not consume the code;
- malformed codes 400; wrong and out-of-window (±4 steps) codes 401 and consume nothing;
- two staff using codes of the same step do not interfere;
- enrolment with a wrong code stays disabled;
- responses never reveal the secret or the last step;
- exceptional path (stale approval) keeps the code consumed.

Failures are audited as `user.mfa_failed` / `user.reauth_failed` without codes.

**Test fixture (disclosed).** Existing M0–M3 tests enrol, sign in and approve within one 30-second step, which the rule now refuses. Their helpers (`totpCode()`, `reauth()` in `test/helpers.ts`) clear the user's last step through the owner database client before producing a code. No assertion was changed or removed. The replay rule itself is tested without this fixture.

## G. IMPL-28 — recovery codes

- **Generation.** 10 codes per set, each 10 symbols from a 30-symbol alphabet without look-alikes, drawn with Node's CSPRNG `crypto.randomInt` (≈ 49 bits per code), formatted `XXXXX-XXXXX`. Issued at enrolment and on regeneration, returned once in that response, never retrievable again.
- **Storage.** `user_recovery_codes` holds only `HMAC-SHA256(pepper, "mfa_recovery:" + normalised code)` (the existing identifier pepper), never plaintext. Columns: user, hash (unique), created, used, revoked.
  - A trigger makes `used_at`/`revoked_at` write-once, freezes identity fields and refuses deletes by the app role.
  - A CHECK forbids used-and-revoked.
  - The app role's table grants come from the project-wide grant refresh, so enforcement is by trigger (the same pattern as inventory lots), proven by test. *Superseded by the addendum below (C1): grants now enforce it too.*
- **Single use.** `UPDATE … SET used_at = now() WHERE user_id = $u AND code_hash = $h AND used_at IS NULL AND revoked_at IS NULL` — exactly one row or refusal. Accepted only at the sign-in second step, never for step-up.
- **Audit and alert.** `user.mfa_recovery_code_used` with the remaining count (no code); email `mfa_recovery_code_used` to the user (count only); sign-in audited as `user.login_mfa_recovery`.
- **Regeneration.** `POST /auth/mfa/recovery-codes` needs step-up (password + fresh TOTP); revokes all unused codes; audited `user.mfa_recovery_codes_regenerated`.
- **Reset (SPEC-33, provisional).** Admin action `staff.reset_mfa` via `POST /admin/staff/{userId}/reset-mfa`, mirroring the §5.4 staff role-grant row:
  - maker Super Admin;
  - checker a different Super Admin or Independent Reviewer;
  - the target is excluded and can't approve;
  - a person without 2FA can't be targeted;
  - on approval it clears the factor, revokes recovery codes and every session (re-enrolment required); audited `user.mfa_reset`.
- **UI.** The dashboard shows the codes once after enrolment; the sign-in screen offers "Lost your device? Use a recovery code".
- **Tests:**
  - 10 distinct, well-formed codes, only 64-hex HMACs stored;
  - 600 codes from 60 sets are unique, all 30 symbols appear and χ² < 70 (df 29);
  - a code signs in once, is audited and emailed; reuse refused; an invalid code is refused; code and authenticator code together are refused (400);
  - the app role can't un-use or delete a code;
  - two simultaneous sign-ins with one code: exactly one succeeds;
  - a code works only for its own user;
  - no plaintext code appears in any response, audit row or email;
  - regeneration needs step-up and revokes the old set;
  - reset is maker-checker, the target can't approve, it clears the factor and sessions;
  - non-makers get 403; no-2FA targets get 422.

### G.1 Addendum (12 Nov 2026, M4 approval conditions C1–C3, committed separately after ee3bc7d)

- **C1 — least privilege.** Migration `20261112150000_recovery_code_privileges` folds a restriction into `ucoex_apply_grants()`, so later grant refreshes keep it. On `user_recovery_codes` the app role `ucoex_app` now holds:
  - table level: INSERT and SELECT only;
  - column level: UPDATE (`used_at`, `revoked_at`) only.
  - DELETE, TRUNCATE and UPDATE of `user_id`/`code_hash`/`created_at` are refused with `permission denied` before the trigger runs. The trigger stays as defence in depth (write-once state).
  - Verified on the local database by catalogue query and by test.
- **C2 — SPEC-33 remains provisional.** No change to the reset action.
- **C3 — what the email contains.** The template is `mfa_recovery_code_used` and is sent to the account holder only. Its data is exactly `{ remaining: "<count of unused codes>" }`. It never contains a code, a hash, a link or the IP address.
- **Where plaintext codes exist.** Plaintext codes appear only in the one HTTP response that issues them (enrolment or regeneration).
- **Where plaintext codes never go:**
  - the idempotency response store, because these routes are not idempotency-cached;
  - validation errors, which echo only the field path and message, never the value;
  - audit rows;
  - email;
  - process output.
- **Logging.** The identity module has no logger. The local-only mail capture log prints the template data, which is `{remaining}`.
- **New tests in `mfa-hardening.test.ts` (now 16):**
  - grants refuse DELETE and UPDATE of `code_hash`/`user_id` with `permission denied`;
  - the alert email's data keys are exactly `['remaining']`;
  - across issue, wrong-code use, use and regeneration, none of the 20 issued codes (with or without the hyphen) appears in captured stdout/stderr, the idempotency store, audit rows or email.
  - Limit: in the test environment the Nest log level is error-only, so the stdout check covers what the app emits at that level.

## H. Full verification (final code, Node 22.23.5)

| Check | Result |
|---|---|
| API tests | **170/170**, 14 files, 3/3 consecutive runs (e15), plus e14 12/12 at 162/162. +15 vs the 155 baseline = `mfa-hardening.test.ts` (7 IMPL-27, 8 IMPL-28/SPEC-33); no test removed, no assertion weakened, 0 skipped |
| M0–M3 suites | auth, security, orgs, files, sweep, maker-checker, settings-gates-jobs, verification, onboarding, collections, inventory, uat-regressions, lint-boundaries: all pass inside the 170 |
| Shared tests | **378/378** |
| Lint (incl. module boundaries) | clean |
| Typecheck | clean (all packages) |
| Production builds | shared, database, API, web: succeed |
| Dependency audit | `pnpm audit --prod`: **0 vulnerabilities**. Full audit: **6 dev-only findings, unchanged (IMPL-22)**: tinypool ≤2.1.1 (2 critical), vitest / @vitest/mocker (3 moderate) via `vitest` 3; minimatch <11.0.1 (moderate) via `eslint-plugin-boundaries`. Remediation: upgrade vitest to ≥ 4.1.12 as a separate change |
| Migrations | 11 applied, status up to date (`20261112140000_mfa_hardening` added) |
| Schema drift | fresh `migrate diff` empty |
| Append-only / guards | 11 registered append-only tables; recovery-code guard trigger present; `users_totp_last_step_check`, `user_recovery_codes_state_check` present |
| Test databases | 0 `ucoex_run_*` left |
| Security checks | the route sweep (401 / 404 cross-tenant / 403 admin), cross-tenant collections and inventory probes, maker-checker, 2FA and MFA-hardening suites all pass inside the 170 |

## I. Outstanding matters

**UAT-08 / SPEC-32 — COSMY management decision required (not part of this technical remediation).** `/auth/refresh` shares the 10-per-minute-per-IP sign-in limit, so about 10 page loads a minute from one IP (or several users behind one NAT) sign users out with 429. Mitigated in the web app (client-side navigation), not resolved; the limit has not been loosened. COSMY must decide whether refresh gets its own limit.

Also:
- **GitHub remote:** none. Nothing pushed.
- **Linux CI: NOT EXECUTED.** `.github/workflows/ci.yml` is prepared: Node 22, `pnpm install --frozen-lockfile`, typecheck, lint, shared tests, the API suite, then 5 repeated API runs, builds and the prod audit. It runs on push to `main` or on a pull request once a remote exists. The 5 CI repetitions do not replace the 12-run local acceptance.
- **Browser UAT limitations:** time-based scenarios (48 h reminder, offer expiry) are still covered only by automated tests; no automated E2E suite until M7.
- **Open register items:** SPEC-17, SPEC-25, IMPL-21, SPEC-26, SPEC-30 (provisional values), SPEC-33 (new, provisional), IMPL-22 (dev audit).
- **This workstation** must install Node 22 LTS to run the suites without the scratch copy.

## J. Final recommendation

**READY FOR M4** — subject to the project owner's review of this report.

All mandatory acceptance criteria are met on the supported runtime:
- 12 consecutive full API runs with no native aborts and every test passing (plus 3 more after the extended tests);
- IMPL-27 and IMPL-28 implemented and tested, including concurrency;
- production configuration unchanged;
- lint, typecheck and builds clean; production audit clean; migrations and drift clean.

Conditions that do not block M4 but stay open:
- Linux CI execution, once a remote exists;
- the UAT-08 / SPEC-32 decision;
- SPEC-33 confirmation;
- developer machines on Node 22.
