# AdGuard Home (isolated test, one device)

A DNS server on the Lenovo that blocks adverts and trackers, with **one** device of yours pointed at it over Tailscale
as a trial. The household's DNS, the router and Tailscale's own DNS settings are not touched.

**Status: prepared and tested here with stand-in commands, not yet installed.** Installing needs `sudo` on the
Lenovo, so only the owner can do it. Nothing in this folder has run against a real Docker, a real Tailscale or a real
AdGuard Home yet; the first real start is where the checks below are first seen working.

## What it is

| | |
|---|---|
| Image | `adguard/adguardhome:v1.0.1`, pinned by digest in `compose.yml` (the "latest" tag on Docker Hub on 7 December 2026; digest read from the Docker Hub registry the same day; upgrades are a reviewed change to that file) |
| Admin page | `http://127.0.0.1:3000` on the Lenovo, loopback only; on the tailnet at `https://<lenovo>:4443` after `--serve` (Mission Control has 443, Uptime Kuma 3443, Jellyfin 8920, n8n 5443) |
| DNS | port 53, TCP and UDP, published **only on the Lenovo's Tailscale address (100.x)**; never `0.0.0.0`, never the home-network address, never loopback |
| Network | its own Docker network, `adguard_adguard`; not host networking |
| User | `10060:10060`, an id that is no account on the Lenovo; every capability dropped except `NET_BIND_SERVICE`; `no-new-privileges`; no Docker socket; not privileged |
| Data | volume `adguard_adguard-data` (settings in `conf/`, query log, statistics and filter lists in `work/`) |
| Host folders | none mounted |
| Limits | 512 MB memory, 1 CPU, 256 processes, logs capped at 30 MB |
| Upstream DNS | encrypted only: DNS over HTTPS to Quad9, DNS over TLS to Cloudflare (`dns-seed.yaml`, for you to review) |
| Admin account | made by you in AdGuard's first-run wizard; nothing here sets or knows a password |

Why the DNS port is bound to the Tailscale address and not `0.0.0.0`: `systemd-resolved` on the Lenovo already holds
`127.0.0.53:53` (and `127.0.0.54:53`), so a wildcard bind would clash with it; and a wildcard bind would also answer the
home network. An explicit address does neither. `install.sh` finds it with `tailscale ip -4`, refuses anything outside
100.64.0.0/10, and after every start lists every listener on port 53 (IPv4 and IPv6, TCP and UDP): anything but the
Tailscale address and systemd-resolved's own stub, and it takes AdGuard down.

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
- publishes the admin page on the Lenovo's own loopback (port 3000), and DNS on the Lenovo's Tailscale address (port 53);
- writes three small records in `/etc/homelab-adguard/` (the volume name, the user id, the Tailscale address, and after
  `--apply-seed` the test device's address). None is a secret;
- with `--apply-seed`: edits AdGuard's own config inside its volume (encrypted upstreams, one allowed device);
- with `--serve`: adds one Tailscale Serve address, port 4443, for the admin page.

**Never changes:** the router, its DNS or DHCP settings; any other device's DNS; the tailnet's DNS settings in the
Tailscale admin console (MagicDNS, global nameservers, "override local DNS"); the Lenovo's own DNS (`systemd-resolved`
is left running and untouched, so the Lenovo itself resolves exactly as before); the firewall; Tailscale's own setup
beyond adding the one Serve address (never Funnel, never a reset of Serve; existing addresses are checked to still be
there); any container, network or volume it did not create; the Docker socket (never mounted).

## Before you start

1. Docker Engine 28.0 or newer (`sudo docker version --format '{{.Server.Version}}'`): older engines let the home
   network reach a port bound to 127.0.0.1, so `install.sh` refuses them.
2. Tailscale up on the Lenovo (`tailscale ip -4` prints a 100.x address). If a firewall such as ufw is on, it must let
   the test device reach port 53 on `tailscale0`; the script does not change the firewall.
3. Pick the **one test device** and find its Tailscale address (Tailscale app, or `tailscale ip -4` on a computer). It
   is the only device AdGuard will answer.
4. Read `dns-seed.yaml` and `compose.yml`.

## Install (owner, once)

1. Connect to the Lenovo with a tunnel for the first setup: `ssh -L 3000:127.0.0.1:3000 <lenovo>`.
2. From the repository folder there, run `sudo deploy/homelab/adguard/install.sh`. It starts AdGuard and verifies it.
   Nothing is published to the tailnet's web yet, and nothing uses it as DNS yet.
