# Hardware Intelligence implementation notes

The draft extends the Windows and Ubuntu collector entry points and the existing telemetry contract. Old clients can submit the original payload. Updated clients keep sending the legacy envelope when the optional policy endpoint is absent or the hardware grant is disabled. Mission Control and its collectors remain uncommissioned.

[Complete PM specification](../planning/HARDWARE-INTELLIGENCE-V0.5.md)

## Access and operations

- The default host grants no hardware collection. Future approved use requires MC_HARDWARE_LIVE=1, an explicit comma-separated collector UUID allowlist in MC_HARDWARE_COLLECTORS, enabled Fleet, an unrevoked token, and local MC_HARDWARE_COLLECTOR=1. Configure the regular collector interval privately. Hardware cadence has a 30-second floor.
- The collector checks policy via the existing private HTTPS transport. One authenticated telemetry request supplies the legacy summary and optional typed hardware report. Hardware identity comes from the bearer token. Only operators with Fleet access can read hardware snapshots, bounded history or populate Ozo's deterministic evidence view.
- In Devices, use Hardware device and the CPU, GPU, Memory, Storage and Device details, plus a history panel with 24 hour, 7 day and 90 day windows. The Ozo page also offers hardware questions. Disabled and stale device records remain viewable within retention while Ozo excludes them from current explanations. Demo samples come from in-memory fixtures gated to non-production simulation and are visibly labelled.
- Retention is 48 hours of detail and 90 days of hourly summaries, bounded by 6,000 raw reports, 100,000 hourly rows, a 48 MiB logical guard and a 256 MiB tracked host database guard. The hourly row cap differs from the specification's initial 60,000 and the difference is PM-approved. See [Approved PM decisions](#approved-pm-decisions). Restart rows mean changes in reported kernel boot identity and are kept as events for the full 90 days.

## Core monitoring is isolated from hardware (DEF 001)

`POST /api/v1/telemetry` now performs two separate units of work. The heartbeat update and the legacy telemetry row commit first, exactly as in v0.4. Only then is the optional hardware section handled, inside its own SQLite savepoint that never throws. The response is `200` with `hardware: { "stored": true }` or `hardware: { "stored": false, "error": <code> }`, where the code is one of `invalid_hardware`, `hardware_time`, `hardware_size`, `hardware_cadence`, `hardware_storage`, `hardware_identity` or `hardware_internal`. A duplicate report id is idempotent and reports `duplicate: true` rather than claiming storage.

A rejected report leaves no raw row, no hourly rollup, no coverage bucket, no epoch and no event, because every write after validation sits inside the savepoint and a failure rolls back to it. Retention pruning that ran before the rejection is kept, so an exhausted store can recover on its own once detail expires. Storage exhaustion is detected both by the logical guard and by genuine SQLite failures (full disk, I/O error, out of memory), which are classified as `hardware_storage`. The earlier test that asserted a 400 and a lost legacy sample for an invalid hardware timestamp encoded the defect and has been changed.

## Collector budget, deadlines and cadence (DEF 002)

See [collectors/README.md](../collectors/README.md). In short: the durable daily payload budget is checked against a worst-case 16 KiB report before any optional probe runs; each cycle has a real eight second monotonic deadline with per-probe slices and killed subprocesses; the legacy cadence and legacy payload (including Docker health on Ubuntu) are unchanged; overlap is excluded by a file lock without any backlog; and skipped probes, timeouts and truncation are reported in a `collection` block or, when no hardware section is sent, in the legacy `errors` list. The earlier behaviour, which slowed legacy telemetry to the hardware interval and dropped Docker health and `errors` on hardware cycles, is removed.

## Hardware identity continuity (DEF 003)

