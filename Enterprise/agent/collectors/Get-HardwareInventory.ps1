# Read-only hardware inventory. Unknown fields stay null; no serial numbers.
[CmdletBinding()]
param()
function Read-CimRows {
    param([string]$Class,[string]$Namespace='root\cimv2')
    try { Get-CimInstance -Namespace $Namespace -ClassName $Class -ErrorAction Stop } catch { }
}
function Limit-Text { param($Value,[int]$Max=128)
    if ($Value -is [string] -and $Value.Trim() -and $Value.Length -le $Max) { return $Value.Trim() }
    return $null
}
$cs = Read-CimRows Win32_ComputerSystem | Select-Object -First 1
$bios = Read-CimRows Win32_BIOS | Select-Object -First 1
$cpus = @(Read-CimRows Win32_Processor)
$cpu = $cpus | Select-Object -First 1
$os = Read-CimRows Win32_OperatingSystem | Select-Object -First 1
$gpu = Read-CimRows Win32_VideoController | Select-Object -First 1
$ram = @(Read-CimRows Win32_PhysicalMemory)
$ramGB = $null
if ($ram.Count -gt 0 -and @($ram | Where-Object { $null -eq $_.Capacity -or $_.Capacity -le 0 }).Count -eq 0) {
    $ramGB = [math]::Round((($ram | Measure-Object Capacity -Sum).Sum) / 1GB, 2)
}
$cores = $null; $logical = $null
if ($cpus.Count -gt 0 -and @($cpus | Where-Object { $null -eq $_.NumberOfCores -or $_.NumberOfCores -le 0 }).Count -eq 0) { $cores = ($cpus | Measure-Object NumberOfCores -Sum).Sum }
if ($cpus.Count -gt 0 -and @($cpus | Where-Object { $null -eq $_.NumberOfLogicalProcessors -or $_.NumberOfLogicalProcessors -le 0 }).Count -eq 0) { $logical = ($cpus | Measure-Object NumberOfLogicalProcessors -Sum).Sum }
$disks = @(Read-CimRows Win32_DiskDrive | Select-Object -First 16 | ForEach-Object {
    @{ model = (Limit-Text $_.Model 256); size_gb = $(if ($_.Size -gt 0) { [math]::Round($_.Size / 1GB, 2) } else { $null }) }
})
$battery = $null
$charge = Read-CimRows Win32_Battery | Select-Object -First 1
$full = @(Read-CimRows BatteryFullChargedCapacity 'root\wmi')
$design = @(Read-CimRows BatteryStaticData 'root\wmi')
if ($charge -or $full.Count -gt 0 -or $design.Count -gt 0) {
    $battery = @{ charge_percent=$null; designed_mwh=$null; current_mwh=$null }
    if ($charge -and $null -ne $charge.EstimatedChargeRemaining -and $charge.EstimatedChargeRemaining -ge 0 -and $charge.EstimatedChargeRemaining -le 100) { $battery.charge_percent = [int]$charge.EstimatedChargeRemaining }
    # Never pair unrelated battery capacities on a multi-battery machine.
    if ($full.Count -eq 1 -and $design.Count -eq 1 -and $full[0].InstanceName -and $full[0].InstanceName -ceq $design[0].InstanceName -and $design[0].DesignedCapacity -gt 0 -and $null -ne $full[0].FullChargedCapacity) {
        $battery.designed_mwh = $design[0].DesignedCapacity
        $battery.current_mwh = $full[0].FullChargedCapacity
    }
}
[pscustomobject]@{
    schema_version=2; manufacturer=(Limit-Text $cs.Manufacturer); model=(Limit-Text $cs.Model)
    bios_version=(Limit-Text $bios.SMBIOSBIOSVersion); cpu=(Limit-Text $cpu.Name 256); cores=$cores; logical_cores=$logical
    ram_total_gb=$ramGB; gpu=(Limit-Text $gpu.Name 256); os=(Limit-Text $os.Caption 256); os_version=(Limit-Text $os.Version)
    disks=$disks; battery=$battery
} | ConvertTo-Json -Compress -Depth 6
