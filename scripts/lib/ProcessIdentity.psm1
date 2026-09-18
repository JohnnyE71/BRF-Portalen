# ProcessIdentity.psm1
#
# Ren, testbar beslutslogik for processagarskap i BRF-Portalens dev-launcher.
# Funktionerna i denna modul tar ALDRIG live-processdata direkt fran OS:et som
# enda kalla for ett beslut - de opererar pa data som skickas in av anroparen
# (CommandLine-strangar, snapshot-arrayer). Detta gor logiken deterministisk
# och testbar utan att behova starta/stoppa riktiga processer.
#
# Sakerhetsprincip (fran sprintens krav):
#  - Traffar bade SAME_PROJECT- och OTHER_PROJECT-markorer -> UNKNOWN (aldrig gissa).
#  - Ingen markor alls -> UNKNOWN.
#  - UNKNOWN och OTHER_PROJECT far ALDRIG stoppas automatiskt av anropande kod.

Set-StrictMode -Version Latest

$script:SameProjectMarkers = @('BRF-Portalen', 'brf-portalen', 'BRF_PORTALEN')
$script:OtherProjectMarkers = @('Stadsnatsportalen', 'stadsnatsportalen', 'prisportal-stadsnat', 'Stadsnätsportalen')

function Test-CommandLineContainsAny {
    param(
        [AllowEmptyString()] [string]$CommandLine,
        [string[]]$Markers
    )
    if ([string]::IsNullOrEmpty($CommandLine)) { return $false }
    foreach ($m in $Markers) {
        if ($CommandLine -like "*$m*") { return $true }
    }
    return $false
}

function Resolve-ProjectIdentity {
    <#
    .SYNOPSIS
    Klassificerar en process som SAME_PROJECT, OTHER_PROJECT eller UNKNOWN
    baserat pa dess egen kommandorad OCH kommandoraderna hos dess forfader-kedja
    (parent, grandparent, ...). Detta ar nodvandigt eftersom det slutgiltiga
    lyssnande node.exe ofta har en kommandorad utan projektsokvag (t.ex.
    "node --enable-source-maps dist/src/main.js"), medan forfadern (bash/cmd)
    som gjorde "cd C:\Projekt\BRF-Portalen\backend && ..." har den avgorande
    informationen.
    #>
    param(
        [Parameter(Mandatory)] [AllowEmptyString()] [string]$CommandLine,
        [string[]]$AncestorCommandLines = @(),
        [string[]]$SameMarkers = $script:SameProjectMarkers,
        [string[]]$OtherMarkers = $script:OtherProjectMarkers
    )

    $allLines = @($CommandLine) + $AncestorCommandLines

    $matchesSame = $false
    $matchesOther = $false
    foreach ($line in $allLines) {
        if (Test-CommandLineContainsAny -CommandLine $line -Markers $SameMarkers) { $matchesSame = $true }
        if (Test-CommandLineContainsAny -CommandLine $line -Markers $OtherMarkers) { $matchesOther = $true }
    }

    if ($matchesSame -and $matchesOther) {
        # Motsagelsefullt fynd - gissa aldrig, klassificera som UNKNOWN.
        return 'UNKNOWN'
    }
    if ($matchesSame) { return 'SAME_PROJECT' }
    if ($matchesOther) { return 'OTHER_PROJECT' }
    return 'UNKNOWN'
}

function Test-RuntimeStateMatchesLiveProcess {
    <#
    .SYNOPSIS
    Avgor om en runtime-state-post (skriven av start.ps1 nar processen startades)
    fortfarande beskriver den FAKTISKA, levande processen med samma PID.
    Kraver att BADE CommandLine OCH CreationDate matchar exakt - detta skyddar
    mot att Windows aterinvander samma PID till en helt annan process efter att
    den ursprungliga har avslutats (PID-reuse).
    #>
    param(
        [Parameter(Mandatory)] $StateEntry,      # objekt med ProcessId, CommandLine, CreationDate
        [Parameter(Mandatory)] $LiveProcess       # objekt med ProcessId, CommandLine, CreationDate
    )

    if ($StateEntry.ProcessId -ne $LiveProcess.ProcessId) { return $false }
    if ($StateEntry.CommandLine -ne $LiveProcess.CommandLine) { return $false }
    if ($StateEntry.CreationDate -ne $LiveProcess.CreationDate) { return $false }
    return $true
}

