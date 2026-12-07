# Homelab services on the Lenovo

Each service is installed on its own, by the owner (installs need `sudo`), from a reviewed folder here. Order agreed in
the architecture review of 6 December 2026:

1. **Uptime Kuma**: availability monitoring, and Sys's first verified source. [uptime-kuma/](uptime-kuma/README.md)
2. **Jellyfin**: personal media. Prepared and reviewed, not yet installed. [jellyfin/](jellyfin/README.md)
3. **n8n**: the first real Digital Growth Studio automation. Prepared and tested with stand-in commands, not yet
   installed. [n8n/](n8n/README.md)
4. **AdGuard Home, isolated test**: one explicitly configured device only, over Tailscale (DNS starts on loopback and moves to the Lenovo's Tailscale address only after the reviewed checks, the owner's confirmed Tailscale grant and a correlated client-address probe). Prepared and tested with stand-in commands, not yet installed; the owner session is [adguard/INTEGRATION-CHECKLIST.md](adguard/INTEGRATION-CHECKLIST.md) (NOT RUN). [adguard/](adguard/README.md)
5. **AdGuard for the household**: router DNS or DHCP changes only with separate approval and a tested way back ([adguard/HOUSEHOLD-ROLLOUT.md](adguard/HOUSEHOLD-ROLLOUT.md), not approved).

Rules every service here follows:

- Listens on the Lenovo's loopback only. Reached through Tailscale Serve on the tailnet: never Funnel, never a router
  port forward, never public DNS.
- Official images, pinned by version and digest. Upgrades are a reviewed change to the file, never automatic.
- No Docker socket, no added capabilities, no privileged mode, bounded memory, CPU, processes and logs.
- Its own named volume for data. Stopping a service keeps its data; nothing here deletes data.
- Its own application login as well as the tailnet.
- Tests in `scripts/homelab-compose.test.mjs`, `scripts/homelab-jellyfin.test.mjs` and `scripts/homelab-n8n.test.mjs` and `scripts/homelab-adguard.test.mjs`
  check these rules on every run.

Tailnet ports for Tailscale Serve: Mission Control 443, Uptime Kuma 3443, Jellyfin 8920, n8n 5443, AdGuard Home admin page 4443 (its DNS is host port 53, loopback first then the Tailscale address, onto port 5353 in the container; not Serve).
