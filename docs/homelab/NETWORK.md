# Private networking and VPN design for the homelab

Design only, written 11 December 2026. **Nothing here has been run on the Lenovo, the router or any Tailscale account.** Every
command block marked OWNER APPROVAL REQUIRED is for you to read, approve and run yourself; no agent runs them. Anything
that touches the router, DHCP, DNS for other devices, the firewall, Tailscale routes or an exit node is a live network change.
Replace every `<placeholder>` with your own value; none is filled in here because none was read from your network.

## 1. Four things that sound alike

| Thing | What it does | Who is affected | Needed for the homelab? |
|---|---|---|---|
| **Remote-access VPN** (your tailnet) | Your own devices reach your own services (Mission Control, Jellyfin, n8n) over an encrypted private network. Nothing is routed for you, only traffic to tailnet addresses. | Only your enrolled devices | **Yes. This is the baseline. It already exists (Tailscale).** |
| **Tailscale exit node** | A tailnet device (say the Lenovo) that other tailnet devices choose to send *all* their internet traffic through. | Only a device you point at it | No. Useful away from home on public Wi-Fi. |
| **Subnet router** | A tailnet device that gives tailnet devices access to a whole home LAN range (printers, the router page, devices that cannot run Tailscale). | Tailnet devices that accept the route | No. Optional; widens what a stolen phone could reach. |
| **Household VPN gateway** | A box on the home LAN that sends the household's (or chosen devices') internet traffic out through an external VPN provider. | Whoever's traffic you route to it, with no software on their device | No. Optional, a separate decision, and the riskiest change. |

They do different jobs. The first is "reach my things"; the others are "route my traffic". The first needs no router change.

**Defaults: the household VPN gateway, subnet routing, the exit node and replacing anyone's DNS all stay DISABLED.** Nothing here turns
them on. **Household-wide routing (everything in the house through a VPN) and household-wide DNS are out of scope of this document:**
sections 7.2 and 6.3 describe them only so the risks are known; each would need its own reviewed design and its own approval.

## 2. Network picture

```mermaid
flowchart LR
  subgraph Away["Away from home"]
    Phone["Phone / laptop (Tailscale app)"]
  end
  subgraph Tailnet["Tailnet (WireGuard, end to end encrypted)"]
    TS["Tailscale coordination (login, keys only)"]
  end
  subgraph Home["Home LAN (no port forwards, UPnP off)"]
    Router["Router / ISP box"]
    subgraph Lenovo["Lenovo 'homelab' (always on, control plane)"]
      TSd["tailscaled (tailscale0)"]
      Serve["Tailscale Serve (HTTPS, tailnet only)"]
      subgraph Docker["Docker: one network per service, ports on 127.0.0.1 only"]
        MC["Mission Control :8080"]
        Kuma["Uptime Kuma (host net) :3001"]
        JF["Jellyfin :8096"]
        N8["n8n :5678"]
        AG["AdGuard Home :3000, DNS 53"]
        Others["Umami, SearXNG, Stirling, ntfy"]
      end
    end
    Desktop["Windows RTX 5080 desktop (compute plane)"]
  end
  Internet(("Internet"))
  Phone -- "WireGuard via Tailscale" --> TSd
  Phone -. "login / key exchange" .-> TS
  TSd --> Serve --> Docker
  Desktop -- "worker, over tailnet" --> TSd
  Router --> Internet
  Lenovo --> Router
  Internet -. "no inbound path" .- Router
  Gateway["(Optional, section 7) VPN gateway"] -. "only if you approve" .-> Router
```

Reading it: the only way in from outside is the tailnet. Services listen on `127.0.0.1`; Tailscale Serve is the single door; the router
forwards nothing. Funnel (public exposure) is never used.

## 3. Firewall requirements

On the Lenovo (OWNER APPROVAL REQUIRED to change; shown for review):

1. Default policy: deny incoming, allow outgoing. Allow incoming on `tailscale0`. Keep SSH reachable on `tailscale0`, and on the LAN
   until you have proved SSH over Tailscale works from your own device.
2. Docker writes its own iptables rules and **bypasses ufw/firewalld for published ports.** That is why every container publishes on
   `127.0.0.1` only (tested by `scripts/homelab-platform.test.mjs`). If you ever publish on another address, put the rule in the
   `DOCKER-USER` chain, not in ufw.
