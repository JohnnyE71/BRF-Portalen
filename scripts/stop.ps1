# Stoppar BRF-Portalens utvecklingsmiljo: backend/frontend-processfamiljer (3100/4100) + Postgres-container.
# Rör aldrig Stadsnätsportalen/prisportal-stadsnat eller portarna 3000/4000/5433.
#
# BRF-INFRA-001 (2026-09-04): omskriven fran grunden. Den tidigare versionen
# behandlade port-agarens PID som "roten" for tradborttagning och sokte bara
# NEDAT (Get-DescendantProcessIds) - for en "nest start --watch"-familj ar
# port-agaren (den kompilerade node-processen) i verkligheten ett LOV, inte
# roten (roten ar pwsh-wrappern langre UPP i kedjan). Detta gjorde att den
# faktiska watch-processen ALDRIG dodades - bara dess senaste barn, som
# sedan kunde ateruppsta vid nasta filandring. Se docs/ARCHITECTURE.md
# ("BRF-INFRA-001") for den fullstandiga rotorsaksanalysen.
#
# Ny design: bygg HELA processtradet (node/cmd/pwsh/powershell/npm/npx),
# gruppera i sammanhangande FAMILJER (Get-BrfPortalenProcessFamilies -
# oriktad grafanslutning, en familjs grans satts av snapshotens eget
# innehall - se ProcessIdentity.psm1), och doda VARJE familj som
# klassificeras SAME_PROJECT i sin HELHET (rot till lov) - detta inkluderar
# automatiskt bade den aktuella (port-agande) familjen OCH eventuella
# ORPHAN-familjer (samma sorts BRF-Portalen-processer som av nagon
# anledning inte langre ager en port, t.ex. en overlevande gammal
# watch-instans). En familj vars nagon medlem bar Stadsnatsportalen-markoren
# (eller ingen markor alls) rors ALDRIG.

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$root = Split-Path -Parent $PSScriptRoot
Import-Module "$PSScriptRoot\lib\ProcessIdentity.psm1" -Force

$statePath = Join-Path $root ".runtime\dev-processes.json"

function Get-BrfRelevantSnapshot {
    # BRF-INFRA-001 SAKERHETSFIX (upptackt via DEL 15-stresstest): den EGNA,
    # just nu korande scriptprocessen ($PID) MASTE alltid exkluderas har.
    # Nar detta script koras via t.ex. `pwsh -Command "& 'C:\Projekt\BRF-
    # Portalen\scripts\stop.ps1'"` innehaller den korande processens EGEN
    # kommandorad projektsokvagen (den ar ju bokstavligen vad som exekveras)
    # - utan detta filter skulle Resolve-ComponentIdentity klassificera
    # $PID sjalv som SAME_PROJECT, IsOrphan=true (den ager ju ingen port),
    # och scriptet skulle forsoka doda sig sjalvt mitt i sin egen korning
    # (konkret reproducerat: "Exit code 255", avbruten korning). $PID ska
    # ALDRIG kunna vara mal for BRF-Portalens egna process-management.
    Get-CimInstance Win32_Process |
        Where-Object {
            $_.Name -in @('node.exe', 'cmd.exe', 'pwsh.exe', 'powershell.exe', 'npm.exe', 'npx.exe') `
                -and $_.ProcessId -ne $PID
        } |
        Select-Object ProcessId, ParentProcessId, CommandLine, CreationDate
}

function Get-PortOwnerPid {
    param([int]$Port)
    $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($conn) { return [int]$conn.OwningProcess }
    return -1
}

$snapshot = Get-BrfRelevantSnapshot
$port4100Owner = Get-PortOwnerPid -Port 4100
$port3100Owner = Get-PortOwnerPid -Port 3100

$families = Get-BrfPortalenProcessFamilies -Snapshot $snapshot -Port3100OwnerPid $port3100Owner -Port4100OwnerPid $port4100Owner

$sameProjectFamilies = @($families | Where-Object { $_.Identity -eq 'SAME_PROJECT' })
$otherOrUnknown = @($families | Where-Object { $_.Identity -ne 'SAME_PROJECT' -and $_.ProcessIds.Count -gt 0 -and ($_.PortRole -eq 'backend' -or $_.PortRole -eq 'frontend') })

if ($sameProjectFamilies.Count -eq 0) {
    Write-Host "Inga BRF-Portalen-processfamiljer hittades (redan stoppat)." -ForegroundColor DarkGray
} else {
    Write-Host "Hittade $($sameProjectFamilies.Count) BRF-Portalen-processfamilj(er) att stoppa (inklusive ev. orphans):" -ForegroundColor Cyan
    foreach ($fam in $sameProjectFamilies) {
        $roleLabel = if ($fam.PortRole -ne 'none') { $fam.PortRole } else { "ORPHAN (ingen port)" }
        Write-Host "Stoppar familj [$roleLabel], rot-PID $($fam.RootProcessIds -join ','), $($fam.ProcessIds.Count) process(er)..." -ForegroundColor Cyan
        Stop-ProcessFamily -Family $fam
    }
}

foreach ($blocked in $otherOrUnknown) {
    $rootCmd = ($blocked.Members | Where-Object { $blocked.RootProcessIds -contains $_.ProcessId } | Select-Object -First 1).CommandLine
    Write-Host "VARNING: port $(if ($blocked.PortRole -eq 'backend') {4100} else {3100}) ($($blocked.PortRole)) ags av en $($blocked.Identity)-familj (rot-PID $($blocked.RootProcessIds -join ',')) - lamnas ORORD. cmd: $rootCmd" -ForegroundColor Red
}

if (Test-Path $statePath) {
    Remove-Item $statePath -Force
}

Write-Host "Stoppar brf-portalen-db (Docker, containern behålls, endast stoppad)..." -ForegroundColor Cyan
Push-Location $root
docker compose stop
Pop-Location

# Verifiera resultatet (DEL 6: "verifiera resultat efter stop").
Start-Sleep -Milliseconds 300
$verifySnapshot = Get-BrfRelevantSnapshot
$verifyPort4100 = Get-PortOwnerPid -Port 4100
$verifyPort3100 = Get-PortOwnerPid -Port 3100
$verifyFamilies = Get-BrfPortalenProcessFamilies -Snapshot $verifySnapshot -Port3100OwnerPid $verifyPort3100 -Port4100OwnerPid $verifyPort4100
$remaining = @($verifyFamilies | Where-Object { $_.Identity -eq 'SAME_PROJECT' })
if ($remaining.Count -eq 0) {
    Write-Host "Verifierat: 0 BRF-Portalen-processfamiljer kvar, port 3100/4100 ej agda av BRF-Portalen." -ForegroundColor Green
} else {
    Write-Host "VARNING: $($remaining.Count) BRF-Portalen-familj(er) verkar fortfarande leva efter stop - kontrollera manuellt." -ForegroundColor Red
}

Write-Host "Klart." -ForegroundColor Green
