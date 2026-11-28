# Network intelligence v0.4 draft

The draft adds a read-only Network dashboard and dated, deterministic Ozo explanations. Windows 11 is the primary collector target. Tests use fixtures or disposable local resources. Hardware, real inference and external measurement endpoints remain uncommissioned.

[Network specification](../planning/NETWORK-INTELLIGENCE-V0.4.md) · [v0.3 migration and rollback](OZO-V0.3.md) · [Host installation](INSTALL.md)

## Operator workflow

- Open **Network** as an operator. With default settings the actual dashboard reports **Broadband · unavailable. Collection · disabled**. The browser’s own online indicator remains separate from site measurements. Refresh loads a new snapshot from Mission Control.
- In a disposable development instance with platform simulation enabled, select **Demo**. Synthetic values are labelled, held in memory and never written to the measured history. Use **Actual** or clear **Show demonstration data** to view recorded observations.
- Open **Ozo recommendations** from Network or Ozo and pick a question. Where relevant, pick a target. Recorded observations, possible causes and suggested manual checks have separate labels. Confidence describes the evidence available to the rule. An empty evidence list means no supporting observation is available for the answer.
- Preserve the v0.3.0 Ozo character and navigation icon. The network feature never sends evidence, addresses, names or secrets to a model. The v0.4 draft host omits real provider wiring even when an old inference environment flag is present. Local deterministic inference fakes remain available to regression tests.

## Future commissioning prerequisites

Keep `MC_NETWORK_LIVE`, `MC_NETWORK_COLLECTOR` and `MC_NETWORK_SPEED` unset during review. The following is the procedure to review before separately approving collection. No service or task is installed by this branch.

1. Choose approved targets and their intended vantage points. Record the real mapping only in an ACL-restricted file outside Git and backups intended for sharing. Use generic target IDs such as `gateway`, `internet-a`, `desktop` and `desktop-vpn`. Site operators must enforce network egress at deployment for the collector, including the exact private Mission Control origin and approved target IP/port pairs. Mission Control has no egress probe endpoint. Use an ordinary Windows account with access only to these files and the relevant read-only status interfaces.
2. Reuse the private HTTPS collector transport and dedicated revocable token from Fleet. The server stores only the token hash. Restrict the credential and target JSON to the collector account and administrators. In production use the trusted certificate for the intended private origin and do not permit proxies or redirects. The existing transport accepts loopback HTTP for isolated tests only.
3. Enable the Network and Fleet modules, set the host runtime opt-in `MC_NETWORK_LIVE=1`, then edit **Network → Collection settings** as an operator. Enable the collection policy and enter server grants with schema `[{"collector":"<UUID>","targets":[{"id":"gateway","kind":"gateway"}]}]`. Server grants intersect with the local file by both ID and kind. The server stores opaque IDs, not addresses. Target approval and scope changes are commissioning decisions. Disabling a target or revoking its token prevents subsequent accepted reports and future work after the current bounded cycle.
4. On the Windows desktop, after approval, use Python 3.10 or later from the existing repository checkout. Python needs no new packages. These are commands for documentation review.

```powershell
$env:MC_COLLECTOR_CONFIG = 'C:\MissionControl\private\collector.json'
$env:MC_NETWORK_TARGETS = 'C:\MissionControl\private\network-targets.json'
# Default check, safe offline with the guard unset
Remove-Item Env:MC_NETWORK_COLLECTOR -ErrorAction SilentlyContinue
py -3 collectors/network_collector.py --once
# Future approved commissioning only
# $env:MC_NETWORK_COLLECTOR = '1'
# py -3 collectors/network_collector.py --once
# py -3 collectors/network_collector.py --run
```

The default expected result is `Network collection is disabled.` and no traffic or config reads. After approved commissioning, the post-cycle snapshot should show a dated row for each grant. If Windows is sleeping, rebooting or disconnected, the previously stored measurements age into historical observations. The loop retries after temporary transport errors without queuing missed work. Cycle and speed locks are released by the operating system on process exit. A service manager chosen during commissioning must restart the long-running script after boot. If no measurements appear, verify time sync, config access, approved IDs, TLS trust and token status privately. Persistent authentication or config failures stop the process with a generic message.

### Collector capability contract

Use a JSON object keyed by approved target ID. Each value has `kind` and `method`, plus only the fields listed. The collector rejects unsupported shapes, domains in IP slots, unapproved address classes, URL syntax and scope mismatches.

