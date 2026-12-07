# Homelab services on the Lenovo

Each service is installed on its own, by the owner (installs need `sudo`), from a reviewed folder here. Order agreed in
the architecture review of 6 December 2026:

1. **Uptime Kuma**: availability monitoring, and Sys's first verified source. [uptime-kuma/](uptime-kuma/README.md)
2. **Jellyfin**: personal media. Prepared and reviewed, not yet installed. [jellyfin/](jellyfin/README.md)
3. **n8n**: the first real Digital Growth Studio automation. Not prepared yet.
4. **AdGuard Home, isolated test**: one explicitly configured device only (the tablet first). Not prepared yet.
5. **AdGuard for the household**: router DNS or DHCP changes only with separate approval and a tested way back.

Rules every service here follows:

- Listens on the Lenovo's loopback only. Reached through Tailscale Serve on the tailnet: never Funnel, never a router
  port forward, never public DNS.
- Official images, pinned by version and digest. Upgrades are a reviewed change to the file, never automatic.
- No Docker socket, no added capabilities, no privileged mode, bounded memory, CPU, processes and logs.
- Its own named volume for data. Stopping a service keeps its data; nothing here deletes data.
- Its own application login as well as the tailnet.
- A test in `scripts/homelab-compose.test.mjs` checks these rules on every run.
