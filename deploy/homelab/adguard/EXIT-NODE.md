# Home VPN | owner runbook | NOT RUN

Rhys alone performs these steps during a separate maintenance window. This plan assumes the Lenovo currently advertises no routes, is not an exit node and has no pending route approvals. Stop if any assumption fails. No subnet routes, no Funnel, no router port forwarding, no change to DNS or existing Serve mappings. Do not run this remotely without a tested physical keyboard and screen or independent LAN console.

## Baseline and recovery

From the checkout on the Lenovo, run `sudo python3 -I deploy/homelab/adguard/exit-node-check.py`. Keep its output private. The script only reads local state. A non-zero result means incomplete evidence, including missing firewall tools. Resolve that before proceeding. Record both IPv4 and IPv6 routes and forwarding flags, Docker bridge and published ports, Serve names and ports, and all input, forward and NAT chains including nftables, DOCKER-USER, DOCKER-FORWARD and ts-forward where present. Inspect any additional firewall manager and legacy backend separately. Check IPv6 router advertisements with `sysctl net.ipv6.conf.INTERFACE.accept_ra` for the actual uplink. Forwarding can suppress RA learning and lose the default route. Stop if the route depends on it without a separately reviewed solution.

Save the current tailnet policy and approval state privately. Keep one SSH session open and a second authorised device **off** the exit node. Record fresh successful SSH by LAN IP and Tailscale IP, Tailscale ping, sign-in pages for Mission Control and Uptime Kuma and every existing Serve URL. Record an allowed AdGuard UDP and TCP answer and the negative controls below. Record the home's public IPv4 and, where available, IPv6 prefix without publishing them.

## Least privilege

Merge this example into the existing policy only after replacing both sample source IPs with the exact Tailscale addresses of Rhys's devices. Verify ownership in the device inventory. Remove entries immediately on loss, ownership change or re-enrolment. This grants public internet transit through approved exits. It grants no access to services on the Lenovo.

```json
{"grants":[{"src":["100.101.2.9","100.101.2.10"],"dst":["autogroup:internet"],"ip":["*"]}]}
```

Grants and ACLs add together. A default allow-all, wider internet rule or automatic approval can defeat the restriction. Review all of them, including shared devices. Preserve separate explicit SSH (including Tailscale SSH policy), Serve, monitoring and DNS grants. Check policy previews for both named devices and an excluded device before saving. If other exits have wider users, scope **every** internet grant by reviewed `via` router tags or stop. Do not retag the Lenovo in this procedure, as that changes its identity. Verify the excluded device cannot use this exit.

## Temporary trial only

Keep the same local root Bash session for the trial. Record both values on paper in case it is lost.

```bash
v4=$(sysctl -n net.ipv4.ip_forward) && v6=$(sysctl -n net.ipv6.conf.all.forwarding)
printf 'v4=%s v6=%s\n' "$v4" "$v6"
```

Proceed only for two known binary values. Changing IPv4 forwarding can reset per-interface defaults. Record non-default settings first and stop if any would need bespoke restoration. Docker may already enable forwarding and set a DROP forward policy. Do not disable Docker filtering, flush rules, set blanket ACCEPT or enable direct routing. Require forwarding from the tunnel to the internet and established replies only, leaving LAN, bridge addresses, private destinations and unpublished ports unreachable. Check both families and chain order. If existing controls cannot enforce this, stop for a separate firewall design.

```bash
if [ "$v4" = 0 ]; then sysctl -w net.ipv4.ip_forward=1; fi
if [ "$v6" = 0 ]; then sysctl -w net.ipv6.conf.all.forwarding=1; fi
```

Recheck routes, isolation and the baseline before continuing. This trial writes no persistent sysctl file. If it fails, roll back immediately. Advertising does not replace kernel forwarding. Tailscale may install routing and masquerade rules. Inspect those after advertising and again after approval.

```bash
tailscale set --advertise-exit-node
```

In Machines, open the Lenovo's route settings and approve **Use as exit node** only. Leave local network access off on the phone, disable Wi-Fi and select the Lenovo on mobile data. No other client should switch.

## Acceptance and exact rollback

1. Compare the phone's public IPv4 with the current home public IPv4. IPv6 must use home egress or be unavailable, never leak mobile egress. Test ordinary web and DNS access.
2. From the independent second device repeat Tailscale ping, a new SSH session and each web and Serve check. Compare Docker mappings, IPv6 default route, and firewall output.
3. Before and after changing forwarding, after approval and after rollback repeat the [AdGuard checklist](INTEGRATION-CHECKLIST.md). From excluded tailnet and LAN clients require a timeout for both `dig @HOST example.com +time=2 +tries=1` and `dig +tcp @HOST example.com +time=2 +tries=1` against the relevant Tailscale and LAN addresses. A refusal or answer fails isolation. Check the admin port and direct container reachability remain blocked. Require permitted clients still work. If AdGuard is absent mark DNS acceptance NOT RUN.

Roll back on any discrepancy or at the end of the trial. Deselect the exit on every trial client (None), remove the Lenovo's exit approval in Machines and run locally in the original root shell, substituting the recorded values if recovering in a new shell.

```bash
tailscale set --advertise-exit-node=false
case "$v4:$v6" in
  0:0|0:1|1:0|1:1)
    sysctl -w "net.ipv6.conf.all.forwarding=$v6"
    sysctl -w "net.ipv4.ip_forward=$v4" ;;
  *) echo 'Stop and recover the original two values' ;;
esac
```

Restore the saved policy after checking for concurrent edits. Re-run the inspection and all baseline controls. Compare rules semantically, ignoring counters. Confirm the phone returns to mobile egress. Do not restore a stale Docker ruleset over running services. Stay on the local console if anything differs. No permanent enablement is authorised here.

References include [Tailscale Linux exit setup](https://tailscale.com/docs/features/exit-nodes/configure?tab=linux), [route filtering](https://tailscale.com/docs/features/access-control/grants/grants-via) and [Docker packet filtering](https://docs.docker.com/engine/network/packet-filtering-firewalls/).
