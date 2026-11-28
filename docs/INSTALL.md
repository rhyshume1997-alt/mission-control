# Installation

## Lenovo IdeaPad 3

Use Ubuntu Server 24.04 LTS on the i5-1235U, 8 GB RAM, and 256 GB SSD. Back up
the Lenovo before changing its OS. Install security updates, Docker Engine and
the Compose v2 plugin from Docker's official Ubuntu repository, and Tailscale
from its official Ubuntu instructions. Keep the laptop on AC power and confirm
that closing the lid and rebooting leave the service running. Reserve disk space
for Docker layers and encrypted off-host backups.

Use a trusted checkout of the reviewed commit. Docker access is root-equivalent.
Run the Compose commands as a host administrator. Keep the checkout separate
from the application volume.

### Private HTTPS

In your tailnet, enable MagicDNS and HTTPS certificates. Enrol the Lenovo and
your client devices. Grant TCP 443 on the Lenovo only to the identities or
devices that should use the dashboard. Check existing broad grants as well,
since Tailscale grants are additive. For example, if you use a tagged server
and explicitly manage the user's group membership, the grant could be:

```json
{
  "grants": [
    {"src":["group:mission-control-users"],"dst":["tag:mission-control"],"ip":["tcp:443"]}
  ]
}
```

Define the group and tag ownership in your policy before applying the fragment.
Keep Funnel disabled. The machine name can appear in public certificate
transparency logs, so pick a neutral name. Run on the Lenovo:

```sh
sudo tailscale serve --bg http://127.0.0.1:8080
tailscale serve status
```

Copy the exact browser origin from Serve, without a trailing slash. The
application validates browser mutation origins and sets Secure cookies using
this value. The Compose port is bound to IPv4 loopback. Leave router port
forwarding off. Check access from an allowed tailnet device and rejection from
an unapproved device or a device disconnected from Tailscale. Keep application
passwords in use alongside tailnet access.

### Bootstrap and start

As a host administrator, create a protected password file outside the checkout.
The bootstrap file is mounted only during initial setup. The parent directory
must be accessible to the Docker daemon. This example uses a root shell.

```bash
install -d -m 0700 /etc/mission-control
read -rsp 'New operator password: ' mc_password
printf '\n'
(umask 077; printf '%s\n' "$mc_password" > /etc/mission-control/operator-password)
unset mc_password
chown 1000:1000 /etc/mission-control/operator-password
chmod 0400 /etc/mission-control/operator-password
export MC_OPERATOR_SECRET_PATH=/etc/mission-control/operator-password
export MC_OPERATOR_EMAIL=operator@localhost
export MC_PUBLIC_ORIGIN=https://your-lenovo.your-tailnet.ts.net
./deploy/install-host.sh
unset MC_OPERATOR_SECRET_PATH
```

Use a unique password of 10–200 characters and store it in your password manager.
The script waits for the operator to be created, then recreates the container
with the same volume and without the password mount. Remove the bootstrap file
after confirming sign-in. Preserve the exact origin in your operator's
deployment environment for future upgrades. The UI shares one profile. Keep
the operator role on a personal browser and use a viewer account on a shared
wall display.

```sh
docker compose -f deploy/docker-compose.yml ps
curl --fail http://127.0.0.1:8080/api/v1/health
```

The service uses the named `mission-data` volume and UID 1000. Preserve the
volume during upgrades and reinstallations. An existing root-owned volume
must be taken offline and backed up before correcting its ownership. Check
post-reboot health, restart count, free disk space and resource use with
`docker stats --no-stream` and `df -h`. Create and verify an encrypted backup
before each upgrade. See [recovery](SECURITY.md).

## Lenovo collector

Issue an Ubuntu token under Fleet. Copy `collectors/collector.json.example`
to a private file outside the checkout, replace its origin and token, and
match the server's interval. Then run:

```sh
sudo ./deploy/install-ubuntu-collector.sh /path/to/private/collector.json
sudo systemctl status mission-collector.service
sudo journalctl -u mission-collector.service -n 30 --no-pager
```

The installer uses a restricted service account. Leave it out of the Docker
group. A refused Docker query reports unavailable. Compare CPU, memory, disk,
uptime, and available thermal readings with the Lenovo locally. Stop the
service for three configured intervals and check the disconnected status.
The last sample becomes stale at ten minutes. Start the service again and
confirm recovery.

## Windows 11 desktop and RTX 5080

Install Python 3.11 or later and a current NVIDIA driver. Confirm `python
--version` and `nvidia-smi` from your normal Windows account. Enrol that account's
device in the tailnet. Issue a separate Windows token in Fleet and fill in a
private copy of the collector configuration. Run PowerShell from the checkout:

```powershell
.\deploy\install-windows-collector.ps1 -ConfigPath "$env:LOCALAPPDATA\collector.json"
Get-ScheduledTask -TaskName "Mission Control Collector"
```

The script installs the files under the current user's LocalAppData, restricts
the config ACL, verifies a single post, then registers a limited task at user
logon. Keep the workstation account signed in when you want readings. Remove
the original token file after a successful install. Verify CPU, memory, drive
usage, and the RTX 5080's utilisation, temperature, power and VRAM in Fleet
against local tools. CPU temperature and Windows uptime remain unavailable.
On your two 4K monitors, open the main dashboard and the tablet view in
separate windows and choose browser zoom for comfortable reading.

## Galaxy Tab A8 and iPhone

Connect each to your tailnet and open the exact private HTTPS origin. On the
Tab A8, use `/tablet` in landscape. On iPhone, open the dashboard in Safari and
use Share → Add to Home Screen if desired. Confirm sign-in, readable controls,
and refresh after reconnecting. Use the OS screen lock because Mission Control
keeps a local profile cache for disconnected use. Keep collector credentials
off both mobile devices.

## Native alternative

Use the Compose installation as the supported Lenovo path. For a native
installation, run the built `.output/server/index.mjs` as a dedicated account
with `NODE_ENV=production`, `HOST=127.0.0.1`, `PORT=8080`, an explicit private
`MC_DATA_DIR`, `MC_PUBLIC_ORIGIN`, and a file-provided bootstrap password.
Set a 0077 umask. Supply the same Tailscale Serve setup. The native service
manager configuration needs its own commissioning check.
