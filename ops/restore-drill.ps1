# Backup and restore drill (v3.2 §19.6 day 13 "backup restore drill", §21). LOCAL / STAGING ONLY — never point it at production
# without a change record. It never prints credentials.
#
#   1. pg_dump (custom format) of the source database, with a SHA-256 of the dump file;
#   2. pg_restore into a NEW, throwaway database (ucoex_restore_drill_<timestamp>);
#   3. verification on the restored copy: the same applied migrations; the same row count in every table; the integrity
#      invariants (R1 obligation balances, D1–D3 determinations, inventory mass balance, append-only triggers present);
#   4. the throwaway database is dropped (unless -Keep), and a summary is written as JSON.
#
# Usage (local Docker Postgres):  pwsh ops/restore-drill.ps1 [-Container ucoex-local-postgres-1] [-Keep] [-Out <dir>]
# DATABASE_OWNER_URL is read from the environment or the repository .env.
param(
  [string]$Container = 'ucoex-local-postgres-1',
  [switch]$Keep,
  [string]$Out = (Join-Path $PSScriptRoot '..\planning\reports\drills')
)
$ErrorActionPreference = 'Stop'

function Get-OwnerUrl {
  if ($env:DATABASE_OWNER_URL) { return $env:DATABASE_OWNER_URL }
  $envFile = Join-Path $PSScriptRoot '..\.env'
  $line = Get-Content $envFile | Where-Object { $_ -match '^\s*DATABASE_OWNER_URL\s*=' } | Select-Object -First 1
  if (-not $line) { throw 'DATABASE_OWNER_URL is not set' }
  return ($line -split '=', 2)[1].Trim()
}

$u = [Uri](Get-OwnerUrl)
$user = [Uri]::UnescapeDataString($u.UserInfo.Split(':')[0])
$pass = [Uri]::UnescapeDataString($u.UserInfo.Split(':', 2)[1])
$source = $u.AbsolutePath.TrimStart('/')
if ($source -match 'prod') { throw "Refusing to run the drill against '$source'." }
$stamp = Get-Date -Format 'yyyyMMddHHmmss'
$target = "ucoex_restore_drill_$stamp"
$dump = "/tmp/ucoex-drill-$stamp.dump"

function Invoke-Pg([string[]]$cmd) {
  $out = & docker exec -e "PGPASSWORD=$pass" $Container @cmd 2>&1
  if ($LASTEXITCODE -ne 0) { throw "$($cmd[0]) failed: $out" }
  return $out
}
function Invoke-Sql([string]$db, [string]$sql) {
  return Invoke-Pg @('psql', '-U', $user, '-d', $db, '-At', '-v', 'ON_ERROR_STOP=1', '-c', $sql)
}

