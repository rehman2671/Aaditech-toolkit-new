# Opt-in read-only SPP activation observations, not entitlement attestation.
# Do not retrieve, decode, store or transmit product keys (including suffixes).
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
function Get-SppActivationObservation {
    param([string]$ApplicationId)
    $unknown = @{ query_status = 'UNAVAILABLE'; product_count = $null; status_counts = $null }
    try {
        # The server receives only aggregate counts. The installed-key predicate
        # excludes uninstalled SKU placeholders; the projection returns status only.
        $query = "SELECT LicenseStatus FROM SoftwareLicensingProduct WHERE ApplicationID = '$ApplicationId' AND PartialProductKey IS NOT NULL"
        $rows = @(Get-CimInstance -Namespace 'root/cimv2' -Query $query -ErrorAction Stop)
        if ($rows.Count -gt 1000) { return $unknown }
        $counts = [int[]]@(0,0,0,0,0,0,0)
        foreach ($row in $rows) {
            $status = $row.LicenseStatus
            if ($null -eq $status -or ($status -isnot [uint32] -and $status -isnot [int]) -or $status -lt 0 -or $status -gt 6) { return $unknown }
            $counts[[int]$status]++
        }
        return @{ query_status = 'OK'; product_count = $rows.Count; status_counts = @($counts) }
    } catch { return $unknown }
}
# Office SPP covers matching locally installed products only, not every Office
# SKU, subscription or Microsoft 365 entitlement. Existing opt-in/elevation
# manifest policy remains unchanged; no new elevated worker path is introduced.
[ordered]@{
    schema_version = 1
    source = 'WINDOWS_SPP'
    windows = Get-SppActivationObservation -ApplicationId '55c92734-d682-4d71-983e-d6ec3f16059f'
    office = Get-SppActivationObservation -ApplicationId '0ff1ce15-a989-479d-af46-f275c6370663'
} | ConvertTo-Json -Compress -Depth 5
