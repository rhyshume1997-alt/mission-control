# Mission Control v0.4 network intelligence

**Status:** Implementation conditionally approved for a draft branch from v0.3.0. Live integration, commissioning, merge and release require separate approval.
**Baseline:** v0.3.0 at `37df399100efdf4f2f65a62ed5685079f1e82b3a`.
**Scope:** Read-only monitoring on approved devices and paths. No router or firewall changes, device blocking, discovery sweeps, packet capture, exit-node changes, split-DNS changes, or Tailscale Funnel.

## User outcome

The operator can see whether a problem affects the Lenovo, a particular device or service, local DNS, the internet path, or Tailscale. Network history can answer when a symptom began and whether it recurs. Ozo can explain recorded evidence and suggest manual checks. The dashboard reports which facts are known, stale or unavailable and keeps measurements separate from the broadband plan and diagnostic hypotheses.

## Binding implementation requirements

- Windows 11 is the first desktop collector target. Prefer an authenticated collector or fixed approved service check for device availability. Report Wi-Fi signal when the Windows interface supplies it, with its actual unit and source. An unavailable signal, sleeping device, missing permission or stale collector is different from a failed probe.
- The Network dashboard retains the Mission Control shell and visual design. Show current health, internet status, measured download/upload, device and Tailscale availability, latency and loss history, outages and recovery, timeline and Ozo recommendations. Demonstration samples are labelled and isolated from measured history.
- Provide focused Ozo questions for slow internet, Hyperoptic versus Wi-Fi, remote desktop, change over time, direct versus relay and last device response. Each answer includes dated recorded observations and confidence, and separates observations from suspected causes. Use deterministic explanations in this increment. Real inference stays disabled.
- Operator-approved settings control interval, probe timeout, concurrency, throughput budget and retention within hard limits. Windows restarts, sleeping devices, no permission, disrupted connectivity and interrupted speed tests must never fabricate zero measurements or trigger catch-up work.
- Validate isolated fixtures for gateway, WAN and DNS failures, intermittent loss and latency, device offline, direct/relay, stale data, missing permissions, speed timeout, invalid targets, contradictory evidence, unsupported conclusions, disabled collection, retention and recovery. Browser tests prohibit external requests. No physical installation, live activation, release tag or merge is authorised.

## Measurement design

Use the existing collector model and SQLite host. A separately enabled, unprivileged Lenovo collector is the initial WAN and gateway vantage point. Explicitly enrolled devices can contribute their own heartbeat or point-of-view measurements. Record the collector and configured path for each sample. Keep a wired baseline separate from Wi-Fi when interface information is available. One path cannot measure every device’s experience.

| Signal | Proposed method and interpretation |
| --- | --- |
| Broadband reachability | Compare a configured local gateway check with bounded checks to two independent approved internet targets. A failed target is a target failure until other evidence corroborates an outage. Record automatic link type and family only when the collector provides them. |
| Device availability | Prefer existing authenticated heartbeat. Optional fixed service checks record reachability from a named vantage point. Use **reachable**, **unreachable from this vantage point**, **stale**, or **unknown**. Sleeping devices, firewalls, revoked tokens and collector outages remain distinct where evidence permits. |
| Latency | Measure round-trip time with a monotonic clock on an approved path. Keep ICMP, TCP connection and application or DNS timings in distinct series. Report median, p95 and sample count where sufficient. |
| Jitter | For the initial dashboard, report mean absolute difference between consecutive successful RTT observations where no sample was missed between them. Expose the pair count and measurement window. Label this RTT variation. |
| Packet loss | For an approved ICMP probe, divide timed-out sent probes by sent probes and report the numerator and denominator. Permission and collector errors are unavailable. TCP/HTTP failure rates have separate labels. Policy that drops ICMP can look like loss on that probe. |
| DNS health | Query one fixed public canary through the configured resolver. Record elapsed time and result class such as success, timeout, SERVFAIL or NXDOMAIN. Query a separately approved comparison resolver only if enabled. A successful response establishes reachability for the tested lookup. Avoid storing arbitrary DNS queries, browsing history or private search suffixes. |
| Tailscale VPN | Prefer a minimised, read-only status snapshot from the enrolled host. A narrow, locally audited collector may use a pinned status interface, subject to separate review of Tailscale’s actual client contract. Show node availability, last seen and direct or relay path only when supported by the source. Distinguish stale status from a failed tailnet peer or internet path. |
| Internet speed | Use a bounded transfer to and from one approved endpoint, using inert synthetic bytes. Capture direction, payload bytes, elapsed time, server label, interface, and optional simultaneous RTT where safe. Record measured throughput as bits per second. Display the ISP package rate separately. A capped or incomplete measurement is labelled as such and has no unqualified speed rating. |

