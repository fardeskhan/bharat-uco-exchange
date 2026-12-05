# TEST HELPER (local development database only): runs apps/api/dist/worker.js with the repository .env, which must point at
# localhost. Used to verify job locking, schedule de-duplication and graceful shutdown without touching staging.
# Prints no configuration values.
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
foreach ($line in [IO.File]::ReadAllLines((Join-Path $repo '.env'))) {
  if ($line -match '^\s*([A-Z0-9_]+)\s*=\s*(.*)$') { $v = $Matches[2].Trim(); if ($v.Length -ge 2 -and $v[0] -eq '"' -and $v[-1] -eq '"') { $v = $v.Substring(1, $v.Length - 2) }; Set-Item "Env:$($Matches[1])" $v.Replace('\n', "`n") }
}
if ($env:DATABASE_URL -notmatch '@(localhost|127\.0\.0\.1):') { throw 'This helper runs only against a localhost database.' }
$env:APP_ENV = 'local'; $env:MAIL_MODE = 'capture'; $env:SMS_MODE = 'capture'; $env:ACADEMY_GATEWAY_MODE = 'off'
Push-Location $repo
try { & node (Join-Path $repo 'apps\api\dist\worker.js'); Write-Host "Worker exited with code $LASTEXITCODE." } finally { Pop-Location }
