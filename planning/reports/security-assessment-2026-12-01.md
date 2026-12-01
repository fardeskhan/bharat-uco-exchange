# Security assessment — 1 December 2026 (M7 security pass)

Scope: the code on `feat/m4-increment-2` through M6, plus the M7 changes. It is a self-assessment by the implementing engineer against v3.2 §14 (threat model), §16.5–16.7 and §20.5. It is **not** an independent penetration test: one is required before go-live (§19.6), with a CERT-In-empanelled tester if COSMY Group chooses.

## 1. Controls verified by automated tests (all passing)

| Area | Control | Evidence |
|---|---|---|
| Authentication | Access token in memory only; refresh token HttpOnly cookie with double-submit CSRF; rotation on use; lockout after 5 failures; rate limits per IP; staff password + TOTP with step-up re-authentication for approvals; single-use TOTP steps; hashed recovery codes; OTP sign-in attempt limits, CAPTCHA (fail closed), staff excluded | `auth`, `mfa-hardening`, `otp` tests |
| Authorization | Every route needs authentication except the documented public ones; every org-scoped route returns 404 to another org (path and header); every `/admin` route refuses participants | `sweep.test.ts` (S-01, S-04), re-run with the M5–M7 routes |
| Maker-checker | Maker never approves; conflicts and party members excluded; B9 Director; executes once (D4); stale detection; appeal decider not involved before | `maker-checker`, `m5-finance`, `m6-disputes` |
| Data integrity | Restricted app role vs schema owner; append-only ledgers and evidence; guard triggers on obligations, invoices, payments, lots, deals, disputes, appeals; SECURITY DEFINER writers with fixed `search_path`; R1–R5, D1–D3, mass balance nightly | `m4-schema`, `m5`, `m6`, `m7` tests; restore drill |
| Module boundaries | §16.3 call rules enforced by ESLint; the gateway SDK only in academy-payments | `lint-boundaries.test.ts` |
| Files | Upload size and type limits; verified uploads with SHA-256 before use; duplicate-hash flag | `files` tests |
| Exports | CSV formula-injection guard; every report export and audit search logged | `m7-reports.test.ts` |
| Headers (API) | `X-Frame-Options: DENY`; `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`; `nosniff`; `no-store`; `Referrer-Policy: no-referrer`; `Permissions-Policy`; COOP; HSTS on staging; no `X-Powered-By`; CORS allow-list | `m7-reports.test.ts` header test |
| Headers (web) | Frame deny, `nosniff`, no-referrer, `Permissions-Policy` (geolocation for the collection flow only), HSTS, COOP, CSP in **report-only** mode | `next.config.mjs` |
| Secrets | CI secret scan on every push; secrets files git-ignored; no secret in code or tests | CI `secrets-scan` job |

## 2. Dependency audit (`pnpm audit`, 1 Dec 2026)

- **Production dependencies:** no known vulnerabilities.
- **Development tooling:** 7 advisories (3 critical, 4 moderate), all in the test and lint toolchain, never deployed:
  - `tinypool` ≤ 2.1.1 (via vitest);
  - `vitest` / `@vitest/mocker` < 4.1.12;
  - `cross-spawn` 7.0.x (via eslint);
  - `minimatch` < 11.0.1 (via eslint-plugin-boundaries).

  Exposure is limited to developer machines and CI running trusted code. **Finding SEC-01 (medium):** upgrade vitest to ≥ 4.1.12 and refresh eslint's tree in a separate change with a full regression. It is not done here because a test-runner major upgrade is out of scope for a milestone commit.

## 3. Findings and residual risks

| ID | Finding | Severity | Status |
|---|---|---|---|
| SEC-01 | Development-tooling advisories (above) | Medium | Open: separate upgrade |
| SEC-02 | Web CSP is report-only; an enforcing CSP needs the storage and API origins of staging confirmed | Medium | Open: enforce after a clean staging run |
| SEC-03 | No independent penetration test yet | High (gate) | Open: before G2 / go-live |
| SEC-04 | Hosting-level protections (WAF, DDoS, TLS configuration, private networking, backup encryption) depend on the B23 Mumbai-region provider, not chosen | High (gate) | Open: B23 / AUD-02 |
| SEC-05 | E-mail (Resend) and SMS (MSG91) are not verified with real delivery; sender domains (SPF, DKIM, DMARC) and DLT not configured | Medium | Open: ops |
| SEC-06 | Field-level encryption beyond PAN is deferred by the spec (§12 "can be deferred") | Low | Accepted by spec |
| SEC-07 | Audit-log export omits before/after values by design; a full forensic export requires direct database access under change control | Low | By design |

## 4. Not changed by this pass

No control was weakened. The rate limiter, lockout, maker-checker and append-only rules are unchanged.