Tailscale access uses existing private network architecture. Mission Control gets no daemon socket, reusable admin token, policy editor or control interface. If a local collector requires elevated access, defer it until a read-only boundary is verified. Separate commissioning is required for a real tailnet, endpoint or probe.

## Probe guardrails and speed-test scheduling

- Default all new collectors, probes and speed schedules off. Serve recorded history when collection is disabled. Give broadband, DNS, Tailscale observations and speed tests distinct flags.
- Accept only operator-provisioned, explicitly approved targets and fixed probe types. Commit the allowed methods and paths to code or controlled deployment configuration. Do not accept browser or model-supplied URLs, arguments or credentials. No redirects, DNS rebinding, proxy discovery, shell interpolation or subnet scans. Validate the resolved and connected address against approved scope. Deny loopback, link-local, metadata and unexpected address classes unless a separately reviewed, named local collector capability explicitly needs the address.
- Reuse the collector credential boundary for ingestion and scope it to its reporting device. The app host and browser have no general network-probe interface. Deny unauthorised outbound traffic at the collector boundary. Each report contains a version, collector identity, sequence or deduplication ID, target ID and schema-checked bounded values.
- Propose a five-minute interval with small scheduling offsets and bounded concurrency. Cap each collector at eight configured paths initially. Use short probe timeouts, a small fixed packet/request count, and no retry storms. Stop new work and cancel outstanding work when a flag is disabled.
- Start with operator-triggered speed tests only. A scheduled mode can be reviewed after the manual trial, with a maximum check frequency of six hours and at most two completed or attempted tests daily. Propose one test at a time, a 30-second total deadline, 64 MiB of payload per direction, and a 256 MiB daily payload budget covering partial attempts. Count overhead separately when measurable. Enforce the budget before and during transfer. No queued catch-up. Record skipped tests with a reason.
- Manual pause, active gaming or streaming protection, a constrained connection, and ambiguous device state should block disruptive testing. If activity or budget status cannot be established, skip the scheduled test. Ozo cannot run a test. Approval of the speed endpoint must cover its handling of source IP, retention, bandwidth impact and costs.

## History and dashboard

Propose indexed SQLite tables for probe samples, hourly summaries, and speed-test outcomes. Keep per-metric and per-path retention independent. A sample includes observed and received times, measurement window, collector and opaque target ID, method, value and unit, counts, and quality state. Write accepted reports idempotently. Reject implausible or malformed reports. Synthetic fixtures are visibly labelled and stay out of the production metric series.

- Initial budgets for review are seven days of detailed observations, 90 days of hourly summaries, and 90 days of speed-test history. Propose ceilings of 20,000 rows each for samples and summaries, 200 speed-test rows and 32 MiB for the network module’s logical storage. Apply the tighter budget when age and size limits differ. Treat storage pressure as a collection skip, retaining existing Ozo data and safety state. Confirm growth and impact on snapshot sizes with a disposable load test.
- Aggregate counts before computing loss. Weight average metrics by sample count. Calculate percentiles only from suitable source distributions and sufficient samples. Preserve coverage, last observation and known gaps. Exclude unmeasured periods from availability denominators and show them separately. A missing value is unavailable and cannot contribute an artificial zero.
- Show active issues, last verified observations, baseline and configurable comparison windows. Display metric, units, measurement path and timestamp beside each chart. Retain direct versus relay and wired versus Wi-Fi filters when these are known. Provide readable history tables or summaries on tablet and phone.
- Default operator-only using current session and workspace boundaries. Any future viewer grant should expose only redacted summaries after review. Mask peer names, endpoint credentials and addresses where they are not needed. Keep raw identifiers and private DNS details out of audit payloads, notifications and model requests.

## Ozo explanations from verified telemetry

Extend Ozo with an explicit **Explain these results** action. The server assembles a compact, typed evidence bundle from recent validated observations the operator is authorised to view. It includes evidence IDs, source, age, quality, scope, units and coverage. It excludes credentials, untrusted device names, raw DNS queries, URLs, and private peer identifiers. The browser shows which observations will be sent.

