# M7 reports, audit viewer, integrity, restore drill and security pass: implementation report

Date: 1 December 2026. Branch `feat/m4-increment-2`. Spec: v3.2 §17 (reports), §13.12 (`/admin/reports`, `/admin/audit-logs`), §16.9 (integrity job), §19.6 (restore drill, security suite, quality gate), M-10, §21.
Synthetic data only. Nothing is deployed. No migration in this milestone.

## 1. Status

| Status | M7 |
|---|---|
| Code | Done for the scope in §2; exclusions in §5 |
| Tested | 8 new M7 tests; full regression recorded in the commit message. Shared 856/856, web 49/49, typecheck, lint and both builds clean |
| Browser-checked | Admin Console Reports tab (Finance user, 12 reports, category labels, B-category note); web security headers, with no CSP report-only violations on the admin pages |
| Ops-verified | Restore drill on the local Docker PostgreSQL 16 only (`planning/reports/restore-drill-2026-12-01.md`) |
| Gov | B8 restriction remains manual (P0) per spec; RPO/RTO targets RECOMMENDED |
| Deployable / Deployed | No / No |

## 2. What was built

- **Reports** (`apps/api/src/modules/reporting`, the §16.3 `reporting` module). Twelve P0 reports as JSON (`GET /admin/reports/{name}`) and CSV (`…/{name}.csv`):
  - verification;
  - aggregators and applications;
  - collections (kg by month, district and aggregator; dispute rate);
  - collection corrections and losses (never netted);
  - inventory mass balance (correction and ordinary adjustments separate; imbalance column);
  - **gross deal value facilitated — category B, not COSMY revenue (M-10)**;
  - disputes by type, status and ageing;
  - fraud flags by rule;
  - commission receivables by side;
  - commission collected, outstanding, collection rate and overdue ageing;
  - commission reconciliation (R1–R5 with unapplied receipts, credit balances, refunds, cancelled invoices and write-offs);
  - **B8 overdue commission** (restriction candidates at `overdue_restriction_days`; restriction is manual through the existing `POST /admin/orgs/{id}/restrict`).

  Every report carries its financial category. Financial (C) reports need Finance or Super Admin; the others need `reports:read`. CSV exports put the category in the header, guard against spreadsheet formula injection, and are audited (`report.exported`).
- **Audit-log viewer:** `GET /admin/audit-logs` (actor, resource, action prefix, dates) and `export.csv`, with `audit:read` (Super Admin, Compliance). Every search and export is itself audited (`audit.searched`, `audit.exported`).
- **Integrity:** `IntegrityService` with D1 (one chain per deal), D2 (current determination is the tip; cache matches) and D3 (live accruals on the current determination), as recorded in its header. The nightly job `integrity-nightly` (03:30 IST) runs R1–R5 + D1–D3 + mass balance and raises high flags; nothing is corrected. `GET /admin/reports/integrity/status` gives the on-demand result.
- **Web:** Admin Console Reports tab (category badge, notes, date range, CSV) and Audit log tab (search, export).
- **Restore drill:** `ops/restore-drill.ps1` and runbook `docs/operations/backup-restore.md`. Drill PASSED: 69 tables and 19 migrations identical, all invariants 0.
- **Security pass** (`planning/reports/security-assessment-2026-12-01.md`):
  - API headers: frame deny, `default-src 'none'` CSP, `Permissions-Policy`, COOP, HSTS on staging.
  - Web headers: `Permissions-Policy`, HSTS, COOP, report-only CSP.
  - Dependency audit: production clean; development-tooling findings recorded as SEC-01.

## 3. Tests (`apps/api/test/m7-reports.test.ts`, 8)

| Scenario | Result |
|---|---|
| All 12 reports run and state their category | Pass |
| Gross deal value is category B with the M-10 note, and includes the 1,000 kg × ₹60 deal | Pass |
| Compliance is refused financial reports (403) but reads operational ones; unknown report 404; bad dates 400 | Pass |
| CSV header carries the category; formula injection neutralised; export audited | Pass |
| Audit search by resource works, is itself logged, Finance is refused, export audited | Pass |
| Participants cannot reach the audit log | Pass |
| API security headers on every response | Pass |
| D1–D3 hold on real deals; a corrupted cache (D2) is flagged and not auto-corrected | Pass |

## 4. Remaining before go-live (from this milestone)

- SEC-01 to SEC-05 (security assessment §3): development-tooling upgrade, enforcing CSP after a staging run, an independent penetration test, provider-level protections (B23), and real e-mail and SMS delivery.
- A restore drill and a PITR test on the approved Mumbai-region provider. File-storage recovery.

## 5. Not built in M7

- P1 reports (quality distribution, buyer demand, revenue by region, platform activity) and charts.
- Academy reports (Release B).
- Automatic B8 restriction (P1 by spec).
