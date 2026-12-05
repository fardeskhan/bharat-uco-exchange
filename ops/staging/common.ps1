# Shared library for the staging operator scripts (planning/reports/staging-deployment-request-2026-12-01.md).
# Windows PowerShell 5.1 compatible, ASCII only. Requires Docker Desktop (throwaway postgres client containers) and git.
#
# Credential handling:
#   - The owner connection string is typed by the operator at a hidden prompt (Read-Host -AsSecureString) INSIDE the script process.
#     It is parsed in memory; it is never printed, logged, written to a file, put in the shell history or passed as a command argument.
#   - Non-secret libpq settings (PGHOST, PGPORT, PGUSER, PGDATABASE, PGSSLMODE, PGOPTIONS) are set in the script process only for the
#     duration of one call and handed to the client container by NAME (-e PGHOST). The PASSWORD is never an environment variable of a
#     container (docker inspect would show it): it is written as the first line of the container's stdin, where a fixed shell wrapper
#     reads it into PGPASSWORD inside the container only. No process carries it in its arguments.
#   - Script 04 hands Prisma and pg-boss (host processes) the URL in their process environment, removed afterwards.
# Target protection (Resolve-StagingTarget): exact positive match against staging-target.psd1 + a server-side identity check.

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0

$Script:RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Script:MigrationsRel = 'database/prisma/migrations'
# Staging state observed on 2 Dec 2026 (matches the deployed build 24e5787); the owner approved applying these 11.
$Script:ExpectedLastApplied = '20261129100000_spec44_dispute_agreement'
$Script:ExpectedPending = @(
  '20261130100000_notifications_email', '20261201100000_mobile_otp',
  '20261202100000_m5_commission_finance', '20261203100000_m6_disputes', '20261204100000_academy',
  '20261205100000_notifications_captured', '20261206100000_academy_authoring', '20261207100000_certificate_qr',
  '20261208100000_password_change_required', '20261209100000_overdue_ladder', '20261210100000_academy_settlement_import')
$Script:PgEnvNames = @('PGHOST', 'PGPORT', 'PGUSER', 'PGDATABASE', 'PGSSLMODE', 'PGOPTIONS', 'PGCONNECT_TIMEOUT', 'PGAPPNAME')
$Script:ClientImage = 'postgres:17-alpine'
# Runs inside the client container: reads the password from the first stdin line, then executes the client with the remaining stdin.
# No double quotes (Windows argument passing) and no globbing (set -f); the client arguments never contain spaces.
$Script:CredWrapper = 'set -f; IFS= read -r PGPASSWORD; export PGPASSWORD; exec $@'

# ---------------------------------------------------------------------------------------------------------------------------------
# Target configuration and connection-string validation (pure functions: no network, unit-tested by the harness)
# ---------------------------------------------------------------------------------------------------------------------------------

function Test-ForbiddenHost([string]$h) {
  $x = $h.ToLowerInvariant()
  if ($x -in @('localhost', '0.0.0.0', '::1', '[::1]', 'host.docker.internal', 'gateway.docker.internal')) { return $true }
  if ($x -match '^\d{1,3}(\.\d{1,3}){3}$') { return $true }                 # no raw IP addresses at all
  if ($x -match '^\[?[0-9a-f:]+\]?$') { return $true }                      # no raw IPv6 addresses
  if ($x -notmatch '\.') { return $true }                                   # single-label names (docker containers, LAN hosts)
  if ($x -match '(^|[.-])prod(uction)?([.-]|$)') { return $true }           # never a production-labelled host
  return $false
}

# Validates staging-target.psd1. Returns the config or throws with the reason.
function Assert-TargetConfig($cfg) {
  foreach ($k in 'Configured', 'ProjectRef', 'Host', 'Port', 'UrlUser', 'DbUser', 'Database', 'ApprovedReleaseCommit', 'ProductionProjectRefs') {
    if (-not $cfg.ContainsKey($k)) { throw "staging-target.psd1 is missing '$k'." }
  }
  if ($cfg.Configured -ne $true) { throw 'staging-target.psd1 is not configured (Configured = $false). Fill in the staging values first.' }
  if ($cfg.ProjectRef -notmatch '^[a-z]{20}$') { throw 'ProjectRef must be the 20-letter Supabase project reference.' }
  if ($cfg.ProductionProjectRefs -contains $cfg.ProjectRef) { throw 'ProjectRef is listed as a production project: refused.' }
  if (Test-ForbiddenHost $cfg.Host) { throw "Host '$($cfg.Host)' is not an allowed target (local, IP, single-label or production)." }
  if ($cfg.Host -notmatch '\.supabase\.(co|com)$') { throw 'Host must be a Supabase host (*.supabase.co or *.supabase.com).' }
  $refInHost = $cfg.Host -eq "db.$($cfg.ProjectRef).supabase.co"
  $refInUser = $cfg.UrlUser -match "\.$([regex]::Escape($cfg.ProjectRef))$"
  if (-not ($refInHost -or $refInUser)) { throw 'The ProjectRef must appear in the host (direct) or in the user (session pooler).' }
  if ([int]$cfg.Port -eq 6543) { throw 'Port 6543 is the transaction pooler: refused.' }
  if ([int]$cfg.Port -ne 5432) { throw 'Port must be 5432 (direct or session pooler).' }
  if (-not $cfg.UrlUser -or -not $cfg.DbUser -or -not $cfg.Database) { throw 'UrlUser, DbUser and Database are required.' }
  if ($cfg.ApprovedReleaseCommit -notmatch '^[0-9a-f]{40}$') { throw 'ApprovedReleaseCommit must be a full 40-character commit hash.' }
  return $cfg
}

