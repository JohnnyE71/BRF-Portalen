# Stoppar BRF-Portalens utvecklingsmiljo: backend/frontend-processer (3100/4100) + Postgres-container.
# Rör aldrig Stadsnätsportalen/prisportal-stadsnat eller portarna 3000/4000/5433.
#
# Sakerhet:
#  - Litar ALDRIG blint pa .runtime\dev-processes.json - varje post verifieras mot
#    den LEVANDE processen (PID + CommandLine + CreationDate maste alla matcha)
#    innan nagot dodas. Detta skyddar mot att Windows har aterinvant samma PID
#    till en helt annan process.
#  - Om runtime-state saknas/inte matchar: faller tillbaka till klassificering
#    via Resolve-ProjectIdentity (egen kommandorad + hela forfaderkedjan), INTE
#    bara en enkel strang-sok i den egna processens kommandorad.
#  - UNKNOWN och OTHER_PROJECT dodas ALDRIG automatiskt - endast en varning skrivs.
#  - Nar en process ska dodas, dodas HELA dess processtrad (alla efterkommande
#    fore roten), inte bara den enskilda port-lyssnande processen - annars blir
#    wrapper-fonster (pwsh/cmd/npm-cli) kvar som spokprocesser.

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$root = Split-Path -Parent $PSScriptRoot
Import-Module "$PSScriptRoot\lib\ProcessIdentity.psm1" -Force

$statePath = Join-Path $root ".runtime\dev-processes.json"
$runtimeState = $null
if (Test-Path $statePath) {
    try {
        $runtimeState = Get-Content $statePath -Raw | ConvertFrom-Json -AsHashtable
    } catch {
        Write-Host "VARNING: kunde inte lasa $statePath, ignorerar runtime-state." -ForegroundColor Yellow
    }
}

function Stop-ProcessTree {
    param([int]$RootProcessId, [array]$Snapshot)

    $descendants = Get-DescendantProcessIds -RootProcessId $RootProcessId -Snapshot $Snapshot
    # Dod efterkommande fore roten sa att inga wrapper-processer blir kvar.
    foreach ($descendantId in $descendants) {
        try {
            Write-Host "  Dodar efterkommande PID $descendantId..." -ForegroundColor DarkYellow
            Stop-Process -Id $descendantId -Force -Confirm:$false -ErrorAction SilentlyContinue
        } catch { }
    }
    try {
        Write-Host "  Dodar rot-PID $RootProcessId..." -ForegroundColor Yellow
        Stop-Process -Id $RootProcessId -Force -Confirm:$false -ErrorAction SilentlyContinue
    } catch { }
}

function Stop-BrfPortalenPort {
    param([int]$Port, [string]$Role)

    $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    if (-not $conns) {
        Write-Host "Ingen process lyssnar på port $Port ($Role)." -ForegroundColor DarkGray
        return
    }

    $snapshot = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, CommandLine, CreationDate

    foreach ($c in $conns) {
        $liveProc = $snapshot | Where-Object { $_.ProcessId -eq $c.OwningProcess } | Select-Object -First 1
        if (-not $liveProc) {
            Write-Host "VARNING: process pa port $Port (PID $($c.OwningProcess)) hittades inte i processlistan - hoppar over." -ForegroundColor Yellow
            continue
        }

        $verifiedViaState = $false
        if ($runtimeState -and $runtimeState.ContainsKey($Role)) {
            $stateEntry = $runtimeState[$Role]
            $stateEntryObj = [pscustomobject]@{
                ProcessId = [int]$stateEntry.ProcessId
                CommandLine = $stateEntry.CommandLine
                CreationDate = $stateEntry.CreationDate
            }
            $liveObj = [pscustomobject]@{
                ProcessId = [int]$liveProc.ProcessId
                CommandLine = $liveProc.CommandLine
                CreationDate = $liveProc.CreationDate
            }
            # Runtime-state pekar ofta pa wrapper-PID:t (start.ps1:s Start-Process-resultat),
            # som inte nodvandigtvis ar samma PID som den som faktiskt lyssnar pa porten
            # (t.ex. det djupare node.exe:t). Verifiera darfor state-PID:et separat och
            # anvand DET som rot for tradborttagning, oavsett vilken PID som ager porten,
            # sa lange state-PID:et fortfarande lever och matchar.
            $stateLiveProc = $snapshot | Where-Object { $_.ProcessId -eq $stateEntryObj.ProcessId } | Select-Object -First 1
            if ($stateLiveProc) {
                $stateLiveObj = [pscustomobject]@{
                    ProcessId = [int]$stateLiveProc.ProcessId
                    CommandLine = $stateLiveProc.CommandLine
                    CreationDate = $stateLiveProc.CreationDate
                }
                if (Test-RuntimeStateMatchesLiveProcess -StateEntry $stateEntryObj -LiveProcess $stateLiveObj) {
                    Write-Host "Stoppar $Role (port $Port) via verifierad runtime-state (rot-PID $($stateEntryObj.ProcessId))..." -ForegroundColor Cyan
                    Stop-ProcessTree -RootProcessId $stateEntryObj.ProcessId -Snapshot $snapshot
                    $verifiedViaState = $true
                }
            }
        }

        if ($verifiedViaState) { continue }

        # Fallback: klassificera via egen kommandorad + hela forfaderkedjan.
        $ancestors = Get-AncestorCommandLines -StartProcessId $liveProc.ProcessId -Snapshot $snapshot
        $identity = Resolve-ProjectIdentity -CommandLine $liveProc.CommandLine -AncestorCommandLines $ancestors

        switch ($identity) {
            'SAME_PROJECT' {
                Write-Host "Stoppar $Role (port $Port, PID $($liveProc.ProcessId)) - klassificerad SAME_PROJECT via forfaderkedja..." -ForegroundColor Cyan
                Stop-ProcessTree -RootProcessId $liveProc.ProcessId -Snapshot $snapshot
            }
            default {
                Write-Host "VARNING: process pa port $Port (PID $($liveProc.ProcessId), $identity) - lamnas ORORD. cmd: $($liveProc.CommandLine)" -ForegroundColor Red
            }
        }
    }
}

Stop-BrfPortalenPort -Port 3100 -Role "frontend"
Stop-BrfPortalenPort -Port 4100 -Role "backend"

if (Test-Path $statePath) {
    Remove-Item $statePath -Force
}

Write-Host "Stoppar brf-portalen-db (Docker, containern behålls, endast stoppad)..." -ForegroundColor Cyan
Push-Location $root
docker compose stop
Pop-Location

Write-Host "Klart." -ForegroundColor Green
