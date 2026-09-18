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

Write-Host "`n=== Get-ProcessComponents / Get-ComponentRootProcessIds / Resolve-ComponentIdentity (BRF-INFRA-001) ===" -ForegroundColor Cyan

# 16. DEL A/BRF-INFRA-001-regressionstest: EXAKT den verkliga, live-observerade
#     kedjan (2026-09-04) - pwsh-wrapper -> npm -> cmd -> nest.js watch -> cmd
#     -> node (portagaren). De TVA "genomgangs"-hoppen (npm-cli.js, cmd.exe)
#     har INGEN BRF-Portalen-sokvag i sin EGEN kommandorad - detta ar exakt
#     buggen som gjorde att den gamla Stop-ProcessTree (bara nedat fran
#     portagaren) aldrig hittade/dodade watch-roten.
$watchChainSnap = @(
    [pscustomobject]@{ ProcessId = 48192; ParentProcessId = 49620; CommandLine = "pwsh.exe -NoExit -Command cd 'C:\Projekt\BRF-Portalen\backend'; npm run start:dev" },
    [pscustomobject]@{ ProcessId = 45760; ParentProcessId = 48192; CommandLine = 'node npm-cli.js run start:dev' },
    [pscustomobject]@{ ProcessId = 42776; ParentProcessId = 45760; CommandLine = 'cmd.exe /d /s /c "nest start --watch"' },
    [pscustomobject]@{ ProcessId = 34068; ParentProcessId = 42776; CommandLine = 'node "C:\Projekt\BRF-Portalen\backend\node_modules\.bin\..\@nestjs\cli\bin\nest.js" start --watch' },
    [pscustomobject]@{ ProcessId = 23816; ParentProcessId = 34068; CommandLine = 'cmd.exe /d /s /c "node dist\src\main"' },
    [pscustomobject]@{ ProcessId = 2684;  ParentProcessId = 23816; CommandLine = 'node --enable-source-maps C:\Projekt\BRF-Portalen\backend\dist\src\main' },
    # En helt orelaterad process (t.ex. en annan lokal pwsh-session) - ska INTE dras in.
    [pscustomobject]@{ ProcessId = 24480; ParentProcessId = 4792;  CommandLine = 'pwsh' }
)
$components = Get-ProcessComponents -Snapshot $watchChainSnap
Assert-Equal -Expected 2 -Actual $components.Count -TestName 'Tva separata komponenter hittade (watch-kedjan + den orelaterade pwsh-sessionen)'

$watchComponent = $components | Where-Object { $_.ProcessIds -contains 2684 }
Assert-Equal -Expected 6 -Actual $watchComponent.ProcessIds.Count -TestName 'Watch-kedjans komponent innehaller samtliga 6 medlemmar (inklusive de tva markorlosa genomgangshoppen)'

$roots = Get-ComponentRootProcessIds -ComponentMembers $watchComponent.Members
Assert-Equal -Expected 1 -Actual $roots.Count -TestName 'Exakt en rot hittad for watch-kedjan'
Assert-Equal -Expected 48192 -Actual $roots[0] -TestName 'Roten ar pwsh-wrappern (48192), INTE portagaren (2684) - detta ar sjalva fixen'

$watchIdentity = Resolve-ComponentIdentity -ComponentMembers $watchComponent.Members
Assert-Equal -Expected 'SAME_PROJECT' -Actual $watchIdentity -TestName 'Hela watch-komponenten klassificeras SAME_PROJECT trots att tva medlemmar saknar markoren i sin EGEN kommandorad'

$unrelatedComponent = $components | Where-Object { $_.ProcessIds -contains 24480 }
Assert-Equal -Expected 1 -Actual $unrelatedComponent.ProcessIds.Count -TestName 'Den orelaterade processen bildar sin egen, ensamma komponent'
Assert-Equal -Expected 'UNKNOWN' -Actual (Resolve-ComponentIdentity -ComponentMembers $unrelatedComponent.Members) -TestName 'Orelaterad, markorlos komponent -> UNKNOWN (dodas aldrig)'

