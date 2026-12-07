# AdGuard Home (isolated test, one device)

A DNS server on the Lenovo that blocks adverts and trackers, with **one** device of yours pointed at it over Tailscale
as a trial. The household's DNS, the router and Tailscale's own DNS settings are not touched.

**Status: prepared and tested here with stand-in commands, not yet installed.** Installing needs `sudo` on the
Lenovo, so only the owner can do it. Nothing in this folder has run against a real Docker, a real Tailscale, a real
firewall or a real AdGuard Home yet. [INTEGRATION-CHECKLIST.md](INTEGRATION-CHECKLIST.md) is the owner session that
finds that out, step by step, with the output to expect; every line in it is **NOT RUN** until you have done it.

Files: `install.sh` (the only script that changes things), `compose.yml` and `compose.dns.yml`, `dns-seed.yaml`,
`ingress.nft.in` (firewall rules for you to load), `tailnet-grants.example.hujson` (access rules for you to apply),
`boot.sh` and `homelab-adguard.service` (start at boot), `image/Dockerfile` and `compose.nocap.yml` (a fallback),
[INTEGRATION-CHECKLIST.md](INTEGRATION-CHECKLIST.md), [HOUSEHOLD-ROLLOUT.md](HOUSEHOLD-ROLLOUT.md) (a later, separate
decision) and [EXIT-NODE.md](EXIT-NODE.md).

## What it is

| | |
|---|---|
| Image | `adguard/adguardhome:v1.0.1`, pinned by digest in `compose.yml` (the "latest" tag on Docker Hub on 7 December 2026; digest read from the Docker Hub registry the same day; upgrades are a reviewed change to that file) |
| Admin page | `http://127.0.0.1:3000` on the Lenovo, loopback only; on the tailnet at `https://<lenovo>:4443` after `--serve` (Mission Control has 443, Uptime Kuma 3443, Jellyfin 8920, n8n 5443) |
| DNS | the host's port 53, TCP and UDP, onto AdGuard's **port 5353 inside the container** (unprivileged, so no capability is needed to bind it). It starts on **loopback only** (`127.0.0.1`) and moves to the Lenovo's Tailscale address (100.x) only after every check below passes. Never `0.0.0.0`, never the home-network address |
| Network | its own Docker network, `adguard_adguard`; not host networking |
| User | `10060:10060`, an id that is no account on the Lenovo; **every capability dropped, none added, no sysctl**; `no-new-privileges`; no Docker socket; not privileged |
| Data | volume `adguard_adguard-data` (settings in `conf/`, query log, statistics and filter lists in `work/`) |
| Host folders | none mounted |
| Limits | 512 MB memory, 1 CPU, 256 processes, logs capped at 30 MB |
| Upstream DNS | encrypted only: DNS over HTTPS to Quad9, DNS over TLS to Cloudflare (`dns-seed.yaml`, for you to review) |
| Bootstrap | plain addresses in `dns-seed.yaml` (9.9.9.9, 1.1.1.1), used only to find the two upstream names; they go straight out, never through AdGuard, so AdGuard never has to resolve its own upstreams through itself |
| Lenovo's own DNS | `systemd-resolved`, untouched and independent: the Lenovo resolves exactly as before whether or not AdGuard is up |
| Restart | policy `no`; `homelab-adguard.service` starts it at boot, once Docker and Tailscale's address are up |
| Admin account | made by you in AdGuard's first-run wizard; nothing here sets or knows a password |

Why the host's DNS port is bound to one address and not `0.0.0.0`: `systemd-resolved` on the Lenovo already holds
`127.0.0.53:53` (and `127.0.0.54:53`), so a wildcard bind would clash with it; and a wildcard bind would also answer the
home network. An explicit address does neither. After every start `install.sh` lists every listener on port 53 (IPv4 and
IPv6, TCP and UDP): anything but AdGuard's own address and systemd-resolved's stubs, and it takes AdGuard down.

