# D5 - database-side security checks S3, S4, S5 (request section 6). The session is read-only from connection start.
#   powershell -ExecutionPolicy Bypass -File ops\staging\03-db-security-checks.ps1
# Paste the output back. Any FAIL stops the deployment (remediation is a separately approved change).
. (Join-Path $PSScriptRoot 'common.ps1')
Invoke-OperatorScript {
  $t = Resolve-StagingTarget
  $results = Invoke-SecurityChecks $t.Conn
  $results | Format-Table -AutoSize -Wrap | Out-String | Write-Host
  if ($results.Result -contains 'FAIL') { throw 'a security check failed.' }
  Write-Host 'VERDICT: database checks passed (REVIEW/MANUAL items need your confirmation).'
}