| Kind and method | Local fields | Report semantics |
| --- | --- | --- |
| Gateway / device / internet, `icmp` | `ip` | Windows system `ping.exe`, three individual bounded observations. Average RTT over replies. Loss uses aggregate sent and received counts. Jitter is average absolute RTT change over adjacent successful pairs. |
| Gateway / device / internet, `tcp` | `ip`, `port` | One bounded TCP connection to the approved service. A refusal says the service check failed from this vantage point. TCP contributes no packet-loss claim. |
| DNS, `dns` | `ip` | UDP/53 query for fixed public A-record canary `example.com`. Query response class and duration only. Unknown or malformed replies are unavailable. |
| Wi-Fi, `windows_wifi` | None | Windows `netsh wlan show interfaces` signal percentage when exactly one unambiguous English value is exposed. No SSID, BSSID, hardware address or raw output is sent. |
| Tailscale, `tailscale_status` | `host` | Locally matched approved MagicDNS name under a `.ts.net` suffix. Passive Windows `status --json`; control-plane presence is separate from peer service reachability. Idle or incomplete path information is unknown. |
| Speed, `https_transfer` | `ip`, `host` | Pinned public IPv4 address, HTTPS/443 with system CA trust and hostname verification, fixed `GET /download` and `POST /upload` only. |

