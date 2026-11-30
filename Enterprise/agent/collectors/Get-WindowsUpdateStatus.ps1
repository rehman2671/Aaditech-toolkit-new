# Read-only local catalog and installed QFE evidence; no network scan or install.
[CmdletBinding()]
param()
$installed = $null
$installedState = 'UNAVAILABLE'
$pending = $null
$pendingCount = $null
$pendingState = 'UNAVAILABLE'
$catalogSource = 'NOT_VERIFIED'
try {
    $all = @(Get-HotFix -ErrorAction Stop | ForEach-Object { [string]$_.HotFixID } | Where-Object { $_ -match '^KB[0-9]{4,10}$' } | ForEach-Object { $_.ToUpperInvariant() } | Sort-Object -Unique)
    $installed = @($all | Select-Object -First 40)
    $installedState = if ($all.Count -gt 40) { 'TRUNCATED' } else { 'COMPLETE' }
} catch { }
# Offline search uses the existing local Windows Update catalog; its age and
# completeness are not attested. This operation never downloads or installs.
$session = $null; $searcher = $null; $result = $null
try {
    $session = New-Object -ComObject Microsoft.Update.Session -ErrorAction Stop
    $searcher = $session.CreateUpdateSearcher()
    $searcher.Online = $false
    $result = $searcher.Search("IsInstalled=0 and IsHidden=0 and Type='Software'")
    if ([int]$result.ResultCode -eq 2) {
        $ids = @()
        $pendingCount = [int]$result.Updates.Count
        # Bounded enumeration. Count is updates, not distinct KBs.
        for ($i = 0; $i -lt [Math]::Min(100,$pendingCount); $i++) {
            $u = $result.Updates.Item($i)
            foreach ($id in $u.KBArticleIDs) {
                if ([string]$id -match '^[0-9]{4,10}$') { $ids += ('KB' + [string]$id) }
            }
        }
        $pending = @($ids | Sort-Object -Unique | Select-Object -First 40)
        $pendingState = 'QUERY_SUCCEEDED'
        $catalogSource = 'WINDOWS_UPDATE_LOCAL_CATALOG'
    }
} catch { $pending = $null; $pendingCount = $null; $pendingState = 'UNAVAILABLE'; $catalogSource = 'NOT_VERIFIED' }
finally {
    foreach ($com in @($result,$searcher,$session)) {
        if ($null -ne $com -and [Runtime.InteropServices.Marshal]::IsComObject($com)) {
            try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($com) } catch { }
        }
    }
}
[pscustomobject]@{
    schema_version = 2; installed_kbs = $installed; installed_state = $installedState
    pending_kbs = $pending; pending_count = $pendingCount; pending_state = $pendingState
    catalog_source = $catalogSource
} | ConvertTo-Json -Compress -Depth 4