function Read-TargetConfig {
  $path = Join-Path $PSScriptRoot 'staging-target.psd1'
  return Assert-TargetConfig (Import-PowerShellDataFile $path)
}

# Parses postgresql://user:password@host:port/db?sslmode=... in memory. Returns a connection object; never prints it.
function ConvertFrom-PgUrl([string]$url) {
  if ($url -notmatch '^postgres(ql)?://') { throw 'The connection string must start with postgresql://' }
  try { $u = [Uri]$url } catch { throw 'The connection string could not be parsed.' }
  $ui = $u.UserInfo
  $i = $ui.IndexOf(':')
  if ($i -lt 1) { throw 'The connection string must contain user:password.' }
  $query = @{}
  foreach ($pair in ($u.Query.TrimStart('?') -split '&' | Where-Object { $_ })) {
    $kv = $pair -split '=', 2
    $query[[Uri]::UnescapeDataString($kv[0]).ToLowerInvariant()] = if ($kv.Count -gt 1) { [Uri]::UnescapeDataString($kv[1]) } else { '' }
  }
  return [pscustomobject]@{
    Host     = $u.Host
    Port     = $(if ($u.Port -gt 0) { $u.Port } else { 5432 })
    User     = [Uri]::UnescapeDataString($ui.Substring(0, $i))
    Password = [Uri]::UnescapeDataString($ui.Substring($i + 1))
    Database = [Uri]::UnescapeDataString($u.AbsolutePath.TrimStart('/'))
    SslMode  = $(if ($query.ContainsKey('sslmode')) { $query['sslmode'] } else { '' })
    ReadOnly = $true
  }
}

# Exact positive match of a parsed connection against the validated config; enforces SSL. Returns the connection (SSL forced).
function Assert-ConnectionMatchesTarget($conn, $cfg) {
  if (Test-ForbiddenHost $conn.Host) { throw 'The connection string points to a local, IP, single-label or production host: refused.' }
  if ($conn.Host -ne $cfg.Host) { throw 'The connection host does not match staging-target.psd1: refused.' }
  if ([int]$conn.Port -eq 6543) { throw 'Port 6543 (transaction pooler) is refused.' }
  if ([int]$conn.Port -ne [int]$cfg.Port) { throw 'The connection port does not match staging-target.psd1: refused.' }
  if ($conn.User -cne $cfg.UrlUser) { throw 'The connection user does not match staging-target.psd1: refused.' }
  if ($conn.Database -cne $cfg.Database) { throw 'The connection database does not match staging-target.psd1: refused.' }
  if ($conn.SslMode -and $conn.SslMode -notin @('require', 'verify-ca', 'verify-full')) { throw "sslmode=$($conn.SslMode) is not allowed (require, verify-ca or verify-full)." }
  if (-not $conn.SslMode) { $conn.SslMode = 'require' }
  return $conn
}

# Hidden prompt inside this process for the PASSWORD ONLY (host, port, user and database come from staging-target.psd1, so no
# connection string is typed or parsed: raw passwords with # ? / @ % need no encoding). The BSTR copy is zeroed.
function Read-StagingPassword([string]$User) {
  $secure = Read-Host "Password for $User (input hidden)" -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
  if (-not $plain) { throw 'No password entered.' }
  return $plain
}

# Connection object for the validated target and the given connection-string user; prompts for its password.
function New-StagingConnection($cfg, [string]$UrlUser) {
  return [pscustomobject]@{ Host = $cfg.Host; Port = [int]$cfg.Port; User = $UrlUser; Password = (Read-StagingPassword $UrlUser)
    Database = $cfg.Database; SslMode = 'require'; ReadOnly = $true }
}

# The full positive gate used by every operator script: config + exact match + server-side identity.
function Resolve-StagingTarget([switch]$WriteEnabled) {
  $cfg = Read-TargetConfig
  $conn = Assert-ConnectionMatchesTarget (New-StagingConnection $cfg $cfg.UrlUser) $cfg
  $conn.ReadOnly = -not $WriteEnabled
  $id = Assert-DbIdentity $conn ([pscustomobject]@{ Database = $cfg.Database; DbUser = $cfg.DbUser })
  "Target confirmed: host $($conn.Host):$($conn.Port), database $($id.Database), current_user $($id.User), server $($id.ServerVersion), ssl $($id.Ssl), read-only session $($id.ReadOnly)" | Write-Host
  return [pscustomobject]@{ Conn = $conn; Config = $cfg; Identity = $id }
}

# ---------------------------------------------------------------------------------------------------------------------------------
# Database access through throwaway containers (credentials by environment-variable NAME only)
# ---------------------------------------------------------------------------------------------------------------------------------

function Use-Image([string]$Image) {
  $ErrorActionPreference = 'Continue'
  docker image inspect $Image *> $null
  if ($LASTEXITCODE -ne 0) { docker pull -q $Image *> $null; if ($LASTEXITCODE -ne 0) { throw "docker pull $Image failed (is Docker Desktop running?)" } }
}

# Docker arguments that forward the NON-SECRET libpq variables by NAME (no PGPASSWORD; asserted by the harness).
function Get-PgDockerEnvArgs { $a = @(); foreach ($n in $Script:PgEnvNames) { $a += '-e'; $a += $n }; return $a }