- **Private stable ids.** Volume, drive and GPU resource ids are tokens derived from a per-installation salt and a local identifier (disk serial, filesystem or volume serial, GPU UUID). The raw identifier and the salt never leave the machine, and a token cannot be recomputed from a known serial. Index remapping or a moved drive letter keeps the same id. A different disk in the same slot gets a new id.
- **Honest fallbacks.** If no identifier or salt is available the id is slot-based and the report marks it `slot`. Replacement by identical hardware cannot be detected in that case, and the epoch table records it.
- **Epochs.** Migration 0006 adds `hardware_epochs`. A resource starts a new identity epoch when its declared identity basis or its capacity changes (disk size, volume size, dedicated VRAM, RAM). Hourly rollups are keyed by epoch and boot, so observations with different detected identities, capacities or boots are not combined. A slot-based identity cannot detect replacement by identical hardware, so for those resources the partition is by slot, not by verified device. Boot and collector-run changes are recorded as events, and a rate that cannot be computed after a reset is stored as a missing reading, never a zero.
- **Windows drive mapping.** Physical drive indices can be remapped between six-hourly inventories, so each cycle reads a cheap local fingerprint (index, size, PnP id). A change forces an immediate inventory. If that cannot be completed in time, drive attribution is withheld for the cycle and reported as `cached`, never guessed.
- **Abuse bounds.** A collector may hold at most 128 resources and start at most 8 new epochs per resource per day. Violations are rejected with `hardware_identity` before any write. Resources unseen for the retention window free their slot. When the shared row cap is reached the collector holding the most rows loses its oldest whole hour first. This reduces the ability of one collector to crowd out others, but shared capacity is not a reserved quota: no collector is guaranteed a fixed share, and a collector that legitimately becomes the largest holder is the one that is trimmed.
- Rows written by the draft schema survive the upgrade as epoch 0, meaning continuity unverified, and Ozo never compares them with later epochs.

## Historical queries (DEF 004)

`GET /api/v1/hardware/history?device=&range=24h|7d|90d|custom&metric=&resource=&source=&epoch=&from=&to=` returns one to four metrics for one device. Every parameter is validated and unknown parameters are rejected. A custom range needs both ends, must be positive and may not exceed the 90 day retention. Hourly buckets serve ranges up to eight days and daily buckets serve longer ones, so one series never exceeds 193 points. A response holds at most 16 series and declares truncation. No shared row limit exists: the range, not a row count, decides how much is returned, and a 90 day request returns 90 daily points per series for the whole retained period.

Each response includes the actual retained start, the covered and expected time with a ratio, the number of reports, boot changes and collector restarts, and explicit gaps. A gap is an interval between consecutive reports of more than 2.5 reporting intervals. Silence after the latest report is a separate `silent` gap. Nothing is interpolated into a health claim. The UI shows these under the chart and states when older data was removed to honour the row cap.

## Current evidence and collector failure isolation (DEF 005 and DEF 006)

- **An open page ages.** Ozo's "now" is the host clock at the last fetch plus monotonic time elapsed locally, never the fetch time itself and never the browser wall clock. A page left open therefore stops presenting old samples as current, and the status label follows the same judgement.
- **Authorisation is revalidated.** The page re-fetches every 60 seconds, which re-evaluates grants, revocation and module access on the host. A snapshot that has not been successfully revalidated for 150 seconds is treated as stale for diagnoses. A failed refresh (network, role or grant change, revoked session) discards the previous snapshot, so a misleading diagnosis is not kept on screen.
- **`active` on the history endpoint** means granted and not revoked. Retained history stays readable whether or not the source is active.
- **Optional collector work cannot stop monitoring.** The whole optional hardware boundary in `HardwareCycle.attach` is isolated. A lock-file, budget-file, permission or filesystem failure, an unexpected policy fault, or a late failure while charging the budget leaves the legacy payload untouched and still posted, with a short note in the legacy `errors` list.

## Ozo

All seven hardware questions were reviewed against the binding specification.

