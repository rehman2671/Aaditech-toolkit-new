# Real local queries under the caller account; not NETWORK SERVICE acceptance.
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$tokens=$null;$parseErrors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $root 'Enterprise/agent/Agent-Collect.ps1'),[ref]$tokens,[ref]$parseErrors)
if($parseErrors.Count){throw 'Worker parse failed'}
$fn=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-AgentScript'},$true)
. ([scriptblock]::Create($fn.Extent.Text))
$report=@()
foreach($name in @('Get-DiskHealth','Get-SoftwareInventory','Get-SystemHealth','Get-WindowsUpdateStatus','Get-HardwareInventory')){
 $watch=[Diagnostics.Stopwatch]::StartNew()
 $output=Invoke-AgentScript -ScriptPath (Join-Path $root ('Enterprise/agent/collectors/'+$name+'.ps1')) -TimeoutSeconds 60
 $data=$output | ConvertFrom-Json -ErrorAction Stop
 if($null -eq $data -or $data -is [string]){throw "Structured collector result missing: $name"}
 if($name -eq 'Get-SoftwareInventory' -and ($data.count -ne @($data.apps).Count -or $data.count -lt 1)){throw 'Installed software not enumerated'}
 if($name -eq 'Get-HardwareInventory' -and $data.schema_version -ne 2){throw 'Hardware schema mismatch'}
 if($name -eq 'Get-WindowsUpdateStatus' -and $data.schema_version -ne 2){throw 'Update schema mismatch'}
 $report += [pscustomobject]@{collector=$name;parsed=$true;seconds=[math]::Round($watch.Elapsed.TotalSeconds,2);property_names=@($data.PSObject.Properties.Name);software_count=$(if($name -eq 'Get-SoftwareInventory'){$data.count}else{$null})}
}
$result=[pscustomobject]@{checked_at=[DateTime]::UtcNow.ToString('o');profile='Read-only real collectors under non-administrator caller; not service-account or server ingestion acceptance';collectors=$report}
$result | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $root '../regression-evidence/operations-real-collector-test.json')
$result | ConvertTo-Json -Depth 6
