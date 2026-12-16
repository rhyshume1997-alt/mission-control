# Household Wi-Fi DNS — separate owner review

**HOLD. Nothing here has been run on the Lenovo or Zyxel.** Work at the local console with a
maintenance window and a working recovery route. Use the existing pinned AdGuard version and
locally built image. No package, driver, network, firewall, DNS or unit changes are automatic.
Do not start the household project with Compose. That would skip its checks.

## Host DNS first

1. Keep the router at DNS Proxy. Save the current lease, stable Wi-Fi MAC, router MAC, addresses,
   routes and DNS information privately. Keep a root-only backup of the whole Netplan directory
   and its permissions outside that directory. Never paste Wi-Fi credentials into the repo.
2. **Check installed versions first.** Run `dpkg-query -W netplan.io systemd`, `netplan info`,
   `systemctl --version`, `networkctl status wlp2s0` and `resolvectl status`. Record the results.
   The installed versions are unknown here. Confirm the renderer is networkd and inspect the local
   systemd.network manual for UseDNS in DHCPv4, DHCPv6 and IPv6AcceptRA. Confirm support for
   `resolvectl query --cache=no`. If any check is uncertain, or Netplan is older than 1.1, stop.
   Do not guess a substitute. Check [Netplan overrides](https://netplan.readthedocs.io/en/stable/netplan-yaml/)
   and [networkd](https://www.freedesktop.org/software/systemd/man/latest/systemd.network.html).
3. **Conditional review example only.** Compare the Wi-Fi definition ID and merged settings with
   `/etc/netplan/00-installer-config.yaml`. The ID must match the existing definition. For networkd,
   keep both DHCP override maps identical, including existing keys. Review a later root-only drop-in
   such as `90-household-dns.yaml`. Do not copy the example if the ID, versions or upstream approval differ.

```yaml
network:
  version: 2
  wifis:
    wlp2s0:
      dhcp4-overrides:
        use-dns: false
      dhcp6-overrides:
        use-dns: false
      ra-overrides:
        use-dns: false
      nameservers:
        addresses: [9.9.9.9, 1.1.1.1]
```

4. After separate approval, at the console review `sudo netplan generate` and the generated networkd
   settings, then use `sudo netplan try --timeout 120`. Confirm only after checking both IP families,
   private names and reconnection. If the trial fails, let it time out. Check the on-disk files too.
   Remove only the new drop-in, restore the saved files, regenerate and apply the original configuration
   from the console. Verify connectivity before rebooting. Repeat this recovery after DNS Proxy is restored
   if undoing the plan. Never edit the generated resolver file.
5. With pilot devices back on their original DNS, arrange a separate owner test with **both** copies
   of AdGuard off. Confirm each is down. Compare `resolvectl dns` globally and on every link,
   `resolvectl status`, the effective nameserver entries and `resolvectl query --cache=no example.com`.
   Try ordinary name lookups too. Repeat after a lease renewal and reboot. The system stub
   `127.0.0.53` is legitimate. The guard only accepts that stub and the two approved independent
   servers, with at least one real upstream. A router relay, its link-local or global IPv6 address,
   a Tailscale resolver, the Lenovo itself and 127.0.0.1 fail closed. Keep host Tailscale DNS acceptance
   off. Restore the original service through its existing validator. LAN commissioning never stops it.

### What the automated checks prove

The guard reads `resolvectl dns`, the nameserver entries and the global fallback list in
`resolvectl status`. It reads the main file and selected drop-ins in order with
`systemd-analyze cat-config systemd/resolved.conf`. The configured fallback list must be explicit,
non-empty and match the live list. Only 9.9.9.9 and 1.1.1.1 are approved. Missing information,
unrecognised output or a possible loop blocks start. For separate owner review, an example
under `[Resolve]` clears earlier entries with `FallbackDNS=` then sets
`FallbackDNS=9.9.9.9 1.1.1.1` on the next line. Check later drop-ins too. No script edits these files.

These checks establish the settings visible at the time. A successful host lookup before start
does not prove that both services can be offline together. Step 5 above is still compulsory.

## Manual firewall design and rollback

[Docker documents cross-interface forwarding](https://docs.docker.com/engine/network/port-publishing/).
Binding the reserved address alone does not constrain the incoming interface. The existing direct-routing
gate protects the container network but cannot enforce that host-address restriction.

Review [the separate example](lan-guard.nft.example) with the existing ruleset and boot order.
Check the new table name is unused. Confirm the reservation and that 172.30.53.0/29 is unused by
Docker, private routes and VPNs. Change both LAN destinations in the example if the reservation differs.
Keep the dedicated container address fixed. The IPv4 prerouting chain runs before normal Docker DNAT.
For TCP and UDP 53 it drops traffic to the reserved IP arriving anywhere except wlp2s0, outside the
approved source range or from the router proxy. It drops direct traffic to the private container's
5353 too. It adds no allow rule. The dedicated bridge must have no other members.
Do not allow guest traffic forwarded or translated to a trusted address. Check real guests separately.

Only after owner review, from the console, save a private copy of the existing rules and persistence
setup. Create the private directory in preparation step 1 first. Save the reviewed standalone policy as
`/etc/homelab-adguard-lan/lan-guard.nft`, owned by root with mode 0600. Check syntax with
`sudo nft --check --file /etc/homelab-adguard-lan/lan-guard.nft`. Have the owner load the
reviewed standalone table via the host's existing firewall manager and arrange persistence before the
LAN timer. Never flush or replace another table. Verify `sudo nft -j list table ip adguard_lan`
after reload and reboot. The script compares the live chain and all eight ordered expressions.
An unknown format, missing rule or different hook blocks use. No script installs or repairs rules.
The timer is a periodic check, not continuous enforcement. Stop LAN DNS before changing firewall
state. If another service can remove this table while LAN DNS runs, keep rollout on HOLD.

For rollback first move all clients off LAN DNS, pause the LAN instance and disable its timer.
Verify port 53 on the reservation is closed. Remove only this table's persistence entry. After
confirming ownership, remove just this table with `sudo nft delete table ip adguard_lan`.
Compare all other rules against the backup. Recheck SSH, Tailscale and the original DNS service.

## Preparation and commissioning

1. Verify Docker Engine 28 or later, Compose, the existing pinned image and its capability-free rebuild,
   a free UID and GID 10061, Python 3, awk, iproute2, nftables and systemd-resolved.
   Keep the checkout root-controlled. The paths below assume `/opt/homelab-adguard`.
   Use `sudo install -d -m 0700 /etc/homelab-adguard-lan`. Put only the three lines from
   [lan.conf.example](lan.conf.example) in `/etc/homelab-adguard-lan/lan.conf`, with the confirmed
   reservation. Use root ownership and mode 0600 for this file and the seed below. Absence means off.
   Creating this file records the owner's approval of the reservation and Wi-Fi plan.
2. In that same private folder, provide `AdGuardHome.yaml` from a reviewed offline backup of the
   existing seeded configuration. Keep the login hash private. Review upstreams, filters, query logging
   and retention. Set http.address to 127.0.0.1:3000 **inside** the container, dns.port to 5353,
   dhcp.enabled to false and querylog.enabled and querylog.file_enabled to true. No LAN admin port
   is mapped. Use the exact upstream and bootstrap lists in `dns-seed.yaml`. Set both
   `filtering.protection_enabled` and `filtering.filtering_enabled` to true, with no temporary
   pause, at least one enabled blocklist and no persistent client overrides. The seed replaces allowed_clients with 192.168.1.0/24 and both loopbacks. It does not
   copy the original work folder, evidence or grant. Back up this independent volume separately.
3. From the checkout run `sudo deploy/homelab/adguard/install.sh --prepare-lan`. This creates the
   **stopped** adguard-lan-dns instance, adguard-lan-private bridge and adguard-lan-data volume once.
   It refuses to overwrite them. If preparation fails, keep DNS Proxy, inspect the named resources,
   preserve any data and remove only confirmed unused LAN resources by hand before repeating.
4. With the firewall in place choose a test device on the main Wi-Fi, check its address and run
   `sudo deploy/homelab/adguard/install.sh --check-clients-lan tablet 192.168.1.42` with its actual name
   and IPv4 address. Run the printed lookup only on that device within five minutes. Temporary
   publication covers the approved LAN, so do this before switching clients over. The script confirms
   a clean exit, streams the full log and requires exactly the test address. A mixed or missing result
   means stop and investigate. Never add a Docker gateway. One commissioning proof is required.
5. Check `sudo deploy/homelab/adguard/install.sh --validate-lan` and
   `sudo deploy/homelab/adguard/install.sh --validate`. The latter reports both gates when configured.
   Only `OK` returns success for LAN. `OFF`, `PAUSED` and `NOT COMMISSIONED` describe
   inactive states. `NOT READY` means wait for the initial health check. Investigate `FAIL`
   before continuing. Validation only observes. It never repairs or restarts either service.
   The original boot and restart decision remains independent. Check normal DNS, filtering and the
   exposure tests below. Never treat a successful validation as a live network test.
6. Check all three units use `/opt/homelab-adguard/deploy/homelab/adguard/boot.sh`. Install the homelab-adguard-lan service and timer files into /etc/systemd/system
   as root. After a daemon reload enable and start **the timer**, not the oneshot service. It runs
   boot.sh --lan after boot and about once a minute without waiting for Tailscale. Check its journal
   for failures. It rechecks the network, proof, bindings and actual config, checks DNS and retries
   after Wi-Fi, Docker or router outages. It cannot repair the network. Investigate repeated warnings.
   To pause use `sudo deploy/homelab/adguard/install.sh --stop-lan`. To resume the same reviewed network
   use `sudo deploy/homelab/adguard/install.sh --start-lan`. Pause before edits. A changed network
   requires fresh approval, updated settings, matching bindings and another client check. Preserve
   the volume before replacing an instance. A new subnet requires a new code review.
7. Install the separate homelab-adguard-reminder service and timer the same way for hourly Tailscale
   expiry warnings in its journal. Arrange for the owner to read those warnings. Neither timer sends
   messages, renews proofs or alters the host network.

### Restarts and restores

Version 2 commissioning has no expiry. It ties the network to the container ID, local image ID,
pinned base digest, volume creation time and a fresh marker inside the volume. It records hashes
of the reviewed firewall file and the security settings, including filter choices, resolvers,
clients and bindings. Ordinary restarts, logs, statistics and routine list downloads need no action.
Version 1 cannot authorise a start. After a replacement or policy change, keep clients on DNS
Proxy, pause LAN DNS, review the new settings and repeat steps 4 and 5.

Always pause before a restore. Exclude `conf/.lan-generation` and `commissioned.json` from restores.
Retire the old proof before restoring any data and commission again. The guard checks the marker,
its inode and change time. A complete snapshot rollback can reproduce all local evidence, so it
cannot replace this recovery procedure.

## Real network checks

**NOT RUN.** Offline tests simulate packet predicates and Docker. They cannot prove kernel behaviour.
Before and after reboot, inspect actual and saved Docker mappings and `sudo ss -lntup`. The only new
host bindings must be the reserved IPv4 address on TCP and UDP 53. No wildcard, admin or IPv6 mapping.
Query a permitted name. Pick an advertising domain in the current enabled list, for example
`doubleclick.net` if listed. Confirm its blocking response and the matching filter rule in the LAN
query log. A timeout, upstream failure or successful ordinary lookup cannot prove filtering. Repeat explicit A and AAAA lookups with
`dig @192.168.1.210 example.com A` and `dig +tcp @192.168.1.210 example.com AAAA`, then swap protocols.

From an authorised test client on each route, test UDP and TCP separately. Confirm packets actually
arrive on the intended interface with an owner-reviewed local capture. An absent route proves nothing.
Use an isolated Docker bridge and a tailnet peer routed through tailscale0 to the LAN destination.
Neither may receive a DNS answer. Test the direct private address on 5353 too. Check the global IPv6
address from a separate IPv6 client with both protocols. Expect no DNS service. On guest Wi-Fi repeat
both LAN tests on every SSID. If a required path cannot be tested or any excluded lookup succeeds,
stay on HOLD. Independently confirm the named tailnet clients still work at the Tailscale destination.
Finish the [household checklist](README.md#household-lan-mode) before any normal use.
