# Compiles and runs the companion's unit tests (pure logic only: state mapping, layout, motion, pause rules,
# settings, feed parsing, and the real art manifests). No window opens and nothing touches the network.
#   powershell -ExecutionPolicy Bypass -File desktop-companion\test.ps1
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$repo = Split-Path $here -Parent
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$bin = Join-Path $here 'bin'
New-Item -ItemType Directory -Force $bin | Out-Null
$core = @(Get-ChildItem (Join-Path $here 'src\Core\*.cs') | ForEach-Object { $_.FullName })
$tests = @(Get-ChildItem (Join-Path $here 'tests\*.cs') | ForEach-Object { $_.FullName })
if ($env:COMPANION_TESTS_NO_BUILD -eq '1' -and (Test-Path (Join-Path $bin 'CompanionTests.exe'))) { Write-Host 'Using the existing CompanionTests.exe (COMPANION_TESTS_NO_BUILD=1).' } else {
& $csc /nologo /target:exe /platform:x64 /warn:4 /utf8output "/out:$bin\CompanionTests.exe" /r:System.Web.Extensions.dll $core $tests
if ($LASTEXITCODE -ne 0) { throw "Test build failed (csc exit $LASTEXITCODE)." }
}
# External watchdog: the suite normally takes about 10 seconds. If it has not finished within the limit (for example the
# whole process was suspended, which no in-process timer can notice) it is killed and the run fails. Nothing is resumed
# and no power or efficiency setting is touched. Override the limit with $env:COMPANION_TESTS_LIMIT_S.
$limit = 180
if ($env:COMPANION_TESTS_LIMIT_S) { $limit = [int]$env:COMPANION_TESTS_LIMIT_S }
$exe = Join-Path $bin 'CompanionTests.exe'
$argList = @($repo) + @($args)
$out = Join-Path $bin 'CompanionTests.out.txt'
$proc = Start-Process -FilePath $exe -ArgumentList $argList -WindowStyle Hidden -RedirectStandardOutput $out -PassThru
$finished = $proc.WaitForExit($limit * 1000)
if (Test-Path $out) { Get-Content $out }
if (-not $finished) {
  try { $proc.Kill() } catch { }
  Write-Host "FAIL: the test suite did not finish within $limit s and was killed (process id $($proc.Id))."
  exit 124
}
exit $proc.ExitCode
