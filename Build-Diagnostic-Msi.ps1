$ErrorActionPreference='Stop'
$env:DOTNET_ROOT=Join-Path $PSScriptRoot '.local-tools\dotnet'
$env:DOTNET_CLI_HOME=Join-Path $PSScriptRoot '.local-tools\dotnet-home'
$env:NUGET_PACKAGES=Join-Path $PSScriptRoot '.local-tools\nuget-packages'
$env:DOTNET_CLI_TELEMETRY_OPTOUT='1'
$toolPath=Join-Path $PSScriptRoot '.local-tools\wix'
$env:PATH=$env:DOTNET_ROOT+';'+$toolPath+';'+$env:PATH
if(-not(Test-Path (Join-Path $toolPath 'wix.exe'))){
 & (Join-Path $env:DOTNET_ROOT 'dotnet.exe') tool install wix --version 5.0.2 --tool-path $toolPath
 if($LASTEXITCODE -ne 0){throw 'Pinned WiX install failed'}
}
$env:RELEASE_SIGNING_ENABLED='false'
# Keep all generated scratch paths within this workspace.
$env:TEMP=Join-Path $PSScriptRoot '.local-tools\scratch'
$env:TMP=$env:TEMP
New-Item -ItemType Directory -Path $env:TEMP -Force | Out-Null
$stage=Join-Path $PSScriptRoot 'Enterprise\agent\wix\stage'
if(Test-Path $stage){throw 'Existing MSI stage preserved; inspect before rebuilding'}
& (Join-Path $PSScriptRoot 'Enterprise\agent\wix\build-msi.ps1') -BuildOut (Join-Path $PSScriptRoot 'artifacts\diagnostic-agent')
if($LASTEXITCODE -ne 0){throw 'Diagnostic packaging failed'}
