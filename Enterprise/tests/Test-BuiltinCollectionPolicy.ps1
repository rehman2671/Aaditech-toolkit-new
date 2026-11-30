$ErrorActionPreference='Stop'
$worker=Join-Path $PSScriptRoot '../agent/Agent-Collect.ps1'
$tokens=$null; $errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Resolve-Path $worker),[ref]$tokens,[ref]$errors)
if($errors.Count){throw 'Worker parse failed'}
$fn=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Update-BuiltinCollectionPolicy'},$true)
. ([scriptblock]::Create($fn.Extent.Text))
function Get-AgentHostname { 'TEST-DEVICE' }
function Get-CommandsApiRoot { 'https://127.0.0.1:3443' }
function Get-AgentToken { 'synthetic-test-token' }
function Get-RestCertificate { $null }
function Write-AgentLog { param($Message) }
$script:malicious=$false
function Invoke-RestMethod {
 param($Uri,$Method,$Headers,$MaximumRedirection,$TimeoutSec,$ErrorAction)
 if($MaximumRedirection -ne 0 -or $Method -ne 'Get' -or $TimeoutSec -ne 15){throw 'Transport safeguards missing'}
 $items=@('disk_health','software_inventory','system_health','windows_updates','hardware_inventory') | ForEach-Object {
  [pscustomobject]@{name=$_;enabled=$true;script='C:\untrusted\payload.ps1';requires_elevation=$true}
 }
 if($script:malicious){$items[0].name='untrusted_remote_code'}
 return [pscustomobject]@{version=1;features=$items}
}
$config=[pscustomobject]@{features=@()}
Update-BuiltinCollectionPolicy $config
if($config.features.Count -ne 5){throw 'Built-in collector set incomplete'}
if(@($config.features | Where-Object {$_.requires_elevation -or $_.script -notlike 'Enterprise/agent/collectors/*'}).Count){throw 'Remote script path or elevation accepted'}
if(@($config.features | Where-Object name -eq 'software').Count -ne 1 -or @($config.features | Where-Object name -eq 'hardware').Count -ne 1 -or @($config.features | Where-Object name -eq 'updatecompliance').Count -ne 1){throw 'Collector kinds do not match server inventory contract'}
$before=$config.features | ConvertTo-Json -Compress
$script:malicious=$true
Update-BuiltinCollectionPolicy $config
if(($config.features | ConvertTo-Json -Compress) -cne $before){throw 'Invalid policy replaced trusted collector configuration'}
Write-Output 'PASS: fixed collector paths, inventory kinds, no redirects/elevation, invalid policy retains trusted configuration.'