# 17. Sakerhetstest (DEL 19/25): en komponent dar BADE BRF- och
#     Stadsnatsportalen-markorer forekommer nagonstans (t.ex. en delad
#     interaktiv foralder-shell anvand for bada projekten) -> UNKNOWN,
#     ALDRIG en gissning om vilken sida som "racknas".
$mixedSnap = @(
    [pscustomobject]@{ ProcessId = 1; ParentProcessId = 0; CommandLine = 'pwsh.exe' },
    [pscustomobject]@{ ProcessId = 2; ParentProcessId = 1; CommandLine = "node C:\Projekt\BRF-Portalen\backend\dist\src\main" },
    [pscustomobject]@{ ProcessId = 3; ParentProcessId = 1; CommandLine = "node C:\Projekt\Stadsnatsportalen\backend\dist\src\main" }
)
$mixedComponents = Get-ProcessComponents -Snapshot $mixedSnap
Assert-Equal -Expected 1 -Actual $mixedComponents.Count -TestName 'Delad foralder binder ihop BRF- och Stadsnat-barnen till EN komponent'
Assert-Equal -Expected 'UNKNOWN' -Actual (Resolve-ComponentIdentity -ComponentMembers $mixedComponents[0].Members) -TestName 'Komponent med BADA projektmarkorer -> UNKNOWN (fail-safe, ror aldrig)'

# 18. En komponent med ENDAST Stadsnatsportalen-markorer -> OTHER_PROJECT (aldrig dodas av BRF-scripten).
$otherOnlySnap = @(
    [pscustomobject]@{ ProcessId = 10; ParentProcessId = 0;  CommandLine = 'pwsh.exe' },
    [pscustomobject]@{ ProcessId = 11; ParentProcessId = 10; CommandLine = "node C:\Projekt\Stadsnatsportalen\backend\dist\src\main" }
)
$otherComponents = Get-ProcessComponents -Snapshot $otherOnlySnap
Assert-Equal -Expected 'OTHER_PROJECT' -Actual (Resolve-ComponentIdentity -ComponentMembers $otherComponents[0].Members) -TestName 'Ren Stadsnatsportalen-komponent -> OTHER_PROJECT'

Write-Host "`n=== Get-BrfPortalenProcessFamilies (BRF-INFRA-001) ===" -ForegroundColor Cyan

# 19. Fullt scenario: en CURRENT backend-familj (ager port 4100) + en ORPHAN
#     backend-familj (samma sorts processer, men ager INGEN port just nu -
#     motsvarar den verkliga 2026-09-03-fyndet FORE det tog over porten).
$fullScenarioSnap = @(
    # Familj A: CURRENT, ager port 4100 (PID 200).
    [pscustomobject]@{ ProcessId = 100; ParentProcessId = 1;   CommandLine = "pwsh.exe -NoExit -Command cd 'C:\Projekt\BRF-Portalen\backend'; npm run start:dev" },
    [pscustomobject]@{ ProcessId = 200; ParentProcessId = 100; CommandLine = "node C:\Projekt\BRF-Portalen\backend\dist\src\main" },
    # Familj B: ORPHAN, samma sorts processer men ager ingen port.
    [pscustomobject]@{ ProcessId = 300; ParentProcessId = 2;   CommandLine = "pwsh.exe -NoExit -Command cd 'C:\Projekt\BRF-Portalen\backend'; npm run start:dev" },
    [pscustomobject]@{ ProcessId = 400; ParentProcessId = 300; CommandLine = "node C:\Projekt\BRF-Portalen\backend\dist\src\main" },
    # Frontend, ager port 3100.
    [pscustomobject]@{ ProcessId = 500; ParentProcessId = 3;   CommandLine = "pwsh.exe -NoExit -Command cd 'C:\Projekt\BRF-Portalen\frontend'; npm run dev" },
    [pscustomobject]@{ ProcessId = 600; ParentProcessId = 500; CommandLine = "node C:\Projekt\BRF-Portalen\frontend\node_modules\next\dist\bin\next" },
    # Frammande, oklassificerbar process - ska aldrig rapporteras som orphan.
    [pscustomobject]@{ ProcessId = 700; ParentProcessId = 4;   CommandLine = "node some-other-tool.js" }
)
$families = Get-BrfPortalenProcessFamilies -Snapshot $fullScenarioSnap -Port3100OwnerPid 600 -Port4100OwnerPid 200
Assert-Equal -Expected 4 -Actual $families.Count -TestName 'Fyra familjer hittade (current backend, orphan backend, current frontend, frammande)'

$currentBackend = $families | Where-Object { $_.ProcessIds -contains 200 }
Assert-Equal -Expected 'backend' -Actual $currentBackend.PortRole -TestName 'Familj A klassificerad som backend (ager port 4100)'
Assert-Equal -Expected $false -Actual $currentBackend.IsOrphan -TestName 'Familj A (ager en port) ar INTE en orphan'

