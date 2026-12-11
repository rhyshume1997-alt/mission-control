# Dockge, Dozzle and Beszel: do they earn a place?

Evaluation, 11 December 2026. Nothing was installed or run for this; the judgement is from what already exists in this repository and
from the tools' purpose as published. Rule applied: prepare a tool only if it does something Uptime Kuma and Mission Control's service
view do not, **and** it does not need the Docker socket (this homelab runs no container with the socket; see `ARCHITECTURE.md`).

| Tool | What it does | What we already have | Needs the Docker socket? | Decision |
|---|---|---|---|---|
| **Dockge** | A web page to edit and start/stop Compose stacks | The reviewed `install.sh` per service, run by you over SSH with `sudo`; Mission Control shows service state, read-only | **Yes**, and it writes compose files | **Not prepared.** It is a second way to change running services that bypasses the reviewed installers and their checks, and a container with the Docker socket is root on the host. This conflicts with "installs are owner-run from reviewed files". |
| **Dozzle** | Live container log viewer | Logs are on the Lenovo (`docker logs`, bounded by json-file 10 MB x 3); Kuma shows up/down, not log text | **Yes** (read-only access to the socket is still enough to read every container's environment and so every secret) | **Not prepared.** The one real gap (reading logs without SSH) is not worth giving a web service the socket. The alternative is `ssh` and `docker logs --tail`, which the READMEs already show. Revisit with a socket proxy that exposes only container logs, if the gap hurts. |
| **Beszel** | Host and per-container CPU, RAM, disk and temperature history, with a hub and an agent | Kuma = availability; Mission Control's Sys will read Kuma; `inspect-lenovo.sh` = point-in-time facts; nothing records RAM or disk **over time** | The agent wants the socket for container stats (optional; host metrics work without it) | **Candidate, not prepared yet.** It is the only one of the three that answers a question we cannot answer today ("did RAM climb last week?"), and it supports the 80% RAM / 85% disk budget. Before preparing it: run it without socket access (host metrics only), pinned, on its own network, loopback plus Serve, authenticated. Needs about 100 MB and a decision whether Mission Control's own Sys view should grow this instead, to avoid a second dashboard. **Owner decision.** |

Summary: none of the three is prepared. Dockge and Dozzle duplicate things already done more safely, and their socket access is
disproportionate. Beszel is the only one worth a later look, and the question to answer first is whether Mission Control's Sys
should show history rather than adding another web page to maintain.
