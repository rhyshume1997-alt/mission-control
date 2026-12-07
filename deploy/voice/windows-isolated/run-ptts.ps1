# The fixed launcher. This is the only thing the owner's permission rule needs to allow.
# It runs ONE program, ptts.exe 0.8.1, and only after re-checking the SHA-256 of that program and of every model and voice file against
# manifest.psd1. It accepts only the modes below; there is no way to pass other arguments to the program.
#   -Mode check                           only re-checks every SHA-256 and the isolation settings; starts nothing
#   -Mode version                         prints the engine version
#   -Mode speak -Character <name> -Text "..." [-OutName name.wav]
#   -Mode bench                           speaks one neutral line as each of the eight characters, with timings
# Isolation (see IsolatedRun.ps1): Windows AppContainer with no capabilities (no network, no loopback), Job Object (1 GB memory, 25 percent of
# the CPUs, one process, kill on close), clean environment, working directory inside the folder, 120 second limit, network sampler.
# Output files go to <Root>\out only. Nothing is written elsewhere. No administrator rights are used.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('check', 'version', 'speak', 'bench')][string]$Mode,
  [ValidateSet('ozo', 'claude', 'chatgpt', 'gemini', 'qwen', 'meta', 'grok', 'sys')][string]$Character = 'ozo',
  [ValidatePattern('^[\p{L}\p{N} .,!?''-]{1,300}$')][string]$Text = 'Good morning. This is a short test of the voice.',
  [ValidatePattern('^[A-Za-z0-9_-]{1,40}\.wav$')][string]$OutName = 'sample.wav',
  [string]$Root = 'C:\Users\rhysh\Projects\mc-voice-iso'
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'IsolatedRun.ps1')
$m = Import-PowerShellDataFile (Join-Path $PSScriptRoot 'manifest.psd1')
$Root = (Resolve-Path -LiteralPath $Root).Path.TrimEnd('\')

# 1. Every file must be exactly the one that was approved.
foreach ($i in (@(@{ Path = $m.Exe.Path; Sha256 = $m.Exe.Sha256 }) + @($m.Files))) {
  $have = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $Root $i.Path)).Hash.ToLower()
  if ($have -ne $i.Sha256) { throw "Refusing to run: $($i.Path) does not match the approved SHA-256." }
}
$exe = Join-Path $Root $m.Exe.Path

function Invoke-Ptts([string[]]$PttsArgs, [int]$Seconds = 120) {
  $r = Invoke-Isolated -Exe $exe -Arguments $PttsArgs -Root $Root -TimeoutSeconds $Seconds -MemoryMB 1024 -CpuPercentOfMachine 25
  if ($r.Failed) { throw "Isolated run failed: reason=$($r.Reason) offences=$($r.NetworkOffences -join '; ')" }
  return $r
}
function Speak-Args([string]$who, [string]$say, [string]$file) {
  @('--model', 'model', '--lang', 'en', '--quant', 'q8', '--threads', '4', '--voice', $m.Voices[$who], $say, '-o', "out\$file")
}
function Wav-Seconds([string]$path) {
  $b = [IO.File]::ReadAllBytes($path)
  $rate = [BitConverter]::ToInt32($b, 24); $bytesPerSec = [BitConverter]::ToInt32($b, 28)
  $i = 12; while ($i + 8 -le $b.Length) { $id = [Text.Encoding]::ASCII.GetString($b, $i, 4); $n = [BitConverter]::ToInt32($b, $i + 4); if ($id -eq 'data') { return $n / $bytesPerSec }; $i += 8 + $n + ($n % 2) }
  throw 'no data chunk'
}

switch ($Mode) {
  'check' { "All $((@($m.Files).Count) + 1) files match the approved SHA-256 values in $Root. Nothing was started." }
  'version' { $r = Invoke-Ptts @('--version') 30; $r | Select-Object Reason, ExitCode, WallSeconds, PeakMemoryMB, NetworkSamples; Get-Content $r.Stdout }
  'speak' {
    $r = Invoke-Ptts (Speak-Args $Character $Text $OutName)
    $wav = Join-Path $Root "out\$OutName"
    $dur = if (Test-Path $wav) { Wav-Seconds $wav } else { 0 }
    [pscustomobject]@{ Character = $Character; Wav = $wav; AudioSeconds = [Math]::Round($dur, 2); WallSeconds = $r.WallSeconds; CpuSeconds = $r.CpuSeconds; PeakMemoryMB = $r.PeakMemoryMB; ExitCode = $r.ExitCode; NetworkSamples = $r.NetworkSamples }
  }
  'bench' {
    $line = 'Good morning. This is a short test of the voice, spoken at a steady pace.'
    $rows = foreach ($who in $m.Voices.Keys | Sort-Object) {
      $r = Invoke-Ptts (Speak-Args $who $line "$who.wav")
      $dur = Wav-Seconds (Join-Path $Root "out\$who.wav")
      [pscustomobject]@{ Character = $who; AudioSeconds = [Math]::Round($dur, 2); WallSeconds = $r.WallSeconds; Rtf = [Math]::Round($r.WallSeconds / $dur, 3); CpuSeconds = $r.CpuSeconds; PeakMemoryMB = $r.PeakMemoryMB; NetworkSamples = $r.NetworkSamples; ExitCode = $r.ExitCode }
    }
    $rows | Format-Table -AutoSize | Out-String -Width 200
    $rows | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $Root 'out\bench.json')
  }
}
