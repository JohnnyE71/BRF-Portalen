# Startar BRF-Portalens utvecklingsmiljo: Postgres (Docker) + backend (4100) + frontend (3100).
# Rör aldrig Stadsnätsportalen/prisportal-stadsnat.
#
# BRF-INFRA-001 (2026-09-04): omskriven. Innan start avgors nu ALLTID en
# fullstandig BRF-Portalen-familjesopning FORST (se ProcessIdentity.psm1s
# Get-BrfPortalenProcessFamilies) - eventuella ORPHAN-familjer (samma sorts
# BRF-Portalen-processer som inte langre ager en port, t.ex. en overlevande
# gammal "nest start --watch"-instans fran en tidigare session) stadas bort
# INNAN nagot nytt startas. Detta forhindrar att start.ps1 lagger en
# ytterligare processfamilj ovanpa ett redan lackande tillstand (DEL 7:
# DUPLICATE/STALE) - se docs/ARCHITECTURE.md ("BRF-INFRA-001").
#
# Sakerhet (ofORANDRAD grundprincip):
#  - Om en port redan har en verifierad SAME_PROJECT-familj lyssnande,
#    startas ingen dubblett - befintlig familj lamnas ifred (idempotent
#    start, HEALTHY-tillstandet i DEL 7).
#  - Om porten ags av en OTHER_PROJECT- eller UNKNOWN-familj avbryts hela
#    startet med fel (PORT_CONFLICT) istallet for att forsoka trycka in en
#    ny process bredvid en oklassificerad granne.
#  - Skriver PID + CommandLine + CreationDate for varje startad
#    wrapper-process till .runtime\dev-processes.json, som en diagnostisk
#    hjalp (INTE langre den enda sanningskallan - se stop.ps1).

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$root = Split-Path -Parent $PSScriptRoot
Import-Module "$PSScriptRoot\lib\ProcessIdentity.psm1" -Force

$runtimeDir = Join-Path $root ".runtime"
$statePath = Join-Path $runtimeDir "dev-processes.json"
if (-not (Test-Path $runtimeDir)) {
    New-Item -ItemType Directory -Path $runtimeDir | Out-Null
}

function Get-BrfRelevantSnapshot {
    # BRF-INFRA-001 SAKERHETSFIX - se identisk, fullstandig motivering i
    # stop.ps1s motsvarande funktion. $PID (den korande scriptprocessen
    # sjalv) MASTE alltid exkluderas, annars kan Remove-BrfOrphanFamilies
    # forsoka doda sig sjalv mitt i sin egen korning.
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

function Remove-BrfOrphanFamilies {
    <#
    .SYNOPSIS
    DEL 7 (DUPLICATE/STALE-hantering): hittar och stadar bort samtliga
    SAME_PROJECT-familjer som INTE just nu ager port 3100 eller 4100 -
    dessa gor ingen nytta och ar exakt den typ av lackage BRF-INFRA-001
    ska eliminera. Rors ALDRIG en familj som faktiskt ager en port (den
    hanteras separat av Start-BrfService nedan, som avgor HEALTHY/STOPPED).
    #>
    $snapshot = Get-BrfRelevantSnapshot
    $port4100Owner = Get-PortOwnerPid -Port 4100
    $port3100Owner = Get-PortOwnerPid -Port 3100
    $families = Get-BrfPortalenProcessFamilies -Snapshot $snapshot -Port3100OwnerPid $port3100Owner -Port4100OwnerPid $port4100Owner
    $orphans = @($families | Where-Object { $_.IsOrphan })
    if ($orphans.Count -eq 0) {
        return
    }
    Write-Host "Hittade $($orphans.Count) overgiven BRF-Portalen-processfamilj(er) (ager ingen port) - stadar bort fore start..." -ForegroundColor Yellow
    foreach ($orphan in $orphans) {
        Write-Host "  Stadar orphan-familj, rot-PID $($orphan.RootProcessIds -join ','), $($orphan.ProcessIds.Count) process(er)..." -ForegroundColor DarkYellow
        Stop-ProcessFamily -Family $orphan
    }
}

function Write-RuntimeStateEntry {
    param([string]$Role, [int]$Port, $Process)

    $state = @{}
    if (Test-Path $statePath) {
        try {
            $existing = Get-Content $statePath -Raw | ConvertFrom-Json -AsHashtable
            if ($existing) { $state = $existing }
        } catch {
            Write-Host "VARNING: kunde inte lasa befintlig $statePath, skriver ny fil." -ForegroundColor Yellow
        }
    }
    $state[$Role] = @{
        ProcessId = $Process.ProcessId
        CommandLine = $Process.CommandLine
        CreationDate = $Process.CreationDate
        Port = $Port
        StartedAt = (Get-Date).ToString("o")
    }
    ($state | ConvertTo-Json -Depth 5) | Set-Content -Path $statePath -Encoding UTF8
}

function Start-BrfService {
    param(
        [string]$Role,
        [int]$Port,
        [string]$WorkDir,
        [string]$NpmScript
    )

    $ownerPid = Get-PortOwnerPid -Port $Port
    if ($ownerPid -ge 0) {
        $snapshot = Get-BrfRelevantSnapshot
        $proc = $snapshot | Where-Object { $_.ProcessId -eq $ownerPid } | Select-Object -First 1
        $identity = 'UNKNOWN'
        if ($proc) {
            $ancestors = Get-AncestorCommandLines -StartProcessId $proc.ProcessId -Snapshot $snapshot
            $identity = Resolve-ProjectIdentity -CommandLine $proc.CommandLine -AncestorCommandLines $ancestors
        }
        if ($identity -eq 'SAME_PROJECT') {
            Write-Host "$Role redan igang pa port $Port (PID $ownerPid) - hoppar over start." -ForegroundColor DarkGray
            return
        } else {
            Write-Host "AVBRYTER: port $Port ags redan av en process klassificerad som $identity (PID $ownerPid)." -ForegroundColor Red
            Write-Host "Rör inte denna process automatiskt. Undersok manuellt innan du startar $Role." -ForegroundColor Red
            throw "Port $Port upptagen av $identity-process, avbryter start av $Role."
        }
    }

    Write-Host "Startar $Role (port $Port) i nytt fonster..." -ForegroundColor Cyan
    $proc = Start-Process pwsh -ArgumentList "-NoExit", "-Command", "cd '$WorkDir'; npm run $NpmScript" -PassThru

    Start-Sleep -Milliseconds 500
    $live = Get-CimInstance Win32_Process -Filter "ProcessId = $($proc.Id)" -ErrorAction SilentlyContinue
    if ($live) {
        Write-RuntimeStateEntry -Role $Role -Port $Port -Process $live
    } else {
        Write-Host "VARNING: kunde inte lasa tillbaka wrapper-processen (PID $($proc.Id)) for $Role - runtime-state ej skriven." -ForegroundColor Yellow
    }
}

Remove-BrfOrphanFamilies

Write-Host "Startar brf-portalen-db (Docker, port 5434)..." -ForegroundColor Cyan
Push-Location $root
docker compose up -d
Pop-Location

Start-BrfService -Role "backend" -Port 4100 -WorkDir "$root\backend" -NpmScript "start:dev"
Start-BrfService -Role "frontend" -Port 3100 -WorkDir "$root\frontend" -NpmScript "dev"

Write-Host "Klart. Kör scripts\status.ps1 för att kontrollera status." -ForegroundColor Green
