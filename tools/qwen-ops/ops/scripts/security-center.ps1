# Read-only: antivirus products registered with Windows Security Center, by name and productState. Runs unelevated.
$p = @(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct -ErrorAction Stop | Select-Object -First 5)
[ordered]@{
  products = @($p | ForEach-Object { [ordered]@{ name = [string]$_.displayName; productState = [int64]$_.productState } })
} | ConvertTo-Json -Compress -Depth 3
