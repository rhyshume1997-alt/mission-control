# Read-only: each firewall profile, on or off, and its default actions. Runs unelevated; changes nothing.
[ordered]@{
  profiles = @(Get-NetFirewallProfile -ErrorAction Stop | ForEach-Object {
    [ordered]@{ name = [string]$_.Name; enabled = [string]$_.Enabled; defaultInbound = [string]$_.DefaultInboundAction; defaultOutbound = [string]$_.DefaultOutboundAction }
  })
} | ConvertTo-Json -Compress -Depth 3
