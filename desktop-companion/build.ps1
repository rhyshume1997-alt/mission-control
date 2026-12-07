# Builds the Mission Control desktop companion with the C# compiler that ships with Windows (.NET Framework 4.8).
# Nothing is downloaded. Output goes to bin\ (git-ignored): the program and a copy of the character art it uses.
#   powershell -ExecutionPolicy Bypass -File desktop-companion\build.ps1
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$repo = Split-Path $here -Parent
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw "The .NET Framework C# compiler was not found at $csc" }
$bin = Join-Path $here 'bin'
New-Item -ItemType Directory -Force $bin | Out-Null

$core = @(Get-ChildItem (Join-Path $here 'src\Core\*.cs') | ForEach-Object { $_.FullName })
$app = @(Get-ChildItem (Join-Path $here 'src\App\*.cs') | ForEach-Object { $_.FullName })
$refs = '/r:System.Web.Extensions.dll', '/r:System.Security.dll', '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll'

& $csc /nologo /target:winexe /platform:x64 /optimize+ /warn:4 /utf8output "/out:$bin\MissionControlCompanion.exe" $refs $core $app
if ($LASTEXITCODE -ne 0) { throw "Build failed (csc exit $LASTEXITCODE)." }

# Copy the committed art the companion reads. Sources are the repository's versioned folders, never anything else.
$art = Join-Path $bin 'art'
if (Test-Path $art) { Remove-Item -Recurse -Force $art }
$v01 = Join-Path $repo 'public\characters\v0.1'
$v02 = Join-Path $repo 'docs\art\animation-handover-v0.2\pack'
function Copy-Art($from, $root, $relative) {
  $src = Join-Path $from $relative
  if (-not (Test-Path $src)) { throw "Missing art file: $src" }
  $dst = Join-Path (Join-Path $art $root) $relative
  New-Item -ItemType Directory -Force (Split-Path $dst -Parent) | Out-Null
  Copy-Item $src $dst
}
Copy-Art $v01 'v0.1' 'manifest.json'
$m1 = Get-Content -Raw -Encoding UTF8 (Join-Path $v01 'manifest.json') | ConvertFrom-Json
foreach ($p in $m1.characters.PSObject.Properties) {
  $c = $p.Value
  Copy-Art $v01 'v0.1' $c.still
  Copy-Art $v01 'v0.1' $c.idle.sheet
}
if (Test-Path (Join-Path $v02 'manifest.json')) {
  Copy-Art $v02 'v0.2' 'manifest.json'
  $m2 = Get-Content -Raw -Encoding UTF8 (Join-Path $v02 'manifest.json') | ConvertFrom-Json
  foreach ($p in $m2.characters.PSObject.Properties) {
    $c = $p.Value
    if (-not $c.clips) { continue }
    $names = @($c.clips.PSObject.Properties | ForEach-Object { $_.Name })
    if ($names.Count -eq 0) { continue }
    if ($c.still) { Copy-Art $v02 'v0.2' $c.still }
    foreach ($clip in 'idle_front', 'walk_SE', 'walk_SW', 'stand_SE', 'stand_SW') {
      if ($names -contains $clip) { Copy-Art $v02 'v0.2' $c.clips.$clip.strip }
    }
  }
} else {
  Write-Warning "Animation pack v0.2 not found at $v02; the companion will use v0.1 art only."
}
# The registry: rigged v0.3 atlases (public/characters/v0.3/<id>/atlas.json + its image), copied for every character that
# has one. A character without one keeps its v0.2/v0.1 art and stands, labelled as not yet animated.
$v03 = Join-Path $repo 'public\characters\v0.3'
$found = @()
if (Test-Path $v03) {
  foreach ($dir in Get-ChildItem -Directory $v03) {
    $atlas = Join-Path $dir.FullName 'atlas.json'
    if (-not (Test-Path $atlas)) { continue }
    $meta = (Get-Content -Raw -Encoding UTF8 $atlas | ConvertFrom-Json).meta
    if (-not $meta -or -not $meta.image -or $meta.image -match '[\\/:]|\.\.') { Write-Warning "Skipping $($dir.Name): atlas.json has no plain image name."; continue }
    Copy-Art $v03 'v0.3' (Join-Path $dir.Name 'atlas.json')
    Copy-Art $v03 'v0.3' (Join-Path $dir.Name $meta.image)
    $found += $dir.Name
  }
}
Write-Host ("v0.3 rigged atlases: " + $(if ($found.Count) { $found -join ', ' } else { 'none yet' }))
$size = (Get-ChildItem -Recurse $art | Measure-Object -Sum Length).Sum
Write-Host ("Built {0}\MissionControlCompanion.exe; art copied: {1:N1} MB" -f $bin, ($size / 1MB))