Gateway accepts RFC 1918 IPv4. Device accepts RFC 1918 and approved Tailscale CGNAT IPv4. Internet and speed require globally routable unicast IPv4. DNS allows RFC 1918 or explicitly approved public IPv4. Probe endpoints are literals and require no DNS resolution or rebinding checks at runtime. The speed hostname is used only for TLS and HTTP identity on the pinned IP. Existing Mission Control transport uses the configured private HTTPS origin and system trust. IPv6 probes, non-English command output, independent interface selection and active Tailscale path checks are deferred. The checked Tailscale JSON field semantics use upstream v1.92.5 source as a reference, and remain unverified on hardware. [Tailscale status CLI](https://github.com/tailscale/tailscale/blob/v1.92.5/cmd/tailscale/cli/status.go) · [Tailscale status fields](https://github.com/tailscale/tailscale/blob/v1.92.5/ipn/ipnstate/ipnstate.go)

### Speed and resource budgets

Speed is manual only. Separate host policy, local `MC_NETWORK_SPEED=1`, and the explicit `--speed` invocation are required. Review current network activity, cost and endpoint privacy before authorising it. There is no scheduled speed mode or API that starts a speed test. The endpoint must return identity encoding and the configured `Content-Length` for download, and `Content-Length: 0` plus exact `X-Received-Bytes` for upload. The test sends only zero-filled bytes. Transport and server timing are part of the observation and the result is limited by the sample size, endpoint and path. A failed test has a reason and charged bytes, with no speed estimate.

Defaults are five-minute intervals, 1.5-second ordinary probe budget, two workers, 30-second total speed deadline, 8 MiB per direction and 32 MiB rolling 24-hour payload budget. Bounds are 60–3,600 seconds, 250–5,000 ms, one to four workers, five to 120 seconds for speed, at most 64 MiB per direction, and at most 256 MiB rolling daily payload. The local budget reserves full bytes before I/O, survives restart and counts partial and failed attempts. One cycle at a time is enforced per private config directory. The host enforces regular per-token cadence and a single durable speed admission across collectors. It charges up to two attempts per rolling 24 hours, six hours apart, against the workspace payload budget even when no result arrives. The collector starts only after receiving the matching unexpired admission. The result binds to that attempt, source and target and is accepted once. Network and TLS overhead are outside the payload budget. The endpoint may receive the connection source IP. A bandwidth suitability trial and endpoint review are commissioning gates.

Detailed observations cap at seven days and summaries, outages and speed results at 90 days, subject to configured retention and hard row ceilings. Ceiling values are shared across the workspace. A soft guard stops optional ingestion at 32 MiB estimated network storage or 256 MiB across tracked database, WAL/SHM and pre-restore files. These are application guards. Set host disk limits independently. Snapshot reads filter expired records even while collection is off. Settings changes and accepted ingestion prune; physical SQLite file compaction and secure deletion are separate maintenance operations. A target outage requires two consecutive fresh failed observations. Recovery is dated when a subsequent approved check succeeds. An open historical outage means recovery was never recorded. It does not confirm the target is still down.

## Threat model and recovery

| Boundary | Threat and control |
| --- | --- |
| `GET /api/v1/network/snapshot`, `/explain`, `/settings` | Private topology and activity movement. Require a current operator session and Network module access. Return opaque IDs and strict observations. No sensitive network data is passed to an AI prompt or emitted in audit or error details. A compromised collector can fabricate its own measurements, so evidence describes authenticated reports and calibrated confidence. |
| `PUT /api/v1/network/settings` | Cross-site writes or privilege abuse. Existing session and request-header/origin CSRF check, strict limits, active-token check and session revalidation before the transaction. No endpoint, executable or target address is accepted. |
| `GET /api/v1/network/collector-policy`, `POST /reports`, `POST /speed-admission` | Credential replay, target spoofing and storage abuse. Require a non-revoked incumbent collector token, strict report size and typed fields, token-specific grant, rate and storage caps, per-source report deduplication, a global pre-transfer speed fence, bounded observation timestamps, and token revalidation after the body. The cookie session cannot submit a report. |
| Collector OS/network | Injection, SSRF, DNS rebinding, redirect, proxy leakage and data exfiltration. Fixed Windows binaries and arguments without shell, explicit local target/port plus server grants, literal addresses, verified TLS for private reporting and speed, no command API or scans. Configure OS egress at commissioning. The branch does not change firewall, routing, router or tailnet settings. |
| Evidence and resource use | Forged causes, model execution and measurement abuse. Deterministic question catalogue only, no prompts, no execution or probe calls from Ozo. Corroboration and timestamps, uncertainty on conflict or missing data, bounded workers, deadline, budget reservation and storage caps. |

Migration `0004_network.sql` is additive in the authoritative migration chain. Secure an encrypted pre-upgrade SQLite backup with the existing backup procedure. The app’s import restores profile and existing telemetry only. Network state travels in whole-database backups and is never imported through the profile-only restore action. To stop probes before rollback, stop collectors and unset local opt-ins, unset the host opt-in and disable collection. An in-flight cycle can finish within its deadline; its reports are refused once gates are closed.

For a binary rollback, stop the upgraded host and keep its upgraded database, WAL and SHM files together for investigation. Use a separate volume copied from the pre-upgrade backup with the v0.3.0 binary. Do not start v0.3.0 on the upgraded volume. Confirm database integrity and the pre-upgrade schema. Clear restored sessions, revoke restored collector tokens, review restored accounts and keep networking and real inference disabled before access resumes. Verify login, basic profile and Fleet reads, then retain the upgraded volume privately until review is complete. Follow the existing v0.3 rollback guide for exact operational steps.

## Draft acceptance boundaries

- Real throughput accuracy, accuracy on the user’s ISP, Windows locale variants, Wi-Fi capability and physical resource use are pending commissioning. Tailscale control-plane presence can differ from service reachability.
- The first dashboard uses bounded recent history and per-path hourly means, loss and jitter. Percentiles, automatic link-family/interface attribution, automatic gaming/streaming detection and sustained line-rate benchmarking are outside this draft.
- A settings change or credential revocation takes effect at the next policy check and immediately prevents new server writes. The collector does not continuously poll while a bounded cycle runs. There is no speed scheduler or automatic catch-up.
- A full operational review should confirm endpoint choice, private egress, backups, disk growth and Windows access permissions before enabling probes.

## Disposable validation

The v0.3.0 tag’s own migrator created an isolated database with a seeded profile. The SQLite backup opened with the v0.3.0 binary on a separate volume after the draft applied exactly one migration. The old binary refused the migrated database. Both the pre-upgrade copy and the upgraded test database passed SQLite integrity checks.

A synthetic seven-day workload replayed 2,016 reports from one collector with eight five-minute ICMP paths. It retained 16,128 detailed and 1,344 hourly rows. After WAL checkpoint the database was 10,190,848 bytes. Ingestion took about 27 seconds and process RSS was 148,811,776 bytes at the end. This single-process run used a disposable development environment. It supplies no hardware latency, CPU, memory or disk measurement for the Lenovo. The global row ceiling shortens effective retention when several paths or collectors report more frequently.

The browser CI job uploads desktop, tablet, phone and Ozo captures from its isolated, explicitly labelled demonstration.

## Desktop reporting gaps and independent verification

A desktop that loses its route to Mission Control may still be running. If its internet goes down but the host is reachable over an approved local path, it can still report bounded failed internet checks. If the desktop also loses the reporting path, Mission Control receives no new samples from it. Existing observations retain their timestamps and age into **No recent report** after three configured intervals. Silence creates no failed probe or outage. If collection is explicitly disabled, the token revoked or the target grant removed, the dashboard labels that path **Monitoring stopped**. The next snapshot and active Ozo diagnosis exclude that path from current health calculations. Historical views and retrospective questions keep the observations within their existing retention limits.

After separate commissioning approval, an independent Lenovo collector can use its own enrolled credential and approved targets for the desktop and its remote service, plus gateway and internet checks for context.

| Lenovo evidence | Interpretation |
| --- | --- |
| Lenovo reports fresh successful desktop ICMP and TCP service probes while desktop telemetry is stale | The tested desktop and service port responded from the Lenovo. Investigate the desktop collector, reporting path or token. |
| Lenovo is reporting, its gateway check succeeds, and its desktop or remote-service check fails | The tested path or service is unreachable from the Lenovo. Sleep, service availability, firewall policy or a path problem remain possible. |
| Lenovo reports local checks but its approved internet checks fail | Compare the desktop's LAN and remote paths separately. A local desktop probe can still succeed during an internet outage. |
| Both collectors are silent, or independent checks are unavailable | Mission Control lacks a current vantage point. Check collector and host reachability before diagnosing the desktop. |

Tailscale online and offline are passive control-plane reports. The reported direct or relayed path is a separate observation. An active ICMP reply confirms device reachability from its collector. A separate successful TCP handshake confirms reachability of the configured service port from that vantage point. The handshake does not establish that an application session succeeded. Ozo exposes four distinct historical lookups for these evidence classes. Reviewing this procedure does not authorise any real collection or setup.