Why port 5353 inside: AdGuard's binary carries a file capability (`cap_net_bind_service`) so it can bind port 53 as a
normal user. With every capability dropped that file capability can stop the program from starting at all. Listening on
5353 means it needs nothing; Docker publishes host port 53 onto it. Whether this alone is enough is only known when it
runs for real (INTEGRATION-CHECKLIST.md, "If it will not start", has a fallback: a derived image, `image/Dockerfile`,
built from the same pinned digest, whose binary has no file capability).

Why one volume: the image expects two (`conf` and `work`). `compose.yml` points AdGuard at folders in one volume, so one
backup and one restore cover everything.

Why its own user id: on the Lenovo, uid 1000 is your login. A program running as the same id can read another's files
through `/proc`. The query log is a record of every site the test device visits, so AdGuard gets an id nobody logs in as.
`install.sh` refuses an id that is a user or group on the machine (`HOMELAB_ADGUARD_UID=<n>` to choose another) and hands
the data volume to it, before AdGuard starts, with a one-off root container that has no network and only the
capabilities `chown` needs.

## What it changes, and what it never changes

**Changes (on the Lenovo only):**

- creates a Docker network, a Docker volume and one container, from the pinned image;
- publishes the admin page on the Lenovo's own loopback (port 3000), and DNS on loopback (port 53) and, later, on the
  Lenovo's Tailscale address (port 53);
- writes small records in `/etc/homelab-adguard/` (the volume name, the user id, the Tailscale address, the test
  device's address, a lock file, the config fragment it wrote, and the result of the client-address check). None is a secret;
- with `--apply-seed`: edits AdGuard's own config inside its volume (encrypted upstreams, one allowed device);
- with `--serve`: adds one Tailscale Serve address, port 4443, for the admin page.

**Never changes:** the router, its DNS or DHCP settings; any other device's DNS; the tailnet's DNS settings in the
Tailscale admin console (MagicDNS, global nameservers, "override local DNS"); the Lenovo's own DNS (`systemd-resolved`
is left running and untouched); **the firewall** (it prints the reviewed rules for you to load and checks, read-only,
that they are there); **Docker's daemon settings**; **systemd units** (you install the one provided); Tailscale's policy
(you apply the example); Tailscale's own setup beyond adding the one Serve address (never Funnel, never a reset of Serve;
existing addresses are checked to still be there); any container, network or volume it did not create; the Docker
socket (never mounted).

## Before you start

1. Docker Engine 28.0 or newer (`sudo docker version --format '{{.Server.Version}}'`): older engines let the home
   network reach a port bound to 127.0.0.1, so `install.sh` refuses them.
2. Tailscale up on the Lenovo (`tailscale ip -4` prints a 100.x address).
3. Pick the **one test device** and find its Tailscale address (Tailscale app, or `tailscale ip -4` on a computer). It
   is the only device AdGuard will answer.
4. Read `dns-seed.yaml`, `compose.yml`, `ingress.nft.in` and `tailnet-grants.example.hujson`.

## Install (owner, once)

The full session with the expected output of every step is [INTEGRATION-CHECKLIST.md](INTEGRATION-CHECKLIST.md). In short:

1. Connect with a tunnel: `ssh -L 3000:127.0.0.1:3000 <lenovo>`.
2. `sudo deploy/homelab/adguard/install.sh`. It starts AdGuard with the admin page and DNS on **loopback only** and
   verifies it. Nothing is published to the tailnet, and nothing uses it as DNS.
