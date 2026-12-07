# Proves the isolation mechanism with harmless Windows programs (cmd.exe, curl.exe). It never starts the voice engine.
# Usage: powershell -NoProfile -File Test-Isolation.ps1 -Work <an empty scratch folder>
param([Parameter(Mandatory)][string]$Work)
. (Join-Path $PSScriptRoot 'IsolatedRun.ps1')
$ErrorActionPreference = 'Stop'
$Work = (New-Item -ItemType Directory -Force -Path $Work).FullName
$root = Join-Path $Work 'root'; New-Item -ItemType Directory -Force -Path $root | Out-Null
Copy-Item "$env:SystemRoot\System32\cmd.exe", "$env:SystemRoot\System32\curl.exe" $root
$cmd = Join-Path $root 'cmd.exe'; $curl = Join-Path $root 'curl.exe'
$name = 'mc-voice-iso-test'  # never the real profile, so a cleanup here cannot touch the engine's folder
$results = @(); function Check($name, $ok, $detail) { $script:results += [pscustomobject]@{ Test = $name; Pass = [bool]$ok; Detail = $detail }; }

$r = Invoke-Isolated -Name $name -Exe $cmd -Root $root -Arguments @('/c', 'set') -TimeoutSeconds 20
$envText = Get-Content $r.Stdout -Raw
Check 'clean environment: no inherited variables' (($envText -notmatch 'USERNAME|USERPROFILE|OPENAI|TOKEN|SECRET|KEY=|(^|;\s)APPDATA|PATH=') -and ($envText -match 'HF_HUB_OFFLINE=1')) ((($envText -split "`r?`n") | Where-Object { $_ } | Sort-Object) -join '; ')

$r = Invoke-Isolated -Name $name -Exe $curl -Root $root -Arguments @('-sS', '-m', '6', 'https://example.com/') -TimeoutSeconds 20
Check 'no network: curl to the internet fails' ($r.ExitCode -ne 0 -and -not $r.Failed) ("exit $($r.ExitCode); " + ((Get-Content $r.Stderr -Raw) -replace '\s+', ' ').Trim())

$r = Invoke-Isolated -Name $name -Exe $curl -Root $root -Arguments @('-sS', '-m', '4', 'http://127.0.0.1:9/') -TimeoutSeconds 20
Check 'no loopback either (AppContainer without exemption)' ($r.ExitCode -ne 0) ("exit $($r.ExitCode); " + ((Get-Content $r.Stderr -Raw) -replace '\s+', ' ').Trim())

$r = Invoke-Isolated -Name $name -Exe $cmd -Root $root -Arguments @('/c', 'echo inside> out\ok.txt & echo outside> ..\escape.txt & cd') -TimeoutSeconds 20
Check 'writes only inside out/ and tmp/' ((Test-Path (Join-Path $root 'out\ok.txt')) -and -not (Test-Path (Join-Path $Work 'escape.txt'))) ("cwd was: " + ((Get-Content $r.Stdout -Raw) -replace '\s+', ' ').Trim())

$r = Invoke-Isolated -Name $name -Exe $cmd -Root $root -Arguments @('/c', 'for /l %i in (1,1,2000000000) do @rem') -TimeoutSeconds 4 -CpuPercentOfMachine 5
Check 'time limit kills the process' ($r.Reason -eq 'timeout') ("reason $($r.Reason) after $($r.WallSeconds)s; cpu $($r.CpuSeconds)s; peak $($r.PeakMemoryMB) MB")

$sid = [MCIso]::SidOf($name)
$before = (& icacls $root) -join ' '
$c = Invoke-IsolatedCleanup -Root $root -Name $name
$after = (& icacls $root) -join ' '
Check 'cleanup removes the folder grants and deletes the profile' (($before -match [regex]::Escape($sid)) -and ($after -notmatch [regex]::Escape($sid)) -and $c.DeleteProfileResult -eq '0x00000000') ("before had the SID: $($before -match [regex]::Escape($sid)); after: $($after -notmatch [regex]::Escape($sid)); delete result $($c.DeleteProfileResult)")

$results | Format-Table -AutoSize -Wrap | Out-String -Width 200
if (@($results | Where-Object { -not $_.Pass }).Count) { Write-Output 'RESULT: FAIL'; exit 1 } else { Write-Output 'RESULT: PASS' }