- Sustained CPU uses the reported cadence, requires at least ten minutes, at least 80% report coverage and at least 85% utilisation on aggregate CPU, and resets on a reporting gap longer than 2.5 intervals, a device restart, a collector restart or a change of source.
- Windows committed memory, physical RAM and Linux memory pressure are described separately in every memory statement. A commit charge is never called RAM utilisation and Linux PSI is described as stall time.
- Currency is judged at question time from the reported cadence, so a page left open cannot present stale data as current. Disabled, revoked, stale and stopped sources never produce current conclusions. They remain historical evidence.
- An upgrade is never suggested from an isolated spike or one sustained episode. It needs the episode and a repeat across several well covered hours on at least two days, and even then it names only a candidate resource class, lists what is not rejected or not measured, and requires compatibility checks.
- Where an answer depends on a GPU or volume whose identity is slot-based, it says that replacement by identical hardware cannot be detected and that the history is not verified as one device. Ozo never asserts verified continuity for such a resource.
- Free VRAM is never presented as model compatibility. No unavailable reading is invented, and gaps are named.

## Security review

Hardware extends the existing authenticated telemetry POST. The host validates report UUID, UTC timestamp, size, cadence, unique metric/resource pairs, type/value combinations, allowlisted source labels and the new `collection`, `run` and `identities` fields before storing, and rejects unknown keys. Protect collector files and executable paths. Native commands use fixed executable locations and read-only queries with real deadlines. Hardware data stores no process command lines, window titles, raw sensor output or external credentials, and, since this revision, no raw serial number, volume serial, GPU UUID, device path or PnP identifier: those exist only briefly in the collector and are reduced to salted hashes locally. A compromised authorised collector can submit false readings under its own identity, but is held to bounds on resources, epochs, report size, cadence and daily bytes, and fair eviction limits how much it can crowd out other devices. Shared table capacity is not a reserved per-device quota, and no absolute cross-device retention guarantee is claimed. Ozo's deterministic rules interpret an authorised snapshot. Individual GPU activity cannot establish which workload ran or whether gaming performance changed.

The history endpoint is operator-only behind the same Fleet module gate and CSRF header as the snapshot. Viewers, anonymous callers and collector tokens receive 404. The collector log prints only a fixed allowlist of rejection codes, never server text.

The draft grants no write controls over hardware, processes, drivers, fans or power. It installs no privileged software, driver, model or sensor agent. The hardware-specific Ubuntu path avoids Docker and remote volumes. Real inference, hardware collection and new sensor interfaces remain disabled pending approval.

## Known commissioning limits

- Validate CIM and NVIDIA query availability against the actual Windows build and installed RTX 5080 driver, including the new `uuid` field. CPU temperature and throttling have no authoritative source in this Windows draft. Dedicated VRAM is separate from shared system memory. Shared GPU memory and WDDM workload attribution is optional and needs validation on the installed Windows build.
- Windows disk I/O uses formatted counters and Ubuntu uses monotonic deltas. Physical and logical resources remain distinct. Linux temperatures depend on exposed sensors. Drive serial and filesystem UUID availability to a standard account is untested on the physical machines, and when absent the id falls back to `slot`, which cannot detect replacement by identical hardware. SMART requires a separately validated safe source, and absence is explicitly shown as unavailable or unsupported. Unknown internal/removable mapping remains unknown. NAS is planning scope.
- Kernel boot observation and uptime are supported. Reliable sleep-event history remains a commissioning gap. Reporting silence cannot establish sleep, shutdown or failure. Windows Fast Startup can preserve kernel boot state. Validate power and uptime around physical suspend/resume.
- Physical resource targets remain commissioning gates. The synthetic replay reports host measurements and cannot establish Lenovo utilisation or Windows subprocess cost.
- Per-logical-processor series keep 48 hours of detail only. They are not in the 90 day hourly summaries.

## Migration and rollback

Migrations 0005_hardware.sql and 0006_hardware_epochs.sql add the Hardware tables in the authoritative chain. 0006 rebuilds the raw and rollup tables, moves existing draft rows to identity epoch 0 and adds coverage, event, epoch, state and accounting tables. It was written as a new migration rather than an edit of 0005 so that any database that already applied the draft 0005 upgrades safely. Preserve the existing v0.4 backups and rollback guide. Hardware observations stay in full database snapshots. Profile-only import omits them. Back up the full database before upgrading. For rollback, stop the upgraded host and collectors, close opt-ins, preserve the upgraded database plus WAL/SHM, and use v0.4.0 with a separate pre-upgrade snapshot. Clear restored sessions, revoke restored collector credentials, review restored accounts and verify legacy reads. Keep the older binary away from the upgraded database.

