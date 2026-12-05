# Self-test for the staging operator library. NEVER connects to staging and never configures a local host as a staging target.
#   powershell -ExecutionPolicy Bypass -File ops\staging\tests\selftest.ps1
# Part A: pure gate tests (target config, connection-string parsing, exact matching) with synthetic values; no network.
# Part B: library operations against a DISPOSABLE database on the local development PostgreSQL (docker compose, localhost:55432),
#         using a temporary login role with a random password; the database and role are dropped at the end.
# Requires Docker Desktop, the local dev postgres container (ucoex-local-postgres-1, administered through its own superuser) and pnpm install.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\common.ps1')
$Script:Results = New-Object System.Collections.ArrayList

function Add-Result([string]$Name, [bool]$Ok, [string]$Detail = '') {
  [void]$Script:Results.Add([pscustomobject]@{ Result = $(if ($Ok) { 'PASS' } else { 'FAIL' }); Test = $Name; Detail = $Detail })
}
function Test-Throws([string]$Name, [scriptblock]$Body, [string]$Pattern) {
  try { & $Body | Out-Null; Add-Result $Name $false 'did not throw' }
  catch { $m = $_.Exception.Message; Add-Result $Name ($m -match $Pattern) $m }
}
function Test-NoThrow([string]$Name, [scriptblock]$Body) {
  try { $r = & $Body; Add-Result $Name $true ''; return $r } catch { Add-Result $Name $false $_.Exception.Message; return $null }
}
function New-RandomSecret([int]$Length = 28) {
  $chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'.ToCharArray()
  $bytes = New-Object byte[] $Length
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  return -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
}

# =================================================================================================================================
# Part A - gate (synthetic values only)
# =================================================================================================================================
$ref = 'abcdefghijklmnopqrst'
function New-Cfg([hashtable]$Override = @{}) {
  $c = @{ Configured = $true; ProjectRef = $ref; Host = 'aws-0-ap-south-1.pooler.supabase.com'; Port = 5432; UrlUser = "postgres.$ref"
    DbUser = 'postgres'; Database = 'postgres'; ApprovedReleaseCommit = ('a' * 40); ProductionProjectRefs = @() }
  foreach ($k in $Override.Keys) { $c[$k] = $Override[$k] }
  return $c
}
$fake = 'Sy%40nth%3Aetic-pw'   # synthetic, URL-encoded "Sy@nth:etic-pw"
$goodUrl = "postgresql://postgres.${ref}:${fake}@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require"

Test-NoThrow 'A01 valid session-pooler config accepted' { Assert-TargetConfig (New-Cfg) } | Out-Null
Test-NoThrow 'A02 valid direct config accepted' { Assert-TargetConfig (New-Cfg @{ Host = "db.$ref.supabase.co"; UrlUser = 'postgres' }) } | Out-Null
Test-NoThrow 'A03 shipped staging-target.psd1 is valid' { Read-TargetConfig } | Out-Null
Test-Throws 'A04 Configured=$false refused' { Assert-TargetConfig (New-Cfg @{ Configured = $false }) } 'not configured'
Test-Throws 'A05 localhost refused' { Assert-TargetConfig (New-Cfg @{ Host = 'localhost' }) } 'not an allowed target'
Test-Throws 'A06 127.0.0.1 refused' { Assert-TargetConfig (New-Cfg @{ Host = '127.0.0.1' }) } 'not an allowed target'
Test-Throws 'A07 host.docker.internal refused' { Assert-TargetConfig (New-Cfg @{ Host = 'host.docker.internal' }) } 'not an allowed target'
Test-Throws 'A08 single-label docker host refused' { Assert-TargetConfig (New-Cfg @{ Host = 'postgres' }) } 'not an allowed target'
Test-Throws 'A09 arbitrary remote host refused' { Assert-TargetConfig (New-Cfg @{ Host = 'db.example.com' }) } 'Supabase host'
Test-Throws 'A10 production-labelled host refused' { Assert-TargetConfig (New-Cfg @{ Host = 'prod.pooler.supabase.com' }) } 'not an allowed target'
Test-Throws 'A11 port 6543 refused' { Assert-TargetConfig (New-Cfg @{ Port = 6543 }) } '6543'
Test-Throws 'A12 production project ref refused' { Assert-TargetConfig (New-Cfg @{ ProductionProjectRefs = @($ref) }) } 'production project'
Test-Throws 'A13 project ref absent from host and user refused' { Assert-TargetConfig (New-Cfg @{ UrlUser = 'postgres' }) } 'ProjectRef must appear'
Test-Throws 'A14 short release commit refused' { Assert-TargetConfig (New-Cfg @{ ApprovedReleaseCommit = 'd91c4b2' }) } 'full 40-character'
Test-Throws 'A15 malformed project ref refused' { Assert-TargetConfig (New-Cfg @{ ProjectRef = 'abc' }) } '20-letter'

