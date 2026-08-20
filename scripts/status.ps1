# Visar status for BRF-Portalens utvecklingsmiljo (read-only, andrar ingenting).
# Klassificerar varje port-lyssnande process som SAME_PROJECT / OTHER_PROJECT / UNKNOWN
# via samma logik som start.ps1/stop.ps1 anvander for beslut, sa att status alltid
# visar exakt vad en start/stop-korning skulle ha gjort.
# Kontrollerar aven (read-only, ror ingenting) Stadsnätsportalens portar for
# isoleringsverifiering.

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$root = Split-Path -Parent $PSScriptRoot
Import-Module "$PSScriptRoot\lib\ProcessIdentity.psm1" -Force

Write-Host "=== Docker (brf-portalen) ===" -ForegroundColor Cyan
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

    $snapshot = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, CommandLine
    foreach ($c in $conns) {
        $proc = $snapshot | Where-Object { $_.ProcessId -eq $c.OwningProcess } | Select-Object -First 1
        $identity = 'UNKNOWN'
        if ($proc) {
            $ancestors = Get-AncestorCommandLines -StartProcessId $proc.ProcessId -Snapshot $snapshot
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
