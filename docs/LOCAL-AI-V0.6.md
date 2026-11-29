# Local AI Intelligence (v0.6)

Binding specification: [planning/LOCAL-AI-INTELLIGENCE-V0.6.md](../planning/LOCAL-AI-INTELLIGENCE-V0.6.md). Status: software release, **uncommissioned**. No runtime is contacted, no model is loaded, downloaded, deleted or run, and no external provider is used unless the owner separately enables it on a commissioned host.

## What exists

| Area | Where |
| --- | --- |
| Runtime contracts, fixed error vocabulary, gates, action schema | `src/lib/mission/ai/contracts.ts` |
| Ollama adapter over its documented REST API, plus planned requests | `src/lib/mission/ai/ollama.ts` |
| Compatibility estimator (weights, quantisation, KV cache, overhead, free VRAM, RAM spill) | `src/lib/mission/ai/estimator.ts` |
| Model catalogue with limitations | `src/lib/mission/ai/catalogue.ts` |
| Routing recommender | `src/lib/mission/ai/routing.ts` |
| Ozo explainer (status, fit, route, contention, compare) | `src/lib/mission/ai/explain.ts` |
| Fixtures (labelled demonstration data) | `src/lib/mission/ai/fixture.ts` |
| Private transport, store, router, gates | `src/lib/mission/host/ai-*.ts` |
| UI | `src/components/mission/local-ai-intelligence.tsx`, shown on AI Models and in Ozo |
| Migration | `0007_local_ai.sql` (additive: `ai_runtimes`, `ai_gates`, `ai_snapshots`, `ai_events`, `ai_perf`) |

Adapters for llama.cpp and LM Studio are declared in the runtime kinds but refused with `adapter_not_implemented` until written.

## Security model

- **Endpoints** are `http(s)://<IPv4 literal>:<port>` in loopback, RFC 1918 or `100.64.0.0/10` only. No hostnames, credentials, paths or alternative IPv4 spellings. The cloud-metadata address is refused.
- **Transport** uses fixed documented paths, a 3 s default timeout, a 1 MiB response cap, JSON content type only, identity encoding only, and refuses redirects. TLS verification is never disabled. The address is re-checked on every request.
- **Gates** `inspect`, `models` and `inference` are independent, closed by default, changed only by an operator with CSRF protection and an audit record. A viewer or collector receives 404.
- **Host flags** `MC_AI_RUNTIME_LIVE=1` and `MC_AI_ACTIONS_LIVE=1` (the second needs the first) default off and are forced off in preview and simulation. With a gate open and the flag off, every action returns the exact request it would send and sends nothing.
- **Destructive plans** (download, delete) need the exact model name typed.
- **Runtime output is untrusted.** Names must match a safe pattern, sizes are clamped, and a runtime's own text and model output are never stored, audited or returned. Prompts are never written to the audit log, only their length.
- **Bounds:** eight runtimes, 100 snapshots and 30 days per runtime, 2,000 events and 2,000 performance records, 90 days.

## Measured versus estimated

Throughput is shown as *measured* only when a runtime reported timings from a real generation (`eval_count` and `eval_duration`). Everything else is an estimate with a range, stated assumptions and a verdict that is never a guarantee. Confidence is at most "moderate", and "moderate" requires a recorded on-disk size, known architecture and a current same-sample VRAM reading.

Estimator formulas (verified against hand calculation in the tests):

- Weights: on-disk size (±2%), or parameters × approximate bits per weight for the quantisation (-5% to +8%).
- KV cache: `2 × layers × KV heads × head size × context × bytes per element`, plus up to 10% slack. Llama 3.1 8B at 8,192 tokens in f16 is exactly 1 GiB.
- Overhead: assumed 0.4 to 1.0 GiB plus up to 5% of weights.
- Free VRAM: total minus used from the same hardware sample, so competing processes are already counted.

## Operating notes

- There is no polling loop. A runtime is read only on explicit refresh, so a snapshot is current for five minutes.
- Ozo re-judges currency at question time and treats disabled, unreachable, stale or unauthorised evidence as history, never as current state.
- Load and unload events are inferred by comparing two reads and are labelled with the gap between them.

## Rollback

0007 only adds tables. To roll back, stop the host, keep the upgraded database with its WAL and SHM, and start v0.5 against the separate pre-upgrade snapshot. v0.5 refuses an upgraded database, as for earlier migrations.

## Commissioning gates (not done)

Ollama version and API behaviour on the real Windows desktop, RTX 5080 driver compatibility, real VRAM accounting against the estimator, measured throughput on the real machines, and any decision to enable the live flags.

## Validation evidence

- Tests: 14 library tests (`src/lib/mission/ai/ai.test.ts`) and 12 host integration tests (`src/lib/mission/host/ai.test.ts`). The host tests run the real private transport against a loopback test double of the documented Ollama API, covering redirect, wrong content type, encoding, error, oversize, garbage, timeout, non-private address and path refusals, every gate and flag combination, dry runs, audit content, bounds and retention.
- Estimator: KV cache matches hand calculation for Llama 3.1 8B (1.000 GiB at 8,192 tokens), Qwen2.5 14B (1.5 GiB) and Gemma 2 9B (2.625 GiB).
- Migration rehearsal with the real v0.5 code: a v0.5 database upgraded with collectors, telemetry and hardware rows intact, all three AI gates closed, `integrity_check` ok. The v0.5 code refused the upgraded database and opened the separate pre-upgrade copy intact.
- Browser smoke at desktop, tablet and phone covers the fixtures label, the evidence sections, closed gates and no demonstration leakage. It also found, and this release fixes, a pre-existing phone overflow on the AI Models page.
- Performance (synthetic, in one process): snapshot ingest of 60 models p50 0.70 ms, p95 1.22 ms, 585 microseconds CPU, database 2.0 MiB at the retention caps. Estimator 0.18 microseconds, routing over the full catalogue 0.22 ms, an Ozo contention answer 4 microseconds. The 37 MiB RSS delta seen in this back-to-back test is an allocation-burst artefact of the same kind documented for v0.5: refreshes are explicit and rare.
