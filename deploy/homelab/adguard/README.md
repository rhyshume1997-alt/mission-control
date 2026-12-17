# AdGuard Home for named Tailscale devices

**Household DNS is off by default and on HOLD.** See [Household (LAN) mode](#household-lan-mode).
The existing installation and its instructions below are for Tailscale unless marked LAN.

Use [Adding a device](#adding-a-device) for one to eight devices. See [Named clients](NAMED-CLIENTS.md)
for migration and recovery. The scripts leave DNS choices to the owner.

**Status: prepared and tested here with stand-in commands, not yet installed.** It has also been run once for real on a Windows test PC's Docker Desktop, not on the Lenovo (see "Known limits"). Installing needs `sudo` on the
Lenovo, so only the owner can do it. Nothing in this folder has run on the Lenovo, and install scripts have not run against a real Docker, a real Tailscale, a real
firewall or a real AdGuard Home yet. [INTEGRATION-CHECKLIST.md](INTEGRATION-CHECKLIST.md) is the owner session that
finds that out, step by step, with the output to expect; every line in it is **NOT RUN** until you have done it.

Files: `install.sh` (the only script that changes things), `compose.yml` and `compose.dns.yml`, `dns-seed.yaml`,
`validate.sh` (the one pre-start validator) and `config-check.py` (its strict config reader), `tailnet-grants.example.hujson`
(access rules for you to apply), `boot.sh` and `homelab-adguard.service` (start at boot), `image/Dockerfile` and `compose.nocap.yml` (the rebuilt copy of the image that is run),
[INTEGRATION-CHECKLIST.md](INTEGRATION-CHECKLIST.md), [HOUSEHOLD-ROLLOUT.md](HOUSEHOLD-ROLLOUT.md) (a later, separate
decision) and [EXIT-NODE.md](EXIT-NODE.md).

## What it is

| | |
|---|---|
| Image | `adguard/adguardhome:v1.0.1`, pinned by digest in `compose.yml` (the "latest" tag on Docker Hub on 7 December 2026; digest read from the Docker Hub registry the same day; upgrades are a reviewed change to that file) |
| Admin page | `http://127.0.0.1:3010` on the Lenovo, loopback only; on the tailnet at `https://<lenovo>:4443` after `--serve` (Mission Control has 443, Uptime Kuma 3443, Jellyfin 8920, n8n 5443) |
| DNS | the host's port 53, TCP and UDP, onto AdGuard's **port 5353 inside the container** (unprivileged, so no capability is needed to bind it). It starts on **loopback only** (`127.0.0.1`) and moves to the Lenovo's Tailscale address (100.x) only after your Tailscale grant is confirmed and `--check-clients` has proved each device's own address is seen ("Design notes"). Never `0.0.0.0`, never the home-network address |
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

Why port 5353 inside: AdGuard binds port 53 as a normal user only because its binary carries a file capability
(`cap_net_bind_service`). Listening on 5353 means it needs no capability to bind; Docker publishes host port 53 onto it.

Why a rebuilt copy of the image: tried for real, that same file capability stops the stock program starting at all once every
capability is dropped (`operation not permitted`). `install.sh` therefore builds `homelab-adguard:v1.0.1-nocap` from
`image/Dockerfile`: the same pinned digest (recorded in the image's label), with the one binary rewritten as a plain file so it
has no file capability. Nothing is downloaded or installed to do that, and `install.sh` proves the copy starts as AdGuard's
user with every capability dropped before it uses it. (A `COPY` does not remove the capability; the build uses `cat`.)

Why a one-off setup container: AdGuard also refuses its very first launch unless it is root ("you must run it as
administrator"), and `no-new-privileges` stops a file capability helping. So the first-run wizard cannot run in the
hardened container. The first time (and only when `conf/AdGuardHome.yaml` does not exist) `install.sh` runs a **one-off
setup container** just for the wizard: root, every capability dropped except `DAC_OVERRIDE` (to write into the data volume),
container port 3000 published through host port 3010 on **127.0.0.1 only**, no DNS port published at all, its own network, bounded memory and processes. It is
removed the moment the wizard is done, and the hardened container (user 10060, no capabilities) is started from the settings
the wizard saved.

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
- publishes the admin page on the Lenovo's own loopback (3010 on this host), and DNS on loopback (port 53) and, later, on the
  Lenovo's Tailscale address (port 53);
- writes small records in `/etc/homelab-adguard/` (the volume name, the user id, the Tailscale address, the device list, a lock file, the config fragment it wrote, your grant confirmation, and the short-lived client-address
  evidence). None is a secret;
- with `--apply-seed`: edits AdGuard's own config inside its volume (encrypted upstreams, the listed devices);
- with `--serve`: adds one Tailscale Serve address, port 4443, for the admin page.

**Never changes:** the router, its DNS or DHCP settings; any other device's DNS; the tailnet's DNS settings in the
Tailscale admin console (MagicDNS, global nameservers, "override local DNS"); the Lenovo's own DNS (`systemd-resolved`
is left running and untouched); **the firewall** (no script adds, changes or removes rules. The LAN project requires separate owner action); **Docker's daemon settings**; **systemd units** (you install the one provided); Tailscale's policy
(you apply the example); Tailscale's own setup beyond adding the one Serve address (never Funnel, never a reset of Serve;
existing addresses are checked to still be there); any container, network or volume it did not create; the Docker
socket (never mounted).

## Before you start

1. Docker Engine 28.0 or newer (`sudo docker version --format '{{.Server.Version}}'`): older engines let the home
   network reach a port bound to 127.0.0.1, so `install.sh` refuses them.
2. Tailscale up on the Lenovo (`tailscale ip -4` prints a 100.x address).
3. Check each device's Tailscale IPv4 address against the owner inventory.
4. Read `dns-seed.yaml`, `compose.yml`, `validate.sh` and `tailnet-grants.example.hujson`.

## Admin port and recovery

These examples use **3010** on the Lenovo. Leave the application on host port 3000 alone. The default elsewhere remains **3000**. Choose `HOMELAB_ADGUARD_WEB_PORT` on the first installation only. Use decimal digits without leading zeros, 1024 to 65535 except 5353. A failed listener check or occupied port stops installation. Never free the port by stopping another service.

| Where | Lenovo example |
| --- | --- |
| Desktop SSH tunnel and browser | `ssh -L 3010:127.0.0.1:3010 <lenovo>` and `http://localhost:3010` |
| Wizard and normal Docker mapping | `127.0.0.1:3010:3000/tcp` |
| Inside AdGuard, including the health check | Web 3000, DNS 5353 |
| Optional Tailscale Serve | HTTPS 4443 to `http://127.0.0.1:3010` after setup |

The installer records the choice in `/etc/homelab-adguard/web-port` before creating containers. Keep this file with the host state, separately from the Docker volume. Later commands, including restore and seed rollback, reuse it. The boot unit reads it through `boot.sh` under the same lock. Older installations with no record use 3000 and must match the saved Docker mapping. Substitute that port in both ends of the tunnel and the browser address for those installations.

If validation fails, keep AdGuard stopped and restore client DNS. Compare the saved number, the original backup and the AdGuard container's published ports. Restore the original record from a verified backup if lost. Run `sudo deploy/homelab/adguard/install.sh --validate` before restarting an existing installation. Never delete the record to change the port, force a Docker start or change a different app. A conflicting environment setting is refused. Use the installer for all starts so Compose receives the validated value. Emergency stop remains available even if state is damaged.

## Install (owner, once)

The full session with the expected output of every step is [INTEGRATION-CHECKLIST.md](INTEGRATION-CHECKLIST.md). In short:

1. Connect with a tunnel: `ssh -L 3010:127.0.0.1:3010 <lenovo>`.
2. `sudo HOMELAB_ADGUARD_WEB_PORT=3010 deploy/homelab/adguard/install.sh`. In plain English, on a first run it does this, in order:
   1. builds the rebuilt copy of the image and checks it starts with no capabilities (nothing is downloaded);
   2. creates AdGuard's own network, volume and (not yet started) container, and hands the volume to user 10060;
   3. because there is no `conf/AdGuardHome.yaml` yet, starts the **one-off setup container** (above) with the wizard on
      `127.0.0.1:3010` only, and **waits** (up to 30 minutes) while you do step 3 below;
   4. when the admin account exists and the ports are right, stops and removes the setup container, hands the saved
      settings to user 10060, and starts the hardened container with the admin page and DNS on **loopback only**;
   5. verifies it (ports, user, capabilities, mounts, image). Nothing is published to the tailnet, and nothing uses it as DNS.

   Run it again later and it **skips the wizard** (the settings file exists), checks, and starts as before.
3. While step 2.3 waits, on the desktop open `http://localhost:3010` through the tunnel and use the **first-run wizard** to
   make your admin account. **Set the ports explicitly: web interface port 3000 and DNS server port 5353** (the wizard's own
   default for the web page is 80, which Docker does not publish, and a page that cannot be reached after the wizard has no
   way back). Listen on all interfaces *inside* the container (the wizard's default): only the port Docker publishes is
   reachable, and that is loopback. If you set other ports, `install.sh` removes the setup container and tells you to run
   it again. Afterwards check the login page still loads through the tunnel.

   **How to undo or start over:** if you close the wizard unfinished or the wait runs out, `install.sh` removes the setup
   container itself and keeps the (empty) data volume; run it again. To go back to nothing: `sudo docker rm -f
   adguard-setup-oneoff adguard-adguard-1`, then `sudo docker network rm adguard_adguard`, and, only if you want the
   settings gone too, `sudo docker volume rm adguard_adguard-data` (that deletes the admin account and every setting;
   back it up first, see "Back up"). Removing the container and the volume never touches the router, DHCP, Tailscale or
   this machine's own DNS.
4. Follow [Adding a device](#adding-a-device) below. Leave Override off during the checks.
5. Optional: `sudo deploy/homelab/adguard/install.sh --serve` publishes the admin page to your tailnet at
   `https://<lenovo>:4443` (refused until the account exists). Limit port 4443 to your own devices.
6. Install the unit ("Start at boot") so it comes back after a restart.

What `install.sh` does and refuses, in order:

1. refuses without `sudo`, on Docker older than 28, without a Tailscale address, if the user id is an account here, if
   another run holds the lock, if a container or network of the same name is not its own (no `homelab.owner` label), if
   something other than systemd-resolved's stub already listens on port 53, or a different service on the selected admin port;
2. **before anything starts**, reads AdGuard's config through a read-only helper and parses it with `config-check.py`: a
   config with **no admin user** (an admin page with no login), one it cannot read or fully understand, or one whose ports
   are not 3000 and 5353 is refused, and a container
   already running with it is stopped (and checked to have stopped). Only a genuinely fresh first run (no config) may
   start without an account, and only if Tailscale Serve's setup was read and parsed and explicitly shows nothing proxying to
   `127.0.0.1:3010` (an unreadable answer is a refusal);
3. starts the pinned image, pulling it only if missing, with each of TCP 53, UDP 53 and TCP 3010 probed on its own (a
   failed probe stops the run; it is never read as "nothing listening");
4. checks Docker's published ports are exactly `127.0.0.1:3010` and `<bind>:53` (TCP and UDP, onto 5353) and takes
   AdGuard down if not (even an install that existed before);
5. checks its own network (carrying the owner label) is shared with nothing, it is not privileged, nothing is added, no
   sysctls, `no-new-privileges` is on, no devices, the only mount is its data volume (so no Docker socket), it runs as
   its own user, the running image is the pinned digest, its restart policy is `no`, and its data is writable;
6. reports the admin account and, once it exists, whether upstreams are encrypted, who it answers, and a self-test lookup
   from inside (a warning if it fails, not a failed install).

It is safe to run again. If a check fails on a first install it removes only the container and network **it created**
(by id; never the data volume, never a project-wide `down`). An interrupt (Ctrl-C, a dropped SSH session) runs the same
cleanup, and every state it can leave is private: the admin page and DNS are on loopback until every check has passed.
Cleanup acts only on ids it recorded: a container this run started or replaced is stopped (and checked) after a failure,
and a container it stopped to change the settings is started again only if the shared validator passes.

## Adding a device

Finish the wizard first. Run these commands from the repository folder on the Lenovo.
Keep a separate way into the Tailscale admin console. Save the old policy, DNS settings and host state.
Turn **Override** off and put existing clients back on their usual DNS before changing the list.

1. **Add the device.** Run `sudoedit /etc/homelab-adguard/devices.list`. For the first list, copy the lines
   from [devices.list.example](devices.list.example) after checking each address. Keep one name, one space
   and one Tailscale IPv4 address per line. Use one to eight lines. Start names with a lower-case letter,
   then use lower-case letters, digits or hyphens, up to 32 characters in total. No blank lines, comments,
   repeated names or addresses, subnets, gateway or Lenovo address.
   Run `sudo deploy/homelab/adguard/install.sh --apply-seed`. This stops AdGuard, saves
   `conf/AdGuardHome.yaml.before-seed-<time>` in the volume and writes the reviewed DNS settings.
   It checks the result and restores the old file if the check fails. Check DNS is on loopback only.
2. **Apply the grant by hand.** In Tailscale Access controls, edit the [example](tailnet-grants.example.hujson)
   to match the list exactly. Keep just the Lenovo as destination and only TCP and UDP port 53.
   Keep the existing desktop SSH rule. Merge the DNS grant and its tests into your policy.
   Remove any overlapping broad DNS access. Run the
   [access checks](#tailnet-access-rules-owner-applies) for every listed device and one excluded device.
3. **Record the check.** Run `sudo deploy/homelab/adguard/install.sh --confirm-grant`.
   Changing a name, address, order or the Lenovo address means you must confirm again.
4. **Check each device in turn.** Run each command below on the Lenovo. When it prints a lookup,
   run that lookup only on the named device. A missing website is expected for this made-up name.
   Wait for OK before moving on. Use your own names if your list differs.

   ```sh
   sudo deploy/homelab/adguard/install.sh --check-clients rhysdesktop
   sudo deploy/homelab/adguard/install.sh --check-clients iphone
   sudo deploy/homelab/adguard/install.sh --check-clients galaxy-tab
   ```

5. **Check before switching on.** Run `sudo deploy/homelab/adguard/install.sh --validate`.
   Continue only if it says **OK** with **tailnet bindings**. Check normal lookups over UDP and TCP
   on each device and check the Lenovo still has independent DNS. Every device accepting Tailscale DNS
   must be listed and tested. If another device would use it, leave Override off or opt that device out first.
   In Tailscale DNS, add the Lenovo address (`100.78.237.15` in the example) as a global nameserver,
   then turn on **Override**. Check ordinary browsing on each device.
6. **Roll back by turning Override off.** Restore the previous nameservers and device DNS settings.
   Check ordinary lookups work again before stopping AdGuard.

## Design notes

The Tailscale instance has no custom firewall. An earlier draft shipped an nftables ingress table, `--print-ingress`, `--check-ingress` and a waiver
variable. They were dropped: the check was a substring match, the rules could drop reply traffic, and a rule set written
without a Lenovo to test on is a risk of its own. What stands instead:

1. **Your Tailscale grant** (first lock). Only the listed devices may reach the Lenovo on port 53 (TCP and UDP).
   `tailnet-grants.example.hujson`. This is the outer boundary, and only you can apply it. `--confirm-grant` records that you
   did; the script cannot see your policy, so the record is your statement, and the checklist makes you prove it first.
2. **AdGuard's `allowed_clients`** (second lock, independent): exactly the listed addresses plus `127.0.0.1` and `::1`, no
   subnets, no duplicates. Checked by the typed reader on the real config at every start.
3. **Docker's direct-routing protection** (third layer). A bind address is not a firewall: with IP forwarding on, a port
   published to one host address can be reached by a host that routes to it, unless Docker's direct-routing protection is
   on (Engine 28 and later: it is, by default). The validator resolves the *running* daemon's real settings (the process
   arguments, `--config-file` if given, else `/etc/docker/daemon.json`, and the network's options) and **fails closed**: no
   daemon process found, an unreadable settings file, a failed network listing or inspection, `--allow-direct-routing`,
   `allow-direct-routing: true`, `trusted_host_interfaces` or an unprotected gateway mode all refuse.

**One validator** (`validate.sh`), used by `install.sh`, `--serve`, the rollback after a failed `--apply-seed`, `boot.sh` and
the unit. It decides whether the container may start as it is, and fails closed. It checks: the exact saved port bindings
equal loopback, or equal exactly the current Tailscale address; the typed config is the reviewed one; direct routing is
protected; the restart policy is `no`; and, for a Tailscale binding, your confirmed grant and valid, unexpired client-source
evidence for the current container, volume and every named device and address. Anything else leaves DNS on loopback or the container
stopped. There is no waiver. `sudo deploy/homelab/adguard/install.sh --validate` runs it read-only.

**Config reader.** `config-check.py` (Python 3 standard library only, run with `python3 -I`) parses AdGuard's YAML properly
enough to be exact: quoted keys, `[]`, quoted and empty values, a duplicate key anywhere is an error, and flow style, anchors,
aliases, tags, block scalars and tabs are refused rather than guessed at. It checks encrypted upstreams only, no
`upstream_dns_file`, no `fallback_dns`, plain IPv4 bootstrap, `allowed_clients`, and **rejects any persistent client with its
own `upstreams`** (a per-client override would bypass the reviewed list). The same reader is used to read the seed back.
Risk: a real AdGuard config may contain a construct the strict reader refuses; it then fails closed and says why (the
checklist finds out on the Lenovo).

**Client source** uses a correlated probe for each name. The only temporary publication is during
`--check-clients NAME`, after the grant, typed config and direct-routing checks. Both locks restrict access
to the list. Only the named device can pass its challenge. The installer records the random nonce, name,
client address, Lenovo address, container ID, volume and time in `client-source-NAME.json` for seven days.
A partial log line cannot prove a lookup. Between successful checks the container stays stopped until
every device passes. Switching bindings would recreate it and invalidate all the earlier checks.
A failed probe removes that device's proof and returns DNS to loopback. Repeat all checks after recreation.
Renew before seven days. Expiry is checked at validation and start. It does not stop a running service on a timer.
Boot refuses an incomplete set. A normal install returns to loopback and names missing or expired devices.

**Serve.** `--serve` is refused unless the shared gate passes. Tailscale's command can change a whole HTTPS port but not one
exact handler with a precondition, so nothing is ever rolled back by port: if the result is not what was expected (Funnel on,
the setup is not before-plus-exactly-the-new-address, publishing failed), the entry is left in place, the conflict is
reported and the script stops. The saved copy of the earlier setup is in `/var/backups/homelab-adguard/`.

**Boot.** `boot.sh` runs through `/bin/bash`, has mode 100755, takes the same lock as `install.sh`, and starts or stops the
container by its verified id and ownership label.

## Docker's direct routing

(see Design notes, third layer). There is no bypass for it.

## Tailnet access rules (owner applies)

The first of the independent controls (the second is AdGuard's own `allowed_clients`): `tailnet-grants.example.hujson` is a
grant that lets only the listed devices reach the Lenovo on TCP and UDP 53 and nothing else, with tests. Back up the current
policy first; a grant only adds access, so if the policy still allows everything it changes nothing until you narrow it.
Nothing applies it for you.

Keep the existing rule that lets **rhysdesktop** reach the Lenovo over SSH on TCP 22.
The example adds DNS access only. Leave the SSH rule separate. Set the example's
`100.64.0.42` to the address of a real **excluded** device in both denial tests.
Check the policy tests pass for TCP 53 and UDP 53 separately for every allowed and excluded device.

**If all your personal devices are listed**, add a temporary or ephemeral node to the tailnet.
Keep it out of both `devices.list` and the grant. Check it is online and has no other rule allowing DNS.
Use its own Tailscale address for the two denial tests and run the live checks from it.
Remove the temporary node afterwards. If you cannot get an excluded device, leave Override off
and do not confirm the grant. Never skip this check.

**Prove it before DNS is published.** While DNS is on loopback, run both `nc -vz <TS> 53` (TCP)
and `dig +notcp +ignore +tries=1 +time=3 @<TS> example.com` (UDP) from each listed device and
the unauthorised device. Expect **connection refused** from the listed devices and a **timeout**
on both checks from the excluded one. If the results differ, stop and check the policy before
running `--confirm-grant`.

## Client addresses: does AdGuard see the device's own address?

`allowed_clients` only works if AdGuard sees the device's real Tailscale address. Docker can rewrite a client's address
on the way into a container (a userland proxy, or masquerading), after which every client looks like the bridge gateway.
Then the allowlist refuses the device, or someone is tempted to allow the gateway or a whole subnet, which would let
everything through. **Never do that.** The check is a correlated probe ("Design notes"):

1. `sudo deploy/homelab/adguard/install.sh --check-clients NAME` (after `--confirm-grant`).
2. It prints a name such as `<nonce>.adguard-check.invalid` and the command to run on the test device:
   `nslookup <nonce>.adguard-check.invalid <TS>`. (The name does not exist; AdGuard logs the query either way.)
3. It waits up to five minutes for the lookup. Even if the right address appears straight away,
   it stops AdGuard to write any remaining queries to disk. It checks for a clean exit and reads
   the full query log, including rotated files. An incomplete or unreadable record fails the check.
   If Docker cannot confirm the stop, DNS may still be available. Keep Override off, check the
   container and port 53, and resolve the warning before you try again.
   - **OK** (exit 0): the query came from the device's own 100.x address and from no other. Evidence is stored.
   - **NOT OK** (exit 1): that query was logged from another address. DNS goes back on loopback and that proof is removed.
   - **NOT YET** (exit 1): the name was not found, so nothing is proven; DNS goes back on loopback. Try again.

If NOT OK, the fix that keeps the restrictions: turn off Docker's userland proxy (`"userland-proxy": false` in
`/etc/docker/daemon.json`, then restart Docker; this is a global Docker setting that affects every container, so it is
yours to decide, and `install.sh` never edits it), after which Docker's own NAT rules preserve the source address for
traffic arriving on `tailscale0`. If that is not acceptable, the alternative is host networking for this one container
with AdGuard bound to the Tailscale address on a high port and port 53 redirected to it by a rule you review; that
needs a changed `compose.yml` and a reviewed change to the port checks. Then run `--check-clients` again. Which fix works
has **not** been verified here: it depends on the real Docker 29 on the Lenovo.

## Start at boot (owner installs the unit)

The container's restart policy is `no`, so Docker never starts it before Tailscale has its address. `boot.sh` waits (up to
five minutes) until Docker answers and `tailscale ip -4` returns the address recorded in `/etc/homelab-adguard/ts-ip`,
then runs the shared validator and starts the existing container by id only if it passes (otherwise it stays stopped and
says why); it creates and changes nothing. It does not touch Docker's start-up. To install:

1. Edit the `ExecStart=` and `ExecStop=` paths in `homelab-adguard.service` to where the repository is.
2. `sudo cp deploy/homelab/adguard/homelab-adguard.service /etc/systemd/system/` then `sudo systemctl daemon-reload`.
3. `sudo systemctl enable --now homelab-adguard.service` (starts now if it is not running).
4. Check: `systemctl status homelab-adguard.service`, `sudo docker ps`.

The unit runs `boot.sh` through `/bin/bash` and stops through `boot.sh --stop`. After `--stop`, the unit would start it again at the next boot; `sudo systemctl disable homelab-adguard.service` to stop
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
device) after setting DNS back to Automatic, or run `sudo systemctl start homelab-adguard.service` (after validation) on the Lenovo to bring AdGuard back.

## Stop, back up or roll back

`sudo deploy/homelab/adguard/install.sh --stop` stops the container and keeps it and its data volume
(`adguard_adguard-data`); it checks that it really stopped and says so, or says it did not. Put the device back first.
Running `install.sh` again starts it with the same data. Removing the data is a separate, deliberate step, not offered
here. To take it away entirely later (after putting the device back): `--stop`, disable the unit, then you may remove the
container, network and volume by hand once you are sure; nothing else depends on them. Remove its Serve address with
`sudo tailscale serve --https=4443 off`, and the grant from the tailnet policy.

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
that was there before and is gone afterwards. It does **not** undo anything by port: if the result is not what it expected, the
entry is left in place and reported. It does not try to repair Tailscale itself. To put things back:

1. Look at what was there: `sudo cat /var/backups/homelab-adguard/tailscale-serve-before-<time>.json`, and what is there
   now: `tailscale serve status`.
2. Withdraw AdGuard's address: `sudo tailscale serve --https=4443 off`.
3. Re-add the missing one the way it was first published (for Mission Control: `sudo tailscale serve --bg http://127.0.0.1:8080`).
4. Check `tailscale serve status` matches the saved copy.

## Household (LAN) mode

**OFF by default. HOLD for owner review. All live checks are NOT RUN.** There are two independent
copies of AdGuard. The original serves the three named devices on Tailscale. Its admin page stays at
`127.0.0.1:3010` on the Lenovo. The second copy answers household DNS on one reserved IPv4 address
only, on TCP and UDP 53. It has **no published admin page**. Neither copy trusts the other's clients.
Never run AdGuard DHCP. Leave address allocation with the Zyxel.

**New trust model for review.** The LAN copy trusts one approved home network after a real device
proves its source address. That proof does not expire every week. It records the Wi-Fi interface, its
current and hardware MACs, address, subnet, router address and router MAC. Version 2 also checks
the container, image, volume generation, DNS and filtering settings, bindings and firewall file.
After any restore or replacement, follow the [commissioning steps](LAN-REVIEW.md#restarts-and-restores). A confirmed identity change blocks publication and the LAN supervisor removes the old proof. Review any change
and commission again. An ordinary restart with the same identity needs no new proof. The existing
Tailscale grant and seven-day proofs still apply only to the original copy. The optional hourly reminder
and the existing validation and boot checks warn in the final 48 hours. Neither the reminder nor LAN
recovery renews those proofs. The two projects have separate containers, volumes, settings, locks and
boot paths. Restarting one cannot flush the other's query log. Changes to filters do not sync.

### Before the router changes

1. Agree a permanent **Wi-Fi** plan. Reserve `192.168.1.210` on the Zyxel for the stable MAC of
   `wlp2s0`. Today's DHCP lease alone is not a reservation. Compare the reservation, live lease, MAC
   and address after a renewal and restart. Record the router MAC too. Check signal, mains power,
   lid and sleep behaviour, automatic reconnection and recovery after a power cut. Rehearse an outage,
   choose who can restore DNS and agree how long an outage is acceptable. Ethernet is optional.
   No script changes Wi-Fi, drivers, power settings or routes.
2. Decide who may see lookups, how long logs, statistics and backups may be kept and when to delete them.
   Agree the filters and test a private backup and restore for each volume.
3. Follow the [separate host and commissioning review](LAN-REVIEW.md) from the local console.
   Prove the Lenovo can resolve names with AdGuard off. Check the firewall and guest isolation before
   trusting the new service. Changing the router before these checks could leave the whole house offline.
4. Complete the tests below in a booked maintenance window, with the original settings to hand.
   Keep Tailscale DNS and the host's independent upstreams unchanged.

### Zyxel EX3301-T0 and the IPv6 gate

Save screenshots of IPv4 DNS Proxy, DHCP leases, IPv6 SLAAC, RA and DHCPv6 DNS Proxy settings.
Keep IPv6 connectivity. Check whether this firmware can stop **both** router advertisements (RA)
and DHCPv6 offering an unfiltered DNS server, including the router at `fe80::1`. Verify this on
renewed clients. Do not turn off IPv6, advertise the Lenovo's global IPv6 address or add a public fallback.
If the Zyxel cannot do this, **HOLD**. IPv4 DNS must answer both A and AAAA queries and no unintended
IPv6 DNS listener may exist. Check client Private DNS, browsers and Private Relay for bypasses too.

Only after approval and the preflight checks, change the main LAN IPv4 DNS setting from **DNS Proxy**
to **Static**. Enter just the confirmed Lenovo address. Leave the secondary blank. Keep the router's
DHCP server on. Confirm a fresh lease actually gives clients the Lenovo address. A compulsory second
server or continued proxy advertisement is a reason to stop.

### Household test plan — all ten NOT RUN

| Check | What must happen |
| --- | --- |
| 1. Two LAN devices | Both resolve ordinary names and block a known advertising domain over TCP and UDP. Confirm the matching filter rule in the LAN query log. The log shows two different client IPs. |
| 2. Device without Tailscale | A fresh Wi-Fi client uses the Lenovo without an app or manual DNS setting. |
| 3. Guest network | From each External Guest SSID, direct TCP and UDP queries to the Lenovo time out. Check guest internet still works. A label is no proof. |
| 4. Lenovo reboot | Wi-Fi reconnects with the same reservation. LAN DNS recovers even with Tailscale unavailable. Check independent host DNS. |
| 5. Router restart | The same router MAC, reservation and guard return. Ordinary browsing and filtering recover automatically. |
| 6. DHCP renewal | Renew a lease and reconnect a sleeping device. Only the reserved DNS server appears. |
| 7. IPv6 bypass | Check RA and DHCPv6 on clients, A and AAAA over IPv4, IPv6 browsing and refusal at the global IPv6 address. |
| 8. AdGuard stopped | During an agreed isolated test, verify the host still resolves, a test client has no silent fallback and LAN queries resume after a validated start. |
| 9. Router rollback | Restore the saved settings, renew clients and verify names work without the Lenovo. |
| 10. Interface and lifecycle isolation | Run the [real exposure checks](LAN-REVIEW.md#real-network-checks). Renew a Tailscale proof while a LAN client keeps resolving. |

### Rollback

Put **DNS Proxy** back and restore the saved IPv6 settings. Leave LAN AdGuard running for the full
**one-day lease** or restart and renew every device, including sleeping clients. Confirm they have all
moved off the Lenovo before using `sudo deploy/homelab/adguard/install.sh --stop-lan`.
Then follow the separate guard and host rollback. Leave the Tailscale service alone.
See [rollout stages](HOUSEHOLD-ROLLOUT.md).

## Known limits

- **Run for real once, on 10 December 2026, on a Windows test PC (Docker Desktop 29.10.1), not on the Lenovo, with DNS on 127.0.0.1 port 15353 only and nothing changed on that PC's or the network's DNS.** The exact Docker commands of the flow were run by hand (`install.sh` itself needs Linux, sudo and Tailscale). The pinned image (`adguard/adguardhome:v1.0.1@sha256:53ab56791bd418ba6675f8a57ff48e4c24333cfe01dd522af9373d33527ce54d`) does **not** start with every capability dropped (`exec ...: operation not permitted`); the rebuilt copy (`image/Dockerfile`, which removes the binary's file capability with `cat`; a `COPY` kept it) does, as user 10060 with nothing. The one-off setup container (root, only `DAC_OVERRIDE`, port 3000 on 127.0.0.1 only, nothing else published) ran the first-run wizard, which needs `/data/conf` and `/data/work` to exist first; the wizard finished through its API with a generated test login and DNS port 5353; the setup container was stopped and removed; the volume was handed to 10060; and the hardened container (10060, every capability dropped, none added, `no-new-privileges`, restart `no`) started from the saved settings and went healthy. The real saved settings read as `ready` with web port 3000 and DNS port 5353 under `config-check.py`, and an empty volume reads as `__NO_CONFIG__`, so a second run skips the wizard. Then, through the admin API: a plain upstream (9.9.9.9) resolved example.com through AdGuard, the user rule `||blocked.mc-test.example^` made that name answer 0.0.0.0, the API answered 401 without a login, and after restarting the container the rule and the account were still there. Everything was removed afterwards. **Not run:** `install.sh` end to end, `validate.sh`, `boot.sh` and the systemd unit, Tailscale and its grants, the client-address check, and the encrypted upstreams: that PC's antivirus (Norton Web/Mail Shield) re-signs TLS, including DNS over TLS on port 853, so every encrypted upstream failed with `certificate signed by unknown authority`. Do not read that as a fault in `dns-seed.yaml`; it needs trying on the Lenovo.
- Stand-in tests cover the script's decisions; they cannot prove the real kernel's behaviour, that the host's port 53 is bound to the address stated only, that your Tailscale grant blocks other devices, or that AdGuard sees the device's real address. The checklist finds out.
- `config-check.py` is a strict reader written for AdGuard's block-style config; a real config using a construct it refuses
  (flow style, anchors) is refused, not guessed at. Not confirmed against a real AdGuard config.
- The seed patch (`seed-patch.awk`) relies on AdGuard's config having a top-level `dns:` section with the keys `upstream_dns`,
  `bootstrap_dns`, `upstream_dns_file`, `fallback_dns`, `allowed_clients` and `port`, as in AdGuard's source. It is tested on
  a labelled fixture, not a file written by a real AdGuard. If the section is not a plain block it refuses and changes nothing.
- The client-source probe assumes `work/data/querylog.json`, one JSON object per line with `"IP"` and `"QH"` fields, as in
  AdGuard's source; not confirmed against a real one.
- Your grant confirmation is your statement; the script cannot read the tailnet policy.
- The Tailscale project has no custom ingress filter by design ("Design notes"); the grant, `allowed_clients`
  and Docker's direct-routing protection are the controls.
- DNS over HTTPS and TLS hide lookups from the home network and the ISP; the resolver (Quad9, Cloudflare) still sees
  them. The bootstrap addresses are plain DNS but are used only to find those two resolvers' own addresses.
- The admin-account check reads AdGuard's own config file (a `users` entry). AdGuard's wizard writes it only when you
  finish it; the stand-ins use a fixture of that format.
- The query log and statistics keep AdGuard's defaults (a record of lookups, with retention in AdGuard's settings page);
  shorten or switch off the query log in **Settings, General settings** if you prefer.
- The root filesystem is not set read-only: whether AdGuard runs that way has not been verified.