Use deterministic checks first for evidence freshness, metric conflicts and likely categories. For example, a reachable gateway and approved internet endpoint alongside repeated failures against the configured DNS resolver supports a DNS-path hypothesis from that collector. It cannot prove that the ISP or the entire household is affected. Show the hypothesis, quality and a manual verification step.

If local inference is later enabled separately, pass the approved bundle as untrusted data through the existing Ozo adapter. Keep existing model allowlists, admission, cancellation and quarantine. Bound bundle size. Require evidence IDs on factual claims and links to the rendered observations. Suppress unsupported claims and label uncertain recommendations. If the model is unavailable, stale evidence is all that exists, or citations fail validation, provide deterministic findings or ask for a manual check. Never route to a hosted model. Recommendations have no action permissions and cannot execute a command, generate a probe target, change a policy, or trigger a speed test.

## Acceptance and rollout

| Gate | Required evidence |
| --- | --- |
| Measurement correctness | Fixtures for independent endpoint failure, WAN outage, DNS failure, stale collector, sleeping device, tailnet status loss, direct/relay unknown, intermittent loss and sparse p95. Validate formulas and distinct series. |
| Isolation | Deny unauthorised inventory reads, target substitution and out-of-scope egress. Verify no general command channel or network change capability. Keep CI on synthetic clocks and fake endpoints. |
| Scheduling and limits | Verify disable, cancellation, skipped tests under activity or uncertain status, no catch-up, concurrency and byte limits across partial failure and restart. Exercise retention with disposable data. |
| Ozo | Verify scoped evidence, citations and stale/conflicting telemetry cases. Test malicious metadata as data, no side effects, offline deterministic summaries and no cloud fallback. |
| User interface | Verify desktop, tablet and mobile layouts, accessibility, distinction between estimated or package data and observed data, and clear status when offline. |
| Migration and recovery | Add an additive migration only after review. Rehearse with v0.3.0 and an encrypted pre-upgrade snapshot on separate disposable volumes. Disable flags and collectors to stop network work. For binary rollback, keep the upgraded database and WAL/SHM and start v0.3.0 on a separate pre-upgrade volume. Apply existing restored-account, session and collector credential precautions. |

Implementation approval is limited to the feature branch and isolated fixtures. Separately approve live monitoring, endpoints, collection intervals and retention before hardware commissioning. Ozo inference remains off unless approved independently.

## Decisions for review

1. Confirm the Lenovo as the first vantage point and identify the supported Tailscale status interface.
2. Approve explicit reachability, DNS canary and speed endpoints plus their privacy and egress boundaries.
3. Confirm probe frequency, measurement ceilings, storage retention and viewer access.
4. Approve deterministic explanations first and the proposed evidence-only local Ozo integration.

[Original planning roadmap](https://github.com/rhyshume1997-alt/mission-control/pull/2) · [v0.3 migration and rollback](https://github.com/rhyshume1997-alt/mission-control/blob/37df399100efdf4f2f65a62ed5685079f1e82b3a/docs/OZO-V0.3.md)

## Draft delivery decisions

The draft uses passive Windows Tailscale status and fixed probes, with local address approval independent from the opaque server grant. The reference Tailscale contract is v1.92.5. IPv4 and English Windows command output are supported initially. The module shows means and counts. Percentiles and automatic interface attribution require later measurement work.

The first release candidate has no speed scheduler. A separate manual opt-in, per-directory lock, durable workspace-wide admission with a rolling 24-hour budget, and fixed HTTPS contract govern speed attempts. Manual operators check workload and connection suitability. The ordinary collector finishes an already-started bounded cycle when policy is disabled and its pending report is refused. Subsequent cycles make no approved-target requests. Chart windows and storage are bounded, and all inference remains disabled.

The [implementation and commissioning notes](../docs/NETWORK-V0.4.md) specify the actual contracts, limits, threat model and rollback procedure. Separate approval still applies to live endpoints and Windows commissioning.

## PM review evidence rules

Separate active ICMP device replies, configured TCP service handshakes, passive Tailscale control-plane presence and passive direct or relay observations. Keep each historical lookup and its original timestamp distinct. Changes to grants, tokens or collection gates remove affected evidence from current diagnosis. Retained history continues to support retrospective questions. A reporting gap is stale evidence and starts no outage by itself. Compare against an independently enrolled Lenovo vantage point after separate commissioning approval.
