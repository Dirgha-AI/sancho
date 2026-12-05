# Backup, verify and restore a Sancho clinic box. Written for a clinic operator.
param(
  [ValidateSet('backup', 'verify', 'restore')]
  [string]$Action = 'backup',
  [string]$File,
  [switch]$Yes,
  [string]$Dir = $(if ($env:CLINIC_DIR) { $env:CLINIC_DIR } else { Join-Path $PSScriptRoot '..\.clinic' })
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$box = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Dir)
$cli = Join-Path $root 'apps\api\dist\clinic\cli.js'

switch ($Action) {
  'backup' {
    & node $cli backup --dir $box
  }
  'verify' {
    if (-not $File) { throw 'usage: scripts/clinic-backup.ps1 verify -File <backup>' }
    & node $cli verify --file $File
  }
  'restore' {
    if (-not $File) { throw 'usage: scripts/clinic-backup.ps1 restore -File <backup>' }
    Write-Host 'This will replace the clinic box at:'
    Write-Host "  $box"
    Write-Host 'with the backup:'
    Write-Host "  $File"
    Write-Host ''
    if (-not $Yes) {
      Write-Host 'The backup is checked first. Every signed receipt must verify before any file is replaced.'
      $answer = Read-Host 'Type RESTORE to continue'
      if ($answer -ne 'RESTORE') {
        Write-Host 'Restore cancelled. Nothing was changed.'
        exit 1
      }
    }
    & node $cli restore --dir $box --file $File --yes
  }
}
