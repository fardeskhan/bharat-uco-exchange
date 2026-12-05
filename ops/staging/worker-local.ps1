# Local worker for the STAGING demo (zero hosting cost): runs apps/api/dist/worker.js on this PC against Supabase staging.
#   start : powershell -ExecutionPolicy Bypass -File ops\staging\worker-local.ps1 start -EnvFile <secrets file>
#   status: powershell -ExecutionPolicy Bypass -File ops\staging\worker-local.ps1 status
#   stop  : press Ctrl+C in the window where it runs (graceful: pg-boss finishes or releases active jobs, up to 5 s);
#           or, from any window: powershell -ExecutionPolicy Bypass -File ops\staging\worker-local.ps1 stop
#
# Credentials:
#   - DATABASE_URL is built in memory for the APPLICATION role ucoex_app.<ProjectRef> on the host/port/database of
#     staging-target.psd1; its password is asked at a hidden prompt. The owner role is never used.
#   - The other application secrets (FIELD_ENCRYPTION_KEY, IDENTIFIER_HASH_PEPPER, JWT_*_PEM, S3_*) must be the SAME values as on
#     the Render API (the worker decrypts what the API encrypted). They are read from -EnvFile (KEY=VALUE lines), which must be
#     git-ignored or outside the repository. Only the allow-listed keys below are taken; DATABASE_URL / owner URLs in the file are
#     ignored. Values are never printed; only missing key NAMES are reported.
#   - Everything reaches node through its process environment, never its command line.
# Safety: APP_ENV=staging, MAIL_MODE=capture, SMS_MODE=capture, ACADEMY_GATEWAY_MODE=off are forced here, whatever the file says.
# Single instance: a machine-wide mutex plus a check for any other running worker.js process.
param(
  [Parameter(Mandatory, Position = 0)][ValidateSet('start', 'stop', 'status')][string]$Action,
  [string]$EnvFile
)
. (Join-Path $PSScriptRoot 'common.ps1')
$ErrorActionPreference = 'Stop'
$WorkerJs = Join-Path $Script:RepoRoot 'apps\api\dist\worker.js'
$FileKeys = @('FIELD_ENCRYPTION_KEY', 'IDENTIFIER_HASH_PEPPER', 'JWT_PRIVATE_KEY_PEM', 'JWT_PUBLIC_KEY_PEM', 'S3_ENDPOINT', 'S3_REGION',
  'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'S3_BUCKET_PREFIX', 'S3_FORCE_PATH_STYLE', 'WEB_ORIGIN', 'MAIL_FROM', 'MAIL_REPLY_TO')
$RequiredKeys = @('FIELD_ENCRYPTION_KEY', 'IDENTIFIER_HASH_PEPPER', 'JWT_PRIVATE_KEY_PEM', 'JWT_PUBLIC_KEY_PEM', 'S3_ENDPOINT',
  'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'S3_BUCKET_PREFIX', 'WEB_ORIGIN')
$Forced = [ordered]@{ APP_ENV = 'staging'; MAIL_MODE = 'capture'; SMS_MODE = 'capture'; ACADEMY_GATEWAY_MODE = 'off'; NODE_ENV = 'production' }

function Get-WorkerProcesses {
  @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -match 'dist[\\/]worker\.js' })
}