[v0.4 migration and rollback](NETWORK-V0.4.md)

Rehearsed on the final schema with the actual v0.4.0 code (tag `v0.4.0`, commit 8b70937) in disposable directories. A database created by v0.4.0 with a seeded collector and telemetry row upgraded through 0005 and 0006 with both legacy rows kept, every Hardware table empty and `integrity_check` ok. The v0.4.0 code then refused the upgraded database (`Database has unsupported migrations`) and opened a separate pre-upgrade copy with four migrations, its data and `integrity_check` ok. Restore compatibility with older snapshots and a draft-schema upgrade that carries rows into epoch 0 are covered by the test suite.

## Isolated validation measurements

Everything below comes from `node scripts/measure-hardware.mjs`, which uses no real hardware, network, model or external service. The harness forks a host process that owns the database and ingestion code and feeds it serialised request bodies, so generating reports cannot inflate the host. Reports are produced by the real Python collectors on fixture sensors with **representative cardinality**: a 32 logical processor Windows desktop with three volumes, two physical drives and an RTX 5080 (77 readings, about 8.9 KB) and a 12 logical processor Ubuntu laptop with three volumes and one drive (39 readings, about 4.5 KB). The earlier replays used 28 readings and about 1.3 KB, which hid the findings below. The desktop's logical processor count is an assumption, since the specification names only a Ryzen. Time is simulated.

### Accelerated 90 day replay, two devices at 60 second cadence

259,200 reports (desktop and lenovo, 24 hours a day, including one reboot and weekly collector restarts).

| Measure | Result | Target |
| --- | --- | --- |
| Rejected reports | 0 | 0 |
| Payload mean / max | 6,742 / 9,003 bytes | below 16 KiB cap |
| Ingest p50 / p95 / p99 / max | 0.739 / 2.185 / 4.016 / 25.331 ms | p95 at most 50 ms |
| Ingest p95, first third vs last third | 1.892 vs 2.281 ms | roughly flat |
| Host CPU per report | 654 us (169.6 s for 90 days) | |
| Retained history | 89.96 days, 69,120 hourly rows, 32 series per hour | 90 days |
| Raw reports retained | 5,762 | at most 6,000 |
| Row-cap truncation | none (cap 100,000) | |
| Database after checkpoint | 18.9 MiB, hardware growth 18.3 MiB | 48 MiB logical |
| WAL peak | 4.2 MiB, truncated to 0 after checkpoint | bounded |
| Accounting matches tables | True | true |
| SQLite integrity | ok | ok |

Storage by object: raw detail 7.5 MiB plus 1.2 MiB of indexes, hourly rollups 9.6 MiB (145.5 bytes per row), coverage buckets 0.26 MiB. The logical guard estimates 192 bytes per rollup row.

### Memory: the 20 MiB steady-state target is not met in the replay

The host runs alone in its own process and receives serialised request bodies. RSS is read from the host process after a forced garbage collection.

| Run | RSS increase, stabilised (peak) | Target |
| --- | --- | --- |
| 90 days, paced at 162 reports per second | **+37.3 MiB** (+38.1) | 20 MiB |
| 90 days, burst at 1,015 reports per second | +58.4 MiB (+62.9) | not representative |
| 3 days paced at 166, 47 and 20 reports per second | +34.3 (+34.9), +21.0 (+35.1), +31.5 (+34.8) | 20 MiB |
| 3 days paced at 166 per second, `MALLOC_ARENA_MAX=1` | +25.3 (+25.9) against +40.6 (+41.4) in a same-session control | 20 MiB |
| 3 days paced, `MALLOC_ARENA_MAX=1` with `MALLOC_TRIM_THRESHOLD_` and `MALLOC_MMAP_THRESHOLD_` at 64 KiB | +23.8 (+27.3) | 20 MiB |
| 2 days paced, draft against this revision | +14.8 against +29.8 | 20 MiB |

What the measurements establish:

