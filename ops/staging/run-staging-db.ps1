# One-prompt staging database run: asks for the ucoex_owner password ONCE (hidden), then, in order:
#   1. target + server identity check (read-only session)        5. database security checks S3/S4/S5
#   2. repository check (migration files = approved release)      6. migration plan printed
#   3. migration state: nothing pending -> stop here, no writes    7. writes ONLY if the operator types APPLY at the prompt:
#   4. backup + full restore test + rehearsal of the migrations        the pending migrations (one transaction each) + pg-boss
# Any failed check is a STOP before anything is written.
#   powershell -ExecutionPolicy Bypass -File ops\staging\run-staging-db.ps1 [-OutDir D:\staging-backups]
param([string]$OutDir = 'D:\staging-backups')
. (Join-Path $PSScriptRoot 'common.ps1')
Invoke-OperatorScript {
  $t = Resolve-StagingTarget
  $head = Assert-MigrationsCommitted $t.Config.ApprovedReleaseCommit
  Write-Host "[2] Repository: HEAD $head contains approved release; migration files identical and clean."
  $s = Get-MigrationState $t.Conn
  Write-Host "[3] Migration state: applied $($s.Applied), last $($s.LastApplied), pending $($s.Pending.Count), failed $($s.Failed.Count), unknown $($s.UnknownInDb.Count), checksum differs $($s.ChecksumDiffers.Count)"
  $s.Pending | ForEach-Object { Write-Host "      pending: $_" }
  $sec = Invoke-SecurityChecks $t.Conn
  if ($s.Pending.Count -eq 0 -and $s.Failed.Count -eq 0 -and $s.UnknownInDb.Count -eq 0 -and $s.ChecksumDiffers.Count -eq 0) {
    $sec | Format-Table -AutoSize -Wrap | Out-String | Write-Host
    if ($sec.Result -contains 'FAIL') { throw 'a security check failed.' }
    Write-Host 'VERDICT: NO MIGRATIONS NEEDED - the database already matches the release. Nothing was written.'
    return
  }
  if (-not $s.MatchesRequest) { throw 'the migration state is not the expected one (exactly the approved pending list, nothing failed/unknown/changed); nothing written.' }
  Write-Host '[4] Backup, full restore test and rehearsal on a throwaway local copy ...'
  $b = Invoke-StagingBackup $t.Conn $OutDir
  $r = Test-BackupRestore $t.Conn $b.Folder $b.Dump
  Write-Host "    backup: $($b.Folder)\$($b.Dump), $($b.SizeBytes) bytes, sha256 $($b.Sha256), $($b.Tables) tables ($($b.Schemas))"
  Write-Host "    restore: $($r.Restore); history $($r.MigrationHistory); counts equal $($r.RowCountsEqual) ($($r.RowCounts))"
  Write-Host "    rehearsal: $($r.Rehearsal)"
  Write-Host '[5] Security checks:'
  $sec | Format-Table -AutoSize -Wrap | Out-String | Write-Host
  if ($sec.Result -contains 'FAIL') { throw 'a security check failed; nothing written.' }
  Write-Host '[6] MIGRATION PLAN - writes to the STAGING database:'
  $s.Pending | ForEach-Object { Write-Host "      apply $_ (one transaction, with its _prisma_migrations row)" }
  Write-Host '      then install/upgrade the pg-boss schema and its 20 queues; stop at the first error.'
  Write-Host "      rollback reference: $($b.Dump) (sha256 $($b.Sha256)) + the Supabase dashboard backup."
  $answer = Read-Host '[7] Type APPLY to write these migrations to staging (anything else stops without writing)'
  # Case-insensitive; any other answer stops without writing.
  if ("$answer".Trim() -ne 'APPLY') { Write-Host 'VERDICT: STOPPED BY OPERATOR - checks passed, nothing was written.'; return }
  $write = $t.Conn.PSObject.Copy(); $write.ReadOnly = $false
  $null = Assert-DbIdentity $write ([pscustomobject]@{ Database = $t.Config.Database; DbUser = $t.Config.DbUser })
  $a = Invoke-ApplyMigrations $write $t.Conn (Join-Path $b.Folder $b.Dump) $b.Sha256 $t.Config.ApprovedReleaseCommit
  $a | Format-List Head, Applied, Pending, Failed, ChecksumDiffers, Queues | Out-String | Write-Host
  if ($a.Migrated -and $a.Queues -eq 20) { Write-Host 'VERDICT: MIGRATED - all repository migrations applied; 20 pg-boss queues.' }
  else { throw 'the post-migration state is not as expected.' }
}
