# Restore drill report — 1 December 2026

**Result: PASSED** (local development database, synthetic data). Evidence: `planning/reports/drills/restore-drill-20261201155755.json`. Procedure: `docs/operations/backup-restore.md`, script `ops/restore-drill.ps1`.

| Item | Value |
|---|---|
| Source | `ucoex` (local Docker `postgres:16-alpine`, PostgreSQL 16.15), migrations through M6 |
| Backup | `pg_dump -Fc`, 590,590 bytes, SHA-256 `d7fee70a…d2191f`, 1.1 s |
| Restore | `pg_restore --exit-on-error` into `ucoex_restore_drill_20261201155755`, 2.7 s |
| Tables compared | 69: no row-count differences |
| Migrations | 19 applied, identical in source and copy |
| R1 obligation balance = ledger | 0 failures |
| D1 / D2 / D3 determination invariants | 0 / 0 / 0 |
| Inventory mass balance | 0 failures |
| Append-only triggers / guard triggers present | 22 / 16 |
| Grants to `ucoex_app` | 289 |
| Clean-up | Throwaway database dropped; dump removed from the container |

## What this does and does not prove

- **Proves:** a logical backup of the full schema and data restores without errors into PostgreSQL 16. Controls are restored with it (triggers, SECURITY DEFINER functions, grants). Financial and determination invariants hold on the restored copy.
- **Does not prove:**
  - Restore on the production provider: none is chosen (B23 / AUD-02).
  - Point-in-time recovery.
  - Object-storage (file) recovery.
  - The RTO under incident conditions.

  These need a staging drill on the approved Mumbai-region provider before go-live (§19.6 quality gate).
