# Startar om BRF-Portalens utvecklingsmiljo (stop.ps1 foljt av start.ps1).
# Vantar pa faktisk halso-svar istallet for en fast sleep-tid, sa att restart
# ar deterministisk (kort vantetid nar allt gar snabbt, langre vid behov) upp
# till en maxgrans.

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$here = $PSScriptRoot

& "$here\stop.ps1"

Write-Host "Vantar pa att port 3100/4100 blir lediga..." -ForegroundColor Cyan
$maxWaitSeconds = 15
$waited = 0
while ($waited -lt $maxWaitSeconds) {
    $stillUp = (Get-NetTCPConnection -LocalPort 3100,4100 -State Listen -ErrorAction SilentlyContinue)
    if (-not $stillUp) { break }
    Start-Sleep -Milliseconds 500
    $waited += 0.5
}

& "$here\start.ps1"

Write-Host "Vantar pa att backend/frontend svarar (max ${maxWaitSeconds}s)..." -ForegroundColor Cyan
$waited = 0
$backendUp = $false
$frontendUp = $false
while ($waited -lt $maxWaitSeconds -and (-not $backendUp -or -not $frontendUp)) {
    if (-not $backendUp) {
        try {
            $null = Invoke-RestMethod -Uri "http://localhost:4100/health" -TimeoutSec 2
            $backendUp = $true
        } catch { }
    }
    if (-not $frontendUp) {
        try {
            $null = Invoke-WebRequest -Uri "http://localhost:3100/" -TimeoutSec 2 -UseBasicParsing
            $frontendUp = $true
        } catch { }
    }
    if (-not $backendUp -or -not $frontendUp) {
        Start-Sleep -Milliseconds 500
        $waited += 0.5
    }
}

if ($backendUp) { Write-Host "Backend svarar." -ForegroundColor Green } else { Write-Host "Backend svarar INTE annu (kan behova mer tid att kompilera)." -ForegroundColor Yellow }
if ($frontendUp) { Write-Host "Frontend svarar." -ForegroundColor Green } else { Write-Host "Frontend svarar INTE annu (kan behova mer tid att kompilera)." -ForegroundColor Yellow }

Write-Host "Klart." -ForegroundColor Green