$orphanBackend = $families | Where-Object { $_.ProcessIds -contains 400 }
Assert-Equal -Expected 'none' -Actual $orphanBackend.PortRole -TestName 'Familj B ager ingen port'
Assert-Equal -Expected $true -Actual $orphanBackend.IsOrphan -TestName 'Familj B (SAME_PROJECT, ingen port) ar korrekt en ORPHAN'
Assert-Equal -Expected 'SAME_PROJECT' -Actual $orphanBackend.Identity -TestName 'Familj B klassificerad SAME_PROJECT (sakert att stada)'

$foreign = $families | Where-Object { $_.ProcessIds -contains 700 }
Assert-Equal -Expected $false -Actual $foreign.IsOrphan -TestName 'Frammande/UNKNOWN-process rapporteras ALDRIG som en BRF-orphan'

# 19b. Regressionstest for ett verkligt fynd under DENNA sprints egna tester:
#      PowerShell packar automatiskt upp en array med EXAKT ETT
#      [PSCustomObject]-element till bara elementet sjalvt vid retur -
#      $result.Count blev tomt istallet for 1. Bade Get-ProcessComponents
#      och Get-BrfPortalenProcessFamilies maste explicit bevara array-formen
#      (unary komma vid return) aven for exakt ett trafffynd.
$singleFamilySnap = @(
    [pscustomobject]@{ ProcessId = 900; ParentProcessId = 5;   CommandLine = "pwsh.exe -NoExit -Command cd 'C:\Projekt\BRF-Portalen\backend'; npm run start:dev" },
    [pscustomobject]@{ ProcessId = 901; ParentProcessId = 900; CommandLine = "node C:\Projekt\BRF-Portalen\backend\dist\src\main" }
)
$singleFamily = Get-BrfPortalenProcessFamilies -Snapshot $singleFamilySnap -Port3100OwnerPid -1 -Port4100OwnerPid 901
Assert-Equal -Expected 1 -Actual $singleFamily.Count -TestName 'Get-BrfPortalenProcessFamilies bevarar array-formen aven for EXAKT en familj (regression)'
Assert-Equal -Expected 'backend' -Actual $singleFamily[0].PortRole -TestName 'Enda familjens portroll lasbar via index [0] utan uppackningsfel'

$singleComponent = Get-ProcessComponents -Snapshot $singleFamilySnap
Assert-Equal -Expected 1 -Actual $singleComponent.Count -TestName 'Get-ProcessComponents bevarar array-formen aven for EXAKT en komponent (regression)'

Write-Host "`n=== Stop-ProcessFamily safety guard (BRF-INFRA-001 DEL 19/24 - anropar ALDRIG Stop-Process i detta test) ===" -ForegroundColor Cyan

# 20. Sakerhetsspärren: Stop-ProcessFamily VAGRAR (kastar undantag) for en
#     familj som inte redan ar verifierad SAME_PROJECT - INNAN nagot
#     Stop-Process-anrop nagonsin hinner goras. Detta testas HELT UTAN att
#     paverka nagon riktig process (undantaget kastas fore forsta anropet).
$fakeOtherFamily = [pscustomobject]@{ Identity = 'OTHER_PROJECT'; RootProcessIds = @(999999); ProcessIds = @(999999) }
$threw = $false
try { Stop-ProcessFamily -Family $fakeOtherFamily } catch { $threw = $true }
Assert-True -Condition $threw -TestName 'Stop-ProcessFamily kastar undantag for OTHER_PROJECT - vagrar innan nagon Stop-Process anropas'

$fakeUnknownFamily = [pscustomobject]@{ Identity = 'UNKNOWN'; RootProcessIds = @(999998); ProcessIds = @(999998) }
$threw2 = $false
try { Stop-ProcessFamily -Family $fakeUnknownFamily } catch { $threw2 = $true }
Assert-True -Condition $threw2 -TestName 'Stop-ProcessFamily kastar undantag for UNKNOWN - vagrar innan nagon Stop-Process anropas'

Write-Host "`n=== Resultat ===" -ForegroundColor Cyan
Write-Host "Godkanda: $script:passed" -ForegroundColor Green
Write-Host "Misslyckade: $script:failures" -ForegroundColor $(if ($script:failures -gt 0) { 'Red' } else { 'Green' })

if ($script:failures -gt 0) {
    exit 1
} else {
    exit 0
}