# Runs $Body with the non-secret libpq variables set in THIS process only; always removes them afterwards.
function Invoke-WithPgEnv($conn, [scriptblock]$Body) {
  $env:PGHOST = $conn.Host; $env:PGPORT = [string]$conn.Port; $env:PGUSER = $conn.User
  $env:PGDATABASE = $conn.Database; $env:PGSSLMODE = $conn.SslMode; $env:PGCONNECT_TIMEOUT = '15'; $env:PGAPPNAME = 'ucoex-staging-operator'
  $env:PGOPTIONS = $(if ($conn.ReadOnly) { '-c default_transaction_read_only=on' } else { '' })
  try { & $Body } finally { foreach ($n in $Script:PgEnvNames) { Remove-Item "Env:$n" -ErrorAction SilentlyContinue } }
}

# Starts docker with explicit arguments and writes $StdinText as raw UTF-8 bytes (no BOM, LF only) to its stdin.
# Returns the exit code and the combined output lines. Arguments with spaces are quoted; double quotes are refused.
function Invoke-Docker([string[]]$DockerArgs, [string]$StdinText) {
  $parts = foreach ($a in $DockerArgs) {
    if ($a.Contains('"')) { throw 'Internal: docker argument contains a double quote.' }
    if ($a -match '[\s;$&|<>]' -or $a -eq '') { '"' + $a + '"' } else { $a }
  }
  $psi = New-Object Diagnostics.ProcessStartInfo 'docker', ($parts -join ' ')
  $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
  $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
  $prev = [Console]::InputEncoding
  [Console]::InputEncoding = New-Object Text.UTF8Encoding $false   # otherwise .NET prefixes stdin with a UTF-8 BOM
  try {
    $p = [Diagnostics.Process]::Start($psi)
    $outTask = $p.StandardOutput.ReadToEndAsync(); $errTask = $p.StandardError.ReadToEndAsync()
    if ($StdinText) { $bytes = (New-Object Text.UTF8Encoding $false).GetBytes(($StdinText -replace "`r`n", "`n")); $p.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length) }
    $p.StandardInput.Close()
    $p.WaitForExit()
    $text = $outTask.Result + $errTask.Result
    return [pscustomobject]@{ Exit = $p.ExitCode; Lines = @($text -split "`r?`n") }
  } finally { [Console]::InputEncoding = $prev; $bytes = $null }
}

# Runs a postgres client program in a throwaway container: non-secret settings by NAME, the password on stdin line 1.
function Invoke-PgClient($conn, [string[]]$ClientArgs, [string]$Image = $Script:ClientImage, [string[]]$ExtraDockerArgs = @(), [string]$Stdin = '') {
  $dockerArgs = @('run', '--rm', '-i') + (Get-PgDockerEnvArgs) + $ExtraDockerArgs + @($Image, 'sh', '-c', $Script:CredWrapper, 'sh') + $ClientArgs
  return Invoke-WithPgEnv $conn { Invoke-Docker $dockerArgs ($conn.Password + "`n" + $Stdin) }
}

function Protect-Text([string]$s, $conn) {
  if ($conn -and $conn.Password) { $s = $s.Replace($conn.Password, '<redacted>') }
  return ($s -replace 'postgres(ql)?://[^ ]+', '<url>')
}

# Runs SQL through psql (stdin), output unaligned with '~' separators. Read-only connections also SET the session read-only.
function Invoke-Sql($conn, [string]$Sql, [switch]$NoSessionPrefix) {
  Use-Image $Script:ClientImage
  $prefix = if ($conn.ReadOnly -and -not $NoSessionPrefix) { "SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY;`n" } else { '' }
  $r = Invoke-PgClient $conn @('psql', '-X', '-q', '-A', '-t', '-F~', '-v', 'ON_ERROR_STOP=1') -Stdin ($prefix + $Sql)
  if ($r.Exit -ne 0) { throw ("psql failed: " + (Protect-Text ($r.Lines -join ' ') $conn)) }
  return @($r.Lines | Where-Object { $_ -ne '' })
}

