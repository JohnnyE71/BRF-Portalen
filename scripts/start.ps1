# Startar BRF-Portalens utvecklingsmiljo: Postgres (Docker) + backend (4100) + frontend (3100).
# Rör aldrig Stadsnätsportalen/prisportal-stadsnat.
#
# Sakerhet:
#  - Preflight: om en port redan har en SAME_PROJECT-process lyssnande, startas
#    ingen dubblett - befintlig process lamnas ifred (idempotent start).
#  - Om porten ags av UNKNOWN eller OTHER_PROJECT avbryts hela startet med fel
#    istallet for att forsoka trycka in en ny process bredvid en oklassificerad
#    grannprocess.
#  - Skriver PID + CommandLine + CreationDate for varje startad wrapper-process
#    till .runtime\dev-processes.json, sa att stop.ps1 senare kan verifiera
#    (inte bara lita pa) att den dodar ratt process.

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$root = Split-Path -Parent $PSScriptRoot
Import-Module "$PSScriptRoot\lib\ProcessIdentity.psm1" -Force

$runtimeDir = Join-Path $root ".runtime"
$statePath = Join-Path $runtimeDir "dev-processes.json"
if (-not (Test-Path $runtimeDir)) {
    New-Item -ItemType Directory -Path $runtimeDir | Out-Null
}

function Get-PortOwnerIdentity {
    param([int]$Port)

    $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    if (-not $conns) { return $null }

    $snapshot = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, CommandLine
    $results = @()
    foreach ($c in $conns) {
        $proc = $snapshot | Where-Object { $_.ProcessId -eq $c.OwningProcess } | Select-Object -First 1
        if (-not $proc) { continue }
        $ancestors = Get-AncestorCommandLines -StartProcessId $proc.ProcessId -Snapshot $snapshot
        $identity = Resolve-ProjectIdentity -CommandLine $proc.CommandLine -AncestorCommandLines $ancestors
        $results += [pscustomobject]@{
            ProcessId = $proc.ProcessId
            LocalAddress = $c.LocalAddress
            Identity = $identity
        }
    }
    return $results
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

    $existing = Get-PortOwnerIdentity -Port $Port
    if ($existing) {
        foreach ($e in $existing) {
            if ($e.Identity -eq 'SAME_PROJECT') {
                Write-Host "$Role redan igang pa port $Port (PID $($e.ProcessId)) - hoppar over start." -ForegroundColor DarkGray
                return
            } else {
                Write-Host "AVBRYTER: port $Port ags redan av en process klassificerad som $($e.Identity) (PID $($e.ProcessId))." -ForegroundColor Red
                Write-Host "Rör inte denna process automatiskt. Undersok manuellt innan du startar $Role." -ForegroundColor Red
                throw "Port $Port upptagen av $($e.Identity)-process, avbryter start av $Role."
            }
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

Write-Host "Startar brf-portalen-db (Docker, port 5434)..." -ForegroundColor Cyan
Push-Location $root
docker compose up -d
Pop-Location

Start-BrfService -Role "backend" -Port 4100 -WorkDir "$root\backend" -NpmScript "start:dev"
Start-BrfService -Role "frontend" -Port 3100 -WorkDir "$root\frontend" -NpmScript "dev"

Write-Host "Klart. Kör scripts\status.ps1 för att kontrollera status." -ForegroundColor Green
