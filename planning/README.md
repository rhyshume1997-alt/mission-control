# Mission Control platform plan

Status: planning only. This branch does not change application code, `main`, or tag `v0.1.0`.

Protected baseline:

- Repository: `rhyshume1997-alt/mission-control`
- Release: `v0.1.0`
- Commit: `6f86fafa81146c2a96e5dd437fdb86edbbf7b1cc`
- Audit pull request: #1, merged, six GitHub Actions checks passed
- Verdict carried forward: SAFE WITH CONDITIONS, pending physical commissioning

Nothing in this plan is installed, connected, or measured on the Lenovo, the Windows desktop, the inverter, or a customer system. Figures for RAM and storage are planning estimates, not readings from the house.

## How to read this

[DECISIONS.md](DECISIONS.md) is the single source of truth. If a later note conflicts with it, the decision record wins until it is revised.

| Document | Contents |
| --- | --- |
| [DECISIONS.md](DECISIONS.md) | Confirmed facts, assumptions, and binding decisions |
| [01-existing-architecture.md](01-existing-architecture.md) | What v0.1.0 actually implements |
| [02-target-architecture.md](02-target-architecture.md) | Recommended shape of the platform |
| [03-modules.md](03-modules.md) | Module specifications |
| [04-integration-register.md](04-integration-register.md) | Capability register for proposed adapters |
| [05-resource-budget.md](05-resource-budget.md) | What 8 GB and 256 GB can hold |
| [06-energy-and-solar.md](06-energy-and-solar.md) | Energy, solar, and scheduling |
| [07-security.md](07-security.md) | Permissions and controls that must survive expansion |
| [08-data-and-events.md](08-data-and-events.md) | Storage, retention, and events |
| [09-threat-model.md](09-threat-model.md) | Threats before implementation |
| [10-roadmap.md](10-roadmap.md) | Challenged release sequence |
| [11-purchasing.md](11-purchasing.md) | Staged purchases |
| [12-interface.md](12-interface.md) | Navigation and labelled concepts |
| [13-testing.md](13-testing.md) | Acceptance and what a simulation does not prove |
| [14-commissioning.md](14-commissioning.md) | Hardware questionnaire |
| [15-questions.md](15-questions.md) | Blockers and questions |
| [design/ozo.md](design/ozo.md) | Ozo name, mark, and motion |
| [design/ozo-character.md](design/ozo-character.md) | Locked character, poses, and asset notes |
| [design/ozo-personality.md](design/ozo-personality.md) | Official personality and modes |
| [design/ozo-behaviour.md](design/ozo-behaviour.md) | When each animation is allowed |

Concept images in [concepts/](concepts/) use example layout only. They are not screenshots of v0.1.0 and they are not live telemetry.
