# Install on the Ubuntu Lenovo (host and collector)

Nothing here is performed by Mission Control. You run each step yourself. Verify `SHA256SUMS` from the archive first (`sha256sum -c SHA256SUMS`).

## Host (the dashboard)
1. Install Docker and the Compose plugin from Docker's official documentation.
2. Choose the private HTTPS origin (for example the Tailscale name from `docs/RECOVERY-V0.9.md`) and export it: `export MC_PUBLIC_ORIGIN=https://<private-name>`.
3. Put the first operator password in a file only you can read and point `MC_OPERATOR_SECRET_PATH` at it (see `deploy/README.md` and `docs/INSTALL.md`). The bootstrap overlay uses it once for the first healthy start.
4. From the unpacked folder run `deploy/install-host.sh`. The service listens on loopback only; publish it to your private network with your own reverse proxy or `tailscale serve`, never to the public internet.
5. Sign in, open Settings, and read **System readiness** and the **Capability register**. Every live capability starts off.

## Collector on the Lenovo
1. In the dashboard, enrol a device to obtain a one-time token. Copy `collectors/collector.json.example` to a private file and fill in the origin and token.
2. `sudo deploy/install-ubuntu-collector.sh /path/to/private/collector.json` creates a locked-down service user and a systemd unit.
3. Check with `systemctl status mission-collector`. The dashboard shows the device after its first report.

## Afterwards
Take an encrypted backup, verify it, rehearse a restore (Backups page), and copy the backup to a second device. Rotation procedures are listed on the same page.
