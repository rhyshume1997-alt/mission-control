# Recommended architecture

Mission Control becomes the control surface. Other programs keep doing the jobs they already do well.

```mermaid
flowchart TB
  subgraph clients [Clients]
    desk[Desktop browsers]
    tab[Tab A8]
    phone[iPhone]
  end
  subgraph lenovo [Lenovo always on]
    mc[Mission Control]
    ts[Tailscale]
    light[Uptime Kuma and small checks]
  end
  subgraph desktop [Windows desktop when powered]
    ollama[Ollama or another local server]
    sun[Sunshine]
    gpu[RTX 5080]
  end
  subgraph later [Only after capacity is proven]
    ha[Home Assistant]
    n8n[n8n]
    disk[External disk]
  end
  clients --> ts
  ts --> mc
  mc -->|read only adapters| light
  mc -->|private tailnet| ollama
  mc -->|read only| ha
  ha --> plugs[Approved plugs and inverter]
  n8n --> mc
  disk --> mc
```

## Planes

| Plane | Machine | Must stay up | Must not host |
| --- | --- | --- | --- |
| Control | Lenovo | Dashboard, sessions, small history, Tailscale | Models, camera recording, photo library |
| Compute | Windows desktop | Only while you are using it | The only copy of Mission Control |
| Storage | Future external SSD, later a NAS | Backups and large files | The only copy of the SQLite file without an off-site copy |
| Access | iPhone and tablet | Tailscale client | Admin ports on the public internet |

If the desktop is off, the Lenovo still shows fleet, notifications, and whatever local sensors it has. It shows local AI as offline.

## Adapter rule

Every integration is a module with:

- a feature flag, default off
- required configuration, named, never implied
- status: `not_configured`, `available`, `connected`, `degraded`, `disconnected`, `unsupported`, `simulated`, `disabled`
- last successful sync and last successful measurement, separately
- source attribution on every reading
- its own timeout, so a hung inverter poll cannot block sign-in
- an audit row when configuration or credentials change
- a documented permission ceiling

Simulated status is only for development fixtures. The Actual view never treats it as connected.

## What this plan refuses

- A second database "just in case". SQLite stays until retention tests show a real limit.
- Putting Nextcloud, Home Assistant, n8n, AdGuard, and Mission Control on the Lenovo together before a week of memory measurements.
- An assistant fallback that sends a private prompt to OpenAI, Anthropic, xAI, or Gemini because Ollama is down.
- Inverter write access, battery charge control, or a smart plug on the Lenovo or the desktop.
- Public sharing of the file store, Tailscale Funnel, or Wake-on-LAN in the first integrations.

## Navigation without nineteen peers

The rail groups pages. A disabled module disappears from its group. Empty groups disappear.

- Today: Overview, Notifications, Approvals, Activity
- Intelligence: Assistant, Models, Agents, Knowledge
- Infrastructure: Fleet, Network, Security, Backups, Gaming
- Home: Energy, Solar, Smart Home
- Work: Automations, Business, Cloud
- System: Settings

v0.1.0 pages stay. New pages are added only when their flag exists, so a half-built module is not a dead menu item.
