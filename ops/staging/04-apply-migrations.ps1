# D2 - apply the nine pending migrations and install the job queues (request section 4). WRITES TO THE STAGING DATABASE.
# Run only after: 01 (BACKUP OK + Supabase dashboard backup recorded), 02 (MATCH), 03 (passed) and the go-ahead in chat.
#   powershell -ExecutionPolicy Bypass -File ops\staging\04-apply-migrations.ps1 -BackupFile 'D:\staging-backups\<dump>' -BackupSha256 <sha256>
# Preconditions enforced here, in order: target config + exact match + server identity (read-only twin first), backup file present
# with the recorded SHA-256, migration files committed and identical to the approved release, database state still MATCHES.
# Only then is a write-enabled session used: each pending migration is applied by psql as ONE transaction together with its Prisma
# bookkeeping row (same checksum Prisma records; stops at the first error, which rolls that migration back completely), then the
# pg-boss queue install. Prisma's own engine is not used: it receives the database URL, password included, as a process argument.
param(
  [Parameter(Mandatory)][string]$BackupFile,
  [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$BackupSha256
)
. (Join-Path $PSScriptRoot 'common.ps1')
Invoke-OperatorScript {
  $t = Resolve-StagingTarget
  $write = $t.Conn.PSObject.Copy(); $write.ReadOnly = $false
  $null = Assert-DbIdentity $write ([pscustomobject]@{ Database = $t.Config.Database; DbUser = $t.Config.DbUser })
  $r = Invoke-ApplyMigrations $write $t.Conn $BackupFile $BackupSha256 $t.Config.ApprovedReleaseCommit
  $r | Format-List Head, Applied, Pending, Failed, ChecksumDiffers, Queues | Out-String | Write-Host
  if ($r.Migrated -and $r.Queues -eq 20) { Write-Host 'VERDICT: MIGRATED - all repository migrations applied; 20 pg-boss queues.' }
  else { throw 'the post-migration state is not as expected; paste this output.' }
}
