# Mission Control operating manual (v1.0)

Mission Control is a private command centre for one trusted operator. Every live capability is **off by default**; nothing connects to an external account, spends money, sends messages, deploys, or changes your network, firewall, router, Tailscale, operating system or storage.

## Daily
- **Overview and Fleet:** collector-reported figures, labelled by source and freshness. A stale figure says so.
- **Ozo:** deterministic, evidence-cited answers and recommendations. Advice only.
- **Tablet:** large-target panel with a **Controls** view for global stop, operating mode and approvals.

## Areas
| Area | What it does | Where |
| --- | --- | --- |
| Hardware and network | History with gaps and coverage, never interpolated | Fleet, Network |
| Local AI | Inspect a private Ollama runtime; model fit estimates with stated assumptions | AI Models |
| Agents | Template library, registry, queue, budgets, approvals, global stop, handovers, usage, evaluation | AI Agents |
| Business | Six separate workspaces, scoped fixture feeds, separation rules, audit trail | Business |
| Backups and resilience | Encrypted backups, verification, restore rehearsal, maintenance, incidents, rotation, configuration check | Backups |
| Settings | System readiness, capability register, commissioning | Settings |

## The states of a capability
**Unavailable** (not built), **simulated** (labelled fixtures only), **implemented** (built, off), **configured** (you switched it on), **commissioned** (switched on and you recorded an approval). Recording an approval never switches anything on. Gates and host flags are separate and manual.

## Controls you hold
- **Gates:** register, schedule and execute for agents; inspect, models and inference for local AI. All closed on a fresh install.
- **Host flags:** `MC_AGENTS_LIVE`, `MC_AI_RUNTIME_LIVE`, `MC_AI_ACTIONS_LIVE`, `MC_NETWORK_LIVE`, `MC_HARDWARE_LIVE`. All default off and are forced off in preview and simulation.
- **Global stop:** cancels unfinished agent tasks, blocks new work, survives a restart. Releasing it restarts nothing.
- **Approvals:** single use, bound to one task and action, expiring after 15 minutes.
- **Typed confirmations** guard deleting a backup, vacuuming, deleting or downloading models, restoring, moving client or financial data between workspaces, and recording a commissioning approval.

## When something goes wrong
1. Press **Global stop** if agent work is involved.
2. Open an incident (Backups page) and note what you saw.
3. Check Security events and the Configuration check.
4. Restore from the newest backup that passed a rehearsal (`docs/RECOVERY-V0.9.md`).

## Limits to remember
Only an offline fixture executes agent work. Business feeds are fixtures. There is no network client for business integrations, no Wake on LAN sender and no automatic Tailscale or NAS setup. Estimates (model fit, energy, cost) are labelled estimates; measured figures are labelled measured. The tool has not been penetration tested by an independent party.