$cfg = Assert-TargetConfig (New-Cfg)
$p = ConvertFrom-PgUrl $goodUrl
Add-Result 'A16 URL parsed in memory (user, host, port, db, decoded password, sslmode)' (
  $p.User -ceq "postgres.$ref" -and $p.Host -eq $cfg.Host -and $p.Port -eq 5432 -and $p.Database -eq 'postgres' -and
  $p.Password -ceq 'Sy@nth:etic-pw' -and $p.SslMode -eq 'require')
Test-NoThrow 'A17 exact match accepted' { Assert-ConnectionMatchesTarget (ConvertFrom-PgUrl $goodUrl) $cfg } | Out-Null
$noSsl = Assert-ConnectionMatchesTarget (ConvertFrom-PgUrl ($goodUrl -replace '\?sslmode=require', '')) $cfg
Add-Result 'A18 missing sslmode forced to require' ($noSsl.SslMode -eq 'require')
Test-Throws 'A19 different host refused' { Assert-ConnectionMatchesTarget (ConvertFrom-PgUrl ($goodUrl -replace 'aws-0-ap-south-1', 'aws-0-eu-west-1')) $cfg } 'host does not match'
Test-Throws 'A20 local host in URL refused' { Assert-ConnectionMatchesTarget (ConvertFrom-PgUrl "postgresql://postgres.${ref}:x@localhost:5432/postgres") $cfg } 'local, IP'
Test-Throws 'A21 port 6543 in URL refused' { Assert-ConnectionMatchesTarget (ConvertFrom-PgUrl ($goodUrl -replace ':5432/', ':6543/')) $cfg } '6543'
Test-Throws 'A22 different user refused' { Assert-ConnectionMatchesTarget (ConvertFrom-PgUrl ($goodUrl -replace "postgres\.$ref", "other.$ref")) $cfg } 'user does not match'
Test-Throws 'A23 different database refused' { Assert-ConnectionMatchesTarget (ConvertFrom-PgUrl ($goodUrl -replace '/postgres\?', '/Postgres?')) $cfg } 'database does not match'
Test-Throws 'A24 sslmode=disable refused' { Assert-ConnectionMatchesTarget (ConvertFrom-PgUrl ($goodUrl -replace 'require', 'disable')) $cfg } 'not allowed'
Test-Throws 'A25 sslmode=prefer refused' { Assert-ConnectionMatchesTarget (ConvertFrom-PgUrl ($goodUrl -replace 'require', 'prefer')) $cfg } 'not allowed'
Test-Throws 'A26 non-postgres scheme refused' { ConvertFrom-PgUrl 'mysql://a:b@h.supabase.com/x' } 'must start with'
$envArgs = Get-PgDockerEnvArgs
Add-Result 'A27 docker env arguments carry names only, and never PGPASSWORD' (-not ($envArgs | Where-Object { $_ -match '=' -or $_ -eq 'PGPASSWORD' -or ($_ -ne '-e' -and $Script:PgEnvNames -notcontains $_) })) ($envArgs -join ' ')

