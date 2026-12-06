# Creates Ozo's private certificate authority, the relay's server certificate and Mission Control's
# client certificate. Run it once on the desktop. Nothing here leaves this PC except the three files
# in the "for-lenovo" folder, which the owner copies to the Lenovo (see docs/OZO-RELAY.md).
#
#   relay\        server.crt, server.key, ca.crt   (used by the Caddy relay on this PC)
#   for-lenovo\   ca.crt, client.crt, client.key   (copy to the Lenovo, then delete from here)
#   authority\    ca.key                           (only needed to reissue; keep it offline if you can)
#
# The folder is limited to the current user and SYSTEM. Private keys are never printed.
param(
    [string]$OutDir = (Join-Path $env:LOCALAPPDATA 'OzoRelay'),
    [string]$HostName = 'ozo.home.internal',
    [int]$Days = 397
)
$ErrorActionPreference = 'Stop'
if ($HostName -notmatch '^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+internal$') { throw 'HostName must end in .internal' }
$openssl = @((Get-Command openssl -ErrorAction SilentlyContinue).Source, 'C:\Program Files\Git\usr\bin\openssl.exe') |
    Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $openssl) { throw 'openssl was not found (it comes with Git for Windows).' }
if (Test-Path (Join-Path $OutDir 'relay\server.key')) { throw "Certificates already exist in $OutDir. Move them away first to reissue." }

foreach ($d in 'relay', 'for-lenovo', 'authority') { New-Item -ItemType Directory -Force -Path (Join-Path $OutDir $d) | Out-Null }
& icacls $OutDir /inheritance:r /grant:r "${env:USERNAME}:(OI)(CI)F" 'SYSTEM:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Could not restrict access to $OutDir; no keys were created." }

function Invoke-Openssl([string[]]$OpensslArgs) {
    # openssl writes progress to stderr; Windows PowerShell would treat that as an error under 'Stop'.
    $ErrorActionPreference = 'Continue'
    & $openssl @OpensslArgs 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "openssl failed: $($OpensslArgs[0])" }
}
$ec = @('-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes')
$ca = Join-Path $OutDir 'authority\ca.key'
$caCrt = Join-Path $OutDir 'relay\ca.crt'
Invoke-Openssl (@('req', '-x509') + $ec + @('-keyout', $ca, '-out', $caCrt, '-subj', '/CN=Ozo private authority', '-days', '3650',
    '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign'))
Invoke-Openssl (@('req', '-x509') + $ec + @('-keyout', (Join-Path $OutDir 'relay\server.key'), '-out', (Join-Path $OutDir 'relay\server.crt'),
    '-subj', "/CN=$HostName", '-days', "$Days", '-CA', $caCrt, '-CAkey', $ca,
    '-addext', "subjectAltName=DNS:$HostName", '-addext', 'basicConstraints=critical,CA:FALSE', '-addext', 'extendedKeyUsage=serverAuth'))
Invoke-Openssl (@('req', '-x509') + $ec + @('-keyout', (Join-Path $OutDir 'for-lenovo\client.key'), '-out', (Join-Path $OutDir 'for-lenovo\client.crt'),
    '-subj', '/CN=mission-control', '-days', "$Days", '-CA', $caCrt, '-CAkey', $ca,
    '-addext', 'basicConstraints=critical,CA:FALSE', '-addext', 'extendedKeyUsage=clientAuth'))
Copy-Item $caCrt (Join-Path $OutDir 'for-lenovo\ca.crt')

# Check the extensions that make each certificate usable only for its role.
foreach ($check in @(@('relay\server.crt', 'TLS Web Server Authentication'), @('for-lenovo\client.crt', 'TLS Web Client Authentication'))) {
    $ErrorActionPreference = 'Continue'
    $text = (& $openssl x509 -noout -ext basicConstraints,extendedKeyUsage -in (Join-Path $OutDir $check[0]) 2>&1) -join ' '
    $ErrorActionPreference = 'Stop'
    if ($text -notmatch 'CA:FALSE' -or $text -notmatch [regex]::Escape($check[1])) { throw "$($check[0]) does not have the expected extensions" }
}

$cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2((Join-Path $OutDir 'relay\server.crt'))
$sha = [System.Security.Cryptography.SHA256]::Create().ComputeHash($cert.RawData)
$fingerprint = ($sha | ForEach-Object { $_.ToString('X2') }) -join ':'
Set-Content -Encoding ascii -Path (Join-Path $OutDir 'relay\server.sha256') -Value $fingerprint
"Created certificates in $OutDir"
"MC_OZO_HOST=$HostName"
"MC_OZO_CERT_SHA256=$fingerprint"
