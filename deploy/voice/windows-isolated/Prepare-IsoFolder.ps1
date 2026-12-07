# Builds the dedicated folder that holds ONLY the engine, the model and the eight voices, and verifies every file against manifest.psd1.
# It copies files and checks hashes. It does not start the engine. Usage:
#   powershell -NoProfile -File Prepare-IsoFolder.ps1 -Quarantine <phonon quarantine folder> -Root <new empty folder>
param([Parameter(Mandatory)][string]$Quarantine, [Parameter(Mandatory)][string]$Root)
$ErrorActionPreference = 'Stop'
$m = Import-PowerShellDataFile (Join-Path $PSScriptRoot 'manifest.psd1')
if ((Test-Path $Root) -and (Get-ChildItem -Force $Root | Select-Object -First 1)) { throw "$Root must be new or empty" }
$map = @{
  'bin\ptts.exe' = 'bin\ptts-0.8.1-x86_64-pc-windows-msvc\ptts.exe'
}
New-Item -ItemType Directory -Force -Path "$Root\bin", "$Root\model", "$Root\voices", "$Root\out", "$Root\tmp" | Out-Null
$items = @(@{ Path = $m.Exe.Path; Sha256 = $m.Exe.Sha256 }) + @($m.Files)
foreach ($i in $items) {
  $src = if ($map.ContainsKey($i.Path)) { Join-Path $Quarantine $map[$i.Path] } else { Join-Path $Quarantine ($i.Path -replace '^voices\\', 'model\voices\') }
  if ($i.Path -like 'model\*') { $src = Join-Path $Quarantine $i.Path }
  $have = (Get-FileHash -Algorithm SHA256 -LiteralPath $src).Hash.ToLower()
  if ($have -ne $i.Sha256) { throw "Hash mismatch for $($i.Path): expected $($i.Sha256), got $have" }
  Copy-Item -LiteralPath $src -Destination (Join-Path $Root $i.Path)
  "ok  $($i.Path)  $($i.Sha256)"
}
Copy-Item (Join-Path $Quarantine 'bin\ptts-0.8.1-x86_64-pc-windows-msvc\LICENSE-APACHE'), (Join-Path $Quarantine 'bin\ptts-0.8.1-x86_64-pc-windows-msvc\LICENSE-MIT') "$Root\bin"
"Prepared $Root with $($items.Count) verified files. Nothing was run."
