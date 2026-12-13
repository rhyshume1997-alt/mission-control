param(
    [Parameter(Mandatory=$true)][string]$ConfigPath,
    [string]$Python = "python.exe",
    # Only the lifecycle tests change these two (with a separate task name and folder): the defaults are the real installation.
    [string]$TaskName = "Mission Control Collector",
    [string]$InstallDirectory = (Join-Path $env:LOCALAPPDATA "MissionControlCollector")
)
$ErrorActionPreference = "Stop"
$pythonPath = (Get-Command $Python -CommandType Application).Source
# Resolve the interpreter behind any Windows app alias before looking for its GUI sibling.
$resolvedPython = @(& $pythonPath -c "import sys; print(sys.executable)")
if ($LASTEXITCODE -ne 0 -or $resolvedPython.Count -ne 1 -or
    -not (Test-Path -LiteralPath $resolvedPython[0] -PathType Leaf)) {
    throw 'Cannot resolve the installed Python interpreter.'
}
$pythonPath = $resolvedPython[0]
$pythonw = Join-Path (Split-Path -Parent $pythonPath) 'pythonw.exe'
if (-not (Test-Path -LiteralPath $pythonw -PathType Leaf)) {
    throw 'Python is missing pythonw.exe; the existing collector was not changed.'
}
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$target = [IO.Path]::GetFullPath($InstallDirectory)
$source = (Resolve-Path -LiteralPath $ConfigPath).Path
$windows = Join-Path $PSScriptRoot 'windows'
. (Join-Path $windows 'McLifecycle.ps1')
# No installation write, ACL change or enrolment check until the old task and collector tree are down.
Stop-McCollectorTask -TaskName $TaskName -Directory $target
New-Item -Force -ItemType Directory -Path $target | Out-Null
$acl = New-Object System.Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true, $false)
foreach ($sid in @($identity.User, [System.Security.Principal.SecurityIdentifier]::new("S-1-5-18"))) {
    $rule = [System.Security.AccessControl.FileSystemAccessRule]::new(
        $sid, "FullControl", "ContainerInherit,ObjectInherit", "None", "Allow"
    )
    $acl.AddAccessRule($rule)
}
# Set-Acl fails on a rerun over an already-protected folder (it asks for SeSecurityPrivilege). SetAccessControl writes only the DACL.
(Get-Item -LiteralPath $target).SetAccessControl($acl)
$config = Join-Path $target "collector.json"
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
(Get-Item -LiteralPath $config).SetAccessControl($fileAcl)
$collectors = Join-Path (Split-Path -Parent $PSScriptRoot) "collectors"
# readings.py was missing from this list although windows_collector.py imports it.
foreach ($name in @("windows_collector.py","parsers.py","transport.py","kuma.py","windows_security.py","sys_sources.py","readings.py")) {
    Copy-Item (Join-Path $collectors $name) $target -Force
}
Copy-Item (Join-Path $windows 'mc-supervisor.ps1') $target -Force
Copy-Item (Join-Path $windows 'mc-collector-launcher.pyw') $target -Force
Copy-Item (Join-Path $windows 'McLifecycle.ps1') $target -Force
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
# On Windows the GUI Python launcher enters a kill-on-close job before starting the collector.
# Stopping the interactive task still ends its whole tree without using a console.
# The one-off check succeeded. Only now may the replacement task be enabled and started.
$action = New-McSupervisedAction -Name "collector" -Exe $pythonPath -Arguments "windows_collector.py" -WorkingDirectory $target `
    -SupervisorScript (Join-Path $target "mc-supervisor.ps1") -StateDirectory (Join-Path $target "logs") `
    -WindowlessPython $pythonw -WindowlessLauncher (Join-Path $target "mc-collector-launcher.pyw")
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity.Name
$principal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $TaskName -TaskPath '\' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Enable-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction Stop | Out-Null
Start-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction Stop
