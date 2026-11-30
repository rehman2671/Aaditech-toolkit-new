[CmdletBinding()]
param(
 [Parameter(Mandatory=$true)][string]$JobPath,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$ApprovedJobSha256,
 [switch]$Submit
)
$ErrorActionPreference='Stop'
Import-Module (Join-Path $PSScriptRoot 'Enterprise\agent\software\ApprovedMsiExecutor.psm1') -Force
Test-SoftwareJobPostcheck -JobPath $JobPath -ApprovedJobSha256 $ApprovedJobSha256 -Submit:$Submit