function Get-DescendantProcessIds {
    <#
    .SYNOPSIS
    Samlar in ALLA efterkommande-PID:er (barn, barnbarn, ...) till en given
    rot-PID, utifran en snapshot-array av processer (objekt med ProcessId och
    ParentProcessId). Ren funktion - tar ingen live OS-data direkt.
    #>
    param(
        [Parameter(Mandatory)] [int]$RootProcessId,
        [Parameter(Mandatory)] [array]$Snapshot
    )

    $result = New-Object System.Collections.Generic.List[int]
    $queue = New-Object System.Collections.Generic.Queue[int]
    $queue.Enqueue($RootProcessId)

    while ($queue.Count -gt 0) {
        $current = $queue.Dequeue()
        $children = $Snapshot | Where-Object {
            $_.ParentProcessId -eq $current -and $_.ProcessId -ne $current -and $_.ProcessId -ne $RootProcessId
        }
        foreach ($c in $children) {
            if (-not $result.Contains([int]$c.ProcessId)) {
                $result.Add([int]$c.ProcessId)
                $queue.Enqueue([int]$c.ProcessId)
            }
        }
    }

    return $result.ToArray()
}

function Get-AncestorCommandLines {
    <#
    .SYNOPSIS
    Ren funktion som gar uppat i en processkedja (via ParentProcessId) och
    returnerar kommandoraderna for varje forfader, upp till MaxDepth steg.
    Tar en snapshot-array (ProcessId/ParentProcessId/CommandLine) - ingen
    direkt live OS-anrop.
    #>
    param(
        [Parameter(Mandatory)] [int]$StartProcessId,
        [Parameter(Mandatory)] [array]$Snapshot,
        [int]$MaxDepth = 6
    )

    $lines = New-Object System.Collections.Generic.List[string]
    $currentId = $StartProcessId
    $visited = New-Object System.Collections.Generic.HashSet[int]
    $depth = 0

    while ($depth -lt $MaxDepth) {
        $proc = $Snapshot | Where-Object { $_.ProcessId -eq $currentId } | Select-Object -First 1
        if (-not $proc) { break }
        if (-not $visited.Add([int]$proc.ProcessId)) { break }  # skydd mot cykler
        $parentId = [int]$proc.ParentProcessId
        $parentProc = $Snapshot | Where-Object { $_.ProcessId -eq $parentId } | Select-Object -First 1
        if (-not $parentProc) { break }
        $lines.Add($parentProc.CommandLine)
        $currentId = $parentId
        $depth++
    }

    return $lines.ToArray()
}

function Get-ProcessComponents {
    <#
    .SYNOPSIS
    BRF-INFRA-001: grupperar en (redan filtrerad, t.ex. till node/cmd/pwsh/
    powershell/npm/npx) processsnapshot i sammanhängande komponenter
    ("familjer") via förälder-barn-relationer, behandlade som ORIKTADE
    kanter. En komponents gränser sätts naturligt av snapshotens EGET
    innehåll - en process vars ParentProcessId INTE finns i snapshoten
    bildar en komponentgräns (rot) istället för att kedjan fortsätter
    uppåt mot t.ex. explorer.exe/WindowsTerminal.exe/en tjänstehanterare,
    som medvetet ALDRIG ingår i den filtrerade snapshoten. Detta håller
    komponenterna naturligt avgränsade till en enskild "dev-launcher-
    invokering" (en pwsh-wrapper + hela dess npm/nest/next-underträd) utan
    att växa till en enda jättekomponent för hela maskinen.

    Ren funktion - tar ingen live OS-data direkt, bara den redan hämtade
    snapshot-arrayen (objekt med ProcessId/ParentProcessId/CommandLine).
    #>
    param([Parameter(Mandatory)] [array]$Snapshot)

    $byId = @{}
    foreach ($p in $Snapshot) { $byId[[int]$p.ProcessId] = $p }

    $adjacency = @{}
    foreach ($p in $Snapshot) {
        $procId = [int]$p.ProcessId
        $parentId = [int]$p.ParentProcessId
        if (-not $adjacency.ContainsKey($procId)) {
            $adjacency[$procId] = New-Object System.Collections.Generic.HashSet[int]
        }
        if ($byId.ContainsKey($parentId) -and $parentId -ne $procId) {
            if (-not $adjacency.ContainsKey($parentId)) {
                $adjacency[$parentId] = New-Object System.Collections.Generic.HashSet[int]
            }
            [void]$adjacency[$procId].Add($parentId)
            [void]$adjacency[$parentId].Add($procId)
        }
    }

    $visited = New-Object System.Collections.Generic.HashSet[int]
    $components = @()
    foreach ($p in $Snapshot) {
        $startId = [int]$p.ProcessId
        if ($visited.Contains($startId)) { continue }
        $componentIds = New-Object System.Collections.Generic.List[int]
        $queue = New-Object System.Collections.Generic.Queue[int]
        $queue.Enqueue($startId)
        [void]$visited.Add($startId)
        while ($queue.Count -gt 0) {
            $cur = $queue.Dequeue()
            $componentIds.Add($cur)
            foreach ($n in $adjacency[$cur]) {
                if (-not $visited.Contains($n)) {
                    [void]$visited.Add($n)
                    $queue.Enqueue($n)
                }
            }
        }
        $memberList = @($componentIds | ForEach-Object { $byId[$_] })
        $components += , ([PSCustomObject]@{
            ProcessIds = @($componentIds.ToArray())
            Members    = $memberList
        })
    }
    # BRF-INFRA-001: unary komma tvingar arrayen att forbli en array aven
    # nar den bara innehaller ETT element - annars packar PowerShells
    # pipeline automatiskt upp ett en-elements-array till bara elementet
    # sjalvt hos anroparen (ett verkligt fynd under denna sprints egna
    # tester: $result.Count blev tomt istallet for 1 nar exakt en komponent
    # hittades).
    return ,$components
}

