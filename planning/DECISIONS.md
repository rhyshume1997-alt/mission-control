# Decision record

Revised: 2026-11-28. Planning branch only.

## Confirmed facts

- v0.1.0 is tag `v0.1.0` pointing at commit `6f86fafa81146c2a96e5dd437fdb86edbbf7b1cc`. Pull request #1 merged. Checks `audit`, `build`, `test:collectors`, `test:mission`, `test:template`, and `typecheck` passed.
- The production app is one Node process, one SQLite file, loopback Docker, read-only root, UID 1000, 768 MiB memory cap, 1.5 CPU, 128 PIDs. Tailscale Serve is the documented private HTTPS path. There is no public ingress.
- Accounts are operator and viewer. Collector tokens are random, stored as SHA-256, and can only post telemetry and heartbeats. There is no command channel.
- Routine restore keeps account, collector, and audit rows, including revocations, and signs everyone out. Full disaster recovery is a separate procedure.
- The desktop is Windows 11 with an RTX 5080 (16 GB VRAM) and two 4K monitors that have not arrived. CPU model, installed RAM, and disk sizes are not confirmed.
- The always-on machine is a Lenovo IdeaPad 3, Core i5-1235U, 8 GB RAM, 256 GB SSD, planned as Ubuntu Server 24.04 LTS. It is not commissioned in this repository.
- Control devices are a Galaxy Tab A8 and an iPhone that already has Tailscale.
- Broadband package is Hyperoptic 500/500 at £31 per month. Office Ethernet does not exist yet. Package speed is not a measured Wi-Fi result.
- Solar panels are installed. Inverter, battery, tariffs, and meter access are unknown.
- A 2 TB external SSD, NAS, smart plugs, and a UPS have not been purchased.

## Binding decisions

1. Do not change `main` or `v0.1.0` from this plan. Implementation waits for a later release branch.
2. Mission Control stays the interface. Do not rebuild Home Assistant, Nextcloud, n8n, Ollama, or Sunshine inside it.
3. The Lenovo is the control plane. It must keep working while the desktop is off. It is not the GPU, photo library, or camera recorder.
4. The desktop is allowed to be off. Local inference then shows offline. Private prompts are not silently sent to a cloud model.
5. No Tailscale Funnel, no router port forwarding, and no public admin ports.
6. A chat subscription is not an API key. Local execution, a vendor API, and a consumer subscription are three different things.
7. Home Assistant, once chosen, is the bus for plugs, climate, and inverter sensors. Mission Control reads a scoped token. It does not write inverter settings.
8. Solar vendor choice waits until the installation is identified. Battery UI stays hidden until a battery is confirmed.
9. Nextcloud does not go on the internal 256 GB SSD. File sync is not a backup.
10. SQLite remains the only Mission Control database until a measured limit is hit. Migrations stay in `src/lib/mission/host/db.ts`. The removed Postgres and Grok broker stack stays removed.
11. Each adapter has its own flag, health, and failure. One dead integration cannot blank the shell.
12. The assistant starts read-only. Shell, Docker socket, database files, and production credentials are never given to a model.
13. Energy scheduling starts as advice. It does not wake, sleep, or power-cycle machines, and it does not switch the Lenovo or the desktop through a plug.
14. AdGuard or Pi-hole must not be the only DNS path for the house. The router keeps a known-good resolver.
15. Customer systems stay disconnected. Business pages may show status only after separate read-only credentials exist.
16. Example screens and demonstration mode stay labelled. A missing sensor remains null.
17. The RTX desktop does not sit behind a consumer 13 A smart plug.
18. Approvals bind to a hash of one exact action, expire, and cannot be replayed.
19. The assistant's default name is Ozo. A setting may change the label. The platform name stays Mission Control. The mark is stable even if the label changes. Execution motion runs only after an approval.
20. Ozo's permanent character is the approved ninja in `planning/design/ozo/reference/ozo-approved.png`. Pose art may change his stance, not his design. The broken ring stays the navigation icon and the chest emblem.
21. Personality modes change wording and which gag may play. They never change permissions, approvals, or whether an action runs. Security, money, data loss, and critical infrastructure drop the gag immediately.

## Explicit assumptions

- One trusted operator, with optional viewer accounts. Not a multi-household identity system.
- Ubuntu Server 24.04 is the intended Lenovo OS and is not verified as installed.
- Tailscale on the iPhone can reach a future tailnet node. The tailnet name, ACL, and Serve hostname are not recorded here.
- UK mains is 230 V nominal. Plug ratings still have to be checked on the device itself.
