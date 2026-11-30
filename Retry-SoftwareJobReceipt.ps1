[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$JobPath,[Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$ApprovedJobSha256)
$ErrorActionPreference='Stop'
Import-Module (Join-Path $PSScriptRoot 'Enterprise\agent\software\ApprovedMsiExecutor.psm1') -Force
Send-PendingSoftwareJobReceipt -JobPath $JobPath -ApprovedJobSha256 $ApprovedJobSha256