function Get-ComponentRootProcessIds {
    <#
    .SYNOPSIS
    Inom en komponent (se Get-ProcessComponents): de PID som ar "toppen" -
    vars ParentProcessId INTE finns bland komponentens egna medlemmar (dvs.
    foraldern ligger UTANFOR den filtrerade snapshoten - en naturlig
    komponentgrans). Normalt EN rot per komponent, men behandlar i teorin
    flera likvardigt om en tillfalligt bruten kedja skulle forekomma.
    #>
    param([Parameter(Mandatory)] [array]$ComponentMembers)

    $idSet = New-Object System.Collections.Generic.HashSet[int]
    foreach ($m in $ComponentMembers) { [void]$idSet.Add([int]$m.ProcessId) }

    $roots = @()
    foreach ($m in $ComponentMembers) {
        if (-not $idSet.Contains([int]$m.ParentProcessId)) {
            $roots += [int]$m.ProcessId
        }
    }
    return $roots
}

function Resolve-ComponentIdentity {
    <#
    .SYNOPSIS
    BRF-INFRA-001 DEL 3 (root cause-fix): klassificerar en HEL komponent
    (se Get-ProcessComponents) som SAME_PROJECT/OTHER_PROJECT/UNKNOWN genom
    att slå ihop ALLA medlemmars EGNA kommandorader - inte bara en enskild
    medlems. Detta löser det konkret observerade fallet dar en
    "genomgangs"-process (t.ex. npm-cli.js, `cmd.exe /c nest start --watch`)
    har en EGEN kommandorad utan projektsokvag, men ar en mellanlank i en
    kedja vars rot (en pwsh-wrapper) OCH lov (den kompilerade node-processen)
    bada bar markoren - hela kedjan racknas nu korrekt som EN SAM_PROJECT-
    familj. Samma "motsagelse -> UNKNOWN, gissa aldrig"-princip som
    Resolve-ProjectIdentity ovan.
    #>
    param([Parameter(Mandatory)] [array]$ComponentMembers)

    $matchesSame = $false
    $matchesOther = $false
    foreach ($m in $ComponentMembers) {
        if (Test-CommandLineContainsAny -CommandLine $m.CommandLine -Markers $script:SameProjectMarkers) { $matchesSame = $true }
        if (Test-CommandLineContainsAny -CommandLine $m.CommandLine -Markers $script:OtherProjectMarkers) { $matchesOther = $true }
    }
    if ($matchesSame -and $matchesOther) { return 'UNKNOWN' }
    if ($matchesSame) { return 'SAME_PROJECT' }
    if ($matchesOther) { return 'OTHER_PROJECT' }
    return 'UNKNOWN'
}

