# Tailscale exit node: a separate note (no script)

Not part of the AdGuard install, and nothing in this folder sets it up. It is written down so the two are not mixed up.

## What it is

An **exit node** is a device in your tailnet that other tailnet devices can choose to send **all** their internet
traffic through, like a personal VPN. The Lenovo could be one. A device that picks it appears on the internet with the
home connection's public address, from wherever it is (a café, mobile data).

## What it would change

- On the Lenovo: `tailscale set --advertise-exit-node`, switching on IP forwarding in the kernel, and approving the
  node as an exit node in the Tailscale admin console. The Lenovo's firewall and Docker networking would need checking,
  because forwarding is the kind of setting Docker's own firewall rules interact with.
- On a device that uses it: all its traffic, not only DNS, goes to the Lenovo and out of the house's connection. That
  uses the home upload speed, makes the Lenovo a point everyone's traffic passes through (and a thing to keep patched),
  and means websites see the home address.
- In the tailnet's access rules: who may use it needs deciding.

## How it differs from DNS

| | AdGuard test (this folder) | Exit node |
|---|---|---|
| What goes through the Lenovo | only name lookups (small) | all internet traffic |
| Set on the device | one DNS address | choose an exit node in the Tailscale app |
| Works away from home | lookups reach AdGuard over the tailnet | traffic goes home first |
| Needs the Lenovo's forwarding and firewall changed | no | yes |

They can be used together or separately. Using AdGuard does not need an exit node, and an exit node does not make a
device use AdGuard: that still needs the DNS setting (or the tailnet's DNS settings, which are a separate decision too).

## Status

Not planned, not prepared, no script. It needs your separate approval, and a look at the Lenovo's firewall and Docker
forwarding rules first.
