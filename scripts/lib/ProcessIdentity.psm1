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

Export-ModuleMember -Function @(
    'Test-CommandLineContainsAny',
    'Resolve-ProjectIdentity',
    'Test-RuntimeStateMatchesLiveProcess',
    'Get-DescendantProcessIds',
    'Get-AncestorCommandLines'
)