# Operator scripts as the operator would run them, with the shipped (unconfigured) target file: must refuse BEFORE any prompt.
foreach ($s in '00-credential-check.ps1', '01-backup.ps1', '02-migration-check.ps1', '03-db-security-checks.ps1', '04-apply-migrations.ps1') {
  $a = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot "..\$s"))
  if ($s -eq '00-credential-check.ps1') { $a += @('-Role', 'owner') }
  if ($s -eq '01-backup.ps1') { $a += @('-OutDir', $env:TEMP) }
  if ($s -eq '04-apply-migrations.ps1') { $a += @('-BackupFile', 'x', '-BackupSha256', ('0' * 64)) }
  $ErrorActionPreference = 'Continue'
  $o = (& powershell @a 2>&1 | ForEach-Object { "$_" }) -join ' '
  $code = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  Add-Result "A28 $s stops at the hidden password prompt when it cannot ask (exit 1, nothing connected)" ($code -eq 1 -and $o -match 'VERDICT: STOP' -and $o -notmatch 'Target confirmed|LOGIN') $o
}
# Static checks on the operator files.
$opFiles = Get-ChildItem (Join-Path $PSScriptRoot '..') -File | Where-Object { $_.Extension -in '.ps1', '.psd1' }
$selftestRefs = @($opFiles | Select-String -Pattern 'SELFTEST' -SimpleMatch)
Add-Result 'A29 no self-test bypass in operator scripts' ($selftestRefs.Count -eq 0) (($selftestRefs | ForEach-Object { "$($_.Filename):$($_.LineNumber)" }) -join ', ')
$plainPrompt = @($opFiles | Select-String -Pattern 'Read-Host' | Where-Object { $_.Line -notmatch 'AsSecureString' })
Add-Result 'A30 every Read-Host is -AsSecureString' ($plainPrompt.Count -eq 0)
$envRead = @($opFiles | Select-String -Pattern '\$env:DATABASE_OWNER_URL\b(?!\s*=)')
Add-Result 'A31 no operator script reads a credential from the shell environment' ($envRead.Count -eq 0) (($envRead | ForEach-Object { "$($_.Filename):$($_.LineNumber)" }) -join ', ')
$nonAscii = @($opFiles + (Get-Item (Join-Path $PSScriptRoot '..\README.md')) + (Get-Item $PSCommandPath) | Where-Object { [IO.File]::ReadAllBytes($_.FullName) | Where-Object { $_ -gt 127 } | Select-Object -First 1 })
Add-Result 'A32 files are ASCII (Windows PowerShell 5.1 safe)' ($nonAscii.Count -eq 0) (($nonAscii | ForEach-Object Name) -join ', ')
Add-Result 'A33 running under Windows PowerShell 5.1' ($PSVersionTable.PSVersion.Major -eq 5 -and $PSVersionTable.PSEdition -eq 'Desktop') "$($PSVersionTable.PSVersion)"

# =================================================================================================================================
# Part B - disposable local database (library functions called directly; the staging gate is not involved)
# =================================================================================================================================
# Administration of the disposable database goes through the LOCAL dev container's own superuser (socket, no password).
$Script:LocalContainer = 'ucoex-local-postgres-1'
function Invoke-LocalAdminSql([string]$Sql) {
  $ErrorActionPreference = 'Continue'
  $o = $Sql | & docker exec -i $Script:LocalContainer psql -U postgres -d postgres -X -q -A -t -v ON_ERROR_STOP=1 2>&1 | ForEach-Object { "$_" }
  $code = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  if ($code -ne 0) { throw ('local admin psql failed: ' + ($o -join ' ')) }
  return @($o | Where-Object { $_ -ne '' })
}
$ports = (& docker port $Script:LocalContainer 5432) -join ' '
if ($ports -notmatch ':55432') { throw "The local dev postgres container $Script:LocalContainer is not published on port 55432: aborting." }

$suffix = (New-RandomSecret 8).ToLower()
$dbName = "ucoex_selftest_$suffix"
$roleName = "ucoex_selftest_$suffix"
$rolePw = New-RandomSecret 28
$setupRole = "ucoex_selftest_setup_$suffix"; $setupPw = New-RandomSecret 28   # used only by Prisma for setup (Prisma puts it in process arguments)
$refDb = "ucoex_selftest_ref_$suffix"
$work = Join-Path $env:TEMP "ucoex-selftest-$suffix"
$backupDir = Join-Path $work 'backups'
$scanFile = Join-Path $work 'cmdlines.txt'
$scanJob = $null
New-Item -ItemType Directory -Force $work | Out-Null