- **Bounded, not leaking.** In the 90 day paced run RSS reaches 127.5 MiB by day 9 and ends at 133.3 MiB. In the burst run it is flat at about 155.1 MiB from day 8 to day 83. JavaScript heap in use is 12.1 MiB at the start and 8.4 MiB at the end.
- **Anonymous memory, not mapped files.** Splitting `/proc/self/status` shows the growth is anonymous resident memory in both the draft and this revision. File-backed resident memory changed by 0.2 MiB.
- **Not request rate.** The peak is about +35 MiB at 20, 47 and 166 reports per second, so a production rate of about 2 reports a minute is unlikely to be much lower. Treat it as a roughly fixed cost of running the feature in this process.
- **Not the JavaScript heap alone.** `heapTotal` grows by about 17 MiB at the highest paced rate but stays flat at 47 and 20 reports per second, where RSS still rises by 21 to 31 MiB.
- **Not compression.** Replacing deflate with stored bytes in a throwaway copy left RSS at +32 to +36 MiB. An earlier bisection that suggested zlib was misleading.
- **Allocator retention is real.** glibc arena settings recovered about 15 MiB. The production image is Debian bookworm (glibc), so `MALLOC_ARENA_MAX=1` applies. I have not applied it to `deploy/` because it changes the allocator of the production image and has not been validated inside the container.
- **Not fully explained.** This revision holds about twice the draft's anonymous memory in the same paced mode, even though it uses about 25 times less CPU. I did not isolate the difference. Run-to-run spread for identical code is +21 to +41 MiB, so differences under about 10 MiB cannot be attributed reliably.

The Lenovo container limit is 768 MiB and the host process is about 100 MiB before the feature, so the observed plateau is affordable. Steady state on the real Lenovo remains a commissioning measurement.

### Why the draft was slow, and what changed

Same 14 day stream through the draft (1a6a36b) and this revision:

| Measure | Draft | Revised |
| --- | --- | --- |
| Ingest p50 / p95 / p99 | 27.615 / 44.894 / 50.59 ms | 0.774 / 1.527 / 3.006 ms |
| Host CPU per report | 26,630 us | 638 us |
| Ingest p95 first vs last third | 28.665 vs 49.001 ms | 1.219 vs 1.883 ms |
| Database after 14 days | 41.1 MiB | 10.6 MiB |
| Hourly series per hour | 78 | 32 |
| Selected-device response | 182,370 bytes | 75,480 bytes |
| Paced 2 day RSS increase, stabilised (isolated run) | 14.8 MiB | 29.8 MiB |

CPU profiling a 3 day replay of the draft put 90% of all CPU in native SQLite calls made from `acceptHardware`, and under 0.5% in zod. Every report ran `sum(length(cast(payload as blob)))` over the whole raw table (about 40 MB read per report at representative size), a `count(*)` over the rollup table, an `order by ... offset 6000` sort of the raw table and an `order by ... offset 60000` sort of the rollup table. The default 2 MiB page cache cannot hold that scan, so enlarging caches would only have traded CPU for resident memory. The fix removes the scans: incremental byte and row counters, indexed retention deletes, hourly (not per report) maintenance, cached prepared statements, a time-ordered rowid table for raw detail, and rollup keys ordered for range queries so no secondary index duplicates them. Remaining cost is the SQLite commit, zlib (about 6%) and zod (about 3%). The revised store also keeps 32 series per hour against the draft's 78, by leaving per-logical-processor and static capacity series out of the hourly rollups. At 78 series per hour the draft's own 60,000-row cap would have truncated hourly history to about 32 days at this cardinality, not 90.

### Historical queries

p50 / p95 in milliseconds and response bytes over the full 90 day store:

| Query | p50 / p95 ms | Bytes |
| --- | --- | --- |
| Desktop 24 h cpuUtil | 0.23 / 0.42 | 2,231 |
| Desktop 7 d cpuUtil | 0.60 / 0.70 | 13,078 |
| Desktop 90 d cpuUtil | 2.47 / 2.92 | 8,401 |
| Desktop 7 d, all volumes diskFree | 1.63 / 1.97 | 49,220 |
| Desktop 7 d, four GPU metrics | 2.03 / 2.22 | 54,764 |
| Desktop 90 d, four GPU metrics | 9.45 / 15.32 | 31,905 |
| Lenovo 90 d ramUsed | 3.72 / 4.03 | 9,866 |
| Selected-device snapshot (desktop) | 2.95 / 5.21 | 75,319 |
| Overview snapshot | 0.12 / 0.47 | 2,041 |

