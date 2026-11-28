# Integration capability register

Status values are the only ones the UI may use. Nothing below is connected. "Documented" means the vendor publishes an interface. It is not a promise that your hardware speaks it.

| Integration | Role | Interface used for planning | First status | Host | Permission ceiling | Unsupported or refused |
| --- | --- | --- | --- | --- | --- | --- |
| Mission Control collectors | Fleet telemetry | Existing bearer protocol | implemented in v0.1.0, not enrolled | Windows and Ubuntu hosts | Telemetry and heartbeat only | Shell, Wake-on-LAN, Docker socket in the app container |
| Tailscale | Remote access | Admin API `GET /api/v2/tailnet/{tailnet}/devices`; local `tailscale status`; Serve as already documented | not configured | Lenovo | Read devices. Exit node and Funnel off | Funnel, public ports, ACL edits from the assistant |
| Ollama | Local chat and embeddings | Official HTTP: `/api/chat`, `/api/embed`, `/api/tags`, `/api/ps` on localhost of the desktop, reached over the tailnet | not configured | Desktop | Generate on models you installed | Silent cloud fallback, arbitrary pulls without approval |
| LM Studio / llama.cpp | Alternative local servers | Their OpenAI-compatible local HTTP, if you run one | unsupported until a version is chosen | Desktop | Same as Ollama | Treating a desktop UI subscription as an API |
| OpenAI, Anthropic, xAI, Gemini | Optional cloud models | Vendor HTTPS APIs, user-supplied keys | disabled | External | Explicit per-request privacy class | Using a chat subscription as if it were an API key |
| Home Assistant | Smart home and meters | REST `/api/states` and, later, WebSocket. Long-lived token scoped to selected entities | not configured | Lenovo only if RAM allows, else desktop is the wrong always-on place | Read pinned entities. Service calls only after approval design | Inverter setting writes, locks without a separate grant |
| Solar vendors | Generation and grid flow | Home Assistant integrations where they exist: SolarEdge, Fronius, SMA, SolaX are documented by Home Assistant. GivEnergy, FoxESS, Solis, Growatt, Huawei, Enphase, Sunsynk need a match to the real model | unsupported until the nameplate is known | Via Home Assistant | Read only | Settings changes, unofficial firmware, guessed Modbus maps |
| Forecast.Solar / Solcast / Open-Meteo | Forecast, not measurement | Their HTTP APIs, each with its own account or fair-use rule | disabled | External | Read forecast | Presenting a forecast as measured kWh |
| Smart plugs | Appliance energy | Home Assistant, Matter, Zigbee, or Wi-Fi, only for a named supported model | not purchased | Coordinator on the Lenovo or a dongle | Read energy. Switching only for loads you mark flexible | Desktop, Lenovo, router, ONT |
| Speed test | Broadband | A CLI on a timer, or Speedtest Tracker if its footprint is acceptable | not configured | Lenovo | Run a test, store the result | Calling the package speed a measurement |
| iPerf3 | LAN throughput | Local server and client | disabled | Two of your machines | Manual or scheduled inside the tailnet | Exposure to the internet |
| Uptime Kuma | Site and service checks | Its own monitors, status read from its API or a push into Mission Control | not configured | Lenovo | Read status | Monitoring customer systems in this phase |
| AdGuard Home or Pi-hole | Optional DNS filtering | Admin API, query log off or minimised | disabled | Lenovo | Read counters | Sole household DNS, storing family history |
| UFW | Host firewall | `ufw status` via the Ubuntu collector | unavailable until the host is installed | Lenovo | Read | The collector does not change rules |
| Windows Defender | Endpoint health | Only if a supported read-only status command is confirmed | unsupported | Desktop | Read | Remote disable |
| Nextcloud | Files | WebDAV and OCS after a server exists | not configured, blocked on disk | External disk | Per-folder read, share only by an approval | Public upload links by default, data on the 256 GB SSD |
| Syncthing | Folder mirror | Local REST API | not configured | Each PC | Device-specific folders | Treating sync as backup |
| Restic or Kopia | Backups | CLI snapshots, check, and stats | not configured | Lenovo scheduler, repository on external or off-site disk | Backup and check. Forget only under a written policy | Deleting the only copy, keys stored only on the Lenovo |
| n8n | Workflows | Official API for workflows and executions | not configured | Lenovo if memory allows | Read executions. Start a workflow only with approval | Exporting stored credentials to the assistant |
| Sunshine / Moonlight | Streaming | Host status, no WAN port map | not configured | Desktop host, tablet and phone clients | Show status and deep link | Public 47984–48010, anti-cheat bypass |
| GitHub | Business repos | Official REST, fine-grained read token | not configured | External | Contents and checks you list | Customer repos in this phase, write tokens |
| Vercel | Deployments | Official REST, read token | not configured | External | Deployment status | Production env mutation |
| Supabase or other client data stores | Health only | Vendor status or a read-only health query you approve per project | not configured | External | Named health check | Service-role keys in Mission Control |

Adapters are tested with recorded fixtures and a fake clock. A green fixture is not commissioning.
