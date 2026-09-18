# Visar status for BRF-Portalens utvecklingsmiljo (read-only, andrar ingenting).
# Klassificerar varje port-lyssnande process som SAME_PROJECT / OTHER_PROJECT / UNKNOWN
# via samma logik som start.ps1/stop.ps1 anvander for beslut, sa att status alltid
# visar exakt vad en start/stop-korning skulle ha gjort.
# Kontrollerar aven (read-only, ror ingenting) Stadsnätsportalens portar for
# isoleringsverifiering.
#
# BRF-INFRA-001 (2026-09-04): ny, kompakt sammanfattning lagst overst
# (Backend/Frontend/Orphans) byggd pa samma Get-BrfPortalenProcessFamilies
# som stop.ps1/start.ps1 nu anvander for sina faktiska beslut - "en
# rakn are och en lista maste dela urvalslogik" (CLAUDE.md/BRF-072A).

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$root = Split-Path -Parent $PSScriptRoot
Import-Module "$PSScriptRoot\lib\ProcessIdentity.psm1" -Force

function Get-BrfRelevantSnapshot {
    # BRF-INFRA-001 SAKERHETSFIX - se identisk, fullstandig motivering i
    # stop.ps1. status.ps1 dodar aldrig nagot sjalv, men exkluderar $PID av
    # samma konsekvensskal - den egna korande processen ska aldrig visas
    # som en falsk "orphan" i diagnostiken.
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

# --- Kompakt sammanfattning forst (DEL 22: "anvandaren ska snabbt kunna se") ---
$snapshot = Get-BrfRelevantSnapshot
$port4100Owner = Get-PortOwnerPid -Port 4100
$port3100Owner = Get-PortOwnerPid -Port 3100
$families = Get-BrfPortalenProcessFamilies -Snapshot $snapshot -Port3100OwnerPid $port3100Owner -Port4100OwnerPid $port4100Owner

$backendFamily = $families | Where-Object { $_.PortRole -eq 'backend' } | Select-Object -First 1
$frontendFamily = $families | Where-Object { $_.PortRole -eq 'frontend' } | Select-Object -First 1
$orphans = @($families | Where-Object { $_.IsOrphan })

function Get-ServiceStateLabel {
    param($Family, [int]$Port)
    if (-not $Family) { return @{ Label = "STOPPED"; Color = "DarkGray" } }
    switch ($Family.Identity) {
        'SAME_PROJECT' { return @{ Label = "HEALTHY (PID $($Family.RootProcessIds -join ','))"; Color = "Green" } }
        'OTHER_PROJECT' { return @{ Label = "PORT_CONFLICT (annat projekt ager port $Port)"; Color = "Red" } }
        default { return @{ Label = "PORT_CONFLICT (okand agare pa port $Port)"; Color = "Red" } }
    }
}

$backendState = Get-ServiceStateLabel -Family $backendFamily -Port 4100
$frontendState = Get-ServiceStateLabel -Family $frontendFamily -Port 3100

Write-Host "=== BRF-Portalen: sammanfattning ===" -ForegroundColor Cyan
Write-Host "Backend:  $($backendState.Label)" -ForegroundColor $backendState.Color
Write-Host "Frontend: $($frontendState.Label)" -ForegroundColor $frontendState.Color
Write-Host "Orphans:  $($orphans.Count)" -ForegroundColor $(if ($orphans.Count -gt 0) { "Yellow" } else { "Green" })
if ($orphans.Count -gt 0) {
    foreach ($o in $orphans) {
        Write-Host "  - overgiven familj, rot-PID $($o.RootProcessIds -join ','), $($o.ProcessIds.Count) process(er) (kors bort automatiskt av nasta scripts\start.ps1)" -ForegroundColor Yellow
    }
}

Write-Host "`n=== Docker (brf-portalen) ===" -ForegroundColor Cyan
Push-Location $root
docker compose ps
Pop-Location

function Show-PortStatus {
    param([int]$Port, [string]$Label)

    $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    if (-not $conns) {
        Write-Host "Port $Port ($Label) : ledig / ingen tjanst igang" -ForegroundColor DarkYellow
        return
    }

    $snap = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, CommandLine
    foreach ($c in $conns) {
        $proc = $snap | Where-Object { $_.ProcessId -eq $c.OwningProcess } | Select-Object -First 1
        $identity = 'UNKNOWN'
        if ($proc) {
            $ancestors = Get-AncestorCommandLines -StartProcessId $proc.ProcessId -Snapshot $snap
            $identity = Resolve-ProjectIdentity -CommandLine $proc.CommandLine -AncestorCommandLines $ancestors
        }
        $color = switch ($identity) {
            'SAME_PROJECT'  { 'Green' }
            'OTHER_PROJECT' { 'DarkGray' }
            default         { 'Red' }
        }
        Write-Host "Port $Port ($Label) : LYSSNAR (PID $($c.OwningProcess), $($c.LocalAddress), $identity)" -ForegroundColor $color
    }
}

Write-Host "`n=== BRF-Portalens portar ===" -ForegroundColor Cyan
Show-PortStatus -Port 3100 -Label "frontend"
Show-PortStatus -Port 4100 -Label "backend"
Show-PortStatus -Port 5434 -Label "postgres (docker-proxad)"

Write-Host "`n=== Andra projekt (read-only isoleringskoll, rors aldrig) ===" -ForegroundColor Cyan
Show-PortStatus -Port 3000 -Label "stadsnatsportalen frontend"
Show-PortStatus -Port 4000 -Label "stadsnatsportalen backend"
Show-PortStatus -Port 5433 -Label "stadsnatsportalen postgres (docker-proxad)"

Write-Host "`n=== Backend health ===" -ForegroundColor Cyan
try {
    $res = Invoke-RestMethod -Uri "http://localhost:4100/health" -TimeoutSec 3
    Write-Host ($res | ConvertTo-Json -Compress) -ForegroundColor Green
} catch {
    Write-Host "Backend svarar inte pa http://localhost:4100/health" -ForegroundColor Red
}

Write-Host "`n=== Frontend ===" -ForegroundColor Cyan
try {
    $res = Invoke-WebRequest -Uri "http://localhost:3100/" -TimeoutSec 3 -UseBasicParsing
    Write-Host "Frontend svarar: HTTP $($res.StatusCode)" -ForegroundColor Green
} catch {
    Write-Host "Frontend svarar inte pa http://localhost:3100/" -ForegroundColor Red
}

$statePath = Join-Path $root ".runtime\dev-processes.json"
Write-Host "`n=== Runtime-state ===" -ForegroundColor Cyan
if (Test-Path $statePath) {
    Get-Content $statePath -Raw | Write-Host
} else {
    Write-Host "Ingen .runtime\dev-processes.json - inget spårat av start.ps1 just nu (kan bero pa manuell start eller att stop.ps1 kort)." -ForegroundColor DarkGray
}
