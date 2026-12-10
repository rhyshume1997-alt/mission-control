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
& $csc /nologo /target:exe /platform:x64 /warn:4 /utf8output "/out:$bin\CompanionTests.exe" /r:System.Web.Extensions.dll $core $tests
if ($LASTEXITCODE -ne 0) { throw "Test build failed (csc exit $LASTEXITCODE)." }
& (Join-Path $bin 'CompanionTests.exe') $repo @args
exit $LASTEXITCODE
