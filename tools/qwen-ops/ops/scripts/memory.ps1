# Read-only: free and total physical memory, in GB. Changes nothing.
$os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop
[ordered]@{ freeGB = [math]::Round($os.FreePhysicalMemory / 1MB, 2); totalGB = [math]::Round($os.TotalVisibleMemorySize / 1MB, 2) } | ConvertTo-Json -Compress