3. AdGuard DNS on port 53 is published on loopback first and on the Tailscale address only after the reviewed checks. It must never
   listen on the LAN address or `0.0.0.0` (the compose overlay refuses to render without an explicit address).
4. No inbound rule for Jellyfin, SSH, DNS or anything else from the internet.

On the router: **no port forwarding, UPnP/NAT-PMP off, no DMZ host, remote administration off.** A VPN gateway (section 7) needs *no* inbound
port when it is a client of the provider.

On the tailnet (Tailscale admin console, ACL/grants): your devices reach services by tag; the Lenovo is not reachable *from* the phone on
every port. `deploy/homelab/adguard/tailnet-grants.example.hujson` is a starting point for DNS only.

## 4. Before and after every step: preserve SSH and Tailscale access

Run this check, read the answers, and only continue if all pass. Do it on the Lenovo **and** from a second device that is not the
Lenovo. Keep a second SSH session open while you change anything.

```sh
# BEFORE and AFTER (read-only; safe)
tailscale status                      # this machine listed, "Connected", no health warnings
tailscale ip -4                       # still the same 100.x address
ss -tln | grep -E ':(22|53|8080)\b'    # SSH still listens; 53 is only on the address you meant
ip route show default                 # the default route is unchanged (compare with the BEFORE output)
resolvectl status | head -20          # DNS servers unchanged unless this step is a DNS step
# From your phone or laptop, on mobile data (not home Wi-Fi):
ssh <you>@<lenovo-tailscale-name> true   # SSH works over the tailnet
curl -fsS https://<lenovo>.<tailnet>.ts.net/api/v1/health   # Mission Control answers
```

Safety net for any route, DNS or exit-node change: before you start, schedule the rollback to run on its own if you lose access, then
cancel it once the AFTER checks pass.

```sh
# OWNER APPROVAL REQUIRED (example: before the exit-node step). Runs the rollback in 10 minutes unless you stop the timer.
sudo systemd-run --unit=homelab-netrollback --on-active=10m tailscale set --advertise-exit-node=false
# when the AFTER checks have passed:
sudo systemctl stop homelab-netrollback.timer
```

## 5. Remote-access VPN (the baseline): Tailscale Serve for a service

OWNER APPROVAL REQUIRED. Each service installer under `deploy/homelab/*/install.sh --serve` does this with extra checks; shown here
for the principle. Never `tailscale funnel`.

```sh
# Enable (example: n8n on HTTPS port 5443)
sudo tailscale serve status --json                     # read what is published now
sudo tailscale serve --bg --https=5443 http://127.0.0.1:5678
# Rollback
sudo tailscale serve --https=5443 off
```

## 6. Exit node, subnet router, and private DNS

### 6.1 Exit node on the Lenovo (OWNER APPROVAL REQUIRED; never run by an agent)

Why you might: on hotel or café Wi-Fi your phone's internet goes home through your connection. Why you might not: your home upload
becomes your phone's speed, and the Lenovo becomes a router for your traffic. **Decide a separate device for this if you can.**

```sh
# STEP 0, before changing anything: RECORD the current values, so the rollback can put back exactly these and not a guess.
# Docker itself may already need ip_forward=1; "turn it off again" could break every container's network.
sudo install -d -m 700 /var/lib/homelab
{ echo "net.ipv4.ip_forward=$(sysctl -n net.ipv4.ip_forward)"
  echo "net.ipv6.conf.all.forwarding=$(sysctl -n net.ipv6.conf.all.forwarding)"
  echo "net.ipv6.conf.default.forwarding=$(sysctl -n net.ipv6.conf.default.forwarding)"; } | sudo tee /var/lib/homelab/sysctl-before-exitnode.txt
cat /var/lib/homelab/sysctl-before-exitnode.txt        # read them; write them somewhere off the Lenovo too

# Enable (on the Lenovo). Prefer `set` over `up`: `tailscale up` resets any flag you leave out.
echo 'net.ipv4.ip_forward = 1'          | sudo tee    /etc/sysctl.d/99-homelab-exitnode.conf
echo 'net.ipv6.conf.all.forwarding = 1' | sudo tee -a  /etc/sysctl.d/99-homelab-exitnode.conf
sudo sysctl -p /etc/sysctl.d/99-homelab-exitnode.conf
sudo tailscale set --advertise-exit-node
#   then approve it in the Tailscale admin console: Machines > the Lenovo > Edit route settings > Use as exit node.
# On ONE test device only:
tailscale set --exit-node=<lenovo-tailnet-name> --exit-node-allow-lan-access=true
# Check from that device: the public address it shows is your home address, and the tailnet and LAN still work.

# Rollback (the test device first, then the Lenovo)
tailscale set --exit-node=
sudo tailscale set --advertise-exit-node=false
sudo rm /etc/sysctl.d/99-homelab-exitnode.conf
# Removing the file does NOT undo the running values: `sysctl --system` only re-reads files, it does not reset a value nobody sets any more.
# Put back, explicitly, what step 0 recorded (this loop reads the saved file; it never assumes 0):
while IFS== read -r k v; do sudo sysctl -w "$k=$v"; done < /var/lib/homelab/sysctl-before-exitnode.txt
sudo sysctl net.ipv4.ip_forward net.ipv6.conf.all.forwarding net.ipv6.conf.default.forwarding   # compare with the file
#   and in the admin console, disable the exit-node route.
```
Checks: section 4 before and after. The existing note in `deploy/homelab/adguard/EXIT-NODE.md` covers AdGuard with an exit node.