3. On the desktop, open `http://localhost:3000` (through the tunnel). Use the **first-run wizard** to make your admin
   account. **Leave the wizard's ports as they are** (admin page 3000, DNS 53): Docker publishes exactly those. Until
   the account exists, whoever reaches the page first could take AdGuard over, which is why it is only on loopback.
4. Run `sudo HOMELAB_ADGUARD_TEST_DEVICE=<the test device's 100.x address> deploy/homelab/adguard/install.sh --apply-seed`.
   It checks the account exists, stops AdGuard for a moment, writes the encrypted upstreams from `dns-seed.yaml` and
   limits AdGuard to answering that one device (plus its own loopback, for a self-test), keeps a copy of the config it
   replaced (`conf/AdGuardHome.yaml.before-seed-<time>` in the volume), starts it again and re-runs every check. If
   writing fails, the old settings stay and AdGuard is started again. Between the wizard and this step the wizard's own
   defaults apply and any tailnet device could ask it: do the two steps together.
5. Optional: `sudo deploy/homelab/adguard/install.sh --serve` publishes the admin page to your tailnet at
   `https://<lenovo>:4443` (refused until the account exists). Limit port 4443, and port 53, to your own devices in
   your tailnet access rules (grants).

`install.sh` without options:

1. refuses without `sudo`, on Docker older than 28, without a Tailscale address, if the user id is an account here, or
   if something other than systemd-resolved's stub already listens on port 53, or anything on 3000;
2. starts the pinned image, pulling it only if missing;
3. waits for the admin page, then checks Docker's published ports are exactly `127.0.0.1:3000` and
   `<Tailscale address>:53` (TCP and UDP), and that every listener on 53 and 3000 is as allowed, and takes AdGuard down
   if not (even an install that existed before);
4. checks its own network is shared with nothing, it is not privileged, only `NET_BIND_SERVICE` is added,
   `no-new-privileges` is on, no devices, the only mount is its data volume (so no Docker socket), it runs as its own
   user, the running image is the pinned digest, it restarts unless stopped, and its data is writable;
5. reports the admin account (none yet, or present). If AdGuard's config exists with **no user**, its admin page would
   have no login at all: the script stops AdGuard and says so;
6. when the account exists, reports whether upstreams are encrypted, who it answers, and tries one lookup from inside.
   A failed lookup is a warning (an upstream may be down), not a failed install.

It is safe to run again. If a check fails on a first install it removes only the container and network it created; the
data volume is always kept. After a reboot, Docker may start before Tailscale has its address and fail to start
AdGuard: run `sudo deploy/homelab/adguard/install.sh` again (the test device has no working DNS until then; see below).

## Point one device at it

Only for the test device, and only after step 4 above. Use the Lenovo's Tailscale address (`<TS>`, from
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

Then check it works: on a computer, `nslookup example.com <TS>` (or `dig @<TS> example.com`) should answer. In the
admin page (through the tunnel), **Query Log** should show the device's lookups, and **Settings, DNS settings** should
list the Quad9 and Cloudflare upstreams. Visit a site known to be on a block list and see it refused. If the device has
no internet at all, go straight to "Put the test device back".

If every lookup is refused, AdGuard may be seeing the device under another address (it only answers the one in
`allowed_clients`): look at the Query Log or `sudo docker logs adguard-adguard-1`, and re-run `--apply-seed` with the
address it shows.

## Put the test device back (one step)

On the test device, undo the one setting you changed: set **DNS back to Automatic** (iOS: Configure DNS, **Automatic**;
Android: IP settings **DHCP**; Windows: DNS server assignment **Automatic (DHCP)**; macOS: remove `<TS>` from DNS;
Linux: set the connection's DNS back to automatic). The device then uses the router's DNS again, as before. Nothing
else in the house, and nothing else about the device, was changed. Do this **before** stopping AdGuard
(`--stop`) or switching the Lenovo off: a device pointed at a resolver that is not answering has no working DNS.

If the device is already without internet and you cannot reach its settings, turn Wi-Fi off and on (or restart the
device) after setting DNS back to Automatic, or just run `sudo deploy/homelab/adguard/install.sh` on the Lenovo to bring
AdGuard back.

## Stop, back up or roll back

`sudo deploy/homelab/adguard/install.sh --stop` stops the container and keeps it and its data volume
(`adguard_adguard-data`). Put the device back first. Running `install.sh` again starts it with the same data. Removing
the data is a separate, deliberate step, not offered here. To take it away entirely later (after putting the device
back): `--stop`, then you may remove the container, network and volume by hand once you are sure; nothing else
depends on them. Remove its Serve address with `sudo tailscale serve --https=4443 off`.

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

`--serve` stops and names the address if one that was published before is gone afterwards. It does not try to repair
Tailscale itself. To put things back:

1. Look at what was there: `sudo cat /var/backups/homelab-adguard/tailscale-serve-before-<time>.json`, and what is there
   now: `tailscale serve status`.
2. Withdraw AdGuard's address: `sudo tailscale serve --https=4443 off`.
3. Re-add the missing one the way it was first published (for Mission Control: `sudo tailscale serve --bg http://127.0.0.1:8080`).
4. Check `tailscale serve status` matches the saved copy.

## Using it for the whole household later: router compatibility (assessment only; nothing here changes the router)

This trial deliberately avoids the router. Using AdGuard for every device would need, later:

1. **The router's DHCP server handing out the Lenovo's home-network address as the DNS server** (or the router's DNS
   forwarding pointed at it). Most home routers have a "DNS server" or "DHCP DNS" field. Some ISP routers do not let
   you change it at all, in which case the options are to turn off the router's DHCP and run DHCP elsewhere (AdGuard has a
   DHCP server, but that is a bigger change), or to change DNS per device. The router in this house has not been checked.