# Parses KEY=VALUE lines (optional quotes; \n escapes in PEM values are turned into newlines). Returns only allow-listed keys.
function Read-EnvFile([string]$Path) {
  $full = (Resolve-Path $Path).Path
  $inRepo = ($full + '\').StartsWith($Script:RepoRoot.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)
  if ($inRepo) {
    $ErrorActionPreference = 'Continue'; & git -C $Script:RepoRoot check-ignore -q -- $full; $ignored = $LASTEXITCODE -eq 0; $ErrorActionPreference = 'Stop'
    if (-not $ignored) { throw "The env file is inside the repository and NOT git-ignored: refused." }
  }
  $vals = @{}
  $lines = [IO.File]::ReadAllLines($full)
  for ($i = 0; $i -lt $lines.Count; $i++) {
    if ($lines[$i] -notmatch '^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)$') { continue }
    $k = $Matches[1]; $v = $Matches[2].Trim()
    if ($FileKeys -notcontains $k) { continue }
    if ($v.StartsWith('"') -and -not ($v.Length -gt 1 -and $v.EndsWith('"'))) {   # multi-line quoted value (PEM)
      $buf = New-Object Text.StringBuilder; [void]$buf.Append($v.Substring(1))
      while (++$i -lt $lines.Count) { $l = $lines[$i]; if ($l.TrimEnd().EndsWith('"')) { [void]$buf.Append("`n" + $l.TrimEnd().TrimEnd('"')); break }; [void]$buf.Append("`n" + $l) }
      $v = $buf.ToString()
    } elseif (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'"))) { $v = $v.Substring(1, $v.Length - 2) }
    $vals[$k] = $v.Replace('\n', "`n")
  }
  return $vals
}

switch ($Action) {
  'status' {
    $p = @(Get-WorkerProcesses)
    if ($p.Count) { $p | ForEach-Object { Write-Host "RUNNING: worker.js pid $($_.ProcessId), started $($_.CreationDate)" } } else { Write-Host 'NOT RUNNING: no local worker.js process.' }
  }
  'stop' {
    $p = @(Get-WorkerProcesses)
    if (-not $p.Count) { Write-Host 'NOT RUNNING.'; break }
    Write-Host 'Preferred: press Ctrl+C in the worker window (graceful). Forcing stop now; pg-boss re-queues any job that was active.'
    $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Host "stopped pid $($_.ProcessId)" }
  }
  'start' {
    $mutex = New-Object Threading.Mutex($false, 'Global\UCOEX-staging-local-worker')
    if (-not $mutex.WaitOne(0)) { throw 'Another worker-local.ps1 start is already running on this PC: refused (single instance).' }
    try {
      if (@(Get-WorkerProcesses).Count) { throw 'A worker.js process is already running on this PC: refused (single instance). Use status / stop.' }
      if (-not (Test-Path $WorkerJs)) { throw 'apps\api\dist\worker.js is missing: run  pnpm --filter @ucoex/shared build; pnpm --filter @ucoex/database build; pnpm --filter @ucoex/api build' }
      if (-not $EnvFile) { throw 'Give -EnvFile <path to the staging secrets file> (git-ignored, same values as the Render API).' }
      $cfg = Read-TargetConfig
      $vals = Read-EnvFile $EnvFile
      $missing = @($RequiredKeys | Where-Object { -not $vals.ContainsKey($_) -or -not $vals[$_] })
      if ($missing.Count) { throw ('The env file lacks: ' + ($missing -join ', ') + ' (names only; copy the values from the Render API environment).') }
      if ($vals['WEB_ORIGIN'] -notmatch '^https://') { throw 'WEB_ORIGIN must be the https staging web URL.' }
      $appUser = "ucoex_app.$($cfg.ProjectRef)"
      $conn = New-StagingConnection $cfg $appUser
      $conn.ReadOnly = $true
      $who = @(Invoke-Sql $conn -NoSessionPrefix "SELECT current_user, (SELECT count(*) FROM pgboss.queue WHERE name NOT LIKE '__pgboss%') || '/' || (SELECT count(*) FROM pgboss.queue WHERE name = '__pgboss__send-it'), (SELECT rolsuper FROM pg_roles WHERE rolname = current_user);")[0] -split '~'
      if ($who[0] -ne 'ucoex_app' -or $who[2] -ne 'f') { throw "Unexpected database role ($($who[0])): refused." }
      Write-Host "Database: logged in as $($who[0]) (not superuser) on $($cfg.Host); pg-boss queues (application/internal scheduler): $($who[1])"
      if ($who[1] -ne '20/1') { throw 'pg-boss is not fully installed (need 20 application queues and the internal __pgboss__send-it queue): run the staging install first.' }
      foreach ($k in $vals.Keys) { Set-Item "Env:$k" $vals[$k] }
      foreach ($k in $Forced.Keys) { Set-Item "Env:$k" $Forced[$k] }
      foreach ($k in 'DATABASE_OWNER_URL', 'RESEND_API_KEY', 'MSG91_AUTH_KEY', 'ACADEMY_GATEWAY_KEY_SECRET', 'ACADEMY_GATEWAY_WEBHOOK_SECRET') { Remove-Item "Env:$k" -ErrorAction SilentlyContinue }
      $env:DATABASE_URL = (ConvertTo-PgUrl $conn) + '&uselibpqcompat=true'
      $conn.Password = $null; $vals = $null
      Write-Host "Starting worker (APP_ENV=staging, MAIL_MODE=capture, SMS_MODE=capture, ACADEMY_GATEWAY_MODE=off). Press Ctrl+C to stop gracefully."
      Push-Location $Script:RepoRoot
      try { & node $WorkerJs; Write-Host "Worker exited with code $LASTEXITCODE." }
      finally { Pop-Location }
    } finally {
      foreach ($k in @('DATABASE_URL') + $FileKeys + @($Forced.Keys)) { Remove-Item "Env:$k" -ErrorAction SilentlyContinue }
      $mutex.ReleaseMutex(); $mutex.Dispose()
    }
  }
}