# Server-side identity: database, current_user, migration history present, not a go-live (production) database, SSL and read-only.
function Assert-DbIdentity($conn, $expected) {
  # Run WITHOUT the SET prefix so the read-only check proves the setting came from the connection startup (source 'client').
  $r = @(Invoke-Sql $conn -NoSessionPrefix @"
SELECT current_database(), current_user, current_setting('server_version'),
  (SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename = '_prisma_migrations'),
  COALESCE((SELECT ssl::text FROM pg_stat_ssl WHERE pid = pg_backend_pid()), 'unknown'),
  (SELECT setting || '/' || source FROM pg_settings WHERE name = 'default_transaction_read_only');
"@)
  $p = $r[0] -split '~'
  $id = [pscustomobject]@{ Database = $p[0]; User = $p[1]; ServerVersion = $p[2]; HasMigrations = $p[3] -eq '1'; Ssl = $p[4]; ReadOnly = $p[5] }
  if ($id.Database -cne $expected.Database) { throw "Server database '$($id.Database)' is not the expected one: refused." }
  if ($id.User -cne $expected.DbUser) { throw "Server current_user '$($id.User)' is not the expected one: refused." }
  if (-not $id.HasMigrations) { throw 'No _prisma_migrations table: this is not the application database. Refused.' }
  $golive = @(Invoke-Sql $conn "SELECT key || '=' || value::text FROM system_settings WHERE key IN ('release_a_go_live','release_b_go_live') ORDER BY key;")
  if (($golive -join ',') -ne 'release_a_go_live=false,release_b_go_live=false') { throw "Release gates are not both false ($($golive -join ', ')): this may be a production database. Refused." }
  if ($conn.SslMode -ne 'disable' -and $id.Ssl -ne 'true') {
    # Through the Supabase pooler, pg_stat_ssl describes the pooler-to-database hop, not this client's connection. Prove the
    # client's own connection is encrypted from the client side (psql \conninfo); libpq with sslmode=require refuses plain text anyway.
    $ci = (@(Invoke-Sql $conn -NoSessionPrefix '\conninfo') -join ' ')
    if ($ci -notmatch 'SSL connection \(protocol: TLS') { throw 'The client connection is not encrypted (SSL): refused.' }
    $id.Ssl = 'client-TLS (' + ([regex]::Match($ci, 'protocol: (TLSv[0-9.]+)')).Groups[1].Value + ')'
  }
  if ($conn.ReadOnly -and $id.ReadOnly -ne 'on/client') {
    # The Supabase session pooler does not pass the startup option on. Every read-only Invoke-Sql session starts with
    # SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY (psql stops at the first error); prove that it is in force.
    $ro = (@(Invoke-Sql $conn "SELECT current_setting('transaction_read_only') || '/' || current_setting('default_transaction_read_only');") -join '')
    if ($ro -ne 'on/on') { throw "Read-only mode could not be enforced on this session ($ro): refused." }
    $id.ReadOnly = 'on (first statement of every session; startup option not passed by the pooler)'
  }
  if (-not $conn.ReadOnly -and $id.ReadOnly -notlike 'off/*') { throw "The write session is unexpectedly read-only ($($id.ReadOnly))." }
  return $id
}

function Get-ServerMajor($conn) { return [int][Math]::Floor([int](@(Invoke-Sql $conn "SELECT current_setting('server_version_num');")[0]) / 10000) }

# ---------------------------------------------------------------------------------------------------------------------------------
# Repository checks
# ---------------------------------------------------------------------------------------------------------------------------------

function Invoke-Git([string[]]$GitArgs) {
  $ErrorActionPreference = 'Continue'
  $o = & git -C $Script:RepoRoot @GitArgs 2>&1 | ForEach-Object { "$_" }
  return [pscustomobject]@{ Exit = $LASTEXITCODE; Out = @($o) }
}

# Migration files must be committed and identical to the approved release candidate; no local modification or untracked file.
function Assert-MigrationsCommitted([string]$ApprovedCommit) {
  if ((Invoke-Git @('cat-file', '-e', "$ApprovedCommit^{commit}")).Exit -ne 0) { throw "The approved release commit $ApprovedCommit is not in this repository." }
  if ((Invoke-Git @('merge-base', '--is-ancestor', $ApprovedCommit, 'HEAD')).Exit -ne 0) { throw 'HEAD does not contain the approved release commit.' }
  if ((Invoke-Git @('diff', '--quiet', $ApprovedCommit, 'HEAD', '--', $Script:MigrationsRel)).Exit -ne 0) { throw 'Migration files differ between the approved release commit and HEAD: refused.' }
  $st = Invoke-Git @('status', '--porcelain', '--untracked-files=all', '--', $Script:MigrationsRel)
  if ($st.Exit -ne 0 -or ($st.Out | Where-Object { $_ })) { throw 'The working tree has modified or untracked migration files: refused.' }
  return (Invoke-Git @('rev-parse', 'HEAD')).Out[0]
}

# Checksum Prisma records: SHA-256 of migration.sql bytes (files are LF by .gitattributes and unchanged per Assert-MigrationsCommitted).
function Get-RepoMigrations {
  Get-ChildItem (Join-Path $Script:RepoRoot 'database\prisma\migrations') -Directory | Sort-Object Name | ForEach-Object {
    [pscustomobject]@{ Name = $_.Name; Checksum = (Get-FileHash (Join-Path $_.FullName 'migration.sql') -Algorithm SHA256).Hash.ToLower() }
  }
}

# ---------------------------------------------------------------------------------------------------------------------------------
# Operations (called by the operator scripts after Resolve-StagingTarget, and by the harness on a disposable local database)
# ---------------------------------------------------------------------------------------------------------------------------------

function Get-MigrationState($conn) {
  $rows = @(Invoke-Sql $conn "SELECT migration_name, checksum, (finished_at IS NOT NULL), (rolled_back_at IS NOT NULL) FROM _prisma_migrations ORDER BY migration_name, started_at;")
  $db = @($rows | ForEach-Object { $p = $_ -split '~'; [pscustomobject]@{ Name = $p[0]; Checksum = $p[1]; Finished = $p[2] -eq 't'; RolledBack = $p[3] -eq 't' } })
  $repo = @(Get-RepoMigrations)
  $repoNames = @($repo | ForEach-Object Name)
  $applied = @($db | Where-Object { $_.Finished -and -not $_.RolledBack })
  $appliedNames = @($applied | ForEach-Object Name)
  $failed = @($db | Where-Object { -not $_.Finished -and -not $_.RolledBack } | ForEach-Object Name)
  $unknown = @($applied | Where-Object { $repoNames -notcontains $_.Name } | ForEach-Object Name)
  $dupes = @($appliedNames | Group-Object | Where-Object Count -gt 1 | ForEach-Object Name)
  $checksumDiff = @($applied | Where-Object { $n = $_.Name; $r = @($repo | Where-Object Name -eq $n); $r.Count -eq 1 -and $r[0].Checksum -ne $_.Checksum } | ForEach-Object Name)
  $pending = @($repoNames | Where-Object { $appliedNames -notcontains $_ })
  $last = if ($appliedNames.Count) { ($appliedNames | Sort-Object)[-1] } else { '' }
  $match = ($failed.Count -eq 0) -and ($unknown.Count -eq 0) -and ($dupes.Count -eq 0) -and ($checksumDiff.Count -eq 0) -and
    (($pending -join ',') -eq ($Script:ExpectedPending -join ',')) -and ($last -eq $Script:ExpectedLastApplied)
  return [pscustomobject]@{ Applied = $appliedNames.Count; LastApplied = $last; Pending = $pending; Failed = $failed; UnknownInDb = $unknown
    Duplicates = $dupes; ChecksumDiffers = $checksumDiff; MatchesRequest = $match }
}

# Backup of the application-owned schemas (public incl. _prisma_migrations, and pgboss if present) to a folder outside the repo.
function Invoke-StagingBackup($conn, [string]$OutDir) {
  $out = [IO.Path]::GetFullPath($OutDir).TrimEnd('\')
  if (($out + '\').StartsWith($Script:RepoRoot.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'OutDir must be outside the repository.' }
  New-Item -ItemType Directory -Force $out | Out-Null
  $image = "postgres:$(Get-ServerMajor $conn)-alpine"
  Use-Image $image
  $hasBoss = @(Invoke-Sql $conn "SELECT count(*) FROM pg_namespace WHERE nspname = 'pgboss';")[0] -eq '1'
  $schemas = @('--schema=public') + $(if ($hasBoss) { @('--schema=pgboss') } else { @() })
  $name = "staging-pre-release-$(Get-Date -Format 'yyyyMMdd-HHmmss').dump"
  $dump = Invoke-PgClient $conn (@('pg_dump', '--format=custom', '--no-owner', '--no-privileges') + $schemas + @("--file=/backup/$name")) -Image $image -ExtraDockerArgs @('-v', "${out}:/backup")
  if ($dump.Exit -ne 0) { throw ('pg_dump failed: STOP. ' + (Protect-Text ($dump.Lines -join ' ') $conn)) }
  $file = Join-Path $out $name
  if (-not (Test-Path $file)) { throw 'The dump file was not written: STOP.' }
  $size = (Get-Item $file).Length
  $listArgs = @('run', '--rm', '-v', "${out}:/backup", $image, 'pg_restore', '--list', "/backup/$name")
  $ErrorActionPreference = 'Continue'
  $toc = & docker @listArgs 2>&1 | ForEach-Object { "$_" }
  $listExit = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  if ($listExit -ne 0) { throw 'pg_restore --list failed: the archive is not readable. STOP.' }
  $required = @('TABLE public _prisma_migrations', 'TABLE DATA public _prisma_migrations', 'TABLE public users', 'TABLE DATA public users',
    'TABLE public organizations', 'TABLE public audit_logs', 'TABLE public system_settings', 'TABLE DATA public system_settings')
  $missing = @($required | Where-Object { $needle = $_; -not ($toc | Where-Object { $_ -like "* $needle *" }) })
  if ($missing.Count) { throw ('The archive lacks required entries: ' + ($missing -join '; ') + '. STOP.') }
  return [pscustomobject]@{ Dump = $name; Folder = $out; SizeBytes = $size; Sha256 = (Get-FileHash $file -Algorithm SHA256).Hash.ToLower()
    Schemas = ($schemas -join ' '); Tables = @($toc | Where-Object { $_ -match ' TABLE (public|pgboss) ' }).Count; RequiredEntries = 'present' }
}

# Builds the connection URL for Prisma and pg-boss IN MEMORY (handed over as environment variables, never as arguments).
function ConvertTo-PgUrl($conn, [string]$HostPort) {
  $u = [Uri]::EscapeDataString($conn.User); $p = [Uri]::EscapeDataString($conn.Password); $d = [Uri]::EscapeDataString($conn.Database)
  $hp = if ($HostPort) { $HostPort } else { "$($conn.Host):$($conn.Port)" }
  return "postgresql://${u}:${p}@${hp}/${d}?sslmode=$($conn.SslMode)"
}

# SQL that applies ONE repository migration exactly as Prisma records it, as a single transaction (psql --single-transaction):
# Prisma's advisory lock (serialises with any concurrent Prisma run), a guard that refuses an already-recorded migration, the
# bookkeeping row (checksum = SHA-256 of migration.sql, as Prisma computes it), the migration file, then finished_at.
# On any error the whole transaction - migration AND bookkeeping row - rolls back, so no half-applied or "failed" state remains.
# Prisma's own engine is not used because it receives the database URL, password included, as a command-line argument.
function Get-MigrationApplySql([string]$Name) {
  if ($Name -notmatch '^\d{14}_[a-z0-9_]+$') { throw "Internal: unexpected migration name $Name." }
  $path = Join-Path $Script:RepoRoot "database\prisma\migrations\$Name\migration.sql"
  $sum = (Get-FileHash $path -Algorithm SHA256).Hash.ToLower()
  $body = [IO.File]::ReadAllText($path, (New-Object Text.UTF8Encoding $false))
  return @"
SET LOCAL lock_timeout = '30s';
SELECT pg_advisory_xact_lock(72707369);
DO `$ucoex_guard`$ BEGIN
  IF EXISTS (SELECT 1 FROM public._prisma_migrations WHERE migration_name = '$Name' AND rolled_back_at IS NULL) THEN
    RAISE EXCEPTION 'migration $Name is already recorded: refused';
  END IF;
END `$ucoex_guard`$;
INSERT INTO public._prisma_migrations (id, checksum, migration_name, started_at, applied_steps_count)
  VALUES (gen_random_uuid()::text, '$sum', '$Name', now(), 0);
$body
;
UPDATE public._prisma_migrations SET finished_at = now(), applied_steps_count = 1
  WHERE migration_name = '$Name' AND finished_at IS NULL AND rolled_back_at IS NULL;
"@
}
$Script:ApplyPsqlArgs = @('psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction')

# The only write: the pending migrations (one transaction each, stop at the first error) + the pg-boss queue install, after every
# precondition. $ReadConn is the read-only twin for checks. pg-boss runs on this machine with the URL in its process ENVIRONMENT
# (node-postgres does not spawn processes). -HostProcessEndpoint exists only for the local harness (host.docker.internal does not
# resolve on the host); 04-apply-migrations.ps1 never passes it.
function Invoke-ApplyMigrations($conn, $readConn, [string]$BackupFile, [string]$BackupSha256, [string]$ApprovedCommit, [string]$HostProcessEndpoint) {
  if ($conn.ReadOnly) { throw 'Internal: the write connection is read-only.' }
  if (-not (Test-Path $BackupFile)) { throw 'The backup file does not exist: STOP.' }
  if ((Get-FileHash $BackupFile -Algorithm SHA256).Hash.ToLower() -ne $BackupSha256) { throw 'The backup file SHA-256 does not match: STOP.' }
  $head = Assert-MigrationsCommitted $ApprovedCommit
  $before = Get-MigrationState $readConn
  if (-not $before.MatchesRequest) { throw 'The database no longer matches the deployment request: STOP.' }
  foreach ($name in $before.Pending) {
    $r = Invoke-PgClient $conn $Script:ApplyPsqlArgs -Stdin (Get-MigrationApplySql $name)
    if ($r.Exit -ne 0) {
      throw ("migration $name FAILED and was rolled back (earlier ones in this run stay applied): " + (Protect-Text (($r.Lines | Where-Object { $_ }) -join ' ') $conn) + ' STOP. Do not retry; paste the output.')
    }
    Write-Host "  applied $name"
  }
  $env:DATABASE_OWNER_URL = (ConvertTo-PgUrl $conn $HostProcessEndpoint) + $(if ($conn.SslMode -ne 'disable') { '&uselibpqcompat=true' } else { '' })
  Push-Location (Join-Path $Script:RepoRoot 'database')
  try {
    $ErrorActionPreference = 'Continue'
    $q = & node scripts/install-pgboss.js 2>&1 | ForEach-Object { Protect-Text "$_" $conn }
    $qExit = $LASTEXITCODE
    $q | Write-Host
    if ($qExit -ne 0) { throw 'install-pgboss failed: STOP. Paste the output.' }
  } finally {
    $ErrorActionPreference = 'Stop'
    Remove-Item Env:DATABASE_URL, Env:DATABASE_OWNER_URL -ErrorAction SilentlyContinue
    Pop-Location
  }
  $after = Get-MigrationState $readConn
  $queues = @(Invoke-Sql $readConn "SELECT count(*) FROM pgboss.queue WHERE name NOT LIKE '__pgboss%';")[0]
  $sendIt = @(Invoke-Sql $readConn "SELECT count(*) FROM pgboss.queue WHERE name = '__pgboss__send-it';")[0]
  return [pscustomobject]@{ Head = $head; Applied = $after.Applied; Pending = $after.Pending; Failed = $after.Failed; ChecksumDiffers = $after.ChecksumDiffers
    Queues = [int]$queues; SchedulerQueue = [int]$sendIt; Migrated = ([int]$sendIt -eq 1 -and $after.Pending.Count -eq 0 -and $after.Failed.Count -eq 0 -and $after.ChecksumDiffers.Count -eq 0) }
}

# Security checks S3, S4, S5 (request section 6) on a read-only connection. Returns rows with PASS / FAIL / REVIEW / MANUAL.
function Invoke-SecurityChecks($conn) {
  if (-not $conn.ReadOnly) { throw 'Internal: security checks must use a read-only connection.' }
  $results = @()
  $s3 = @(Invoke-Sql $conn @"
SELECT 'tables', count(*) FROM information_schema.role_table_grants WHERE table_schema = 'public' AND grantee IN ('anon','authenticated')
UNION ALL SELECT 'columns', count(*) FROM information_schema.role_column_grants WHERE table_schema = 'public' AND grantee IN ('anon','authenticated')
UNION ALL SELECT 'routines', count(*) FROM information_schema.role_routine_grants WHERE routine_schema = 'public' AND grantee IN ('anon','authenticated')
UNION ALL SELECT 'schema_usage', count(*) FROM pg_roles r WHERE r.rolname IN ('anon','authenticated') AND has_schema_privilege(r.rolname, 'public', 'USAGE');
"@)
  $m = @{}; $s3 | ForEach-Object { $p = $_ -split '~'; $m[$p[0]] = [int]$p[1] }
  $ok = ($m['tables'] -eq 0) -and ($m['columns'] -eq 0)
  $results += [pscustomobject]@{ Check = 'S3 anon/authenticated grants on public tables/columns'; Detail = ($s3 -join '; '); Result = $(if ($ok) { 'PASS' } else { 'FAIL' }) }
  if ($m['routines'] -gt 0 -or $m['schema_usage'] -gt 0) {
    $results += [pscustomobject]@{ Check = 'S3 note: routine grants / schema USAGE for anon or authenticated'; Detail = "routines=$($m['routines']) schema_usage=$($m['schema_usage'])"; Result = 'REVIEW' }
  }
  $s4 = @(Invoke-Sql $conn @"
SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls FROM pg_roles WHERE rolname = 'ucoex_app';
SELECT has_schema_privilege('ucoex_app', 'public', 'CREATE');
SELECT count(*) FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid WHERE p.proname = 'ucoex_forbid_mutation' AND NOT t.tgisinternal;
SELECT count(*) FROM information_schema.role_table_grants WHERE grantee = 'ucoex_app' AND privilege_type IN ('DELETE','TRUNCATE')
  AND table_name IN ('audit_logs','system_settings_versions','academy_terms_versions','commission_overdue_notices','academy_settlement_lines');
"@)
  $role = @($s4[0] -split '~')
  $ok = ($s4.Count -ge 4) -and ($role -notcontains 't') -and ($s4[1] -eq 'f') -and ([int]$s4[3] -eq 0)
  $results += [pscustomobject]@{ Check = 'S4 ucoex_app restricted (no super/createdb/createrole/bypassrls, no CREATE, no DELETE on append-only)'
    Detail = "role=$($s4[0]) create_on_public=$($s4[1]) append_only_triggers=$($s4[2]) delete_grants_on_sample=$($s4[3])"; Result = $(if ($ok) { 'PASS' } else { 'FAIL' }) }
  $hasStorage = @(Invoke-Sql $conn "SELECT count(*) FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'buckets';")[0] -eq '1'
  $s5 = $null
  if ($hasStorage) { try { $s5 = @(Invoke-Sql $conn "SELECT name || ':' || public FROM storage.buckets ORDER BY name;") } catch { $s5 = $null } }
  if ($null -eq $s5) {
    $results += [pscustomobject]@{ Check = 'S5 storage buckets private'; Detail = 'storage.buckets not readable here: check Dashboard > Storage'; Result = 'MANUAL' }
  } else {
    $ok = -not ($s5 | Where-Object { $_ -match ':t$' })
    $results += [pscustomobject]@{ Check = 'S5 storage buckets private'; Detail = ($s5 -join ', '); Result = $(if ($ok) { 'PASS' } else { 'FAIL' }) }
  }
  return $results
}

# Wraps an operator script: any exception prints a STOP verdict (secrets redacted) and exits 1.
function Invoke-OperatorScript([scriptblock]$Body) {
  try { & $Body; exit 0 }
  catch { Write-Host ('VERDICT: STOP - ' + (Protect-Text $_.Exception.Message $null)); exit 1 }
  finally { foreach ($n in $Script:PgEnvNames + @('DATABASE_URL', 'DATABASE_OWNER_URL')) { Remove-Item "Env:$n" -ErrorAction SilentlyContinue } }
}
# Restore test + migration rehearsal for a backup archive, entirely on this machine:
# a throwaway PostgreSQL container of the server's major version (data on tmpfs, port published on 127.0.0.1 only, trust auth on
# loopback, removed afterwards) receives pg_restore --exit-on-error; the restored migration history must equal the live one; then the
# nine migrations and the pg-boss install are rehearsed on the restored copy. Staging is only READ (one read-only comparison query).
function Test-BackupRestore($conn, [string]$Folder, [string]$Dump) {
  $major = Get-ServerMajor $conn
  $image = "postgres:$major-alpine"
  Use-Image $image
  $name = 'ucoex-restore-test-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
  $ErrorActionPreference = 'Continue'
  $run = Invoke-Docker @('run', '-d', '--rm', '--name', $name, '-p', '127.0.0.1::5432', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust',
    '--tmpfs', '/var/lib/postgresql/data', '-v', "${Folder}:/backup:ro", $image) ''
  if ($run.Exit -ne 0) { throw ('Could not start the restore-test container: ' + ($run.Lines -join ' ')) }
  try {
    $ready = $false
    for ($i = 0; $i -lt 60 -and -not $ready; $i++) { Start-Sleep -Seconds 1; $ready = (Invoke-Docker @('exec', $name, 'pg_isready', '-U', 'postgres', '-h', '127.0.0.1') '').Exit -eq 0 }
    if (-not $ready) { throw 'The restore-test container did not become ready.' }
    # Objects the application schema expects to exist outside it (roles referenced by grants/functions, extensions).
    $prep = Invoke-Docker @('exec', '-i', $name, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1') (
      "CREATE ROLE ucoex_app NOLOGIN;`n" + (@(Invoke-Sql $conn "SELECT format('CREATE SCHEMA IF NOT EXISTS %I; CREATE EXTENSION IF NOT EXISTS %I SCHEMA %I;', n.nspname, e.extname, n.nspname) FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname IN ('citext', 'btree_gist');") -join "`n") + "`n")
    if ($prep.Exit -ne 0) { throw ('Restore-test preparation failed: ' + ($prep.Lines -join ' ')) }
    # Extensions are not part of a schema-filtered dump: they were created above in the same schema as on the source. Schema public
    # already exists in the fresh database, so its CREATE SCHEMA entry is left out of the restore list.
    $toc = Invoke-Docker @('exec', $name, 'sh', '-c', "pg_restore -l /backup/$Dump | grep -v ' SCHEMA - public ' > /tmp/restore.list") ''
    if ($toc.Exit -ne 0) { throw ('RESTORE FAILED (could not build the restore list): ' + ($toc.Lines -join ' ')) }
    $rest = Invoke-Docker @('exec', $name, 'pg_restore', '--exit-on-error', '--no-owner', '--no-privileges', '-U', 'postgres', '-d', 'postgres', '-L', '/tmp/restore.list', "/backup/$Dump") ''
    if ($rest.Exit -ne 0) { throw ('RESTORE FAILED (pg_restore --exit-on-error): ' + (($rest.Lines | Where-Object { $_ }) -join ' ')) }
    $q = "SELECT migration_name || '~' || checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY 1;"
    $restored = @((Invoke-Docker @('exec', '-i', $name, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t') $q).Lines | Where-Object { $_ })
    $live = @(Invoke-Sql $conn $q)
    if (($restored -join ',') -ne ($live -join ',')) { throw "The restored migration history differs from the live one ($($restored.Count) vs $($live.Count) rows): STOP." }
    $countSql = "SELECT 'users', count(*) FROM users UNION ALL SELECT 'organizations', count(*) FROM organizations UNION ALL SELECT 'audit_logs', count(*) FROM audit_logs UNION ALL SELECT 'system_settings', count(*) FROM system_settings;"
    $rc = @((Invoke-Docker @('exec', '-i', $name, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-F~') $countSql).Lines | Where-Object { $_ })
    $lc = @(Invoke-Sql $conn $countSql)
    $counts = for ($i = 0; $i -lt $lc.Count; $i++) { $l = $lc[$i] -split '~'; $r = if ($i -lt $rc.Count) { ($rc[$i] -split '~')[1] } else { '?' }; "$($l[0]) restored=$r live=$($l[1])" }
    $countsEqual = (($rc | ForEach-Object { ($_ -split '~')[1] }) -join ',') -eq (($lc | ForEach-Object { ($_ -split '~')[1] }) -join ',')
    # Rehearsal of the release on the restored copy with the SAME applier as script 04 (psql, one transaction per migration),
    # then the pg-boss install from this machine against 127.0.0.1 (trust auth on the throwaway copy: no password exists).
    $appliedHere = @($restored | ForEach-Object { ($_ -split '~')[0] })
    foreach ($mig in @(Get-RepoMigrations | Where-Object { $appliedHere -notcontains $_.Name } | ForEach-Object Name)) {
      $ap = Invoke-Docker (@('exec', '-i', $name) + $Script:ApplyPsqlArgs + @('-U', 'postgres', '-d', 'postgres')) (Get-MigrationApplySql $mig)
      if ($ap.Exit -ne 0) { throw ("REHEARSAL FAILED: migration $mig on the restored copy: " + (($ap.Lines | Where-Object { $_ }) -join ' ') + ' - do not migrate staging.') }
    }
    $port = ((Invoke-Docker @('port', $name, '5432') '').Lines | Where-Object { $_ -match '127\.0\.0\.1:(\d+)' } | Select-Object -First 1) -replace '.*:(\d+)$', '$1'
    if ($port -notmatch '^\d+$') { throw 'Could not determine the restore-test port.' }
    $env:DATABASE_OWNER_URL = "postgresql://postgres@127.0.0.1:$port/postgres?sslmode=disable"
    Push-Location (Join-Path $Script:RepoRoot 'database')
    try {
      $qb = & node scripts/install-pgboss.js 2>&1 | ForEach-Object { "$_" }
      $qExit = $LASTEXITCODE
    } finally { Pop-Location; Remove-Item Env:DATABASE_OWNER_URL -ErrorAction SilentlyContinue }
    if ($qExit -ne 0) { throw ('REHEARSAL FAILED: pg-boss install on the restored copy: ' + (($qb | Select-Object -Last 4) -join ' ')) }
    $after = @((Invoke-Docker @('exec', '-i', $name, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-F~') (
      "SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;`nSELECT count(*) FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL;`nSELECT count(*) FROM pgboss.queue WHERE name NOT LIKE '__pgboss%';`nSELECT count(*) FROM pgboss.queue WHERE name = '__pgboss__send-it';`n")).Lines | Where-Object { $_ })
    $repoCount = @(Get-RepoMigrations).Count
    $rehearsalOk = ([int]$after[0] -eq $repoCount) -and ([int]$after[1] -eq 0) -and ([int]$after[2] -eq 20) -and ([int]$after[3] -eq 1)
    if (-not $rehearsalOk) { throw "REHEARSAL FAILED: restored copy after migrate has applied=$($after[0]) failed=$($after[1]) queues=$($after[2]) (expected $repoCount/0/20)." }
    return [pscustomobject]@{ Restore = 'OK (pg_restore --exit-on-error)'; MigrationHistory = "identical to live ($($live.Count) applied)"
      RowCounts = ($counts -join '; '); RowCountsEqual = $countsEqual; Rehearsal = "OK: $($after[0]) applied, 0 failed, $($after[2]) queues on the restored copy" }
  } finally {
    $ErrorActionPreference = 'Continue'
    Invoke-Docker @('rm', '-f', $name) '' | Out-Null
    $ErrorActionPreference = 'Stop'
  }
}