function Get-BrfPortalenProcessFamilies {
    <#
    .SYNOPSIS
    Den centrala, ateranvandbara sammanstallningen (BRF-INFRA-001): tar en
    redan filtrerad snapshot (node/cmd/pwsh/powershell/npm/npx) samt vilken
    PID som ager port 3100 respektive 4100 just nu, och returnerar EN rad
    per sammanhangande processfamilj med dess klassificering, rot-PID(er)
    och ev. portroll. Anvands identiskt av start.ps1/stop.ps1/status.ps1 -
    EN sanning om "vilka BRF-Portalen-familjer finns just nu", istallet for
    att varje script uttrycker sin egen variant (samma princip som
    CLAUDE.md/BRF-072A: en rakn are och en lista maste dela urvalslogik).
    #>
    param(
        [Parameter(Mandatory)] [array]$Snapshot,
        [int]$Port3100OwnerPid = -1,
        [int]$Port4100OwnerPid = -1
    )

    $components = Get-ProcessComponents -Snapshot $Snapshot
    $result = @()
    foreach ($comp in $components) {
        $identity = Resolve-ComponentIdentity -ComponentMembers $comp.Members
        $roots = Get-ComponentRootProcessIds -ComponentMembers $comp.Members
        $ownsBackend = $Port4100OwnerPid -ge 0 -and ($comp.ProcessIds -contains $Port4100OwnerPid)
        $ownsFrontend = $Port3100OwnerPid -ge 0 -and ($comp.ProcessIds -contains $Port3100OwnerPid)
        $role = if ($ownsBackend) { 'backend' } elseif ($ownsFrontend) { 'frontend' } else { 'none' }
        $result += , ([PSCustomObject]@{
            Identity       = $identity
            RootProcessIds = $roots
            ProcessIds     = $comp.ProcessIds
            Members        = $comp.Members
            OwnsPort4100   = $ownsBackend
            OwnsPort3100   = $ownsFrontend
            PortRole       = $role
            IsOrphan       = ($identity -eq 'SAME_PROJECT') -and (-not $ownsBackend) -and (-not $ownsFrontend)
        })
    }
    # Se motsvarande kommentar i Get-ProcessComponents - samma enelements-
    # array-uppackningsrisk galler har (arrayen har [PSCustomObject]-element,
    # inte skalarer - de far INTE PowerShells inbyggda syntetiska .Count=1).
    return ,$result
}

function Stop-ProcessFamily {
    <#
    .SYNOPSIS
    BRF-INFRA-001: den ENDA platsen i hela process-managementsystemet som
    faktiskt anropar Stop-Process (ett medvetet undantag fran modulens
    "ren logik, inga sidoeffekter"-princip for ovriga funktioner - ATGARD,
    inte BESLUT). Anropas ENDAST med en familj vars Identity redan ar
    verifierad SAME_PROJECT av anroparen - dodar ALDRIG baserat pa en egen
    ny bedomning. Dodar alla icke-rot-medlemmar forst, sedan rotterna sist
    (samma "barn fore foralder"-princip som den ursprungliga
    Stop-ProcessTree i stop.ps1, nu generaliserad till en HEL familj
    istallet for bara enkla descendants fran en portagare).
    #>
    param([Parameter(Mandatory)] $Family)

    if ($Family.Identity -ne 'SAME_PROJECT') {
        throw "Stop-ProcessFamily anropad med en icke-SAME_PROJECT-familj (Identity=$($Family.Identity)) - vagrar. Detta ar ett programmeringsfel hos anroparen, inte en runtime-situation som ska intraffa."
    }
    $rootSet = New-Object System.Collections.Generic.HashSet[int]
    foreach ($r in $Family.RootProcessIds) { [void]$rootSet.Add($r) }

    foreach ($procId in $Family.ProcessIds) {
        if ($rootSet.Contains($procId)) { continue }
        try {
            Write-Host "  Dodar familjemedlem PID $procId..." -ForegroundColor DarkYellow
            Stop-Process -Id $procId -Force -Confirm:$false -ErrorAction SilentlyContinue
        } catch { }
    }
    foreach ($rootId in $Family.RootProcessIds) {
        try {
            Write-Host "  Dodar rot-PID $rootId..." -ForegroundColor Yellow
            Stop-Process -Id $rootId -Force -Confirm:$false -ErrorAction SilentlyContinue
        } catch { }
    }
}

Export-ModuleMember -Function @(
    'Test-CommandLineContainsAny',
    'Resolve-ProjectIdentity',
    'Test-RuntimeStateMatchesLiveProcess',
    'Get-DescendantProcessIds',
    'Get-AncestorCommandLines',
    'Get-ProcessComponents',
    'Get-ComponentRootProcessIds',
    'Resolve-ComponentIdentity',
    'Get-BrfPortalenProcessFamilies',
    'Stop-ProcessFamily'
)
