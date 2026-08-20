# ProcessIdentity.Tests.ps1
#
# Deterministiska tester for processbeslutslogiken i ProcessIdentity.psm1.
# Anvander INGA riktiga processer eller OS-anrop - enbart konstruerad
# fixture-data - sa resultatet ar 100% reproducerbart oavsett vad som
# faktiskt kor pa maskinen just nu.
#
# Kors med: pwsh -File scripts\lib\ProcessIdentity.Tests.ps1
# Ingen extern testramverk (Pester) kravs.

$ErrorActionPreference = "Stop"
Import-Module "$PSScriptRoot\ProcessIdentity.psm1" -Force

$script:failures = 0
$script:passed = 0

function Assert-Equal {
    param($Expected, $Actual, [string]$TestName)
    if ($Expected -eq $Actual) {
        Write-Host "  PASS: $TestName" -ForegroundColor Green
        $script:passed++
    } else {
        Write-Host "  FAIL: $TestName (forvantade '$Expected', fick '$Actual')" -ForegroundColor Red
        $script:failures++
    }
}

function Assert-True {
    param([bool]$Condition, [string]$TestName)
    Assert-Equal -Expected $true -Actual $Condition -TestName $TestName
}

Write-Host "=== Resolve-ProjectIdentity ===" -ForegroundColor Cyan

# 1. Enkel positiv traff pa egen kommandorad.
$r = Resolve-ProjectIdentity -CommandLine 'node C:\Projekt\BRF-Portalen\backend\dist\src\main.js'
Assert-Equal -Expected 'SAME_PROJECT' -Actual $r -TestName 'Absolut BRF-sokvag i egen cmdline -> SAME_PROJECT'

# 2. Det verkliga, live-observerade fallet: bar relativ sokvag utan projektnamn,
#    men forfader (bash) har "cd C:/Projekt/BRF-Portalen/backend".
$r = Resolve-ProjectIdentity -CommandLine 'node --enable-source-maps dist/src/main.js' `
    -AncestorCommandLines @('eval ''cd "C:/Projekt/BRF-Portalen/backend" && node --enable-source-maps dist/src/main.js'' < /dev/null')
Assert-Equal -Expected 'SAME_PROJECT' -Actual $r -TestName 'Relativ sokvag, BRF-cd i forfader -> SAME_PROJECT (regression for det verkliga fyndet i DEL A)'

# 3. Motsvarande fall for Stadsnatsportalen ska INTE tolkas som BRF.
$r = Resolve-ProjectIdentity -CommandLine 'node --enable-source-maps C:\Projekt\Stadsnatsportalen\prisportal-stadsnat\backend\dist\src\main'
Assert-Equal -Expected 'OTHER_PROJECT' -Actual $r -TestName 'Absolut Stadsnatsportalen-sokvag -> OTHER_PROJECT'

# 4. Ingen markor alls nagonstans -> UNKNOWN, aldrig gissa.
$r = Resolve-ProjectIdentity -CommandLine 'node --enable-source-maps dist/src/main.js' -AncestorCommandLines @('cmd.exe /c whoami')
Assert-Equal -Expected 'UNKNOWN' -Actual $r -TestName 'Ingen projektmarkor nagonstans -> UNKNOWN'

# 5. Bada markorerna traffar (motsagelsefullt) -> UNKNOWN, aldrig gissa.
$r = Resolve-ProjectIdentity -CommandLine 'node dist/src/main.js' `
    -AncestorCommandLines @('cd C:\Projekt\BRF-Portalen\backend && something Stadsnatsportalen also mentioned here')
Assert-Equal -Expected 'UNKNOWN' -Actual $r -TestName 'Bade SAME- och OTHER-markor traffar -> UNKNOWN (aldrig gissa)'

# 6. Tom kommandorad, inga forfader -> UNKNOWN.
$r = Resolve-ProjectIdentity -CommandLine ''
Assert-Equal -Expected 'UNKNOWN' -Actual $r -TestName 'Tom kommandorad -> UNKNOWN'

# 7. Case-variation ska fortfarande traffa (Windows-sokvagar kan ha vaxlande skiftlage).
$r = Resolve-ProjectIdentity -CommandLine 'node c:\projekt\brf-portalen\backend\dist\src\main.js'
Assert-Equal -Expected 'SAME_PROJECT' -Actual $r -TestName 'Case-okanslig sokvagsmatchning -> SAME_PROJECT'

Write-Host "`n=== Test-RuntimeStateMatchesLiveProcess ===" -ForegroundColor Cyan

# 8. Exakt matchning pa PID + CommandLine + CreationDate -> true.
$state = [pscustomobject]@{ ProcessId = 1234; CommandLine = 'node dist/src/main.js'; CreationDate = '20260820090000.000000+120' }
$live  = [pscustomobject]@{ ProcessId = 1234; CommandLine = 'node dist/src/main.js'; CreationDate = '20260820090000.000000+120' }
Assert-True -Condition (Test-RuntimeStateMatchesLiveProcess -StateEntry $state -LiveProcess $live) -TestName 'Identisk PID/cmdline/creationdate -> matchning'

# 9. Samma PID men annan CreationDate (PID har aterinvants av en annan process) -> false.
$live2 = [pscustomobject]@{ ProcessId = 1234; CommandLine = 'node dist/src/main.js'; CreationDate = '20260820103000.000000+120' }
Assert-True -Condition (-not (Test-RuntimeStateMatchesLiveProcess -StateEntry $state -LiveProcess $live2)) -TestName 'Samma PID men annan CreationDate (PID-atervinning) -> INGEN matchning'

