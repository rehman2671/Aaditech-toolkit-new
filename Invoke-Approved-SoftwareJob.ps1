[CmdletBinding()]
param(
 [Parameter(Mandatory=$true)][string]$JobPath,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$ApprovedJobSha256,
 [Parameter(Mandatory=$true)][string]$PackagePath,
 [switch]$Execute,
 [ValidateRange(30,3600)][int]$TimeoutSeconds=900
)
$ErrorActionPreference='Stop'
Import-Module (Join-Path $PSScriptRoot 'Enterprise\agent\software\ApprovedMsiExecutor.psm1') -Force
Invoke-ApprovedSoftwareJob -JobPath $JobPath -ApprovedJobSha256 $ApprovedJobSha256 -PackagePath $PackagePath -Execute:$Execute -TimeoutSeconds $TimeoutSeconds
