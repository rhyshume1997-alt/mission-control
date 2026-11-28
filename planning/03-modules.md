# Module specifications

Each module is optional. The shell, session, and fleet from v0.1.0 still load if every new flag is off.

Shared acceptance for every module:

- Disabled means no network call and no menu entry.
- Failure shows the last good reading, its time, and the error. It does not invent a zero.
- A viewer cannot change configuration. An operator can. A collector token cannot.
- Example data used in design is labelled `simulated` and is absent in Actual mode.

## Today

### Overview

Purpose: show only what needs a decision today.

Widgets, each removable and stored per device class (desktop, tablet, phone): time, weather if a source is later approved, solar, home load, grid import and export, cost today, broadband versus the 500/500 package, Tailscale, desktop reachability, Lenovo reachability, CPU and GPU, storage free, loaded models, agent state, failed workflows, backup age, site checks, GitHub if connected, approvals, notifications.

The daily briefing is a generated list of exceptions, not a dump of healthy widgets. If nothing failed, it says so. Layouts are separate for 4K, 1920×1200 landscape, and the phone.

### Notifications

Categories: critical, warning, information, approval, completed, failed. History, read state, dismiss, snooze, grouping, and duplicate suppression by source plus subject. Lock-screen text must be generic ("Mission Control needs you"), with detail only after unlock. No external push account in the first build. In-app is enough.

### Approvals

One queue for model downloads, paid API calls, agent runs, wake requests, routine changes, external workflow runs, document shares, customer-system access, config changes, and restores.

A row stores the requester, reason, target, impact, cost estimate, permission, expiry, and the SHA-256 of the canonical action JSON. Approve runs that payload once. Reject and expiry are terminal. Missing or mismatched hash means reject. The audit log stores who acted and when.

### Activity

Existing audit page, extended later with the shared event type. It is not a second log.

## Intelligence

### Ozo

Ozo is the assistant. The display name is a setting and defaults to Ozo, spelled with a capital O and lowercase zo. Renaming it does not rename Mission Control, and it does not change the mark. Conversations, search, favourites, model choice, streaming, Markdown, attachments, and deletion live in Mission Control. Speech in or out is a later flag. The mark and the listening, thinking, responding, and approved-execution motions are specified in [design/ozo.md](design/ozo.md).

Providers to evaluate, not enable: Ollama on the desktop (`POST /api/chat`, `POST /api/embed`, `GET /api/tags`, `GET /api/ps` as documented by Ollama), LM Studio's local server, llama.cpp's server, and optional OpenAI, Anthropic, xAI, and Gemini APIs. A consumer chat subscription is not accepted as an API credential.

Routing can recommend a model from task size, privacy class, desktop reachability, free VRAM if the collector actually reported it, context length, and a cost estimate. You can override. Privacy class `local_only` never leaves the tailnet. There is no automatic commercial fallback.

Tools, later, call Mission Control read APIs as the signed-in user: overnight business exceptions, solar today, backup age, desktop cost if a meter exists. The model does not receive a shell, the Docker socket, or the database file.

### Models

Inventory from the local server when the desktop answers: name, size on disk, estimated VRAM from the publisher's card, whether it is loaded, licence, and version. Tokens per second and energy are shown only after a measured run, and labelled measured. Downloads are queued, check free disk, and require approval. No arbitrary executable "models" from random URLs.

On 16 GB VRAM, small and mid-size quantised models are the realistic set. A 30 B-class model, a vision model, and a desktop session at the same time are a measurement problem, not a recommendation. Do not publish a tokens-per-second number until `nvidia-smi` and a local run exist.

### Knowledge

Separate spaces: Personal, Mission Control, Build AI Here, Tolra, RDH Coaching, JNR Engineering, Marpet Fabrications, and other named projects. No cross-space retrieval. Ingestion is explicit per file. Types: PDF, DOCX, text, Markdown, CSV, and source. Index time, failure, and version are stored. Deleting a source deletes its chunks.

Start with SQLite full-text search. Add a local embedding model and `sqlite-vec` or an equivalent only after a corpus is large enough that search fails. Do not stand up a separate vector database on the Lenovo for an empty library. Answers that use documents must cite the source. Retrieved text is untrusted data, not instructions.

### Agents

A registry of work you can actually see. Official APIs where they exist. Manual status where they do not. Do not claim access to Claude, Codex, or Grok subscription transcripts.

