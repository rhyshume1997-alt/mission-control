# Read-only: the five most recently installed updates and the last boot time. Runs unelevated; changes nothing.
$os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop
[ordered]@{
  lastBoot = $os.LastBootUpTime.ToUniversalTime().ToString('o')
  osBuild = [string]$os.BuildNumber
  recentUpdates = @(Get-HotFix -ErrorAction SilentlyContinue | Where-Object InstalledOn | Sort-Object InstalledOn -Descending | Select-Object -First 5 | ForEach-Object {
    [ordered]@{ id = [string]$_.HotFixID; installedOn = $_.InstalledOn.ToString('yyyy-MM-dd') }
  })
} | ConvertTo-Json -Compress -Depth 3
