# Credential check after a password rotation. READ-ONLY: one login attempt and SELECT current_user; nothing is changed.
#   powershell -ExecutionPolicy Bypass -File ops\staging\00-credential-check.ps1 -Role owner
#   powershell -ExecutionPolicy Bypass -File ops\staging\00-credential-check.ps1 -Role app
# Asks (hidden) for the PASSWORD only; host, port, database and user come from staging-target.psd1
# (owner = UrlUser, app = ucoex_app.<ProjectRef>). Reports LOGIN OK or LOGIN REFUSED.
param([Parameter(Mandatory)][ValidateSet('owner', 'app')][string]$Role)
. (Join-Path $PSScriptRoot 'common.ps1')
Invoke-OperatorScript {
  $cfg = Read-TargetConfig
  $user = if ($Role -eq 'owner') { $cfg.UrlUser } else { "ucoex_app.$($cfg.ProjectRef)" }
  $conn = New-StagingConnection $cfg $user
  try {
    $r = @(Invoke-Sql $conn -NoSessionPrefix "SELECT current_user, COALESCE((SELECT ssl::text FROM pg_stat_ssl WHERE pid = pg_backend_pid()), 'unknown'), current_setting('default_transaction_read_only');")
    $p = $r[0] -split '~'
    Write-Host "Role checked: $Role ($user) on $($conn.Host):$($conn.Port)"
    Write-Host "VERDICT: LOGIN OK - current_user $($p[0]), ssl $($p[1]), read-only session $($p[2])"
  } catch {
    if ($_.Exception.Message -match 'password authentication failed|authentication failed|SASL|Tenant or user not found') {
      Write-Host "Role checked: $Role ($user) on $($conn.Host):$($conn.Port)"
      Write-Host 'VERDICT: LOGIN REFUSED - the server rejected this password.'
    } else { throw }
  }
}
