# Windows-only: real child-process and compiled PS2EXE-host regression.
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$tokens=$null;$parseErrors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $root 'Enterprise/agent/Agent-Collect.ps1'),[ref]$tokens,[ref]$parseErrors)
if($parseErrors.Count){throw 'Worker parse failed'}
$fn=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-AgentScript'},$true)
if(!$fn){throw 'Canonical child runner missing'}
$folder=Join-Path $root ('artifacts/collector-child-test-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $folder | Out-Null
$fixture=Join-Path $folder "collector's space fixture.ps1"
[IO.File]::WriteAllText($fixture,"[pscustomobject]@{ value='known fixture'; engine=(Get-Process -Id `$PID).ProcessName; policy=[string](Get-ExecutionPolicy -Scope Process) } | ConvertTo-Json -Compress")
$failed=Join-Path $folder 'exit-seven.ps1';[IO.File]::WriteAllText($failed,'exit 7')
$slow=Join-Path $folder 'timeout.ps1';[IO.File]::WriteAllText($slow,'Start-Sleep -Seconds 10')
$quoteFixture=$fixture.Replace("'","''");$quoteFailed=$failed.Replace("'","''");$quoteSlow=$slow.Replace("'","''")
$checks=@'
$ErrorActionPreference='Stop'
try {
 $r=Invoke-AgentScript -ScriptPath 'FIXTURE_PATH' -TimeoutSeconds 20 | ConvertFrom-Json
 if($r.value -cne 'known fixture' -or $r.engine -ine 'powershell' -or $r.policy -cne 'RemoteSigned'){throw 'Incorrect child engine, literal path or process policy'}
 $rejected=$false;try { $null=Invoke-AgentScript -ScriptPath 'FAIL_PATH' -TimeoutSeconds 20 } catch { $rejected=$_.Exception.Message -match 'code 7' }
 if(!$rejected){throw 'Child nonzero exit was not rejected'}
 $timedOut=$false;try { $null=Invoke-AgentScript -ScriptPath 'SLOW_PATH' -TimeoutSeconds 1 } catch { $timedOut=$_.Exception.Message -match 'timed out' }
 if(!$timedOut){throw 'Child timeout was not enforced'}
 Write-Output 'PASS: canonical engine, literal spaced/apostrophe path, process-only RemoteSigned, nonzero exit and timeout.'
 exit 0
} catch { Write-Output ('FAIL: '+$_.Exception.Message);exit 1 }
'@
$checks=$checks.Replace('FIXTURE_PATH',$quoteFixture).Replace('FAIL_PATH',$quoteFailed).Replace('SLOW_PATH',$quoteSlow)
$harness=Join-Path $folder 'compiled-child-harness.ps1'
[IO.File]::WriteAllText($harness,$fn.Extent.Text+"`r`n"+$checks)
$psExe=Join-Path $env:WINDIR 'System32/WindowsPowerShell/v1.0/powershell.exe'
& $psExe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File $harness
if($LASTEXITCODE -ne 0){throw 'Real Windows PowerShell child regression failed'}
$env:PSModulePath=(Join-Path $root '.local-tools')+';'+$env:PSModulePath
Import-Module (Join-Path $root 'Enterprise/agent/build/BuildToolchainLock.psm1') -Force
$null=Assert-N62InstalledPs2Exe
$compiled=Join-Path $folder 'compiled-child-harness.exe'
& ps2exe -inputFile $harness -outputFile $compiled -noConsole:$false
if(!(Test-Path -LiteralPath $compiled)){throw 'Real compiled harness missing'}
& $compiled
if($LASTEXITCODE -ne 0){throw 'Compiled host child regression failed'}
Write-Output 'PASS: real Windows PowerShell and compiled PS2EXE host both passed.'