A future queue has priority, dependency, schedule, timeout, cancel, concurrency cap, idempotency key, and approval. Agents cannot widen their own grants. Collaboration between agents is out of scope until a single agent can be audited.

## Infrastructure

### Fleet

Extends the current collectors. Add history within a retention budget, SMART only if the drive and the OS expose it, and alerts for temperature, disk, and a sustained load you define. Unsupported Windows temperatures stay null. Last good sample keeps its timestamp when the collector drops.

### Network

Separate faults: WAN down, Wi-Fi down, DNS down, Tailscale down, one device down, one website down. Do not call all of them "internet down".

Package expectation is 500 Mbit/s down and up. A tile labelled "package" is not a measurement. Full tests about every six hours, skipped when a protected state is known (active Sunshine session or a manual "do not test" flag). Between tests, a small HTTP or ICMP check to a chosen target. iPerf3 is optional and local only.

Prefer a short `speedtest` or an equivalent CLI invoked by the Lenovo over a second dashboard stack. Speedtest Tracker is a candidate only if its extra database is still cheap after measurement.

### Tailscale

Read devices through the official API (`GET /api/v2/tailnet/{tailnet}/devices`) or `tailscale status` on the Lenovo. Show name, OS, addresses, last seen, and key expiry when the payload includes them. Relay versus direct is shown only if the source provides it. Exit node stays off until you approve it. Funnel stays off.

### Security centre

Approved inventory, UFW status from the host collector, Windows Defender only if a supported read API is available, certificate expiry for names you list, and dependency audit results you choose to upload. Unknown devices are alerts, not automatic blocks. DNS filtering statistics only if AdGuard is installed with a recovery path. No packet inspection of the household.

### Backups

3-2-1 for the classes that matter: Mission Control database, Lenovo configuration, documents, future Nextcloud, conversations, knowledge, Home Assistant, and n8n exports. Restic is the preferred first tool because it is a single binary with encryption, snapshots, `check`, and `forget`. Kopia is the alternative if its UI is worth the extra memory after a trial. Windows recovery remains the vendor image tool, not a Restic myth.

Show last success, last attempt, next run, size, location, encryption, `check` result, and the date of the last restore rehearsal. `check` is not a restore test. Retention must be configured before any forget runs. Recovery keys do not live only on the Lenovo. NAS RAID is not a backup.

### Gaming

Sunshine on the desktop, Moonlight on the tablet and phone, traffic limited to LAN or the tailnet. The module shows host up, service up, GPU and network if the collector is live, and shortcuts. It does not open WAN ports and it does not evade anti-cheat. The Tab A8 is 1920×1200. Streaming 4K to it is wasted. Whether 1080p60 is comfortable is untested on this tablet.

## Home

### Energy

Watts are a rate. Kilowatt-hours are the integral. Cost uses the tariff row that was in force at that time, plus standing charge if you enter it. GPU board power is not wall power. Homelab load is not added again on top of whole-home load.

Tariffs are entered by you. There is no assumed unit rate. Projections are labelled estimates.

### Solar

See [06-energy-and-solar.md](06-energy-and-solar.md). Hidden battery section until confirmed. No inverter writes.

### Smart home

Home Assistant is the integration. Mission Control shows rooms and entities you pin. Routines (work, gaming, away, night, morning, energy, solar surplus) list their actions and need approval when edited. Locks, alarms, and cameras are a separate permission. No safety-critical automation. No DIY instructions for fixed wiring.

## Work

### Automations

n8n is the engine. Mission Control lists workflows and executions from n8n's API if you create an API key. It does not receive n8n credential exports. Categories match the product areas. Every workflow needs a purpose, a timeout, and an idempotency key. No automatic retry of mail, payments, or customer writes. Suggested workflows in the brief are proposals, not installed.

### Business

Workspaces for Tolra, Build AI Here, RDH Coaching, JNR Engineering, Marpet Fabrications, and later clients. Read-only tokens, separate from homelab tokens. Nothing is connected in this phase. A smart-home routine cannot call a customer API.

### Cloud

Nextcloud is the likely full private cloud, after an external disk exists. Until then, Syncthing can mirror a few folders and must be described as sync, not backup. The Lenovo internal SSD is not the photo library. Sharing is per folder, over the tailnet, not a public link by default.

## Settings

Keeps sessions, viewers, backup, restore, and module flags. Flags are the switch that hides a module.