All are far below the 150 ms and 256 KiB targets. These are database and serialisation times and exclude HTTP and TLS.

### Nightly sleep, reboots and gaps

A 21 day replay with the desktop off from 23:00 to 07:00 and a new boot every morning stored 50,400 reports with 45 retained events, 44.5 MiB burst RSS increase and p95 ingest 1.286 ms, and accounting matched the tables (True).

### Storage exhaustion and restart recovery

- A logical limit of 2 MiB stored 1,270 reports and then rejected with `hardware_storage`. The database stopped growing at 2.1 MiB (still 2.1 MiB after 3,000 attempts). Rejected reports cost 0.143 ms at p50. After 49 simulated hours the same store accepted again: {"stored": true}. A host-file ceiling is refused with `hardware_storage`.
- A crash was simulated by copying the database and its uncheckpointed 3,600,912 byte WAL, then opening the copy as a restarted host. It opened in 1.5 ms, passed `integrity_check` (ok), kept 5,760 raw reports with matching accounting (True), accepted the next report in 1.68 ms and reported the restart in history.

### Collector payload and daily budget

With representative cardinality a full report is much larger than the earlier fixtures: about 9 KB for the desktop (8.97 KB compact) and 4.5 KB for the laptop. At the 60 second default that is about **12.3 MiB a day for the desktop and 6.2 MiB for the laptop** of payload, or 13.7 and 7.6 MiB as the budget counts them with its 1 KiB framing allowance per report. The 10 MiB per device per day target and the 10 MiB default budget therefore cannot hold a full day for a 32 logical processor desktop: the guard stops hardware after about 17.5 hours of each UTC day and reports why, while legacy monitoring continues. The laptop fits. Compact JSON, adopted in this revision, already saved 8%. See [Approved PM decisions](#approved-pm-decisions).

## Approved PM decisions

The PM reviewed commit d8d2ead and approved the following. They are binding on this release and are recorded in the [specification](../planning/HARDWARE-INTELLIGENCE-V0.5.md#approved-pm-decisions-final-v05-directive).

1. **Hourly row cap 100,000** instead of the initial 60,000. Two machines at representative cardinality need 69,120 rows for 90 days.
2. **Lossless compression of raw hardware observations.**
3. **Individual logical CPU history is kept for 48 hours only.** It is not in the 90 day summaries.
4. **Separate additive migration 0006.** Existing migrations are not squashed.
5. **Existing resource and epoch limits** (128 resources per collector, 8 new epochs per resource per day).
6. **Measured additional RSS is provisionally accepted for software release.** The 20 MiB target is not met in the disposable replay (see Memory). Physical Lenovo memory and CPU validation remains a commissioning gate.
7. **The production memory allocator is not changed.** `MALLOC_ARENA_MAX` is not set in `deploy/`.
8. **The default hardware payload budget stays 10 MiB per day.** The bounded budget mechanism is unchanged.

### Commissioning payload budget

Configured privately per device in `collector.json`, subject to measurement during commissioning. The default is not changed.

| Device | `hardwareDailyBytes` | Measured need at 60 s |
| --- | --- | --- |
| Windows desktop (32 logical processors assumed) | 20971520 (20 MiB) | about 13.7 MiB including framing |
| Lenovo IdeaPad | 10485760 (10 MiB, the default) | about 7.6 MiB including framing |

```json
{ "baseUrl": "https://your-host.your-tailnet.ts.net", "token": "paste-the-one-time-token",
  "intervalSec": 30, "hardwareIntervalSec": 60, "hardwareDailyBytes": 20971520 }
```

The desktop figure is a ceiling with headroom for a larger logical processor count, not a measurement of the real machine. Neither value activates anything: collection still requires the host grant and `MC_HARDWARE_COLLECTOR=1`.