3. On the desktop, open `http://localhost:3000` through the tunnel and use the **first-run wizard** to make your admin
   account. **Set the ports explicitly: web interface port 3000 and DNS server port 5353** (the wizard's own default for
   the web page is 80, which Docker does not publish, and a page that cannot be reached after the wizard has no way
   back). Listen on all interfaces *inside* the container (the wizard's default): only the ports Docker publishes are
   reachable, and those are loopback. Afterwards check the login page still loads through the tunnel.
4. `sudo HOMELAB_ADGUARD_TEST_DEVICE=<the test device's 100.x address> deploy/homelab/adguard/install.sh --apply-seed`.
   It checks the account exists, stops AdGuard, writes the encrypted upstreams from `dns-seed.yaml`, clears the upstream
   file and fallbacks, limits AdGuard to answering that one device (plus its own loopback), keeps a copy of the config
   it replaced (`conf/AdGuardHome.yaml.before-seed-<time>` in the volume), reads every key back and only then swaps the
   file in, starts AdGuard again and re-runs every check. If writing fails, the old settings stay and AdGuard is started
   again. Everything is still on loopback here, so the gap between the wizard and this step is private.
5. **Ingress filter** (below) and **tailnet access rules** (below), both applied by you. Then
   `sudo deploy/homelab/adguard/install.sh` again: with the reviewed config, direct routing off and the filter loaded,
   DNS moves to the Tailscale address.
6. Point the one device at it, then `sudo HOMELAB_ADGUARD_TEST_DEVICE=<100.x> deploy/homelab/adguard/install.sh --check-clients`
   ("Client addresses" below).
7. Optional: `sudo deploy/homelab/adguard/install.sh --serve` publishes the admin page to your tailnet at
   `https://<lenovo>:4443` (refused until the account exists). Limit port 4443 to your own devices.
8. Install the unit ("Start at boot") so it comes back after a restart.

What `install.sh` does and refuses, in order:

1. refuses without `sudo`, on Docker older than 28, without a Tailscale address, if the user id is an account here, if
   another run holds the lock, if a container or network of the same name is not its own (no `homelab.owner` label), if
   something other than systemd-resolved's stub already listens on port 53, or anything on 3000;
2. **before anything starts**, reads AdGuard's config through a read-only helper: a config with **no admin user** (an
   admin page with no login), one it cannot read, or one whose ports are not 3000 and 5353 is refused, and a container
   already running with it is stopped (and checked to have stopped). Only a genuinely fresh first run (no config) may
   start without an account, and only while nothing in Tailscale Serve proxies to `127.0.0.1:3000`;
3. starts the pinned image, pulling it only if missing, with each of TCP 53, UDP 53 and TCP 3000 probed on its own (a
   failed probe stops the run; it is never read as "nothing listening");
4. checks Docker's published ports are exactly `127.0.0.1:3000` and `<bind>:53` (TCP and UDP, onto 5353) and takes
   AdGuard down if not (even an install that existed before);
5. checks its own network (carrying the owner label) is shared with nothing, it is not privileged, nothing is added, no
   sysctls, `no-new-privileges` is on, no devices, the only mount is its data volume (so no Docker socket), it runs as
   its own user, the running image is the pinned digest, its restart policy is `no`, and its data is writable;
6. reports the admin account and, once it exists, whether upstreams are encrypted, who it answers, and a self-test lookup
   from inside (a warning if it fails, not a failed install).

It is safe to run again. If a check fails on a first install it removes only the container and network **it created**
(by id; never the data volume, never a project-wide `down`). An interrupt (Ctrl-C, a dropped SSH session) runs the same
cleanup, and every state it can leave is private: the admin page and DNS are on loopback until every check has passed.

## Ingress filter (owner applies; `install.sh` never touches the firewall)

Docker documents that a port published to one host address can still be reached through another interface by a host that
routes to that address, when IP forwarding is on. So a bind address is not a firewall. `ingress.nft.in` is a reviewed
table that drops everything for port 53 of the Lenovo's Tailscale address except the one test device arriving on
`tailscale0`, plus anything forwarded to the container's published ports from elsewhere.

1. `sudo HOMELAB_ADGUARD_TEST_DEVICE=<100.x> deploy/homelab/adguard/install.sh --print-ingress > /tmp/adguard-ingress.nft`
2. Read it. Check it with `sudo nft -c -f /tmp/adguard-ingress.nft` (checks syntax, loads nothing).
3. Load it: `sudo nft -f /tmp/adguard-ingress.nft`. Check: `sudo deploy/homelab/adguard/install.sh --check-ingress`.
4. It does not survive a reboot unless you also include it in your firewall's own configuration (for example
   `/etc/nftables.conf`); loading it by hand is enough for the test, and `install.sh` keeps DNS on loopback after a
   reboot until it is loaded again.
