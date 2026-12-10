# Mission Control collectors

Use the [equipment guide](../docs/INSTALL.md) to enrol, verify, and schedule a
collector for Windows 11 or Ubuntu. Install Python 3.11 or later. The collectors
use the standard library and run directly on the monitored machine.

Supply a protected `collector.json` using the example in this directory.
Use the exact private HTTPS origin and the one-time device token. Cleartext
HTTP is accepted only on loopback for tests. A redirect is rejected. A temporary
transport failure retries at the configured interval. For enrollment checks,
use `--once`. For sensor output without a network call, use `--dry-run`.

```sh
python3 -m unittest discover -s collectors
```

The suite uses temporary sensor fixtures and a loopback receiver. Windows
PowerShell and NVIDIA output, Linux procfs and thermal readings, and Docker
CLI results are simulated.

## Optional Uptime Kuma reading for Sys (Ubuntu, off by default)

Off unless `collector.json` has an `uptimeKuma` section: `statusPage` (the slug, required), `staleAfterSec` (120 to
3600, default 600) and `expect` (monitor names that should be on the page, optional). `kuma.py` reads only
`http://127.0.0.1:3001`, a fixed address, with a 3-second timeout and a 256 KiB limit per answer, uses only Kuma's public
status page JSON, and counts the monitors itself. The report is capped at 8 KiB (monitors are dropped from the end and
the report says so) so the telemetry request stays under the host's limit. Whatever goes wrong, the usual telemetry is
still posted. Details: [deploy/homelab/uptime-kuma/README.md](../deploy/homelab/uptime-kuma/README.md).

## Optional Windows security reading for Sys (Windows, off by default)

Off unless `collector.json` has a `windowsSecurity` section (`intervalSec`, 60 to 3600, default 300). `windows_security.py`
runs one fixed, read-only PowerShell script without administrator rights: Defender status, the products registered with
Windows Security Center (names only), Windows Firewall profiles from the active store, and 24-hour counts of a fixed set
of event IDs. Schema 2 adds Defender's detection history from `Get-MpThreatDetection` (counts and the latest time only)
and, if Sysmon is installed, counts from its Operational log (only the `Image` and `Signed` fields are read; see
[docs/SYSMON.md](../docs/SYSMON.md)). What cannot be read is reported as such, never as secure; the six Security log
event IDs need admin and are reported as `needs_admin`. The report is capped at 6 KiB and is attached only while the whole telemetry request
stays under 30,000 bytes. `python windows_collector.py --security-dry-run` prints one reading without posting it.
Details and the probe of what is readable: [docs/SYS-WINDOWS-SOURCES.md](../docs/SYS-WINDOWS-SOURCES.md).

## Optional network inventory for Sys (either platform, off by default)

Off unless `collector.json` has a `sysSources` section: `intervalSec` (60 to 3600, default 300), `tailnet` and
`listeningPorts` (both default false). `sys_sources.py` reads `tailscale status --json` for each device's ID, name, DNS
label, OS, online flag, "this device" flag and creation time (never addresses, keys or user names), and on Linux reads
`/proc/net/tcp`, `tcp6`, `udp` and `udp6` for listening sockets as protocol, port and scope (loopback, any, tailnet,
private or public; never addresses or process names). It never raises; anything unreadable is reported as unavailable.
The report is capped at 8 KiB. Sys compares it with the lists the owner approves on the Security page. Details:
[docs/SYS-COVERAGE.md](../docs/SYS-COVERAGE.md).

## Optional hardware collection (v0.5, uncommissioned)

Hardware collection is off unless the host policy allows it **and** the local environment sets
`MC_HARDWARE_COLLECTOR=1`. Nothing below runs for a collector that is not both granted and opted in,
and no probe is launched from a disabled collector. Real commissioning is a separate approval.

- **Legacy monitoring is untouched.** The legacy envelope is collected and posted every
  `intervalSec`, with Docker health on Ubuntu, whether or not hardware is enabled. Hardware is added to
  the same request only when `hardwareIntervalSec` (30 to 300, default 60) has elapsed on a monotonic
  clock. The reported `cadenceSec` is the effective spacing, for example 90 for a 45 s legacy interval and
  a 60 s hardware interval.
- **Budget is checked before any probe.** `hardwareDailyBytes` (64 KiB to 32 MiB, default 10 MiB) is a
  durable UTC-day payload guard in `hardware-usage.json`. A cycle starts only if the remaining budget can
  hold a worst-case 16 KiB report plus 1 KiB framing, then charges the actual compact JSON before it
  sends. Corrupt state or a rewound clock fails closed until the next UTC day, and a far-future record is
  replaced rather than locking hardware out for years. Exhaustion is reported in the legacy `errors`
  list, never silently.
- **A real deadline.** Each cycle receives an eight second monotonic deadline. Every subprocess is given a
  slice of the time that remains, is killed at its slice, and is not started when too little time is left.
  `windowMs` is the measured window and `collection.elapsedMs` is the true duration, never clamped.
- **Nothing optional is dropped silently.** `collection.skipped` (budget, deadline, overlap, cached),
  `collection.timeouts` and `collection.truncated` (cores, volumes, drives, GPUs, readings) describe what
  the cycle did not do. A lost reading is `unavailable`, never zero.
- **No overlap or backlog.** An OS file lock excludes a second cycle. A slow cycle starts the next one
  immediately, once, and never queues catch-up cycles.
- **Private identities.** Volume, drive and GPU ids are truncated SHA-256 tokens over a per-installation
  salt (`hardware-identity.key`, mode 0600, never transmitted) and a local identifier such as a serial
  number, filesystem UUID or GPU UUID. A raw identifier is never sent or logged. When no identifier or
  salt is available the id is slot-based and the report says `slot`, which cannot detect replacement by
  identical hardware.
- **Local storage only.** The Ubuntu `df` is local filesystems only and excludes tmpfs, devtmpfs,
  squashfs, overlay and efivarfs. Docker is never opened for hardware.

```sh
python3 -m unittest discover -s collectors   # includes test_cycle.py and test_hardware.py
```

### Commissioning payload budget

The default `hardwareDailyBytes` stays 10 MiB. For commissioning, configure 20971520 (20 MiB) on the Windows desktop and 10485760 (10 MiB) on the Lenovo in the private `collector.json`, subject to actual measurements. A representative 32 logical processor desktop needs about 13.7 MiB a day at 60 seconds, including the per-report framing allowance, and the Lenovo about 7.6 MiB. Setting these values does not activate collection.

Every optional hardware failure (lock file, budget file, permissions, filesystem, probes, policy) leaves the legacy telemetry untouched and still posted.
