# Read-only: Defender's mode, protection switches and signature age. Runs unelevated; changes nothing.
# In passive mode Defender reports some ages as 4294967295 (unknown); those are returned as null.
$s = Get-MpComputerStatus -ErrorAction Stop
function Age($v) { if ($null -eq $v) { return $null }; $n = [int64]$v; if ($n -lt 0 -or $n -ge 4294967295) { return $null }; return $n }
[ordered]@{
  amRunningMode = [string]$s.AMRunningMode
  antivirusEnabled = [bool]$s.AntivirusEnabled
  realTimeProtectionEnabled = [bool]$s.RealTimeProtectionEnabled
  behaviorMonitorEnabled = [bool]$s.BehaviorMonitorEnabled
  onAccessProtectionEnabled = [bool]$s.OnAccessProtectionEnabled
  isTamperProtected = [bool]$s.IsTamperProtected
  antivirusSignatureAgeDays = Age $s.AntivirusSignatureAge
  antivirusSignatureLastUpdated = if ($s.AntivirusSignatureLastUpdated) { $s.AntivirusSignatureLastUpdated.ToUniversalTime().ToString('o') } else { $null }
  quickScanAgeDays = Age $s.QuickScanAge
} | ConvertTo-Json -Compress