### 6.2 Subnet router (OWNER APPROVAL REQUIRED; never run by an agent)

```sh
# Enable. <LAN-CIDR> is your home range, read from `ip route` on the Lenovo, for example the one beside "dev <lan-interface>".
sudo tailscale set --advertise-routes=<LAN-CIDR>
#   approve the route in the admin console. On clients, routes are accepted automatically on most platforms;
#   on Linux clients you must opt in with `tailscale set --accept-routes`, and that can break the client's own LAN if the range overlaps.
# Rollback
sudo tailscale set --advertise-routes=
#   and remove the approval in the admin console.
```
Risk: every device that accepts the route can reach every device on the LAN, including the router's admin page. Limit with ACL
grants to the tag of the devices that need it. Do not enable unless something needs it.

### 6.3 AdGuard Home rollout plan (one device first)

The detailed, tested-with-stand-ins steps are in `deploy/homelab/adguard/` (`README.md`, `INTEGRATION-CHECKLIST.md`, `HOUSEHOLD-ROLLOUT.md`).
In order, stopping at the first failure:

1. **Stage 0, nothing live.** Run `inspect-lenovo.sh` and `check-fits.sh` (RAM and disk). Read `INTEGRATION-CHECKLIST.md`.
2. **Stage 1, loopback only.** Install; DNS answers on `127.0.0.1` on the Lenovo. Test with `dig @127.0.0.1 example.com`. No other device is affected.
3. **Stage 2, one device by hand.** Add the Tailscale address as the DNS server on **one phone or laptop** only, in that device's own
   Wi-Fi/VPN DNS settings (or Tailscale's per-device DNS), after the grant and client-address probe pass. Use it for several days.
   Keep a second device on normal DNS so you can search for the fix if DNS breaks.
4. **Stage 3, tailnet-wide, optional.** Tailscale admin console > DNS > add the Lenovo's Tailscale address as a global nameserver and
   turn on "Override DNS servers", or set it only as **split DNS** for a domain. Rollback: remove the nameserver in the console.
5. **Stage 4, household DNS: NOT part of this plan.** Handing the Lenovo out as the house's DNS means AdGuard must answer on a LAN address, and
   section 3 says it must never listen on the LAN address or `0.0.0.0`; the compose overlay refuses to render that on purpose. The two
   cannot both stand. It needs its own reviewed design first (a fixed LAN address, a firewall that lets only the LAN's own range reach port 53
   so it is never an open resolver, changed port checks in `validate.sh`, a decision on the query log of every household device, and a
   rehearsed rollback). `deploy/homelab/adguard/HOUSEHOLD-ROLLOUT.md` is an early outline of those questions, not an approved plan.
   Also know this: **a second, "normal" resolver in the router's DNS settings does not guarantee AdGuard is used.** Devices choose between the
   two at will (some use whichever answers first, some alternate, some stick to the last that worked), so filtering would be
   unpredictable, and when the Lenovo is down the second resolver is silently used and nothing tells you. A fallback keeps the house online;
   it does not give you ad blocking you can rely on. Browsers with their own DNS-over-HTTPS and devices with hard-coded DNS bypass it either way.

MagicDNS and private-DNS options, so you choose knowingly:

| Option | What it does | Notes |
|---|---|---|
| MagicDNS only | Names like `lenovo.<tailnet>.ts.net` resolve on tailnet devices | Already enough to reach services by name. No ad blocking. |
| Tailscale global nameserver = AdGuard | Every tailnet device asks AdGuard (over the tunnel) | Remote devices get ad blocking too. If the Lenovo is off, those devices lose DNS unless you keep fallback servers on and do not override. |
| Split DNS | Only chosen domains go to AdGuard | Lowest risk. |
| Android "Private DNS" | Needs a DNS-over-TLS hostname | AdGuard here serves plain DNS on the Tailscale address only; DoT is not configured. Use the Tailscale nameserver instead. |
| iOS / macOS profile | Per-device DNS profile | Only for the one test device first. |

## 7. Household VPN gateway: design options (all OWNER APPROVAL REQUIRED; none run)

Goal in plain words: send some or all home devices' internet traffic out through a VPN provider **you already have an account with**.
No provider is chosen, added or paid for here. Tailscale's own Mullvad exit nodes are a paid add-on and are not proposed.

### 7.1 Where it runs

| Option | Where | Good | Bad |
|---|---|---|---|
| A | A **router that supports WireGuard/OpenVPN client + policy routing** | One box; per-device rules in its own UI; best kill switch | Depends on the router; the router is the thing you must not lock yourself out of |
| B | **A separate small Linux box** (not the Lenovo) running a WireGuard client and forwarding for chosen LAN devices | Isolates risk from the control plane; you can switch it off | Another machine; the devices' gateway must be pointed at it |
| C | **The Lenovo as gateway** | No new hardware | Mixes the control plane with a routing role; a mistake there takes Mission Control's host off the network. Not recommended. |
| D | **Per-device Tailscale exit node** (section 6.1) with the exit node being a box that itself runs the provider's WireGuard | Device-by-device opt-in; works away from home | Two tunnels deep; MTU and DNS need care |

### 7.2 Household-wide versus selected devices

- **Selected devices (recommended).** Give each chosen device a fixed DHCP lease (a reservation on the router). Either set the device's
  gateway to the gateway box in the device's own network settings, or add a policy rule on the router "source <device-ip> via <gateway>".
  Other devices are untouched. Rollback is one device's setting.
- **Household-wide.** Change the router's DHCP "default gateway" to the gateway box (or enable the router's VPN client for everyone).
  Everything breaks together if the gateway fails; smart TVs, games consoles and video calls can misbehave through a VPN; some
  services block VPN addresses. A bad rollback means every device is offline until fixed. **Do not do this first, and it is not part of this design's scope** (see Defaults at the top). If you ever decide to, do it only after a
  week of selected-device use, at a time you are at home, with the router's previous settings written down and its factory-reset
  procedure to hand.

