# Hardware Intelligence implementation notes

The draft extends the Windows and Ubuntu collector entry points and the existing telemetry contract. Old clients can submit the original payload. Updated clients keep sending the legacy envelope when the optional policy endpoint is absent or the hardware grant is disabled. Mission Control and its collectors remain uncommissioned.

[Complete PM specification](../planning/HARDWARE-INTELLIGENCE-V0.5.md)

## Access and operations

- The default host grants no hardware collection. Future approved use requires MC_HARDWARE_LIVE=1, an explicit comma-separated collector UUID allowlist in MC_HARDWARE_COLLECTORS, enabled Fleet, an unrevoked token, and local MC_HARDWARE_COLLECTOR=1. Configure the regular collector interval privately. Hardware cadence has a 30-second floor.
- The collector checks policy via the existing private HTTPS transport. One authenticated telemetry request supplies the legacy summary and optional typed hardware report. Hardware identity comes from the bearer token. Only operators with Fleet access can read hardware snapshots or populate Ozo’s deterministic evidence view.
- In Devices, use Hardware device and the CPU, GPU, Memory, Storage and Device details. The Ozo page also offers hardware questions. Disabled and stale device records remain viewable within retention while Ozo excludes them from current explanations. Demo samples come from in-memory fixtures gated to non-production simulation and are visibly labelled.
- Retention is 48 hours for detail and 90 days for summaries, bounded by 6,000 reports, 60,000 aggregate rows, a 48 MiB logical guard and a 256 MiB tracked host database guard. Chart responses use bounded windows of retained data. Historical volume capacity stays per resource. Restart rows mean changes in reported kernel boot identity.

## Security review

Hardware extends the existing authenticated telemetry POST. The host validates report UUID, UTC timestamp, size, cadence, unique metric/resource pairs, type/value combinations and allowlisted source labels before storing. Protect collector files and executable paths. Native commands use fixed executable locations and read-only queries. The enriched Windows path limits output and duration. Hardware data stores no process command lines, window titles, raw sensor output or external credentials. A compromised authorised collector can submit false readings under its own identity. Ozo’s deterministic rules interpret an authorised snapshot. Individual GPU activity cannot establish which workload ran or whether gaming performance changed.

The draft grants no write controls over hardware, processes, drivers, fans or power. It installs no privileged software, driver, model or sensor agent. The hardware-specific Ubuntu path avoids Docker and remote volumes. Real inference, hardware collection and new sensor interfaces remain disabled pending approval.

## Known commissioning limits

- Validate CIM and NVIDIA query availability against the actual Windows build and installed RTX 5080 driver. CPU temperature and throttling have no authoritative source in this Windows draft. Dedicated VRAM is separate from shared system memory. Shared GPU memory and WDDM workload attribution is optional and needs validation on the installed Windows build.
- Windows disk I/O uses formatted counters and Ubuntu uses monotonic deltas. Physical and logical resources remain distinct. Linux temperatures depend on exposed sensors. SMART requires a separately validated safe source, and absence is explicitly shown as unavailable or unsupported. Unknown internal/removable mapping remains unknown. NAS is planning scope.
- Kernel boot observation and uptime are supported. Reliable sleep-event history remains a commissioning gap. Reporting silence cannot establish sleep, shutdown or failure. Windows Fast Startup can preserve kernel boot state. Validate power and uptime around physical suspend/resume.
- Physical resource targets remain commissioning gates. The synthetic replay reports host measurements and cannot establish Lenovo utilisation.

## Migration and rollback

Migration 0005_hardware.sql adds two SQLite tables in the authoritative chain. Preserve the existing v0.4 backups and rollback guide. Hardware observations stay in full database snapshots. Profile-only import omits them. Back up the full database before upgrading. For rollback, stop the upgraded host and collectors, close opt-ins, preserve the upgraded database plus WAL/SHM, and use v0.4.0 with a separate pre-upgrade snapshot. Clear restored sessions, revoke restored collector credentials, review restored accounts and verify legacy reads. Keep the older binary away from the upgraded database.

[v0.4 migration and rollback](NETWORK-V0.4.md)

## Isolated validation measurements

A synthetic two-device 48-hour replay inserted 5,760 reports with 672 hourly aggregates. It used 17,420,288 bytes after checkpoint, with a 1,221-byte maximum hardware section, 15.055 ms p95 ingest, 6 ms snapshot read and a 75,132-byte selected-device response. Elapsed time was 36.740 s and host CPU time was 30.691 s. Process RSS grew from 84,271,104 to 114,024,448 bytes during the accelerated replay. That 28.4 MiB increase is above the proposed 20 MiB steady-state target. The replay does not measure steady-state behaviour or Lenovo performance.

A 1,000-cycle Python run substituted deterministic strings for Windows native queries. It took 140.52 ms elapsed and 114.46 ms process CPU, peaked at 23,608 KiB RSS and emitted at most 2,980 bytes per full report. These measurements exclude Windows subprocess cost and TLS and provide no physical resource assurance. Run the host replay with Node 22 using scripts/measure-hardware.mjs.

A disposable database created by the actual v0.4.0 migrator upgraded successfully and retained its seeded profile. The new binary imported a compatible old snapshot. The old binary refused the upgraded schema and opened the separate pre-upgrade copy with its data intact. Both volumes passed SQLite integrity checks.

The optional local MC_HARDWARE_WORKLOADS mapping associates explicitly configured process names with the categories ai, game and other. WDDM GPU-engine evidence is consulted only while this mapping is present and hardware collection is authorised. Process IDs and names remain local. The output is a coarse category across observed Windows adapters. It does not identify an NVIDIA device or establish gaming impact. Real WDDM coverage remains unverified.

The existing private collector configuration accepts hardwareIntervalSec (default 60, range 30–300) and hardwareDailyBytes (default 10 MiB, range 64 KiB–32 MiB). A per-config-directory OS lock excludes overlapping hardware cycles. A durable UTC-day budget reserves payload bytes with a per-send overhead allowance and drops the hardware section when exhausted. This is a collector-level payload guard. Actual wire accounting and the independent legacy baseline remain outside it.