2. **A fixed home-network address for the Lenovo** (a DHCP reservation in the router), and AdGuard's DNS published on that
   address as well as the Tailscale one: this is a change to `compose.yml` and to the port checks here, which today
   refuse anything but the Tailscale address.
3. **Devices keep working with their own settings**: phones with "Private DNS" or "iCloud Private Relay", browsers
   with built-in DNS over HTTPS, and smart devices with hard-coded DNS bypass it, so some traffic would not be filtered.

Risks:

- **Single point of failure for the household's internet.** If the Lenovo is off, rebooting (after a reboot Docker can
  start before the network is ready), updating, or AdGuard crashes, every device that uses it loses name resolution,
  which looks like "the internet is down" for everyone. Mitigations, each needing a decision: a second DNS server handed
  out by the router (but then devices may use it at random and bypass filtering), or a router that falls back itself.
- **DHCP interactions.** Changing DHCP's DNS setting affects every device at its next lease renewal (often hours), and
  rolling back takes the same time to reach every device. If AdGuard's own DHCP server were ever turned on at the same
  time as the router's, two DHCP servers would fight and devices could lose their network: never run both.
- **Privacy.** Every household device's lookups would appear in the query log. Retention and who can see it would need
  deciding.
- **IPv6.** If the router advertises its own IPv6 DNS, devices may ignore the IPv4 setting.

**This needs your separate approval**, with a tested way back (the router's original DNS setting written down first),
a time when nobody is relying on the internet, and ideally the trial above running for a few weeks without problems.
Nothing in this folder does it, and `install.sh` never touches the router or DHCP.

A short note on a Tailscale exit node, which is a separate thing from DNS and is not part of this install, is in
[EXIT-NODE.md](EXIT-NODE.md).

## Known limits

- Not run anywhere yet. Stand-in tests cover the script's decisions; they cannot prove the real kernel's behaviour: that
  port 53 is bound to the Tailscale address only, that the image's binary starts with all capabilities dropped but
  `NET_BIND_SERVICE` under `no-new-privileges` (the binary carries a file capability and port 53 is also allowed by a
  sysctl; if the start fails with "operation not permitted", `install.sh` shows the logs and removes what it created; do
  not loosen it without a reviewed change), or that a real lookup is answered. `install.sh` checks each on the real
  machine and says so.
- The config patch relies on AdGuard's config having a top-level `dns:` section with the keys `upstream_dns`,
  `bootstrap_dns` and `allowed_clients`, as in v1.0.1's source. It is tested on a labelled fixture, not a file written by
  a real AdGuard. If the section is missing it refuses and changes nothing.
- DNS over HTTPS and TLS hide lookups from the home network and the ISP; the resolver (Quad9, Cloudflare) still sees
  them. The bootstrap addresses are plain DNS but are used only to find those two resolvers' own addresses.
- `allowed_clients` relies on AdGuard seeing the test device's real Tailscale address, which Docker keeps for traffic
  arriving on the Lenovo's Tailscale address. If it ever does not (everything refused), see "Point one device at it".
- The admin-account check reads AdGuard's own config file (a `users` entry). AdGuard's wizard writes it only when you
  finish it; the stand-ins use a fixture of that format.
- The query log and statistics keep AdGuard's defaults (a record of lookups, with retention in AdGuard's settings page);
  shorten or switch off the query log in **Settings, General settings** if you prefer.
- The root filesystem is not set read-only: whether AdGuard runs that way has not been verified.
