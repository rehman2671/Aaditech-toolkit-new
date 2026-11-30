$ErrorActionPreference='Stop'
$env:PSModulePath=(Join-Path $PSScriptRoot '.local-tools')+';'+$env:PSModulePath
& (Join-Path $PSScriptRoot 'Enterprise\agent\build\build-agent.ps1') -OutputDir (Join-Path $PSScriptRoot 'artifacts\diagnostic-agent')