### 7.3 Behaviour that must be designed in (not optional)

- **Kill switch.** On the gateway the firewall FORWARD policy is DROP; the only forward rule is `<lan-interface> -> wg0`. If the tunnel
  drops, traffic has nowhere else to go and stops. Never add a rule "lan -> wan". Test by taking the tunnel down on the gateway and
  checking that the selected device loses internet instead of falling back to your home address.
- **DNS leak protection.** On the gateway redirect every port 53 (UDP and TCP) arriving from selected devices to the resolver you choose
  *through the tunnel* (the provider's, or AdGuard reached over the tunnel); drop outgoing port 853 (DNS-over-TLS) and block known DNS-over-HTTPS
  hosts the device may try; do not leave a LAN DNS address in the device's settings. Check with a DNS-leak test page from the selected device: the only resolver shown is
  the intended one.
- **IPv6.** The commonest leak: the tunnel carries IPv4 only and the device sends IPv6 straight to your ISP. **Dropping forwarded IPv6 on the
  gateway is not enough on its own.** A selected device that sets the gateway for IPv4 still gets its IPv6 default route from the
  *router's* router advertisements and talks to the ISP through the router directly, never touching the gateway at all, so the gateway's
  `ip6tables` rule never sees that traffic. To stop the leak, one of these is needed for each selected device, and then it must be tested:
  (a) turn IPv6 off on the device (its own network setting; rollback is turning it back on); (b) turn off the router's IPv6 or its
  router advertisements for that device's network (a router change: owner approval, written-down previous settings); or (c) route IPv6
  through the tunnel only if the provider gives an IPv6 address, with the gateway as the device's IPv6 router. Default to (a). Also keep
  the gateway's own rule (forward policy drop, no IPv6 forwarded) as the second layer. **Check:** from the selected device, a test
  page must show no IPv6 address at all (or only the provider's), and `ping -6` to a public address must fail.
- **Failover.** Two behaviours; pick per device. *Fail closed* (default): no tunnel, no internet, a notification (ntfy `mc-warning`). *Fail
  open*: a watchdog that sees the tunnel dead for N seconds switches the device's route back to the router and sends `mc-warning`; it
  must never do this silently. A second provider endpoint (a second WireGuard peer, same provider) can be tried before giving up.
  The watchdog is a read-mostly script on the gateway: ping an address through `wg0`, and if it fails restart the tunnel, then alert.
- **MTU/MSS.** WireGuard's MTU is usually 1420 (1380 over some mobile links); clamp TCP MSS on the gateway or large pages hang.
- **No inbound port.** The gateway is a WireGuard *client*. The router forwards nothing for it.

### 7.4 Sketch of the gateway firewall (for review, not to run)

```sh
# On the gateway box (option B). <lan-if>, <wg-if> and <device-ip> are yours.
sysctl -w net.ipv4.ip_forward=1                          # OWNER APPROVAL REQUIRED
nft add table inet gw
nft add chain inet gw forward '{ type filter hook forward priority 0; policy drop; }'
nft add rule  inet gw forward iifname "<lan-if>" ip saddr <device-ip> oifname "<wg-if>" accept
nft add rule  inet gw forward iifname "<wg-if>" oifname "<lan-if>" ct state established,related accept
nft add table ip gwnat
nft add chain ip gwnat post '{ type nat hook postrouting priority 100; }'
nft add rule  ip gwnat post oifname "<wg-if>" masquerade
nft add rule  inet gw forward ip6 daddr ::/0 drop        # IPv6 never forwarded
# Before the first line above, RECORD the old value:  sysctl -n net.ipv4.ip_forward  > /var/lib/homelab/ipforward-before-gateway.txt
# Rollback: the whole thing is these two tables, plus the recorded value (never assume it was 0; Docker may need 1):
nft delete table inet gw ; nft delete table ip gwnat ; sysctl -w net.ipv4.ip_forward="$(cat /var/lib/homelab/ipforward-before-gateway.txt)"
# and the device's gateway setting (or router rule) back to the router's address.
```

### 7.5 Isolated routing test

Result recorded in section 9 of this file when run (see below). It uses two throwaway Docker networks and a WireGuard pair on a PC,
never the home network.

## 8. Sunshine, Moonlight and Wake-on-LAN for the workstation

See `docs/homelab/REMOTE-DESKTOP.md` (design only; nothing is changed on the desktop).

## 9. What was and was not verified

- **Isolated routing test: run, 11 December 2026, on a Windows PC (Docker Desktop 29.10.1, real kernel WireGuard), `bash scripts/rehearse-wireguard-gateway.sh`.**
  Five throwaway containers on three throwaway Docker networks (names `hlwg-*`, removed afterwards): a client, a gateway running the section 7.4
  firewall, a stand-in provider at the far end of a real WireGuard tunnel, and a "leak" web page on the stand-in ISP side. 8 checks passed, 0
  failed: the handshake came up; the client reached the provider-side page through the gateway; the client could not reach the ISP-side
  page; with the tunnel taken down the client lost the tunnel path **and** still could not reach the ISP side (kill switch, no fallback); when
  the tunnel came back traffic resumed with no change on the client; the forward policy was drop. Positive controls proved both pages are
  really served. **Not tested:** DNS leak handling, IPv6 traffic, MTU/MSS, a real provider, the router, DHCP or per-device gateway changes.
  A finding: Docker drops packets from an `--internal` bridge to addresses outside its subnet, so the test's LAN bridge is a normal bridge with masquerade off.
- Everything else in this file is design: not run, not tested on the Lenovo or router, and the commands are from Tailscale's and
  WireGuard's documented behaviour, not from your machine. Re-read each against the version you have installed before approving.
