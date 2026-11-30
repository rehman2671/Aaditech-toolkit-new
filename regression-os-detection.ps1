$ErrorActionPreference='Stop'
$errors=$null
$ast=[System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'Enterprise\agent\Agent-Collect.ps1'),[ref]$null,[ref]$errors)
if($errors){throw $errors}
$fn=$ast.Find({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Get-AgentOsDescription'},$true)
. ([scriptblock]::Create($fn.Extent.Text))
function Get-CimInstance { [pscustomobject]@{Caption='Microsoft Windows 11 Pro';Version='10.0.26300';BuildNumber='26300'} }
$script:AgentOsDescription=$null
if((Get-AgentOsDescription) -cne 'Microsoft Windows 11 Pro (version 10.0.26300, build 26300)'){throw 'CIM description failed'}
function Get-CimInstance { throw 'Simulated unavailable CIM' }
function Get-ItemProperty { [pscustomobject]@{CurrentBuildNumber='26300';UBR=1234} }
$script:AgentOsDescription=$null
if((Get-AgentOsDescription) -cne 'Windows (build 26300.1234)'){throw 'Registry fallback failed'}
function Get-ItemProperty { throw 'Simulated unavailable registry' }
$script:AgentOsDescription=$null
if((Get-AgentOsDescription) -cne 'Windows (version unavailable)'){throw 'Unknown fallback failed'}
Write-Output 'PASS: CIM caption/version/build, registry fallback, explicit unknown; no agent entry point executed.'