try {
  Invoke-LocalAdminSql "CREATE ROLE $roleName LOGIN SUPERUSER PASSWORD '$rolePw';" | Out-Null
  Invoke-LocalAdminSql "CREATE DATABASE $dbName OWNER $roleName;" | Out-Null
  Invoke-LocalAdminSql "CREATE ROLE $setupRole LOGIN SUPERUSER PASSWORD '$setupPw';" | Out-Null
  Invoke-LocalAdminSql "CREATE DATABASE $refDb OWNER $setupRole;" | Out-Null
  Add-Result 'B01 disposable database and temporary role created' $true "$dbName / $roleName"
  $rw = [pscustomobject]@{ Host = 'host.docker.internal'; Port = 55432; User = $roleName; Password = $rolePw; Database = $dbName; SslMode = 'disable'; ReadOnly = $false }
  $ro = $rw.PSObject.Copy(); $ro.ReadOnly = $true
  $expected = [pscustomobject]@{ Database = $dbName; DbUser = $roleName }

  # Background scan of every process command line on this machine while the library runs (password must never appear).
  $scanJob = Start-Job -ArgumentList $scanFile -ScriptBlock {
    param($f)
    $seen = @{}
    while ($true) {
      Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | ForEach-Object { if ($_.CommandLine -and -not $seen.ContainsKey($_.CommandLine)) { $seen[$_.CommandLine] = 1; Add-Content -LiteralPath $f -Value $_.CommandLine } }
      Start-Sleep -Milliseconds 150
    }
  }

  # Stage the release state of staging: the first 17 migrations (up to mobile_otp) in a temporary migrations folder.
  $stage = Join-Path $work 'prisma'
  New-Item -ItemType Directory -Force (Join-Path $stage 'migrations') | Out-Null
  Copy-Item (Join-Path $Script:RepoRoot 'database\prisma\schema.prisma') $stage
  Copy-Item (Join-Path $Script:RepoRoot 'database\prisma\migrations\migration_lock.toml') (Join-Path $stage 'migrations')
  Get-ChildItem (Join-Path $Script:RepoRoot 'database\prisma\migrations') -Directory | Where-Object { $_.Name -le $Script:ExpectedLastApplied } |
    ForEach-Object { Copy-Item $_.FullName (Join-Path $stage 'migrations') -Recurse }
  $env:DATABASE_URL = "postgresql://${setupRole}:${setupPw}@localhost:55432/${dbName}?sslmode=disable"
  Push-Location (Join-Path $Script:RepoRoot 'database')
  try {
    $ErrorActionPreference = 'Continue'
    $m = & pnpm exec prisma migrate deploy --schema (Join-Path $stage 'schema.prisma') 2>&1 | ForEach-Object { "$_" }
    $mExit = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
  } finally { Pop-Location; Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue }
  Add-Result 'B02 disposable database brought to the staging release state (17 migrations)' ($mExit -eq 0) (($m | Select-Object -Last 2) -join ' ')

  # C1: while a client container runs, docker inspect (env, args, config) must not contain the password.
  $common = (Resolve-Path (Join-Path $PSScriptRoot '..\common.ps1')).Path
  $sleeper = Start-Job -ArgumentList $common, $rw -ScriptBlock { param($c, $conn) . $c; Invoke-Sql $conn 'SELECT pg_sleep(6);' | Out-Null; 'done' }
  $inspected = 0; $leaks = 0
  for ($i = 0; $i -lt 40 -and $inspected -eq 0; $i++) {
    Start-Sleep -Milliseconds 250
    foreach ($cid in @(& docker ps -q --filter "ancestor=$($Script:ClientImage)")) {
      if (-not $cid) { continue }
      $json = (& docker inspect $cid) -join ' '
      if ($json -match 'ucoex-staging-operator|PGAPPNAME') { $inspected++; if ($json.Contains($rolePw)) { $leaks++ } }
    }
  }
  $jobOut = Receive-Job $sleeper -Wait -AutoRemoveJob
  Add-Result 'B37 docker inspect of a running client container does not contain the password' ($inspected -gt 0 -and $leaks -eq 0 -and "$jobOut" -match 'done') "containers inspected=$inspected leaks=$leaks job=$jobOut"

  $id = Test-NoThrow 'B03 identity check passes on the disposable database' { Assert-DbIdentity $ro $expected }
  if ($id) { Add-Result 'B04 read-only set at connection start (default_transaction_read_only on, source client)' ($id.ReadOnly -eq 'on/client') $id.ReadOnly }
  Test-Throws 'B05 identity check refuses an unexpected current_user' { Assert-DbIdentity $ro ([pscustomobject]@{ Database = $dbName; DbUser = 'postgres_other' }) } 'current_user'
  Test-Throws 'B06 identity check refuses an unexpected database' { Assert-DbIdentity $ro ([pscustomobject]@{ Database = 'postgres'; DbUser = $roleName }) } 'database'
  Test-Throws 'B07 read-only session rejects writes (startup option alone)' { Invoke-Sql $ro -NoSessionPrefix 'CREATE TABLE selftest_x (i int);' } 'read-only'
  Test-Throws 'B08 read-only session rejects writes (startup option + SET)' { Invoke-Sql $ro "UPDATE system_settings SET value = value WHERE key = 'release_a_go_live';" } 'read-only'
  Invoke-Sql $rw "UPDATE system_settings SET value = 'true' WHERE key = 'release_b_go_live';" | Out-Null
  Test-Throws 'B09 identity check refuses a database with a go-live gate on' { Assert-DbIdentity $ro $expected } 'Release gates'
  Invoke-Sql $rw "UPDATE system_settings SET value = 'false' WHERE key = 'release_b_go_live';" | Out-Null

  $s = Get-MigrationState $ro
  Add-Result 'B10 migration state MATCH (17 applied, exactly the nine pending)' ($s.MatchesRequest -and $s.Applied -eq 17 -and ($s.Pending -join ',') -eq ($Script:ExpectedPending -join ',')) "applied=$($s.Applied) last=$($s.LastApplied)"
  Invoke-Sql $rw "UPDATE _prisma_migrations SET checksum = 'deadbeef' WHERE migration_name = '20261201100000_mobile_otp';" | Out-Null
  $s = Get-MigrationState $ro
  Add-Result 'B11 changed checksum detected (STOP)' (-not $s.MatchesRequest -and $s.ChecksumDiffers -contains '20261201100000_mobile_otp')
  $sum = (Get-RepoMigrations | Where-Object Name -eq '20261201100000_mobile_otp').Checksum
  Invoke-Sql $rw "UPDATE _prisma_migrations SET checksum = '$sum' WHERE migration_name = '20261201100000_mobile_otp';" | Out-Null
  Invoke-Sql $rw "INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at, applied_steps_count) VALUES ('selftest-failed', 'x', '20261202100000_m5_commission_finance', now(), 0);" | Out-Null
  $s = Get-MigrationState $ro
  Add-Result 'B12 failed migration detected (STOP)' (-not $s.MatchesRequest -and $s.Failed -contains '20261202100000_m5_commission_finance')
  Invoke-Sql $rw "DELETE FROM _prisma_migrations WHERE id = 'selftest-failed';" | Out-Null
  Invoke-Sql $rw "INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at, finished_at, applied_steps_count) VALUES ('selftest-unknown', 'x', '20261231000000_not_in_repo', now(), now(), 1);" | Out-Null
  $s = Get-MigrationState $ro
  Add-Result 'B13 unknown applied migration detected (STOP)' (-not $s.MatchesRequest -and $s.UnknownInDb -contains '20261231000000_not_in_repo')
  Invoke-Sql $rw "DELETE FROM _prisma_migrations WHERE id = 'selftest-unknown';" | Out-Null
  Invoke-Sql $rw "DELETE FROM _prisma_migrations WHERE migration_name = '20261201100000_mobile_otp';" | Out-Null
  $s = Get-MigrationState $ro
  Add-Result 'B14 a tenth pending migration detected (STOP)' (-not $s.MatchesRequest -and $s.Pending.Count -eq 10)
  Invoke-Sql $rw "INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at, finished_at, applied_steps_count) VALUES ('selftest-restore', '$sum', '20261201100000_mobile_otp', now(), now(), 1);" | Out-Null
  $s = Get-MigrationState $ro
  Add-Result 'B15 state restored to MATCH after tamper tests' $s.MatchesRequest

  # Repository checks (approved release commit from the shipped target file).
  $approved = (Import-PowerShellDataFile (Join-Path $PSScriptRoot '..\staging-target.psd1')).ApprovedReleaseCommit
  Test-NoThrow 'B16 migration files committed and identical to the approved release' { Assert-MigrationsCommitted $approved } | Out-Null
  Test-Throws 'B17 unknown release commit refused' { Assert-MigrationsCommitted ('0' * 40) } 'not in this repository'
  $older = (Invoke-Git @('log', '-1', '--format=%H', '--', 'database/prisma/migrations/20261210100000_academy_settlement_import')).Out[0]
  $older = (Invoke-Git @('rev-parse', "$older^")).Out[0]
  Test-Throws 'B18 release commit whose migrations differ from HEAD refused' { Assert-MigrationsCommitted $older } 'differ between'
  $probe = Join-Path $Script:RepoRoot 'database\prisma\migrations\zz_selftest_probe.sql'
  try {
    [IO.File]::WriteAllText($probe, '-- self-test probe')
    Test-Throws 'B19 untracked file in migrations refused' { Assert-MigrationsCommitted $approved } 'modified or untracked'
  } finally { Remove-Item $probe -Force -ErrorAction SilentlyContinue }

  # Security checks on the local database (S3 has no Supabase roles locally; S5 has no storage schema locally).
  $sec = Test-NoThrow 'B20 security checks run on a read-only connection' { Invoke-SecurityChecks $ro }
  if ($sec) { Add-Result 'B21 security check results (local)' ((@($sec | Where-Object Result -eq 'FAIL')).Count -eq 0) (($sec | ForEach-Object { "$($_.Check.Substring(0,2)) $($_.Result)" }) -join '; ') }
  Test-Throws 'B22 security checks refuse a write connection' { Invoke-SecurityChecks $rw } 'read-only'

  # Backup.
  Test-Throws 'B23 backup folder inside the repository refused' { Invoke-StagingBackup $ro (Join-Path $Script:RepoRoot 'tmp-backup') } 'outside the repository'
  $b = Test-NoThrow 'B24 backup: pg_dump and pg_restore --list succeed, required entries present' { Invoke-StagingBackup $ro $backupDir }
  if ($b) {
    $file = Join-Path $b.Folder $b.Dump
    Add-Result 'B25 backup SHA-256 matches an independent hash of the file' ($b.Sha256 -eq (Get-FileHash $file -Algorithm SHA256).Hash.ToLower()) "$($b.SizeBytes) bytes, $($b.Tables) tables, $($b.Schemas)"
    $bad = Join-Path $backupDir 'corrupt.dump'
    [IO.File]::WriteAllBytes($bad, [byte[]](1..200))
    $ErrorActionPreference = 'Continue'
    docker run --rm -v "${backupDir}:/backup" postgres:17-alpine pg_restore --list /backup/corrupt.dump *> $null
    $corruptExit = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    Add-Result 'B26 pg_restore --list exit code is non-zero for a corrupt archive (the check is meaningful)' ($corruptExit -ne 0) "exit $corruptExit"
    $rt = Test-NoThrow 'B38 full restore of the archive + migration rehearsal on the restored copy' { Test-BackupRestore $ro $b.Folder $b.Dump }
    if ($rt) { Add-Result 'B39 restored history identical, row counts equal, rehearsal 26 applied / 20 queues' ($rt.RowCountsEqual -and $rt.Rehearsal -match '^OK: 26 applied, 0 failed, 20 queues') "$($rt.MigrationHistory); $($rt.RowCounts); $($rt.Rehearsal)" }
    Test-Throws 'B40 restore test fails on a corrupt archive' { Test-BackupRestore $ro $backupDir 'corrupt.dump' } 'RESTORE FAILED'
    $s = Get-MigrationState $ro
    Add-Result 'B41 restore test and rehearsal did not change the source database (still MATCH, 17 applied)' ($s.MatchesRequest -and $s.Applied -eq 17)

    # Apply (the only write path).
    Test-Throws 'B27 apply refused with a wrong backup SHA-256' { Invoke-ApplyMigrations $rw $ro $file ('0' * 64) $approved 'localhost:55432' } 'SHA-256 does not match'
    Test-Throws 'B28 apply refused with a missing backup file' { Invoke-ApplyMigrations $rw $ro (Join-Path $backupDir 'missing.dump') $b.Sha256 $approved 'localhost:55432' } 'does not exist'
    Test-Throws 'B29 apply refused on a read-only connection' { Invoke-ApplyMigrations $ro $ro $file $b.Sha256 $approved 'localhost:55432' } 'read-only'
    $s = Get-MigrationState $ro
    Add-Result 'B30 refused applies wrote nothing (still 17 applied, MATCH)' ($s.MatchesRequest -and $s.Applied -eq 17)
    $r = Test-NoThrow 'B31 apply runs after all preconditions' { Invoke-ApplyMigrations $rw $ro $file $b.Sha256 $approved 'localhost:55432' }
    if ($r) { Add-Result 'B32 result MIGRATED: 26 applied, 0 pending/failed/changed, 20 queues' ($r.Migrated -and $r.Applied -eq 26 -and $r.Queues -eq 20) "applied=$($r.Applied) queues=$($r.Queues)" }
    Test-Throws 'B33 second apply refused (state no longer matches the request)' { Invoke-ApplyMigrations $rw $ro $file $b.Sha256 $approved 'localhost:55432' } 'no longer matches'
    # Equivalence: the psql applier must produce exactly the schema Prisma produces (reference database migrated by Prisma itself).
    $env:DATABASE_URL = "postgresql://${setupRole}:${setupPw}@localhost:55432/${refDb}?sslmode=disable"
    Push-Location (Join-Path $Script:RepoRoot 'database')
    try { $ErrorActionPreference = 'Continue'; & pnpm exec prisma migrate deploy --schema prisma/schema.prisma *> $null; $refExit = $LASTEXITCODE; $ErrorActionPreference = 'Stop' }
    finally { Pop-Location; Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue }
    $ErrorActionPreference = 'Continue'
    $dumpA = (& docker exec ucoex-local-postgres-1 pg_dump -U postgres --schema-only --no-owner --no-privileges --schema=public $dbName | Where-Object { $_ -notmatch '^(--|\\restrict|\\unrestrict)' }) -join "`n"
    $dumpB = (& docker exec ucoex-local-postgres-1 pg_dump -U postgres --schema-only --no-owner --no-privileges --schema=public $refDb | Where-Object { $_ -notmatch '^(--|\\restrict|\\unrestrict)' }) -join "`n"
    $rowsSql = "SELECT string_agg(format('%s=%s', c.relname, (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM public.%I', c.relname), false, true, '')))[1]::text), ',' ORDER BY c.relname) FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname = 'public' AND c.relkind = 'r' AND c.relname <> '_prisma_migrations';"
    $rowsA = & docker exec ucoex-local-postgres-1 psql -U postgres -d $dbName -At -c $rowsSql
    $rowsB = & docker exec ucoex-local-postgres-1 psql -U postgres -d $refDb -At -c $rowsSql
    $histSql = "SELECT string_agg(migration_name || ':' || checksum, ',' ORDER BY migration_name) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;"
    $histA = & docker exec ucoex-local-postgres-1 psql -U postgres -d $dbName -At -c $histSql
    $histB = & docker exec ucoex-local-postgres-1 psql -U postgres -d $refDb -At -c $histSql
    $ErrorActionPreference = 'Stop'
    Add-Result 'B42 psql applier = Prisma: identical schema, row counts and migration history/checksums' ($refExit -eq 0 -and $dumpA.Length -gt 1000 -and $dumpA -eq $dumpB -and "$rowsA" -eq "$rowsB" -and "$histA" -eq "$histB") "schema dump $($dumpA.Length) chars, equal=$($dumpA -eq $dumpB); rows equal=$("$rowsA" -eq "$rowsB"); history equal=$("$histA" -eq "$histB")"
    # Atomicity: a failing migration leaves nothing behind (no table, no bookkeeping row).
    $bad = "SET LOCAL lock_timeout = '30s';`nINSERT INTO public._prisma_migrations (id, checksum, migration_name, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, 'x', '20991231000000_selftest_fail', now(), 0);`nCREATE TABLE selftest_atomic (i int);`nSELECT 1/0;`n"
    $fr = Invoke-PgClient $rw $Script:ApplyPsqlArgs -Stdin $bad
    $leftover = @(Invoke-Sql $ro "SELECT (SELECT count(*) FROM _prisma_migrations WHERE migration_name = '20991231000000_selftest_fail') + (SELECT count(*) FROM pg_tables WHERE tablename = 'selftest_atomic');")[0]
    Add-Result 'B43 a failing migration rolls back completely (exit non-zero, no table, no bookkeeping row)' ($fr.Exit -ne 0 -and $leftover -eq '0') "exit=$($fr.Exit) leftovers=$leftover"
    $g = Invoke-PgClient $rw $Script:ApplyPsqlArgs -Stdin (Get-MigrationApplySql '20261210100000_academy_settlement_import')
    Add-Result 'B44 the applier refuses a migration that is already recorded' ($g.Exit -ne 0 -and ($g.Lines -join ' ') -match 'already recorded') (($g.Lines | Where-Object { $_ }) -join ' ')
  }
  $left = @($Script:PgEnvNames + @('DATABASE_URL', 'DATABASE_OWNER_URL') | Where-Object { Test-Path "Env:$_" })
  Add-Result 'B34 no credential variables left in the process environment' ($left.Count -eq 0) ($left -join ', ')
} catch {
  Add-Result 'B99 Part B aborted by an unexpected error' $false $_.Exception.Message
} finally {
  if ($scanJob) { Stop-Job $scanJob; Remove-Job $scanJob -Force }
  if (Test-Path $scanFile) {
    $lines = Get-Content -LiteralPath $scanFile
    $hits = @($lines | Where-Object { $_.Contains($rolePw) })
    $docker = @($lines | Where-Object { $_ -match 'docker(\.exe)?"?\s+run' })
    $prisma = @($lines | Where-Object { $_ -match 'prisma|schema-engine|install-pgboss' })
    Add-Result 'B35 password absent from every process command line seen during Part B' ($hits.Count -eq 0) "$($lines.Count) distinct command lines scanned ($($docker.Count) docker run, $($prisma.Count) prisma/pg-boss); hits: $($hits.Count)$(if ($hits.Count) { ' first: ' + $hits[0].Replace($rolePw, '<PASSWORD>').Substring(0, [Math]::Min(300, $hits[0].Length)) })"
  } else { Add-Result 'B35 password absent from every process command line seen during Part B' $false 'no scan data' }
  try { Invoke-LocalAdminSql "DROP DATABASE IF EXISTS $dbName WITH (FORCE);" | Out-Null; Invoke-LocalAdminSql "DROP DATABASE IF EXISTS $refDb WITH (FORCE);" | Out-Null; Invoke-LocalAdminSql "DROP ROLE IF EXISTS $roleName;" | Out-Null; Invoke-LocalAdminSql "DROP ROLE IF EXISTS $setupRole;" | Out-Null
    $gone = @(Invoke-LocalAdminSql "SELECT count(*) FROM pg_database WHERE datname IN ('$dbName', '$refDb') OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('$roleName', '$setupRole'));")[0] -eq '0'
    Add-Result 'B36 disposable database and role dropped' $gone }
  catch { Add-Result 'B36 disposable database and role dropped' $false $_.Exception.Message }
  Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
  foreach ($n in $Script:PgEnvNames + @('DATABASE_URL', 'DATABASE_OWNER_URL')) { Remove-Item "Env:$n" -ErrorAction SilentlyContinue }
  $rolePw = $null
}

$Script:Results | ForEach-Object { '{0}  {1}{2}' -f $_.Result, $_.Test, $(if ($_.Detail -and ($_.Result -eq 'FAIL' -or $_.Test -match '^(B01|B02|B04|B21|B25|B26|B32|B35|B37|B39|B42|B43|A27|A33)')) { "  [$($_.Detail)]" } else { '' }) }
$failed = @($Script:Results | Where-Object Result -eq 'FAIL').Count
"SUMMARY: $($Script:Results.Count - $failed) passed, $failed failed"
if ($failed) { exit 1 } else { exit 0 }