5. Remove it: `sudo nft delete table inet homelab_adguard`.

`ingress.nft.in` is **NOT RUN**: the rules were written without a Lenovo to test on. The checklist proves them with TCP and
UDP lookups from the test device (answered), another tailnet device (refused) and the home network (refused).
Without the filter DNS stays on loopback; to go without it, at your own risk, set
`HOMELAB_ADGUARD_NO_INGRESS_FILTER=yes-the-owner-accepts-this` (the run then prints a warning).

Docker's direct routing must also be off. `install.sh` refuses to run if `/etc/docker/daemon.json` sets
`allow-direct-routing` true, if `dockerd` runs with `--allow-direct-routing`, or if the network has options that enable it.
There is no bypass for this one.

## Tailnet access rules (owner applies)

The first of two independent locks (the second is AdGuard's own `allowed_clients`): `tailnet-grants.example.hujson` is a
grant that lets the one test device reach the Lenovo on TCP and UDP 53 and nothing else, with tests. Back up the current
policy first; a grant only adds access, so if the policy still allows everything it changes nothing until you narrow it.
Nothing applies it for you.

## Client addresses: does AdGuard see the device's own address?

`allowed_clients` only works if AdGuard sees the device's real Tailscale address. Docker can rewrite a client's address
on the way into a container (a userland proxy, or masquerading), after which every client looks like the bridge gateway.
Then the allowlist refuses the device, or someone is tempted to allow the gateway or a whole subnet, which would let
everything through. **Never do that.** `--check-clients` reads AdGuard's query log (`work/data/querylog.json`, written to
disk about once a minute) after the device has made some lookups:

- **OK** (exit 0): queries from the device's own 100.x address and no other client. Writes `client-source-ok`.
- **NOT OK** (exit 1): any other address in the log. Writes `/etc/homelab-adguard/client-source-bad`, and from then on
  `install.sh` keeps DNS on loopback.
- **NOT YET** (exit 2): nothing from the device logged yet; look up some names, wait two minutes, run it again.

If NOT OK, the fix that keeps the restrictions: turn off Docker's userland proxy (`"userland-proxy": false` in
`/etc/docker/daemon.json`, then restart Docker; this is a global Docker setting that affects every container, so it is
yours to decide, and `install.sh` never edits it), after which Docker's own NAT rules preserve the source address for
traffic arriving on `tailscale0`. If that is not acceptable, the alternative is host networking for this one container
with AdGuard bound to the Tailscale address on a high port and port 53 redirected to it by a rule you review; that
needs a changed `compose.yml` and a reviewed change to the port checks. Remove `client-source-bad` after the fix, then
check again. Which fix works has **not** been verified here: it depends on the real Docker 29 on the Lenovo.

## Start at boot (owner installs the unit)

The container's restart policy is `no`, so Docker never starts it before Tailscale has its address. `boot.sh` waits (up to
five minutes) until Docker answers and `tailscale ip -4` returns the address recorded in `/etc/homelab-adguard/ts-ip`,
then starts the existing container; it creates and changes nothing. It does not touch Docker's start-up. To install:

1. Edit the `ExecStart=` path in `homelab-adguard.service` to where the repository is.
2. `sudo cp deploy/homelab/adguard/homelab-adguard.service /etc/systemd/system/` then `sudo systemctl daemon-reload`.
3. `sudo systemctl enable --now homelab-adguard.service` (starts now if it is not running).
4. Check: `systemctl status homelab-adguard.service`, `sudo docker ps`.

After `--stop`, the unit would start it again at the next boot; `sudo systemctl disable homelab-adguard.service` to stop
that. If Tailscale never comes up, the unit gives up and AdGuard stays stopped: the test device then has no DNS (see
"Put the test device back").

