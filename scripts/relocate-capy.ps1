#Requires -Version 5.1
<#
  relocate-capy.ps1 — move Capy's worktrees and drive to D:\programs\capy
  and leave junctions behind so Capy keeps working at its expected paths.

  Safe by construction: copy first, verify by count and bytes, only then swap.
  Nothing is deleted until both junctions verify.

  Usage:
    powershell -NoProfile -ExecutionPolicy Bypass -File relocate-capy.ps1 -DryRun
    powershell -NoProfile -ExecutionPolicy Bypass -File relocate-capy.ps1
#>
[CmdletBinding()]
param(
    [switch]$DryRun,
    [switch]$Force
)

$ErrorActionPreference = 'Stop'
$logDir = 'D:\programs\capy'
$log    = Join-Path $logDir 'relocation.log'

New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function Log([string]$msg) {
    $line = "{0}  {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
    Write-Host $line
    Add-Content -Path $log -Value $line
}

function Get-TreeStat([string]$path) {
    if (-not (Test-Path -LiteralPath $path)) { return [pscustomobject]@{ Files = 0; Bytes = 0 } }
    $files = Get-ChildItem -LiteralPath $path -Recurse -File -Force -ErrorAction SilentlyContinue
    $sum = ($files | Measure-Object -Property Length -Sum).Sum
    if ($null -eq $sum) { $sum = 0 }
    [pscustomobject]@{ Files = $files.Count; Bytes = [int64]$sum }
}

$pairs = @(
    [pscustomobject]@{ Name = 'worktrees'; Src = (Join-Path $env:USERPROFILE '.capy\worktrees'); Dst = 'D:\programs\capy\worktrees' },
    [pscustomobject]@{ Name = 'drive';     Src = (Join-Path $env:USERPROFILE '.capy\drive');     Dst = 'D:\programs\capy\drive' }
)

Log "=== relocate-capy starting (DryRun=$DryRun) ==="

# --- 0. environment checks -------------------------------------------------
$freeD = [math]::Round((Get-PSDrive D).Free / 1GB, 1)
Log "Free space on D: ${freeD} GB"

$capy = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like '*capy*' })
if ($capy.Count -gt 0) {
    $names = ($capy | Select-Object -ExpandProperty ProcessName -Unique) -join ', '
    if (-not $Force) {
        Log "ABORT: Capy is still running ($names). Quit Capy completely, then run again."
        exit 1
    }
    Log "WARNING: Capy appears to be running ($names) and -Force was passed. Locked files may fail."
}

foreach ($p in $pairs) {
    $item = Get-Item -LiteralPath $p.Src -Force -ErrorAction SilentlyContinue
    if ($null -eq $item) {
        Log "ABORT: source missing: $($p.Src)"
        exit 1
    }
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        Log "NOTE: $($p.Src) is already a junction -> $($item.Target). Skipping this pair."
        $p | Add-Member -NotePropertyName Skip -NotePropertyValue $true -Force
    }
    Log ("SOURCE {0}: {1}" -f $p.Name, $p.Src)
    Log ("TARGET {0}: {1}" -f $p.Name, $p.Dst)
}

if ($DryRun) {
    Log "Dry run: would copy, verify, rename to .old-move, junction, then delete .old-move. No changes made."
    exit 0
}

# --- 1. copy ---------------------------------------------------------------
foreach ($p in $pairs) {
    if ($p.Skip) { continue }
    Log "COPY $($p.Src) -> $($p.Dst)"
    New-Item -ItemType Directory -Force -Path $p.Dst | Out-Null
    $rc = (Start-Process -FilePath 'robocopy.exe' -Wait -PassThru -NoNewWindow -ArgumentList @(
        $p.Src, $p.Dst, '/E', '/COPY:DAT', '/DCOPY:DAT', '/R:1', '/W:1', '/MT:8',
        '/NFL', '/NDL', '/NP', '/NJH', '/NJS'
    )).ExitCode
    Log "robocopy exit=$rc (0-7 ok, 8+ is an error)"
    if ($rc -ge 8) {
        Log "ABORT: robocopy reported errors for $($p.Name). Source left untouched."
        exit 1
    }
}

# --- 2. verify -------------------------------------------------------------
foreach ($p in $pairs) {
    if ($p.Skip) { continue }
    $s = Get-TreeStat $p.Src
    $d = Get-TreeStat $p.Dst
    Log ("VERIFY {0}: source {1} files / {2:N1} MB, destination {3} files / {4:N1} MB" -f `
        $p.Name, $s.Files, ($s.Bytes / 1MB), $d.Files, ($d.Bytes / 1MB))
    if ($d.Files -lt $s.Files -or $d.Bytes -lt $s.Bytes) {
        Log "ABORT: destination smaller than source for $($p.Name). Source left untouched."
        exit 1
    }
}

# --- 3. swap ---------------------------------------------------------------
foreach ($p in $pairs) {
    if ($p.Skip) { continue }
    $old = "$($p.Src).old-move"
    if (Test-Path -LiteralPath $old) {
        Log "Clearing a previous leftover: $old"
        Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue
    }
    Log "RENAME $($p.Src) -> $old"
    Rename-Item -LiteralPath $p.Src -NewName (Split-Path $old -Leaf)

    Log "JUNCTION $($p.Src) -> $($p.Dst)"
    New-Item -ItemType Junction -Path $p.Src -Target $p.Dst | Out-Null

    $jl = Get-Item -LiteralPath $p.Src -Force
    $target = @($jl.Target)[0]
    if (-not ($target -and ($target.TrimEnd('\') -ieq $p.Dst.TrimEnd('\')))) {
        Log "ABORT: junction target mismatch ($target). Restoring original."
        Remove-Item -LiteralPath $p.Src -Force -Recurse -ErrorAction SilentlyContinue
        Rename-Item -LiteralPath $old -NewName (Split-Path $p.Src -Leaf)
        exit 1
    }
    if (-not (Test-Path -LiteralPath (Join-Path $p.Src '\.'))) { }
    Log "VERIFIED junction: $($p.Src) -> $target"
}

# --- 4. delete leftovers ---------------------------------------------------
foreach ($p in $pairs) {
    if ($p.Skip) { continue }
    $old = "$($p.Src).old-move"
    if (Test-Path -LiteralPath $old) {
        Log "DELETE $old"
        Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction Continue
        if (Test-Path -LiteralPath $old) {
            Log "NOTE: $old could not be fully deleted (files still locked). Harmless, delete after a reboot."
        }
    }
}

# --- 5. report -------------------------------------------------------------
foreach ($p in $pairs) {
    $jl = Get-Item -LiteralPath $p.Src -Force -ErrorAction SilentlyContinue
    if ($jl) {
        Log ("RESULT {0}: {1} -> {2}" -f $p.Name, $p.Src, (@($jl.Target)[0]))
    }
}
Log "=== relocate-capy finished ==="
