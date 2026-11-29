# Roadmap

1. **Foundation.** Interface, tablet panel, labelled demonstration data. Done.
2. **Host foundation.** SQLite, sessions, sync, collector protocol, Windows and Ubuntu agents, backup and restore. Implemented and tested here. Not installed on hardware.
3. **Local AI.** Ollama inventory and NVIDIA metrics from a real `nvidia-smi` run. Chat only after a private endpoint is configured.
4. **Business, read-only.** GitHub, Vercel, uptime, n8n history. Credentials stay separate from the homelab.
5. **Remote access.** Tailscale, then a deny-by-default channel for Wake-on-LAN and approved workflow runs.
6. **Machine storage.** Live disk trends beyond collector samples, backup jobs for the PCs, restore tests with evidence. The app database backup already exists.
7. **Product.** Modular enough for Build AI Here. Still private by default.

The in-app capability register is the list of what each area may do. "Implemented" does not mean a machine is connected.
- v0.6 Local AI Intelligence: runtime inventory, compatibility estimator, catalogue, routing and Ozo explainer behind independent gates. Software only, see [LOCAL-AI-V0.6.md](LOCAL-AI-V0.6.md).
- v0.7 first slice: business agent library, provider registry, routing, workforce roles, handovers, operating modes, usage, evaluation and daily briefing as tested libraries. See [AGENT-LIBRARY-V0.7.md](AGENT-LIBRARY-V0.7.md). Inactive until commissioned.
