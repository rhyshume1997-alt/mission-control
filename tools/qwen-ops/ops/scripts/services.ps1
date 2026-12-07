# Read-only: the state of a fixed list of security-relevant services. Runs unelevated; changes nothing.
$names = @('WinDefend', 'WdNisSvc', 'mpssvc', 'wscsvc', 'EventLog', 'Sysmon64', 'Tailscale', 'wuauserv', 'BFE')
[ordered]@{
  services = @($names | ForEach-Object {
    $s = Get-Service -Name $_ -ErrorAction SilentlyContinue
    if ($s) { [ordered]@{ name = $_; present = $true; status = [string]$s.Status; startType = [string]$s.StartType } } else { [ordered]@{ name = $_; present = $false } }
  })
  runningServiceCount = @(Get-Service -ErrorAction SilentlyContinue | Where-Object Status -eq 'Running').Count
} | ConvertTo-Json -Compress -Depth 3
