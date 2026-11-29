# Mission Control v0.6 Local AI Intelligence: binding specification

Status: binding for this release. Baseline: v0.5 on `main` (`931ffd4`). Reuses the v0.3 Ozo inference foundation, the v0.5 Hardware evidence and the platform module and permission model. Nothing here activates a real runtime, real inference, a model download or deletion, or any external provider request.

## Scope

An extensible local AI runtime management platform. Ollama is the initial adapter. Adapter contracts for llama.cpp, LM Studio and other runtimes are defined and declared unsupported until implemented.

## Requirements

| ID | Requirement |
| --- | --- |
| R1 | **Runtime discovery** only through explicitly configured private endpoints: an IPv4 literal in loopback, RFC 1918 or the 100.64.0.0/10 tailnet range, with a port. No hostnames, no redirects, no credentials in URLs, at most eight runtimes. |
| R2 | **Normalised snapshot** per runtime: availability, version, installed models, loaded models, architecture, parameter count, quantisation, context length and configured context, storage consumed, GPU and CPU allocation, dedicated VRAM, and runtime errors as fixed codes. |
| R3 | **History**: load and unload events derived from consecutive snapshots (labelled with their polling resolution), runtime errors, and measured performance records. All bounded and age-limited. |
| R4 | **Measured versus estimated** are separate types everywhere. Throughput is *measured* only when a runtime reported timings from an actual generation. Anything else is an estimate with a range and stated assumptions. |
| R5 | **Compatibility estimator** accounting for weights, quantisation, runtime overhead, KV cache (from architecture, context and cache type), available dedicated VRAM and RAM from hardware evidence, and competing workloads. Reports ranges, a verdict that is never a guarantee, confidence never above moderate, and missing inputs. |
| R6 | **Model catalogue**, searchable by capability, with documented limitations and an explicit statement that capabilities are qualitative guidance and not benchmarks. |
| R7 | **Ozo** answers deterministic questions about runtime state, model suitability for coding, reasoning, summarisation, research, document analysis and automation, resource contention and model comparison. Each answer separates recorded facts, derived measurements, estimates, hypotheses, recommendations and missing evidence, with timestamps, and never treats stale, revoked or unauthorised evidence as current. |
| R8 | **Routing interface**: given task requirements, privacy, context size, latency preference and cost limit, rank installed and catalogued models using capability, fit and measured performance. Routing only recommends. It never executes. Cloud routes exist as disabled placeholders. |
| R9 | **Controlled actions** (probe, model load and unload, pull, delete, inference) behind **independent** gates: `inspect`, `models`, `inference`. All default off. Changing a gate is operator-only, CSRF-protected and audited. A host live flag (`MC_AI_RUNTIME_LIVE`, `MC_AI_ACTIONS_LIVE`) must also be on, defaults off and is forced off in preview and simulation. With a gate on and live off the interface returns a dry-run plan and executes nothing. |
| R10 | **Transport safety**: fixed documented paths only, bounded response size and time, JSON content type required, redirects refused, address re-checked on every request, no data from a runtime ever reaches a prompt or a command unvalidated. Runtime output is untrusted data. |
| R11 | **Independent configuration**: the `models` module is disabled-capable. Disabled stops all of this and leaves retained history readable to authorised operators. |
| R12 | **No real inference, downloads, deletions or external provider requests** in CI or by default. Tests use deterministic fixtures and a loopback test double of the documented Ollama API. |

## Risks

| Risk | Control |
| --- | --- |
| SSRF through a configured endpoint | R1 and R10: private IPv4 literals only, no redirects, fixed paths, re-check at connect. |
| A runtime response poisons the UI or Ozo | Strict schemas, bounded sizes, names validated against a safe pattern, rendered as text. |
| Model deletion or pull by mistake | Separate `models` gate, live flag, dry-run default, audit, confirmation token required for destructive plans. |
| Over-confident compatibility claims | R5: ranges, assumptions, no guarantee wording, confidence capped. |
| Resource use on the 8 GB Lenovo | Bounded tables, no polling loop in this release (explicit refresh only), small snapshots. |
| Stale evidence presented as current | Reuse v0.5 currency rules; fail closed. |

## Acceptance criteria

1. All seven existing CI checks pass and new tests cover each requirement positively and negatively.
2. Estimator results are reproducible and reviewed against hand calculation for at least three catalogue models.
3. Every gate and flag combination is tested, including the dry-run path and denial for viewers and collectors.
4. The loopback Ollama double exercises the real transport, including redirect, oversize, wrong content type, non-private address and timeout refusals.
5. Migration 0007 is additive, rehearsed from a v0.5 database, and the old binary refuses the upgraded database.
6. Browser smoke covers desktop, tablet and phone for the new surfaces.
7. No real runtime, GPU or external service is needed by CI.

## Out of scope

Running inference for real, downloading or deleting models, cloud provider adapters beyond disabled placeholders, agent orchestration (v0.7).