$t0 = Get-Date
Invoke-Pg @('pg_dump', '-U', $user, '-d', $source, '-Fc', '-f', $dump) | Out-Null
$sha = (Invoke-Pg @('sha256sum', $dump)) -split '\s+' | Select-Object -First 1
$size = [int64](Invoke-Pg @('stat', '-c', '%s', $dump))
$t1 = Get-Date
Invoke-Pg @('createdb', '-U', $user, $target) | Out-Null
try {
  Invoke-Pg @('pg_restore', '-U', $user, '-d', $target, '--exit-on-error', $dump) | Out-Null
  $t2 = Get-Date

  $tables = (Invoke-Sql $source "SELECT string_agg(tablename, ',' ORDER BY tablename) FROM pg_tables WHERE schemaname = 'public'") -split ','
  $mismatch = @()
  foreach ($tb in $tables) {
    $a = Invoke-Sql $source "SELECT count(*) FROM public.""$tb"""
    $b = Invoke-Sql $target "SELECT count(*) FROM public.""$tb"""
    if ($a -ne $b) { $mismatch += "$tb $a/$b" }
  }
  $migSrc = Invoke-Sql $source "SELECT string_agg(migration_name, ',' ORDER BY migration_name) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL"
  $migDst = Invoke-Sql $target "SELECT string_agg(migration_name, ',' ORDER BY migration_name) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL"
  $checks = [ordered]@{
    r1_obligation_balance = Invoke-Sql $target "SELECT count(*) FROM commission_obligations o WHERE o.balance_paise <> COALESCE((SELECT sum(amount_paise + gst_paise) FROM commission_ledger l WHERE l.obligation_id = o.id), 0)"
    d1_one_chain = Invoke-Sql $target "SELECT count(*) FROM (SELECT deal_id FROM deal_quantity_determinations GROUP BY deal_id HAVING count(*) FILTER (WHERE supersedes_id IS NULL) <> 1) x"
    d2_current_is_tip = Invoke-Sql $target "SELECT count(*) FROM deal_passes p WHERE p.current_determination_id IS NOT NULL AND (EXISTS (SELECT 1 FROM deal_quantity_determinations s WHERE s.supersedes_id = p.current_determination_id) OR p.final_qty_kg IS DISTINCT FROM (SELECT q.final_qty_kg FROM deal_quantity_determinations q WHERE q.id = p.current_determination_id))"
    d3_live_accrual_on_current = Invoke-Sql $target "SELECT count(*) FROM commission_ledger a JOIN commission_obligations o ON o.id = a.obligation_id JOIN deal_passes p ON p.id = o.deal_id WHERE a.entry_type = 'accrual' AND NOT EXISTS (SELECT 1 FROM commission_ledger r WHERE r.reverses_entry_id = a.id) AND a.determination_id IS DISTINCT FROM p.current_determination_id"
    mass_balance = Invoke-Sql $target "SELECT count(*) FROM inventory_lots WHERE qty_received + qty_returned_in - qty_sold - qty_reserved - qty_available - qty_adjusted <> 0"
    append_only_triggers = Invoke-Sql $target "SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE '%append_only%'"
    guard_triggers = Invoke-Sql $target "SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE '%guard%'"
    app_role_grants = Invoke-Sql $target "SELECT count(*) FROM information_schema.role_table_grants WHERE grantee = 'ucoex_app'"
  }
  $ok = ($mismatch.Count -eq 0) -and ($migSrc -eq $migDst) -and ($checks.r1_obligation_balance -eq '0') -and ($checks.d1_one_chain -eq '0') -and
    ($checks.d2_current_is_tip -eq '0') -and ($checks.d3_live_accrual_on_current -eq '0') -and ($checks.mass_balance -eq '0') -and
    ([int]$checks.append_only_triggers -gt 0) -and ([int]$checks.app_role_grants -gt 0)
  $summary = [ordered]@{
    drill = 'backup-restore'; at = (Get-Date).ToString('o'); source_db = $source; restored_db = $target; postgres = (Invoke-Sql $target 'SHOW server_version')
    dump_sha256 = $sha; dump_bytes = $size; backup_seconds = [math]::Round(($t1 - $t0).TotalSeconds, 1); restore_seconds = [math]::Round(($t2 - $t1).TotalSeconds, 1)
    tables = $tables.Count; row_count_mismatches = $mismatch; migrations = ($migDst -split ',').Count; migrations_equal = ($migSrc -eq $migDst)
    checks = $checks; result = $(if ($ok) { 'PASSED' } else { 'FAILED' })
  }
  New-Item -ItemType Directory -Force -Path $Out | Out-Null
  $file = Join-Path $Out "restore-drill-$stamp.json"
  $summary | ConvertTo-Json -Depth 5 | Set-Content -Path $file -Encoding utf8
  $summary | ConvertTo-Json -Depth 5
  if (-not $ok) { exit 1 }
} finally {
  if (-not $Keep) { Invoke-Pg @('dropdb', '-U', $user, $target) | Out-Null }
  Invoke-Pg @('rm', '-f', $dump) | Out-Null
}
