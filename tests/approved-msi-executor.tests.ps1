# Behavioral fixtures only: no installer, network, UAC, task, policy or protected-path writes.
param([string]$EvidenceDirectory=(Join-Path $PSScriptRoot '..\..\regression-evidence'))
$ErrorActionPreference='Stop'
Import-Module (Join-Path $PSScriptRoot '..\Enterprise\agent\software\ApprovedMsiExecutor.psm1') -Force
$root=Join-Path $EvidenceDirectory ('msi-executor-fixture-'+[Guid]::NewGuid().ToString())
[void][IO.Directory]::CreateDirectory($root)
$msi=Join-Path $PSScriptRoot '..\artifacts\diagnostic-agent\IT-Toolkit-Agent-1.1.2-lab-fixed.msi'
$job=[ordered]@{schema_version=1;job_id=[Guid]::NewGuid().ToString();tenant_id=[Guid]::NewGuid().ToString();device_id=[Guid]::NewGuid().ToString();hostname=[Environment]::MachineName;action='install';package=[ordered]@{name='Fixture Editor';publisher='Fixture Vendor';version='1.2.3';product_code='{12345678-1234-1234-1234-123456789ABC}';msi_sha256=('a'*64);signer_sha256=('b'*64);source_url='https://vendor.example/editor.msi'};approved_at=[DateTime]::UtcNow.AddMinutes(-1).ToString('o');expires_at=[DateTime]::UtcNow.AddHours(23).ToString('o')}
$path=Join-Path $root 'job.json';[IO.File]::WriteAllText($path,($job|ConvertTo-Json -Depth 5 -Compress));$sha=(Get-FileHash $path -Algorithm SHA256).Hash.ToLowerInvariant()
$results=New-Object Collections.Generic.List[object]
function Check($Name,$Pass){$results.Add([pscustomobject]@{name=$Name;passed=[bool]$Pass});if(!$Pass){throw ('FAIL: '+$Name)}}
Check 'Pinned job reads exact target and digest' ((Read-ApprovedSoftwareJob $path $sha).job_id -ceq $job.job_id)
$denied=$false;try{$null=Read-ApprovedSoftwareJob $path ('c'*64)}catch{$denied=$_.Exception.Message -ceq 'JOB_DIGEST_MISMATCH'};Check 'Changed job bytes denied' $denied
$job.hostname='OTHER-TARGET';[IO.File]::WriteAllText($path,($job|ConvertTo-Json -Depth 5 -Compress));$wrong=(Get-FileHash $path -Algorithm SHA256).Hash.ToLowerInvariant();$denied=$false;try{$null=Read-ApprovedSoftwareJob $path $wrong}catch{$denied=$_.Exception.Message -ceq 'JOB_TARGET_MISMATCH'};Check 'Wrong Windows host denied' $denied
$job.hostname=[Environment]::MachineName;$job.expires_at=[DateTime]::UtcNow.AddSeconds(-1).ToString('o');[IO.File]::WriteAllText($path,($job|ConvertTo-Json -Depth 5 -Compress));$wrong=(Get-FileHash $path -Algorithm SHA256).Hash.ToLowerInvariant();$denied=$false;try{$null=Read-ApprovedSoftwareJob $path $wrong}catch{$denied=$_.Exception.Message -ceq 'JOB_EXPIRED_OR_INVALID_TIME'};Check 'Expired job denied for execution' $denied
$job.expires_at=[DateTime]::UtcNow.AddHours(23).ToString('o');[IO.File]::WriteAllText($path,($job|ConvertTo-Json -Depth 5 -Compress));$sha=(Get-FileHash $path -Algorithm SHA256).Hash.ToLowerInvariant()
$identity=Get-ReadOnlyMsiIdentity ([IO.Path]::GetFullPath($msi));Check 'Real Windows Installer COM reads one scalar identity without execution' ($identity -isnot [array] -and $identity.name -ceq 'IT-Toolkit Agent' -and $identity.embedded_only)
# Change only a disposable workspace copy. No MSI execution or installed-state change.
$copy=Join-Path $root 'uncompressed-fixture.msi';[IO.File]::Copy([IO.Path]::GetFullPath($msi),$copy)
$com=New-Object -ComObject WindowsInstaller.Installer;$database=$null;$summary=$null
try{
 $database=$com.OpenDatabase($copy,1);$summary=$database.SummaryInformation(1);$summary.Property(15)=0;[void]$summary.Persist();[void]$database.Commit()
}finally{foreach($o in @($summary,$database,$com)){if($o){[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($o)}}}
Check 'Uncompressed-source MSI fixture cannot claim embedded-only scope' (!(Get-ReadOnlyMsiIdentity $copy).embedded_only)
$probe=Test-SoftwareJobPostcheck $path $sha
Check 'Actual local postcheck is read-only, unsubmitted and has typed system state' ($probe.mode -ceq 'LOCAL_READ_ONLY_POSTCHECK' -and !$probe.submitted -and !$probe.installer_executed -and $probe.observation.product_state -in @('ABSENT','PRESENT_MATCH','PRESENT_OTHER','UNKNOWN') -and ($probe.observation.installer_running -is [bool] -or $null -eq $probe.observation.installer_running) -and ($probe.observation.pending_reboot -is [bool] -or $null -eq $probe.observation.pending_reboot))
$denied=$false;try{$null=Test-ApprovedMsiPackage ([pscustomobject]$job) $msi}catch{$denied=$_.Exception.Message -ceq 'MSI_DIGEST_MISMATCH'};Check 'Different MSI bytes denied before signature or execution' $denied
$job.package.msi_sha256=(Get-FileHash $msi -Algorithm SHA256).Hash.ToLowerInvariant();$denied=$false;try{$null=Test-ApprovedMsiPackage ([pscustomobject]$job) $msi}catch{$denied=$_.Exception.Message -ceq 'MSI_SIGNATURE_NOT_TRUSTED'};Check 'Unsigned diagnostic MSI rejected; no certificate trusted' $denied
$mocked=& (Get-Module ApprovedMsiExecutor) {
 param($path,$sha,$msi,$root)
 $script:fixtureRoot=$root;$script:fixtureJob=Read-ApprovedSoftwareJob $path $sha;$script:fixtureSha=$sha;$script:claims=0;$script:installs=0;$script:apiCalls=0;$script:stage=0;$script:claimDenied=$false;$script:receiptDenied=$false;$script:before='ABSENT';$script:after='PRESENT_MATCH';$script:afterClaim=$null;$script:code=0;$script:reads=0
 function script:Test-ApprovedMsiPackage {return [pscustomobject]@{fixture=$true}}
 function script:Assert-SoftwareJobAdministrator {}
 function script:Assert-PrivateSoftwareDirectory {}
 function script:Get-SoftwareJobDeviceContext {return [pscustomobject]@{origin='https://fixture.invalid';token='fixture-only'}}
 $script:readFailureAt=0
 function script:Get-InstalledMsiState {$script:reads++;if($script:reads -eq $script:readFailureAt){throw 'Fixture registry read denied'};if($script:reads -eq 2 -and $script:afterClaim){return $script:afterClaim};if($script:reads -le 2){return $script:before};return $script:after}
 $script:systemReady=[pscustomobject]@{installer_running=$false;pending_reboot=$false;boot_at=[DateTime]::UtcNow.AddHours(-1).ToString('o')}
 $script:systemBefore=$script:systemReady;$script:systemAfter=$null;$script:systemReads=0;$script:systemThrowAt=0
 function script:Get-SoftwareJobSystemObservation {$script:systemReads++;if($script:systemReads -eq $script:systemThrowAt){throw 'Fixture system observation denied'};if($script:systemReads -gt 1 -and $null -ne $script:systemAfter){return $script:systemAfter};return $script:systemBefore}
 function script:New-SoftwareJobStage {$script:stage++;$d=Microsoft.PowerShell.Management\Join-Path $script:fixtureRoot ('stage-'+$script:stage);[void][IO.Directory]::CreateDirectory($d);return $d}
 function script:Invoke-FixedMsiAction($Job) {$script:installs++;$script:lastAction=$Job.action;return $script:code}
 $script:replyStatus='AUTO';$script:replyDuplicate=$false
 function script:Invoke-SoftwareJobApi($Context,$JobId,$Route,$Body){
  $script:apiCalls++
  if($Route -ceq 'claim'){$script:claims++;if($script:claimDenied){throw 'CLAIM_DENIED'};return [pscustomobject]@{job_id=$script:fixtureJob.job_id;job_sha256=$script:fixtureSha;claim_id='12345678-1234-1234-1234-123456789abc';execution_claimed=$true}}
  if($Route -ceq 'postcheck'){return [pscustomobject]@{id=$script:fixtureJob.job_id;observation_id=$Body.observation_id;observation_sha256=(Get-BytesSha256 ([Text.Encoding]::UTF8.GetBytes(($Body|ConvertTo-Json -Compress))));duplicate=$false;installer_executed=$false}}
  if($script:receiptDenied){throw 'RECEIPT_OFFLINE'}
  return [pscustomobject]@{id=$script:fixtureJob.job_id;job_sha256=$script:fixtureSha;receipt_sha256=(Get-BytesSha256 ([Text.Encoding]::UTF8.GetBytes(($Body|ConvertTo-Json -Compress))));status=$(if($script:replyStatus -ceq 'AUTO'){switch ($Body.outcome){'FAILED' {'failed'} 'REBOOT_REQUIRED' {'reboot_required'} 'INDETERMINATE' {'indeterminate'} default {'device_reported'}}}else{$script:replyStatus});duplicate=$script:replyDuplicate}
 }
 $rows=New-Object Collections.Generic.List[object]
 function AssertFixture($name,$value){$rows.Add([pscustomobject]@{name=$name;passed=[bool]$value});if(!$value){throw ('FAIL: '+$name)}}
 $r=Invoke-ApprovedSoftwareJob $path $sha $msi
 AssertFixture 'Check-only has no claim, installer, network or staging' ($r.mode -ceq 'CHECK_ONLY' -and !$r.execution_started -and $script:claims -eq 0 -and $script:installs -eq 0 -and $script:stage -eq 0 -and $script:apiCalls -eq 0)
 $blockedSystems=@(
  @{name='active installer';state=[pscustomobject]@{installer_running=$true;pending_reboot=$false};reason='MSI_INSTALLER_RUNNING_REVIEW_REQUIRED'},
  @{name='pending reboot';state=[pscustomobject]@{installer_running=$false;pending_reboot=$true};reason='SYSTEM_REBOOT_PENDING_REVIEW_REQUIRED'},
  @{name='unknown installer';state=[pscustomobject]@{installer_running=$null;pending_reboot=$false};reason='SYSTEM_STATE_UNKNOWN_REVIEW_REQUIRED'},
  @{name='unknown reboot';state=[pscustomobject]@{installer_running=$false;pending_reboot=$null};reason='SYSTEM_STATE_UNKNOWN_REVIEW_REQUIRED'},
  @{name='untyped false';state=[pscustomobject]@{installer_running='false';pending_reboot=$false};reason='SYSTEM_STATE_UNKNOWN_REVIEW_REQUIRED'},
  @{name='missing observations';state=[pscustomobject]@{};reason='SYSTEM_STATE_UNKNOWN_REVIEW_REQUIRED'},
  @{name='observation failure';state=$script:systemReady;reason='SYSTEM_STATE_UNKNOWN_REVIEW_REQUIRED';throws=$true}
 )
 foreach($case in $blockedSystems){
  $script:reads=0;$script:systemReads=0;$script:systemBefore=$case.state;$script:systemThrowAt=if($case.ContainsKey('throws') -and $case.throws){1}else{0}
  $n=$script:installs;$c=$script:claims;$s=$script:stage;$a=$script:apiCalls;$r=Invoke-ApprovedSoftwareJob $path $sha $msi
  AssertFixture ('Check-only reports '+$case.name+' without staging or network') ($r.preflight -ceq 'REVIEW_REQUIRED' -and $r.execution_block_reason -ceq $case.reason -and !$r.execution_started -and $script:installs -eq $n -and $script:claims -eq $c -and $script:stage -eq $s -and $script:apiCalls -eq $a)
  $script:reads=0;$script:systemReads=0;$denied=$false;try{$null=Invoke-ApprovedSoftwareJob $path $sha $msi -Execute}catch{$denied=$_.Exception.Message -ceq $case.reason}
  AssertFixture ('Execution blocks '+$case.name+' before staging or claim') ($denied -and $script:installs -eq $n -and $script:claims -eq $c -and $script:stage -eq $s -and $script:apiCalls -eq $a)
 }
 foreach($case in $blockedSystems){
  $script:reads=0;$script:systemReads=0;$script:systemBefore=$script:systemReady;$script:systemAfter=$case.state;$script:systemThrowAt=if($case.ContainsKey('throws') -and $case.throws){2}else{0}
  $n=$script:installs;$c=$script:claims;$r=Invoke-ApprovedSoftwareJob $path $sha $msi -Execute
  $saved=Get-Content -Raw -LiteralPath (Microsoft.PowerShell.Management\Join-Path $r.local_evidence 'receipt.json')|ConvertFrom-Json
  $observed=Get-Content -Raw -LiteralPath (Microsoft.PowerShell.Management\Join-Path $r.local_evidence 'execution-readiness.json')|ConvertFrom-Json
  AssertFixture ('After-claim '+$case.name+' keeps a durable unknown receipt without MSI') ($r.outcome -ceq 'INDETERMINATE' -and $r.post_state -ceq 'UNKNOWN' -and $null -eq $r.exit_code -and $r.execution_block_reason -ceq $case.reason -and $r.receipt_delivered -and !$r.automatic_retry -and $script:installs -eq $n -and $script:claims -eq $c+1 -and $saved.outcome -ceq 'INDETERMINATE' -and $observed.block_reason -ceq $case.reason)
 }
 $script:systemBefore=$script:systemReady;$script:systemAfter=$null;$script:systemThrowAt=0
 $script:reads=0;$n=$script:installs;$c=$script:claims;$r=Invoke-ApprovedSoftwareJob $path $sha $msi -Execute
 AssertFixture 'Mock install requires online claim and exact result acknowledgement' ($r.outcome -ceq 'POSTCHECK_MATCH' -and $r.receipt_delivered -and $script:installs -eq $n+1 -and $script:claims -eq $c+1)
 $script:reads=0;$script:code=3010;$r=Invoke-ApprovedSoftwareJob $path $sha $msi -Execute
 AssertFixture '3010 stays reboot-required without reboot' ($r.outcome -ceq 'REBOOT_REQUIRED' -and !$r.reboot_performed)
 $script:reads=0;$script:code=$null;$n=$script:installs;$r=Invoke-ApprovedSoftwareJob $path $sha $msi -Execute
 AssertFixture 'Timeout stays unknown with no automatic retry' ($r.outcome -ceq 'INDETERMINATE' -and $r.post_state -ceq 'UNKNOWN' -and !$r.automatic_retry -and $script:installs -eq $n+1)
 $script:reads=0;$script:code=0;$script:after='ABSENT';$r=Invoke-ApprovedSoftwareJob $path $sha $msi -Execute
 AssertFixture 'Exit zero without matching post-state is not successful' ($r.outcome -ceq 'INDETERMINATE')
 $script:reads=0;$script:before='PRESENT_MATCH';$n=$script:installs;$r=Invoke-ApprovedSoftwareJob $path $sha $msi -Execute
 AssertFixture 'Already installed records no-change without installer' ($r.outcome -ceq 'NO_CHANGE' -and $null -eq $r.exit_code -and $script:installs -eq $n)
 $script:reads=0;$script:before='PRESENT_OTHER';$n=$script:claims;$denied=$false;try{$null=Invoke-ApprovedSoftwareJob $path $sha $msi -Execute}catch{$denied=$_.Exception.Message -ceq 'EXISTING_PRODUCT_DIFFERS_REVIEW_REQUIRED'}
 AssertFixture 'Upgrade or downgrade mismatch stops before claim' ($denied -and $script:claims -eq $n)
 $script:reads=0;$r=Invoke-ApprovedSoftwareJob $path $sha $msi
 AssertFixture 'Different installed product cannot pass check-only preflight' ($r.preflight -ceq 'REVIEW_REQUIRED' -and $r.execution_block_reason -ceq 'EXISTING_PRODUCT_DIFFERS_REVIEW_REQUIRED')
 $script:reads=0;$script:before='ABSENT';$script:readFailureAt=1;$n=$script:installs;$c=$script:claims;$stage=$script:stage;$r=Invoke-ApprovedSoftwareJob $path $sha $msi
 AssertFixture 'Unreadable installed state is review-required in check-only mode' ($r.preflight -ceq 'REVIEW_REQUIRED' -and $r.installed_state -ceq 'UNKNOWN' -and !$r.execution_started -and $script:installs -eq $n -and $script:claims -eq $c -and $script:stage -eq $stage)
 $script:reads=0;$denied=$false;try{$null=Invoke-ApprovedSoftwareJob $path $sha $msi -Execute}catch{$denied=$_.Exception.Message -ceq 'PRODUCT_STATE_UNKNOWN_REVIEW_REQUIRED'}
 AssertFixture 'Unreadable installed state stops before staging claim or execution' ($denied -and $script:installs -eq $n -and $script:claims -eq $c -and $script:stage -eq $stage)
 $script:reads=0;$script:before='ABSENT';$script:readFailureAt=2;$r=Invoke-ApprovedSoftwareJob $path $sha $msi -Execute
 AssertFixture 'State becoming unreadable after claim records unknown without running installer' ($r.outcome -ceq 'INDETERMINATE' -and $r.post_state -ceq 'UNKNOWN' -and $null -eq $r.exit_code -and $r.receipt_delivered -and $script:installs -eq $n -and $script:claims -eq $c+1)
 $script:readFailureAt=0
 $script:reads=0;$script:before='ABSENT';$script:claimDenied=$true;$n=$script:installs;$denied=$false;try{$null=Invoke-ApprovedSoftwareJob $path $sha $msi -Execute}catch{$denied=$_.Exception.Message -ceq 'CLAIM_DENIED'}
 AssertFixture 'Claim failure never starts installer' ($denied -and $script:installs -eq $n)
 $script:reads=0;$script:claimDenied=$false;$script:receiptDenied=$true;$script:after='PRESENT_MATCH';$n=$script:installs;$r=Invoke-ApprovedSoftwareJob $path $sha $msi -Execute
 AssertFixture 'Lost receipt delivery retains durable result without re-execution' (!$r.receipt_delivered -and (Test-Path (Microsoft.PowerShell.Management\Join-Path $r.local_evidence 'receipt.json')) -and $script:installs -eq $n+1)
 # Redirect only this module's durable receipt path to the workspace fixture.
 $script:retryDirectory=$r.local_evidence;$script:receiptDenied=$false
 function script:Join-Path($Path,$ChildPath){if($Path -ceq 'C:\ProgramData\AadiTech-SoftwareJobs'){return $script:retryDirectory};return Microsoft.PowerShell.Management\Join-Path $Path $ChildPath}
 $n=$script:installs;$c=$script:claims;$r=Send-PendingSoftwareJobReceipt $path $sha
 AssertFixture 'Receipt-only retry never claims or runs installer' ($r.receipt_delivered -and !$r.installer_executed -and $script:installs -eq $n -and $script:claims -eq $c)
 foreach($status in @('running','approved','unknown')){
  $script:replyStatus=$status;$denied=$false
  try{$null=Send-PendingSoftwareJobReceipt $path $sha}catch{$denied=$_.Exception.Message -ceq 'RECEIPT_NOT_ACKNOWLEDGED'}
  AssertFixture ('Receipt retry rejects non-receipt status '+$status) ($denied -and $script:installs -eq $n -and $script:claims -eq $c)
 }
 foreach($status in @('reviewed_match','reviewed_no_match')){
  $script:replyStatus=$status;$script:replyDuplicate=$false;$denied=$false
  try{$null=Send-PendingSoftwareJobReceipt $path $sha}catch{$denied=$_.Exception.Message -ceq 'RECEIPT_NOT_ACKNOWLEDGED'}
  AssertFixture ('Reviewed acknowledgement requires duplicate '+$status) $denied
  $script:replyDuplicate=$true;$r=Send-PendingSoftwareJobReceipt $path $sha
  AssertFixture ('Reviewed duplicate receipt is acknowledged '+$status) ($r.receipt_delivered -and $r.duplicate -and !$r.installer_executed -and $script:installs -eq $n -and $script:claims -eq $c)
 }
 $script:replyStatus='AUTO';$script:replyDuplicate=$false
 foreach($status in @('reviewed_match','reviewed_no_match')){
  foreach($duplicate in @($false,$true)){
   $script:reads=0;$script:before='ABSENT';$script:after='PRESENT_MATCH';$script:code=0;$script:replyStatus=$status;$script:replyDuplicate=$duplicate
   $count=$script:installs;$r=Invoke-ApprovedSoftwareJob $path $sha $msi -Execute
   AssertFixture ('Initial receipt reviewed status '+$status+' duplicate '+$duplicate) ($r.receipt_delivered -eq $duplicate -and $script:installs -eq $count+1 -and !$r.automatic_retry -and (Test-Path (Microsoft.PowerShell.Management\Join-Path $r.local_evidence 'receipt.json')))
  }
 }
 $script:replyStatus='AUTO';$script:replyDuplicate=$false
 foreach($status in @('failed','reboot_required','indeterminate')){
  $script:replyStatus=$status;$script:reads=0;$script:before='ABSENT';$script:after='PRESENT_MATCH';$script:code=0
  $count=$script:installs;$r=Invoke-ApprovedSoftwareJob $path $sha $msi -Execute
  AssertFixture ('Success receipt rejects mismatched status '+$status) (!$r.receipt_delivered -and $r.outcome -ceq 'POSTCHECK_MATCH' -and $script:installs -eq $count+1 -and !$r.automatic_retry)
  $script:retryDirectory=$r.local_evidence;$denied=$false
  try{$null=Send-PendingSoftwareJobReceipt $path $sha}catch{$denied=$_.Exception.Message -ceq 'RECEIPT_NOT_ACKNOWLEDGED'}
  AssertFixture ('Saved success receipt rejects mismatched status '+$status) ($denied -and $script:installs -eq $count+1)
 }
 $script:replyStatus='device_reported';$script:reads=0;$script:code=1603;$r=Invoke-ApprovedSoftwareJob $path $sha $msi -Execute
 AssertFixture 'Failed receipt rejects a success acknowledgement' (!$r.receipt_delivered -and $r.outcome -ceq 'FAILED')
 $script:replyStatus='AUTO'
 $script:fixtureJob.action='uninstall';[IO.File]::WriteAllText($path,($script:fixtureJob|ConvertTo-Json -Depth 5 -Compress));$sha=(Get-FileHash $path -Algorithm SHA256).Hash.ToLowerInvariant();$script:fixtureSha=$sha
 $script:before='PRESENT_MATCH';$script:after='ABSENT';$script:reads=0;$script:code=0;$r=Invoke-ApprovedSoftwareJob $path $sha $msi -Execute
 AssertFixture 'Mock uninstall is direction-specific and requires absent post-state' ($script:lastAction -ceq 'uninstall' -and $r.outcome -ceq 'POSTCHECK_MATCH' -and $r.post_state -ceq 'ABSENT' -and $r.receipt_delivered)
 $script:before='ABSENT';$script:reads=0;$n=$script:installs;$r=Invoke-ApprovedSoftwareJob $path $sha $msi -Execute
 AssertFixture 'Already absent uninstall does not execute installer' ($r.outcome -ceq 'NO_CHANGE' -and $script:installs -eq $n)
 $script:before='PRESENT_MATCH';$script:after='PRESENT_MATCH';$script:code=1603;$script:reads=0;$r=Invoke-ApprovedSoftwareJob $path $sha $msi -Execute
 AssertFixture 'Installer failure retains code and observed state' ($r.outcome -ceq 'FAILED' -and $r.exit_code -eq 1603 -and $r.post_state -ceq 'PRESENT_MATCH')
 $script:reads=0;$script:code=1641;$r=Invoke-ApprovedSoftwareJob $path $sha $msi -Execute
 AssertFixture '1641 keeps reboot outcome unknown and never claims reboot prevention' ($r.outcome -ceq 'INDETERMINATE' -and $null -eq $r.reboot_performed -and !$r.reboot_requested_by_executor)
 function script:Get-SoftwareJobSystemObservation {return [pscustomobject]@{installer_running=$false;pending_reboot=$false;boot_at=[DateTime]::UtcNow.AddHours(-1).ToString('o')}}
 $n=$script:installs;$c=$script:claims;$calls=$script:apiCalls;$script:reads=0;$r=Test-SoftwareJobPostcheck $path $sha
 AssertFixture 'Read-only postcheck does not use claim installer or network' (!$r.submitted -and !$r.installer_executed -and $script:installs -eq $n -and $script:claims -eq $c -and $script:apiCalls -eq $calls)
 $r=Test-SoftwareJobPostcheck $path $sha -Submit
 AssertFixture 'Postcheck submission authenticates only a read-only observation' ($r.submitted -and $r.admin_review_required -and !$r.installer_executed -and $script:installs -eq $n -and $script:claims -eq $c -and $script:apiCalls -eq $calls+1)
 return $rows.ToArray()
} $path $sha ([IO.Path]::GetFullPath($msi)) $root
foreach($r in $mocked){Check $r.name $r.passed}
$out=[pscustomobject]@{mode='FIXTURE_BEHAVIOR_AND_READ_ONLY_WINDOWS_MSI';physical_signed_install_accepted=$false;installer_executed=$false;passed=$results.Count;failed=0;results=$results.ToArray()}
$out|ConvertTo-Json -Depth 6|Set-Content -LiteralPath (Join-Path $EvidenceDirectory 'software-deployment-powershell-tests.json') -Encoding UTF8
$out|Select-Object mode,passed,failed,installer_executed,physical_signed_install_accepted
