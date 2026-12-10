# Starts the Ozo relay (Caddy) in front of the local Ollama. See docs/OZO-RELAY.md.
#   -Bind   the desktop's Tailscale IPv4 address (find it with: tailscale ip -4)
#   -Port   443 for Mission Control; another port only for local tests
param(
    [Parameter(Mandatory)][string]$Bind,
    [int]$Port = 443,
    [string]$HostName = 'ozo.home.internal',
    [string]$CertDir = (Join-Path $env:LOCALAPPDATA 'OzoRelay\relay')
)
$ErrorActionPreference = 'Stop'
$ip = [System.Net.IPAddress]::None
if (-not [System.Net.IPAddress]::TryParse($Bind, [ref]$ip) -or $ip.AddressFamily -ne 'InterNetwork') { throw 'Bind must be an IPv4 address' }
$o = $ip.GetAddressBytes()
$private = $o[0] -eq 127 -or $o[0] -eq 10 -or ($o[0] -eq 172 -and $o[1] -ge 16 -and $o[1] -le 31) -or ($o[0] -eq 192 -and $o[1] -eq 168) -or ($o[0] -eq 100 -and $o[1] -ge 64 -and $o[1] -le 127)
if (-not $private) { throw 'Refusing to listen on a public address' }
foreach ($f in 'server.crt', 'server.key', 'ca.crt') { if (-not (Test-Path (Join-Path $CertDir $f))) { throw "Missing $f in $CertDir. Run new-ozo-certs.ps1 first." } }
$env:OZO_HOST = $HostName
$env:OZO_BIND = $Bind
$env:OZO_PORT = "$Port"
$env:OZO_DIR = $CertDir.Replace('\', '/')
& caddy run --config (Join-Path $PSScriptRoot 'Caddyfile') --adapter caddyfile
