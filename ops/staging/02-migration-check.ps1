# Step 0 - READ-ONLY migration check (request section 4). The session is read-only from connection start; nothing is changed.
#   powershell -ExecutionPolicy Bypass -File ops\staging\02-migration-check.ps1
# Verifies: the target (positive identity), the repository (migration files committed and identical to the approved release commit),
# and the database (exactly the nine listed migrations pending, last applied = mobile_otp, no failed, unknown, duplicate or
# checksum-changed migration). Paste the output back. Continue only on VERDICT: MATCH.
. (Join-Path $PSScriptRoot 'common.ps1')
Invoke-OperatorScript {
  $t = Resolve-StagingTarget
  $head = Assert-MigrationsCommitted $t.Config.ApprovedReleaseCommit
  Write-Host "Repository: HEAD $head contains approved release $($t.Config.ApprovedReleaseCommit); migration files identical and clean."
  $s = Get-MigrationState $t.Conn
  $s | Format-List Applied, LastApplied, Failed, UnknownInDb, Duplicates, ChecksumDiffers | Out-String | Write-Host
  Write-Host 'Pending:'; $s.Pending | ForEach-Object { Write-Host "  $_" }
  if ($s.MatchesRequest) { Write-Host 'VERDICT: MATCH - the staging state matches the deployment request section 4.' }
  else { throw 'the staging state differs from the deployment request; do not migrate.' }
}
