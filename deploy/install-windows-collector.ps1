param(
    [Parameter(Mandatory=$true)][string]$ConfigPath,
    [string]$Python = "python.exe"
)
$ErrorActionPreference = "Stop"
$pythonPath = (Get-Command $Python -CommandType Application).Source
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$target = Join-Path $env:LOCALAPPDATA "MissionControlCollector"
New-Item -Force -ItemType Directory -Path $target | Out-Null
$acl = New-Object System.Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true, $false)
foreach ($sid in @($identity.User, [System.Security.Principal.SecurityIdentifier]::new("S-1-5-18"))) {
    $rule = [System.Security.AccessControl.FileSystemAccessRule]::new(
        $sid, "FullControl", "ContainerInherit,ObjectInherit", "None", "Allow"
    )
    $acl.AddAccessRule($rule)
}
Set-Acl -Path $target -AclObject $acl
$config = Join-Path $target "collector.json"
$source = (Resolve-Path -LiteralPath $ConfigPath).Path
if ($source -ne $config) {
    if (Test-Path -LiteralPath $config) { Remove-Item -LiteralPath $config }
    Copy-Item -LiteralPath $source -Destination $config
}
# Apply the private ACL to an existing config from any earlier installation.
$fileAcl = New-Object System.Security.AccessControl.FileSecurity
$fileAcl.SetAccessRuleProtection($true, $false)
foreach ($sid in @($identity.User, [System.Security.Principal.SecurityIdentifier]::new("S-1-5-18"))) {
    $fileAcl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid, "FullControl", "Allow"))
}
Set-Acl -LiteralPath $config -AclObject $fileAcl
$collectors = Join-Path (Split-Path -Parent $PSScriptRoot) "collectors"
foreach ($name in @("windows_collector.py","parsers.py","transport.py","kuma.py","windows_security.py","sys_sources.py")) {
    Copy-Item (Join-Path $collectors $name) $target -Force
}
Push-Location $target
try {
    $oldConfig = $env:MC_COLLECTOR_CONFIG
    $env:MC_COLLECTOR_CONFIG = $config
    & $pythonPath "windows_collector.py" --once
    if ($LASTEXITCODE -ne 0) { throw "Collector enrollment check failed." }
} finally {
    $env:MC_COLLECTOR_CONFIG = $oldConfig
    Pop-Location
}
$action = New-ScheduledTaskAction -Execute $pythonPath -Argument "windows_collector.py" -WorkingDirectory $target
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity.Name
$principal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName "Mission Control Collector" -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force
Start-ScheduledTask -TaskName "Mission Control Collector"
