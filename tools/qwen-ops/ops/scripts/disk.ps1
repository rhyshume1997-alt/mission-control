# Read-only: used and free space per fixed drive, in GB. Changes nothing.
[ordered]@{
  drives = @(Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Used -ne $null } | ForEach-Object {
    [ordered]@{ drive = [string]$_.Name; usedGB = [math]::Round($_.Used / 1GB, 1); freeGB = [math]::Round($_.Free / 1GB, 1) }
  })
} | ConvertTo-Json -Compress -Depth 3
