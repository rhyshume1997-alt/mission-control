# Read-only: how many events of each id were logged in the last $Hours hours. Counts and ids only: no messages, no
# user names, no event data. The Security log needs administrator rights, so unelevated it is reported as not readable.
param([int]$Hours = 24)
$since = (Get-Date).AddHours(-$Hours)
$logs = @('System', 'Microsoft-Windows-Windows Defender/Operational', 'Microsoft-Windows-Windows Firewall With Advanced Security/Firewall', 'Security')
$out = [ordered]@{ hours = $Hours; logs = @() }
foreach ($log in $logs) {
  # Get-WinEvent reports an unreadable log as "no events", so readability is checked first by reading one record.
  try { $reader = [System.Diagnostics.Eventing.Reader.EventLogReader]::new($log); $null = $reader.ReadEvent(); $reader.Dispose() }
  catch { $out.logs += [ordered]@{ log = $log; readable = $false; counts = @() }; continue }
  try {
    $ids = @(Get-WinEvent -FilterHashtable @{ LogName = $log; StartTime = $since } -MaxEvents 5000 -ErrorAction Stop | Group-Object Id | Sort-Object Count -Descending | Select-Object -First 20)
    $out.logs += [ordered]@{ log = $log; readable = $true; counts = @($ids | ForEach-Object { [ordered]@{ id = [int]$_.Name; count = [int]$_.Count } }) }
  } catch {
    $none = $_.FullyQualifiedErrorId -like 'NoMatchingEventsFound*'
    $out.logs += [ordered]@{ log = $log; readable = $none; counts = @() }
  }
}
$out | ConvertTo-Json -Compress -Depth 5