## Point one device at it

Only for the test device, and only after the install steps above. Use the Lenovo's Tailscale address (`<TS>`, from
`tailscale ip -4` on the Lenovo, a 100.x address). The device must be in your tailnet with Tailscale connected.

**iPhone or iPad (iOS):** Settings, Wi-Fi, the (i) beside the network you are on, **Configure DNS**, **Manual**, delete
the existing servers, add `<TS>`, Save. This setting is per Wi-Fi network; on mobile data it does not apply.

**Android:** Settings, Network and internet, **Private DNS** must be **Off** (or **Automatic**, which falls back) for
a plain DNS server to apply; then in Wi-Fi settings for the network, Advanced, IP settings **Static**, and set DNS 1
to `<TS>` (it asks for the other fields too: copy the current ones from the same screen).

**Windows:** Settings, Network and internet, your adapter, DNS server assignment **Edit**, **Manual**, IPv4 on, preferred
DNS `<TS>`, leave alternate empty, Save.

**macOS:** System Settings, Network, your connection, Details, DNS, remove the servers listed and add `<TS>`.

**Linux:** per connection in your network manager, set the DNS server to `<TS>` (not by editing `/etc/resolv.conf`).

Leave the alternate/secondary DNS **empty**. A second server would let the device quietly bypass the test.

Then check it works: on a computer, `nslookup example.com <TS>` (or `dig @<TS> example.com`) should answer, and `dig +tcp`
too. In the admin page (through the tunnel), **Query Log** should show the device's lookups, and **Settings, DNS
settings** should list the Quad9 and Cloudflare upstreams. If the device has no internet at all, go straight to "Put the
test device back".

## Put the test device back (one step)

