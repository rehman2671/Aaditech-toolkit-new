# Windows PowerShell 5.1. No background service, arbitrary commands or elevation.
Set-StrictMode -Version 2
$ErrorActionPreference='Stop'
function Get-BytesSha256([byte[]]$Bytes) {
 $h=[Security.Cryptography.SHA256]::Create();try{return ([BitConverter]::ToString($h.ComputeHash($Bytes))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}
}
function Assert-ExactKeys($Value,[string[]]$Names) {
 if($null -eq $Value -or $Value -is [array]){throw 'INVALID_JOB_DOCUMENT'}
 $actual=@($Value.PSObject.Properties.Name)
 if($actual.Count -ne $Names.Count -or @($actual | Where-Object {$_ -cnotin $Names}).Count){throw 'INVALID_JOB_DOCUMENT'}
}
function Read-ApprovedSoftwareJob([string]$Path,[string]$ApprovedSha256,[switch]$AllowExpired) {
 if($ApprovedSha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'INDEPENDENT_JOB_SHA256_REQUIRED'}
 $file=Get-Item -LiteralPath $Path -Force -ErrorAction Stop
 if($file.PSIsContainer -or $file.FullName -notmatch '^[A-Za-z]:\\' -or $file.Length -gt 16384 -or $file.Length -lt 1){throw 'INVALID_LOCAL_JOB_FILE'}
 $bytes=[IO.File]::ReadAllBytes($file.FullName)
 if($bytes.Length -gt 16384 -or (Get-BytesSha256 $bytes) -cne $ApprovedSha256){throw 'JOB_DIGEST_MISMATCH'}
 $job=[Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json -ErrorAction Stop
 Assert-ExactKeys $job @('schema_version','job_id','tenant_id','device_id','hostname','action','package','approved_at','expires_at')
 Assert-ExactKeys $job.package @('name','publisher','version','product_code','msi_sha256','signer_sha256','source_url')
 if($job.schema_version -ne 1 -or $job.action -cnotin @('install','uninstall') -or $job.hostname -isnot [string] -or $job.hostname -ine [Environment]::MachineName){throw 'JOB_TARGET_MISMATCH'}
 foreach($id in @($job.job_id,$job.tenant_id,$job.device_id)){if($id -isnot [string] -or $id -notmatch '^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$'){throw 'INVALID_JOB_IDENTITY'}}
 foreach($pin in @($job.package.msi_sha256,$job.package.signer_sha256)){if($pin -isnot [string] -or $pin -cnotmatch '^[a-f0-9]{64}$'){throw 'INVALID_PACKAGE_PIN'}}
 if($job.package.product_code -isnot [string] -or $job.package.product_code -cnotmatch '^\{[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}\}$'){throw 'INVALID_PRODUCT_CODE'}
 foreach($label in @($job.package.name,$job.package.publisher,$job.package.version)){if($label -isnot [string] -or !$label.Trim() -or $label.Length -gt 256 -or $label -match '[\x00-\x1f\x7f]'){throw 'INVALID_PACKAGE_IDENTITY'}}
 $version=$job.package.version.Split('.');if($version.Count -ne 3){throw 'INVALID_MSI_VERSION'}
 for($i=0;$i -lt 3;$i++){if($version[$i] -notmatch '^\d{1,5}$' -or [int]$version[$i] -gt $(if($i -eq 2){65535}else{255})){throw 'INVALID_MSI_VERSION'}}
 $url=$null;if(![Uri]::TryCreate([string]$job.package.source_url,[UriKind]::Absolute,[ref]$url) -or $url.Scheme -cne 'https' -or $url.UserInfo -or $url.Query -or $url.Fragment -or $url.Port -ne 443 -or !$url.AbsolutePath.EndsWith('.msi',[StringComparison]::OrdinalIgnoreCase)){throw 'INVALID_PACKAGE_SOURCE'}
 $approved=[DateTimeOffset]::MinValue;$expires=[DateTimeOffset]::MinValue
 if(![DateTimeOffset]::TryParse([string]$job.approved_at,[ref]$approved) -or ![DateTimeOffset]::TryParse([string]$job.expires_at,[ref]$expires) -or $approved -gt [DateTimeOffset]::UtcNow.AddMinutes(1) -or (!$AllowExpired -and $expires -le [DateTimeOffset]::UtcNow) -or $expires -le $approved -or ($expires-$approved).TotalHours -gt 24){throw 'JOB_EXPIRED_OR_INVALID_TIME'}
 return $job
}
function Get-MsiPropertyValue($Database,[string]$Name) {
 $view=$null;$record=$null
 try{
  $view=$Database.OpenView("SELECT ``Value`` FROM ``Property`` WHERE ``Property``='$Name'")
  [void]$view.Execute();$record=$view.Fetch();if($null -eq $record){return ''};return [string]$record.StringData(1)
 }finally{if($view){[void]$view.Close();[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($view)};if($record){[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($record)}}
}
function Get-ReadOnlyMsiIdentity([string]$Path) {
 $installer=$null;$database=$null;$view=$null;$summary=$null
 try{
  $installer=New-Object -ComObject WindowsInstaller.Installer
  $database=$installer.OpenDatabase($Path,0)
  $result=[ordered]@{name=(Get-MsiPropertyValue $database 'ProductName');publisher=(Get-MsiPropertyValue $database 'Manufacturer');version=(Get-MsiPropertyValue $database 'ProductVersion');product_code=(Get-MsiPropertyValue $database 'ProductCode');all_users=(Get-MsiPropertyValue $database 'ALLUSERS');embedded_only=$true}
  $summary=$database.SummaryInformation(0)
  if(([int]$summary.Property(15) -band 2) -eq 0){$result.embedded_only=$false}
  $view=$database.OpenView('SELECT `Cabinet` FROM `Media`');[void]$view.Execute()
  while($record=$view.Fetch()){
   try{if(([string]$record.StringData(1)) -notmatch '^#[A-Za-z0-9_.-]+$'){$result.embedded_only=$false}}finally{[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($record)}
  }
  [void]$view.Close();[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($view);$view=$database.OpenView('SELECT `Attributes` FROM `File`');[void]$view.Execute()
  while($record=$view.Fetch()){
   try{if(([int]$record.IntegerData(1) -band 8192) -ne 0){$result.embedded_only=$false}}finally{[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($record)}
  }
  return [pscustomobject]$result
 }finally{if($view){[void]$view.Close();[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($view)};foreach($o in @($summary,$database,$installer)){if($o){[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($o)}}}
}
function Test-ApprovedMsiPackage($Job,[string]$Path) {
 $file=Get-Item -LiteralPath $Path -Force -ErrorAction Stop
 if($file.PSIsContainer -or $file.Extension -ine '.msi' -or $file.FullName -notmatch '^[A-Za-z]:\\' -or $file.Length -gt 1073741824 -or $file.Length -lt 1){throw 'INVALID_LOCAL_MSI'}
 if(($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'MSI_REPARSE_POINT_DENIED'}
 $cursor=$file.Directory
 while($cursor){if(($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'MSI_REPARSE_POINT_DENIED'};$cursor=$cursor.Parent}
 if((Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant() -cne $Job.package.msi_sha256){throw 'MSI_DIGEST_MISMATCH'}
 $signature=Get-AuthenticodeSignature -LiteralPath $file.FullName -ErrorAction Stop
 if($signature.Status -ne 'Valid' -or !$signature.SignerCertificate){throw 'MSI_SIGNATURE_NOT_TRUSTED'}
 if((Get-BytesSha256 $signature.SignerCertificate.RawData) -cne $Job.package.signer_sha256){throw 'MSI_SIGNER_NOT_APPROVED'}
 $identity=Get-ReadOnlyMsiIdentity $file.FullName
 if($identity.name -cne $Job.package.name -or $identity.publisher -cne $Job.package.publisher -or $identity.version -cne $Job.package.version -or $identity.product_code -cne $Job.package.product_code -or $identity.all_users -cne '1' -or !$identity.embedded_only){throw 'MSI_IDENTITY_OR_SCOPE_MISMATCH'}
 return $identity
}
function Get-InstalledMsiState($Job) {
 $found=@()
 foreach($view in @([Microsoft.Win32.RegistryView]::Registry64,[Microsoft.Win32.RegistryView]::Registry32)){
  $base=$null;$item=$null
  try{
   $base=[Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine,$view)
   $item=$base.OpenSubKey('SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\'+$Job.package.product_code,$false)
   if($item){$found += [pscustomobject]@{name=$item.GetValue('DisplayName');publisher=$item.GetValue('Publisher');version=$item.GetValue('DisplayVersion');msi=$item.GetValue('WindowsInstaller')}}
  }finally{if($item){$item.Dispose()};if($base){$base.Dispose()}}
 }
 if($found.Count -eq 0){return 'ABSENT'}
 if($found.Count -eq 1 -and $found[0].msi -eq 1 -and $found[0].name -ceq $Job.package.name -and $found[0].publisher -ceq $Job.package.publisher -and $found[0].version -ceq $Job.package.version){return 'PRESENT_MATCH'}
 return 'PRESENT_OTHER'
}
function Get-SafeInstalledMsiState($Job) {
 try{
  $state=Get-InstalledMsiState $Job
  if($state -is [string] -and $state -cin @('ABSENT','PRESENT_MATCH','PRESENT_OTHER')){return $state}
 }catch{} # Unreadable registry evidence must never authorize an installer.
 return 'UNKNOWN'
}
function Get-SoftwareJobDeviceContext($Job) {
 $state='C:\ProgramData\ITToolkit-Agent'
 $identity=Get-Content -LiteralPath (Join-Path $state 'agent.identity.json') -Raw -ErrorAction Stop | ConvertFrom-Json
 if($identity.device_id -cne $Job.device_id -or $identity.tenant_id -cne $Job.tenant_id){throw 'ENROLLED_IDENTITY_MISMATCH'}
 $override=Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\ITToolkit\Agent' -ErrorAction SilentlyContinue
 if($override -and ($override.PSObject.Properties['EndpointUrl'] -or $override.PSObject.Properties['ApiToken'])){throw 'REGISTRY_OVERRIDE_REQUIRES_REVIEW'}
 $config=Get-Content -LiteralPath (Join-Path $state 'agent.json') -Raw -ErrorAction Stop | ConvertFrom-Json
 $uri=$null;if(![Uri]::TryCreate([string]$config.endpoint,[UriKind]::Absolute,[ref]$uri) -or $uri.Scheme -cne 'https' -or $uri.UserInfo -or $uri.Query -or $uri.Fragment){throw 'ENROLLED_HTTPS_ENDPOINT_REQUIRED'}
 $token=(Get-Content -LiteralPath (Join-Path $state 'agent.token') -Raw -ErrorAction Stop).Trim()
 if($token -cnotmatch '^itk_dev_[a-f0-9]{48}$'){throw 'ENROLLED_DEVICE_TOKEN_REQUIRED'}
 return [pscustomobject]@{origin=$uri.GetLeftPart([UriPartial]::Authority);token=$token}
}
function Invoke-SoftwareJobApi($Context,[string]$JobId,[string]$Route,$Body) {
 [Net.ServicePointManager]::SecurityProtocol=[Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
 try{return Invoke-RestMethod -Uri ($Context.origin+'/api/v1/agent/software-jobs/'+$JobId+'/'+$Route) -Method Post -Headers @{'X-Device-Token'=$Context.token;Authorization=('Bearer '+$Context.token)} -ContentType 'application/json' -Body ([Text.Encoding]::UTF8.GetBytes(($Body | ConvertTo-Json -Depth 8 -Compress))) -MaximumRedirection 0 -TimeoutSec 20 -ErrorAction Stop}catch{throw 'DEVICE_JOB_REQUEST_FAILED_NO_EXECUTION_RETRY'}
}
function Assert-SoftwareJobAdministrator {
 if($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSEdition -cne 'Desktop'){throw 'WINDOWS_POWERSHELL_51_REQUIRED'}
 $identity=[Security.Principal.WindowsIdentity]::GetCurrent();$principal=New-Object Security.Principal.WindowsPrincipal($identity)
 if(!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'LOCAL_ADMINISTRATOR_REQUIRED'}
 if([IntPtr]::Size -ne 8){throw 'WINDOWS_POWERSHELL_X64_REQUIRED'}
}
function Assert-PrivateSoftwareDirectory([string]$Path) {
 $dir=Get-Item -LiteralPath $Path -Force -ErrorAction Stop
 if(!$dir.PSIsContainer -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'UNSAFE_SOFTWARE_STATE_DIRECTORY'}
 $acl=Get-Acl -LiteralPath $Path
 $owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
 if($owner -notin @('S-1-5-18','S-1-5-32-544') -or !$acl.AreAccessRulesProtected){throw 'UNSAFE_SOFTWARE_STATE_ACL'}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
  if($rule.IdentityReference.Value -notin @('S-1-5-18','S-1-5-32-544') -or $rule.AccessControlType -ne 'Allow'){throw 'UNSAFE_SOFTWARE_STATE_ACL'}
 }
}
function New-PrivateSoftwareDirectory([string]$Path) {
 $acl=New-Object Security.AccessControl.DirectorySecurity
 $acl.SetAccessRuleProtection($true,$false)
 $acl.SetOwner((New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')))
 foreach($sid in @('S-1-5-18','S-1-5-32-544')){
  $rule=New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier($sid)),'FullControl','ContainerInherit,ObjectInherit','None','Allow');$acl.AddAccessRule($rule)
 }
 [void][IO.Directory]::CreateDirectory($Path,$acl)
 Assert-PrivateSoftwareDirectory $Path
}
function New-SoftwareJobStage($Job,[string]$PackagePath) {
 $root='C:\ProgramData\AadiTech-SoftwareJobs'
 foreach($ancestor in @('C:\ProgramData',$root)){
  if(Test-Path -LiteralPath $ancestor){if((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'SOFTWARE_STATE_REPARSE_POINT_DENIED'}}
 }
 if(Test-Path -LiteralPath $root){Assert-PrivateSoftwareDirectory $root}else{New-PrivateSoftwareDirectory $root}
 $dir=Join-Path $root $Job.job_id
 if(Test-Path -LiteralPath $dir){throw 'PRIOR_SOFTWARE_JOB_STATE_EXISTS_NO_REEXECUTION'}
 New-PrivateSoftwareDirectory $dir
 $source=[IO.File]::Open($PackagePath,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
 try{$dest=[IO.File]::Open((Join-Path $dir 'package.msi'),[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None);try{$source.CopyTo($dest)}finally{$dest.Dispose()}}finally{$source.Dispose()}
 return $dir
}
function Invoke-FixedMsiAction($Job,[string]$Directory,[int]$TimeoutSeconds) {
 $info=New-Object Diagnostics.ProcessStartInfo
 $info.FileName=Join-Path ([Environment]::GetFolderPath('System')) 'msiexec.exe'
 $info.UseShellExecute=$false;$info.CreateNoWindow=$true
 $operand=if($Job.action -ceq 'install'){'/i "'+(Join-Path $Directory 'package.msi')+'"'}else{'/x '+$Job.package.product_code}
 $info.Arguments=$operand+' /qn /norestart REBOOT=ReallySuppress ALLUSERS=1 /L*v "'+(Join-Path $Directory 'installer.log')+'"'
 $process=New-Object Diagnostics.Process;$process.StartInfo=$info
 try{
  if(!$process.Start()){throw 'INSTALLER_PROCESS_NOT_STARTED'}
  if(!$process.WaitForExit($TimeoutSeconds*1000)){return $null} # msiexec service may still run. Never kill/retry it.
  return [int]$process.ExitCode
 }finally{$process.Dispose()}
}
function Get-SoftwareJobExecutionReadiness {
 # Only explicit boolean observations can authorize a new MSI process.
 $system=$null;try{$system=Get-SoftwareJobSystemObservation}catch{}
 $running=$null;$pending=$null
 if($null -ne $system){
  $p=$system.PSObject.Properties['installer_running'];if($p -and $p.Value -is [bool]){$running=$p.Value}
  $p=$system.PSObject.Properties['pending_reboot'];if($p -and $p.Value -is [bool]){$pending=$p.Value}
 }
 $reason=if($running -eq $true){'MSI_INSTALLER_RUNNING_REVIEW_REQUIRED'}elseif($pending -eq $true){'SYSTEM_REBOOT_PENDING_REVIEW_REQUIRED'}elseif($null -eq $running -or $null -eq $pending){'SYSTEM_STATE_UNKNOWN_REVIEW_REQUIRED'}else{$null}
 return [pscustomobject]@{installer_running=$running;pending_reboot=$pending;block_reason=$reason}
}
function Invoke-ApprovedSoftwareJob {
 param([string]$JobPath,[string]$ApprovedJobSha256,[string]$PackagePath,[switch]$Execute,[ValidateRange(30,3600)][int]$TimeoutSeconds=900)
 $job=Read-ApprovedSoftwareJob $JobPath $ApprovedJobSha256
 $null=Test-ApprovedMsiPackage $job $PackagePath
 $before=Get-SafeInstalledMsiState $job
 $readiness=Get-SoftwareJobExecutionReadiness
 $blockReason=if($before -ceq 'UNKNOWN'){'PRODUCT_STATE_UNKNOWN_REVIEW_REQUIRED'}elseif($before -ceq 'PRESENT_OTHER'){'EXISTING_PRODUCT_DIFFERS_REVIEW_REQUIRED'}else{$readiness.block_reason}
 if(!$Execute){return [pscustomobject]@{job_id=$job.job_id;preflight=$(if($blockReason){'REVIEW_REQUIRED'}else{'PASS'});installed_state=$before;installer_running=$readiness.installer_running;pending_reboot=$readiness.pending_reboot;execution_block_reason=$blockReason;mode='CHECK_ONLY';execution_started=$false;server_authorization_checked=$false;administrator_required_for_execution=$true}}
 Assert-SoftwareJobAdministrator
 if($blockReason){throw $blockReason}
 $context=Get-SoftwareJobDeviceContext $job
 $directory=New-SoftwareJobStage $job (Resolve-Path -LiteralPath $PackagePath).ProviderPath
 $null=Test-ApprovedMsiPackage $job (Join-Path $directory 'package.msi')
 $claim=Invoke-SoftwareJobApi $context $job.job_id 'claim' ([ordered]@{device_id=$job.device_id;job_sha256=$ApprovedJobSha256})
 if($claim.execution_claimed -isnot [bool] -or !$claim.execution_claimed -or $claim.job_id -cne $job.job_id -or $claim.job_sha256 -cne $ApprovedJobSha256 -or $claim.claim_id -notmatch '^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$'){throw 'NO_MATCHING_EXECUTION_CLAIM_NO_EXECUTION'}
 [IO.File]::WriteAllText((Join-Path $directory 'claim.json'),($claim | ConvertTo-Json -Compress))
 # Re-read after the network claim; a reboot request or another installer may
 # have appeared while staging or waiting for the server. Keep a durable
 # unknown receipt in that case; never consume the claim by executing again.
 $before=Get-SafeInstalledMsiState $job;$exitCode=$null;$post=$before;$outcome='INDETERMINATE'
 $readiness=Get-SoftwareJobExecutionReadiness;$blockReason=$readiness.block_reason
 [IO.File]::WriteAllText((Join-Path $directory 'execution-readiness.json'),($readiness | ConvertTo-Json -Compress))
 $expected=if($job.action -ceq 'install'){'PRESENT_MATCH'}else{'ABSENT'}
 if($blockReason){$post='UNKNOWN'}
 elseif($before -ceq $expected){$outcome='NO_CHANGE'}
 elseif($before -ceq 'PRESENT_OTHER'){$outcome='FAILED';$exitCode=1}
 elseif($before -ceq 'UNKNOWN'){$outcome='INDETERMINATE';$post='UNKNOWN'}
 else{
  try{
   $exitCode=Invoke-FixedMsiAction $job $directory $TimeoutSeconds
   if($null -eq $exitCode){$outcome='INDETERMINATE';$post='UNKNOWN'}else{
    $post=Get-SafeInstalledMsiState $job
    if($exitCode -eq 3010){$outcome='REBOOT_REQUIRED'}elseif($exitCode -eq 0 -and $post -ceq $expected){$outcome='POSTCHECK_MATCH'}elseif($exitCode -eq 0 -or $exitCode -eq 1641){$outcome='INDETERMINATE'}else{$outcome='FAILED'}
   }
  }catch{$outcome='INDETERMINATE';$post='UNKNOWN'}
 }
 $receipt=[ordered]@{schema_version=1;job_id=$job.job_id;job_sha256=$ApprovedJobSha256;claim_id=$claim.claim_id;device_id=$job.device_id;hostname=[Environment]::MachineName;action=$job.action;msi_sha256=$job.package.msi_sha256;signer_sha256=$job.package.signer_sha256;product_code=$job.package.product_code;outcome=$outcome;exit_code=$exitCode;post_state=$post;checked_at=[DateTime]::UtcNow.ToString('o');source='WINDOWS_ADMIN_LOCAL_EXECUTOR'}
 [IO.File]::WriteAllText((Join-Path $directory 'receipt.json'),($receipt | ConvertTo-Json -Compress))
 $delivered=$false
 try{
  $fresh=Get-SoftwareJobDeviceContext $job
  if($fresh.origin -cne $context.origin -or $fresh.token -cne $context.token){throw 'DEVICE_CONTEXT_CHANGED'}
  $reply=Invoke-SoftwareJobApi $fresh $job.job_id 'receipt' $receipt
  $receiptSha=Get-BytesSha256 ([Text.Encoding]::UTF8.GetBytes(($receipt | ConvertTo-Json -Compress)))
  if($reply.id -cne $job.job_id -or $reply.job_sha256 -cne $ApprovedJobSha256 -or $reply.receipt_sha256 -cne $receiptSha -or !(Test-ReceiptStatus $receipt $reply)){throw 'RECEIPT_NOT_ACKNOWLEDGED'}
  $delivered=$true
 }catch{} # Durable local receipt retained; never repeat installer execution.
 return [pscustomobject]@{job_id=$job.job_id;outcome=$outcome;exit_code=$exitCode;post_state=$post;execution_block_reason=$blockReason;receipt_delivered=$delivered;local_evidence=$directory;automatic_retry=$false;reboot_requested_by_executor=$false;reboot_performed=$(if($exitCode -eq 1641){$null}else{$false})}
}
function Test-ReceiptStatus($Receipt,$Reply) {
 $expected=switch -CaseSensitive ($Receipt.outcome) {
  'NO_CHANGE' {'device_reported'}
  'POSTCHECK_MATCH' {'device_reported'}
  'FAILED' {'failed'}
  'REBOOT_REQUIRED' {'reboot_required'}
  'INDETERMINATE' {'indeterminate'}
  default {$null}
 }
 if(!$expected -or $Reply.duplicate -isnot [bool]){return $false}
 if($Reply.status -cin @('reviewed_match','reviewed_no_match')){return $Reply.duplicate}
 return ($Reply.status -ceq $expected)
}
function Send-PendingSoftwareJobReceipt([string]$JobPath,[string]$ApprovedJobSha256) {
 Assert-SoftwareJobAdministrator
 $job=Read-ApprovedSoftwareJob $JobPath $ApprovedJobSha256 -AllowExpired
 $root='C:\ProgramData\AadiTech-SoftwareJobs';Assert-PrivateSoftwareDirectory $root
 $directory=Join-Path $root $job.job_id;Assert-PrivateSoftwareDirectory $directory
 $path=Join-Path $directory 'receipt.json';$file=Get-Item -LiteralPath $path -Force -ErrorAction Stop
 if($file.Length -gt 4096 -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'INVALID_DURABLE_RECEIPT'}
 $text=[IO.File]::ReadAllText($path);$receipt=$text | ConvertFrom-Json
 if($receipt.job_id -cne $job.job_id -or $receipt.job_sha256 -cne $ApprovedJobSha256 -or $receipt.device_id -cne $job.device_id){throw 'DURABLE_RECEIPT_OWNER_MISMATCH'}
 $context=Get-SoftwareJobDeviceContext $job
 $reply=Invoke-SoftwareJobApi $context $job.job_id 'receipt' $receipt
 if($reply.id -cne $job.job_id -or $reply.job_sha256 -cne $ApprovedJobSha256 -or $reply.receipt_sha256 -cne (Get-BytesSha256 ([Text.Encoding]::UTF8.GetBytes($text))) -or !(Test-ReceiptStatus $receipt $reply)){throw 'RECEIPT_NOT_ACKNOWLEDGED'}
 return [pscustomobject]@{job_id=$job.job_id;receipt_delivered=$true;duplicate=$reply.duplicate;installer_executed=$false}
}
function Get-SoftwareJobSystemObservation {
 $running=$null;$processes=@()
 try{$processes=@([Diagnostics.Process]::GetProcessesByName('msiexec'));$running=($processes.Count -gt 0)}catch{$running=$null}finally{foreach($p in $processes){$p.Dispose()}}
 $pending=$null;$base=$null
 try{
  $base=[Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine,[Microsoft.Win32.RegistryView]::Registry64)
  $pending=$false
  foreach($path in @('SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending','SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired')){
   $key=$null;try{$key=$base.OpenSubKey($path,$false);if($key){$pending=$true}}finally{if($key){$key.Dispose()}}
  }
  $key=$null;try{$key=$base.OpenSubKey('SYSTEM\CurrentControlSet\Control\Session Manager',$false);if(!$key){throw 'SESSION_MANAGER_UNAVAILABLE'};if($key.GetValue('PendingFileRenameOperations')){$pending=$true}}finally{if($key){$key.Dispose()}}
  $names=@()
  foreach($path in @('SYSTEM\CurrentControlSet\Control\ComputerName\ComputerName','SYSTEM\CurrentControlSet\Control\ComputerName\ActiveComputerName')){
   $key=$null;try{$key=$base.OpenSubKey($path,$false);if(!$key){throw 'COMPUTER_NAME_UNAVAILABLE'};$name=$key.GetValue('ComputerName');if(!$name){throw 'COMPUTER_NAME_UNAVAILABLE'};$names += [string]$name}finally{if($key){$key.Dispose()}}
  }
  if($names[0] -ine $names[1]){$pending=$true}
 }catch{$pending=$null}finally{if($base){$base.Dispose()}}
 $boot=$null
 try{$os=Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop;if($os.LastBootUpTime -is [DateTime]){$boot=$os.LastBootUpTime.ToUniversalTime().ToString('o')}}catch{$boot=$null}
 return [pscustomobject]@{installer_running=$running;pending_reboot=$pending;boot_at=$boot}
}
function Test-SoftwareJobPostcheck {
 param([string]$JobPath,[string]$ApprovedJobSha256,[switch]$Submit)
 if($Submit){Assert-SoftwareJobAdministrator}
 $job=Read-ApprovedSoftwareJob $JobPath $ApprovedJobSha256 -AllowExpired
 $state='UNKNOWN';try{$state=Get-InstalledMsiState $job}catch{$state='UNKNOWN'}
 $system=Get-SoftwareJobSystemObservation
 $observation=[ordered]@{schema_version=1;device_id=$job.device_id;job_sha256=$ApprovedJobSha256;observation_id=[Guid]::NewGuid().ToString();observed_at=[DateTime]::UtcNow.ToString('o');product_state=$state;installer_running=$system.installer_running;pending_reboot=$system.pending_reboot;boot_at=$system.boot_at;source='WINDOWS_READ_ONLY_POSTCHECK'}
 if(!$Submit){return [pscustomobject]@{mode='LOCAL_READ_ONLY_POSTCHECK';observation=[pscustomobject]$observation;submitted=$false;installer_executed=$false}}
 $context=Get-SoftwareJobDeviceContext $job
 $reply=Invoke-SoftwareJobApi $context $job.job_id 'postcheck' $observation
 $sha=Get-BytesSha256 ([Text.Encoding]::UTF8.GetBytes(($observation|ConvertTo-Json -Compress)))
 if($reply.id -cne $job.job_id -or $reply.observation_id -cne $observation.observation_id -or $reply.observation_sha256 -cne $sha -or $reply.duplicate -isnot [bool] -or $reply.installer_executed -isnot [bool] -or $reply.installer_executed){throw 'POSTCHECK_NOT_ACKNOWLEDGED'}
 return [pscustomobject]@{job_id=$job.job_id;observation=[pscustomobject]$observation;submitted=$true;duplicate=$reply.duplicate;installer_executed=$false;admin_review_required=$true}
}
Export-ModuleMember -Function Read-ApprovedSoftwareJob,Get-ReadOnlyMsiIdentity,Test-ApprovedMsiPackage,Get-InstalledMsiState,Invoke-ApprovedSoftwareJob,Send-PendingSoftwareJobReceipt,Test-SoftwareJobPostcheck,Get-SoftwareJobSystemObservation
