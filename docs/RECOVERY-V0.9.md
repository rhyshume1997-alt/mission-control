# v0.9 recovery, access and storage designs

Everything here is a procedure or a design. Mission Control changes no firewall, router, Tailscale, operating system or storage setting.

## Backup and restore

1. **Create** an encrypted backup from the Backups page (passphrase of at least 12 characters, kept in your password manager; it is never stored by Mission Control).
2. **Verify** it. Without the passphrase only the SHA-256 is checked and the interface says so. With it, the database is decrypted into a private temporary directory and checked with SQLite's integrity check and migration compatibility.
3. **Rehearse** a restore monthly. A rehearsal opens a copy and reports what a restore would do, including newer migrations that would be dropped and re-applied. It never touches the live database.
4. **Restore** for real with the existing operator restore (typed confirmation `RESTORE`); credentials are not revived.
5. **Copy off-host.** The inventory lives on the same disk as the database, so it protects against corruption and mistakes, not against loss of the disk. Copy backup files to encrypted storage on another device (see NAS below).

Recovery order after a failure: stop the service, restore the newest backup that passed a rehearsal, start the service (migrations re-apply), re-enrol collectors if their tokens were revoked, confirm the dashboard shows current data, and record an incident with what happened.

## Collector and service recovery

Collectors retry on their own schedule and resume after the service returns. A revoked collector stays revoked; enrol a replacement. After a host restart, interrupted agent work is failed with a note, charged conservatively and retried only within its bounds; the global stop stays engaged if it was.

## Tailscale private access (design)

Goal: reach Mission Control from the owner's devices without exposing it to the internet.
- Run Mission Control bound to the private interface or loopback behind `tailscale serve` (HTTPS inside the tailnet only). Never use `tailscale funnel`.
- Set `MC_PUBLIC_ORIGIN` to the tailnet HTTPS name so cookies are Secure.
- Restrict who can reach the machine with a tailnet ACL naming only the owner's devices and the Mission Control port.
- Use expiring, single-use auth keys to enrol devices; review the device list monthly; the rotation procedure is in the Backups page.
- Prerequisites the owner must do: install Tailscale on each device, enable HTTPS certificates, write the ACL. None of this is performed by Mission Control.

## Wake on LAN (design, gated, not implemented)

Needs: Wake on LAN enabled in the device BIOS and adapter; Mission Control on the same layer-2 network; a sender component that does not exist in this release. The wake gate and plan are present: a plan lists the prerequisites and states that no packet was built or sent. Opening the gate does not make anything send. Adding a sender would need its own review and commissioning.

## External storage and NAS (design)

Mount the NAS share on the host with the least privilege (a dedicated account with write access to a backup folder only); point the owner's copy job (not Mission Control) at `data/backups`; keep an encrypted copy so the share holds no readable data; verify a backup after it is copied by running the verify action on the copied file's hash (compare SHA-256 shown in the inventory). Mission Control does not mount, format or write to external storage.

## Secret rotation

Procedures and intervals are listed on the Backups page; the owner records each rotation. Mission Control never creates or reads a credential.