On the test device, undo the one setting you changed: set **DNS back to Automatic** (iOS: Configure DNS, **Automatic**;
Android: IP settings **DHCP**; Windows: DNS server assignment **Automatic (DHCP)**; macOS: remove `<TS>` from DNS;
Linux: set the connection's DNS back to automatic). The device then uses the router's DNS again, as before. Nothing
else in the house, and nothing else about the device, was changed. Do this **before** stopping AdGuard
(`--stop`) or switching the Lenovo off: a device pointed at a resolver that is not answering has no working DNS.

If the device is already without internet and you cannot reach its settings, turn Wi-Fi off and on (or restart the
device) after setting DNS back to Automatic, or run `sudo systemctl start homelab-adguard.service` (or `sudo docker
start adguard-adguard-1`) on the Lenovo to bring AdGuard back.

## Stop, back up or roll back

`sudo deploy/homelab/adguard/install.sh --stop` stops the container and keeps it and its data volume
(`adguard_adguard-data`); it checks that it really stopped and says so, or says it did not. Put the device back first.
Running `install.sh` again starts it with the same data. Removing the data is a separate, deliberate step, not offered
here. To take it away entirely later (after putting the device back): `--stop`, disable the unit, then you may remove the
container, network and volume by hand once you are sure; nothing else depends on them. Remove its Serve address with
`sudo tailscale serve --https=4443 off`, the firewall table with `sudo nft delete table inet homelab_adguard`, and the
grant from the tailnet policy.

### Back up

The settings and the admin account are small; the query log is a record of what the device looked up, so keep the backup
as private as the data. Stop it first so nothing is mid-write, then use the same backup script as Mission Control:

1. `sudo deploy/homelab/adguard/install.sh --stop`. It prints the backup command for the volume in use.
2. `sudo MC_DATA_VOLUME=adguard_adguard-data deploy/volume-backup.sh ~/adguard-backups` (the printed command). The
   backup is checked (gzip and file count) and checksummed before it is kept; the folder is readable by root only.
3. `sudo deploy/homelab/adguard/install.sh`

### Restore

A restore goes into a NEW volume; the current one is never overwritten, so you can always go back to it.

1. `sudo deploy/homelab/adguard/install.sh --stop`
2. `sudo MC_DATA_VOLUME=adguard_adguard-data MC_RESTORE_OWNER=10060:10060 deploy/volume-restore.sh ~/adguard-backups/<backup>.tgz adguard_adguard-restored`
   (it checks the checksum, the archive and its paths first, and refuses a volume name already in use)
3. `sudo HOMELAB_ADGUARD_DATA_VOLUME=adguard_adguard-restored deploy/homelab/adguard/install.sh` moves AdGuard onto the
   restored copy and runs every check above. Before moving, it refuses a volume that does not exist, one with no
   `conf/AdGuardHome.yaml`, one that belongs to another Compose project, or one used by another container. Nothing
   changes when it refuses.
4. Open the admin page, sign in, and check the settings, the query log and the upstreams are there.

Once the checks pass, the volume in use is recorded in `/etc/homelab-adguard/data-volume`. To go back:
`sudo HOMELAB_ADGUARD_DATA_VOLUME=adguard_adguard-data deploy/homelab/adguard/install.sh`. **Rehearse it once**, right
after the first setup: back up, restore into `adguard_adguard-rehearsal`, move onto it, check, then go back. Remove the
rehearsal volume by hand later (`sudo docker volume rm adguard_adguard-rehearsal`) once you have seen it work.

## If a Serve address goes missing

`--serve` reads Tailscale Serve's setup as JSON, changes only the one address it publishes, and stops and names anything
that was there before and is gone afterwards. It withdraws only what it just published, and only if that is still exactly
what it published. It does not try to repair Tailscale itself. To put things back:

1. Look at what was there: `sudo cat /var/backups/homelab-adguard/tailscale-serve-before-<time>.json`, and what is there
   now: `tailscale serve status`.
2. Withdraw AdGuard's address: `sudo tailscale serve --https=4443 off`.
3. Re-add the missing one the way it was first published (for Mission Control: `sudo tailscale serve --bg http://127.0.0.1:8080`).
4. Check `tailscale serve status` matches the saved copy.

## Using it for the whole household later

A separate decision, needing your separate approval, in [HOUSEHOLD-ROLLOUT.md](HOUSEHOLD-ROLLOUT.md). Nothing in this
folder changes the router or DHCP. A note on a Tailscale exit node, a separate thing from DNS, is in
[EXIT-NODE.md](EXIT-NODE.md).

## Known limits

- Not run anywhere yet. Stand-in tests cover the script's decisions; they cannot prove the real kernel's, Docker's or
  AdGuard's behaviour: that the image's binary starts with every capability dropped (see "Why port 5353 inside" and the
  fallback), that the host's port 53 is bound to the address stated only, that `ingress.nft.in` blocks what it says,
  that AdGuard sees the device's real address, and that a real lookup is answered. The checklist finds out.
- The config patch relies on AdGuard's config having a top-level `dns:` section with the keys `upstream_dns`,
  `bootstrap_dns`, `upstream_dns_file`, `fallback_dns`, `allowed_clients` and `port`, as in AdGuard's source. It is tested on
  a labelled fixture, not a file written by a real AdGuard. If the section is not a plain block it refuses and changes nothing.
- The query-log check assumes `work/data/querylog.json` with an `"IP"` field per line, as in AdGuard's source; not
  confirmed against a real one.
- DNS over HTTPS and TLS hide lookups from the home network and the ISP; the resolver (Quad9, Cloudflare) still sees
  them. The bootstrap addresses are plain DNS but are used only to find those two resolvers' own addresses.
- The admin-account check reads AdGuard's own config file (a `users` entry). AdGuard's wizard writes it only when you
  finish it; the stand-ins use a fixture of that format.
- The query log and statistics keep AdGuard's defaults (a record of lookups, with retention in AdGuard's settings page);
  shorten or switch off the query log in **Settings, General settings** if you prefer.
- The root filesystem is not set read-only: whether AdGuard runs that way has not been verified.
