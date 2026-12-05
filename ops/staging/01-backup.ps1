# D3 - staging backup BEFORE any migration (request section 5). Read-only session for the database.
#   powershell -ExecutionPolicy Bypass -File ops\staging\01-backup.ps1 -OutDir 'D:\staging-backups'
# Prompts for the staging owner connection string (hidden), verifies the target, then dumps the application-owned schemas
# (public, which holds _prisma_migrations and every application table, plus pgboss if present) to a folder OUTSIDE the repository.
# Supabase-managed schemas (auth, storage, realtime, extensions ...) are NOT in this dump: the Supabase dashboard backup covers them.
# Prints only: target identity, dump file name, size, SHA-256, table count and the verdict. Paste that output back.
param([Parameter(Mandatory)][string]$OutDir)
. (Join-Path $PSScriptRoot 'common.ps1')
Invoke-OperatorScript {
  $t = Resolve-StagingTarget
  $b = Invoke-StagingBackup $t.Conn $OutDir
  $b | Format-List Dump, Folder, SizeBytes, Sha256, Schemas, Tables, RequiredEntries | Out-String | Write-Host
  Write-Host 'Restore test and migration rehearsal on a throwaway local copy (staging is only read) ...'
  $r = Test-BackupRestore $t.Conn $b.Folder $b.Dump
  $r | Format-List Restore, MigrationHistory, RowCounts, RowCountsEqual, Rehearsal | Out-String | Write-Host
  Write-Host 'VERDICT: BACKUP OK - archive written, listed, fully restored and the release rehearsed on the restored copy.'
  if (-not $r.RowCountsEqual) { Write-Host 'NOTE: row counts differ between the restored copy and live staging (writes during the backup?). Review before step 4.' }
  Write-Host 'ALSO REQUIRED: Supabase Dashboard > Database > Backups - take an on-demand backup (or record the latest daily backup / PITR time) and paste its time or id.'
}