# 10. Samma PID/CreationDate men annan CommandLine -> false.
$live3 = [pscustomobject]@{ ProcessId = 1234; CommandLine = 'notepad.exe'; CreationDate = '20260820090000.000000+120' }
Assert-True -Condition (-not (Test-RuntimeStateMatchesLiveProcess -StateEntry $state -LiveProcess $live3)) -TestName 'Annan CommandLine pa samma PID -> INGEN matchning'

Write-Host "`n=== Get-DescendantProcessIds ===" -ForegroundColor Cyan

# 11. Enkel kedja: root -> child -> grandchild.
$snapshot = @(
    [pscustomobject]@{ ProcessId = 1; ParentProcessId = 0 },
    [pscustomobject]@{ ProcessId = 2; ParentProcessId = 1 },
    [pscustomobject]@{ ProcessId = 3; ParentProcessId = 2 },
    [pscustomobject]@{ ProcessId = 99; ParentProcessId = 0 }   # orelaterad process, ska inte fangas
)
$desc = Get-DescendantProcessIds -RootProcessId 1 -Snapshot $snapshot
Assert-Equal -Expected 2 -Actual $desc.Count -TestName 'Tva efterkommande hittade i enkel kedja'
Assert-True -Condition ($desc -contains 2 -and $desc -contains 3) -TestName 'Ratt PID:er (2 och 3) hittade i kedjan'
Assert-True -Condition ($desc -notcontains 99) -TestName 'Orelaterad process (99) INTE inkluderad'

# 12. Cykel-skydd (bor aldrig handa i verkligheten men far inte krascha/loopa evigt).
$cyclic = @(
    [pscustomobject]@{ ProcessId = 5; ParentProcessId = 6 },
    [pscustomobject]@{ ProcessId = 6; ParentProcessId = 5 }
)
$desc2 = Get-DescendantProcessIds -RootProcessId 5 -Snapshot $cyclic
Assert-True -Condition ($desc2.Count -le 2) -TestName 'Cykel-skydd: terminerar utan oandlig loop'

Write-Host "`n=== Get-AncestorCommandLines ===" -ForegroundColor Cyan

# 13. Trestegs-kedja: verifiera ordning (narmaste forfader forst).
$ancestorSnap = @(
    [pscustomobject]@{ ProcessId = 100; ParentProcessId = 200; CommandLine = 'node dist/src/main.js' },
    [pscustomobject]@{ ProcessId = 200; ParentProcessId = 300; CommandLine = 'cmd.exe /c npm run start:dev' },
    [pscustomobject]@{ ProcessId = 300; ParentProcessId = 0;   CommandLine = 'bash.exe -c "cd C:/Projekt/BRF-Portalen/backend && ..."' }
)
$lines = Get-AncestorCommandLines -StartProcessId 100 -Snapshot $ancestorSnap
Assert-Equal -Expected 2 -Actual $lines.Count -TestName 'Tva forfader-kommandorader hittade'
Assert-Equal -Expected 'cmd.exe /c npm run start:dev' -Actual $lines[0] -TestName 'Narmaste forfader forst i listan'
Assert-True -Condition ($lines[1] -like '*BRF-Portalen*') -TestName 'Rot-forfaderns BRF-sokvag hittad pa djup 2'

# 14. MaxDepth respekteras (stoppar innan roten nas om djupet ar for litet).
$linesShallow = Get-AncestorCommandLines -StartProcessId 100 -Snapshot $ancestorSnap -MaxDepth 1
Assert-Equal -Expected 1 -Actual $linesShallow.Count -TestName 'MaxDepth=1 ger endast narmaste forfader'

Write-Host "`n=== Integrationstest: hela kedjan for det verkliga DEL A-fyndet ===" -ForegroundColor Cyan

# 15. Full simulering av det verkliga scenariot fran DEL A-inventeringen:
#     backend-processen har en relativ kommandorad, men via forfaderkedjan
#     (bash -> ... ) hittas BRF-Portalen-sokvagen. Detta ar regressionstestet
#     som bevisar att den GAMLA stop.ps1-logiken (endast egen CommandLine)
#     skulle ha misslyckats, medan den nya (med AncestorCommandLines) lyckas.
$fullSnap = @(
    [pscustomobject]@{ ProcessId = 59900; ParentProcessId = 37388; CommandLine = 'node --enable-source-maps dist/src/main.js' },
    [pscustomobject]@{ ProcessId = 37388; ParentProcessId = 1;     CommandLine = 'eval ''cd "C:/Projekt/BRF-Portalen/backend" && node --enable-source-maps dist/src/main.js'' < /dev/null' }
)
$ancestors = Get-AncestorCommandLines -StartProcessId 59900 -Snapshot $fullSnap
$identity = Resolve-ProjectIdentity -CommandLine 'node --enable-source-maps dist/src/main.js' -AncestorCommandLines $ancestors
Assert-Equal -Expected 'SAME_PROJECT' -Actual $identity -TestName 'DEL A-regressionstest: bakat backend-fynd klassificeras korrekt som SAME_PROJECT'

Write-Host "`n=== Resultat ===" -ForegroundColor Cyan
Write-Host "Godkanda: $script:passed" -ForegroundColor Green
Write-Host "Misslyckade: $script:failures" -ForegroundColor $(if ($script:failures -gt 0) { 'Red' } else { 'Green' })

if ($script:failures -gt 0) {
    exit 1
} else {
    exit 0
}
