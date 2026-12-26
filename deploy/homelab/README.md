# Homelab services on the Lenovo

Each service is installed on its own, by the owner (installs need `sudo`), from a reviewed folder here. Order agreed in
the architecture review of 6 December 2026:

1. **Uptime Kuma**: availability monitoring, and Sys's first verified source. [uptime-kuma/](uptime-kuma/README.md)
2. **Jellyfin**: personal media. Prepared and reviewed, not yet installed. [jellyfin/](jellyfin/README.md)
3. **n8n**: the first real Digital Growth Studio automation. Prepared and tested with stand-in commands, not yet
   installed. [n8n/](n8n/README.md)
4. **Umami**, **SearXNG** and **Stirling PDF**: website analytics, private metasearch and PDF tools. Prepared and tested with
   stand-in commands, not yet installed. [umami/](umami/README.md), [searxng/](searxng/README.md),
   [stirling-pdf/](stirling-pdf/README.md). They share one reviewed library, [lib/](lib/homelab-lib.sh).
5. **AdGuard Home, isolated test**: one explicitly configured device only, over Tailscale (DNS starts on loopback and moves to the Lenovo's Tailscale address only after the reviewed checks, the owner's confirmed Tailscale grant and a correlated client-address probe). Prepared and tested with stand-in commands, not yet installed; the owner session is [adguard/INTEGRATION-CHECKLIST.md](adguard/INTEGRATION-CHECKLIST.md) (NOT RUN). [adguard/](adguard/README.md)
6. **AdGuard for the household**: router DNS or DHCP changes only with separate approval and a tested way back ([adguard/HOUSEHOLD-ROLLOUT.md](adguard/HOUSEHOLD-ROLLOUT.md), not approved).
7. **Home Assistant**: electricity and gas use on a tablet, from the smart meter. Tested with the real image on a PC, not yet installed. [home-assistant/](home-assistant/README.md)

One architecture for all of them, the resource budget, the documented exceptions and the pre-flight checks are in
[docs/homelab/ARCHITECTURE.md](../../docs/homelab/ARCHITECTURE.md). Before enabling anything, run `inspect-lenovo.sh` on the Lenovo and
`check-fits.sh` on its output (refuses past 80% RAM or 85% disk).

Rules every service here follows:

- Listens on the Lenovo's loopback only. Reached through Tailscale Serve on the tailnet: never Funnel, never a router
  port forward, never public DNS.
- Official images, pinned by version and digest. Upgrades are a reviewed change to the file, never automatic.
- No Docker socket, no privileged mode, bounded memory, CPU, processes and logs. Every capability is dropped (`cap_drop: ALL`). Nothing adds
  any back except Stirling PDF's five (CHOWN, FOWNER, DAC_READ_SEARCH, SETUID, SETGID), because its start script runs as root to prepare
  folders and then drops to an unprivileged id; the rule is that an addition needs a written reason and is listed in
  [docs/homelab/ARCHITECTURE.md](../../docs/homelab/ARCHITECTURE.md), and `scripts/homelab-platform.test.mjs` fails on any other.
- Its own named volume for data. Stopping a service keeps its data; nothing here deletes data.
- Its own application login as well as the tailnet.
- Tests in `scripts/homelab-compose.test.mjs`, `scripts/homelab-jellyfin.test.mjs`, `scripts/homelab-n8n.test.mjs`, `scripts/homelab-adguard.test.mjs`,
  `scripts/homelab-umami.test.mjs`, `scripts/homelab-searxng.test.mjs`, `scripts/homelab-stirling-pdf.test.mjs` and `scripts/homelab-home-assistant.test.mjs` check
  these rules on every run.

The Umami, SearXNG and Stirling PDF installers go further, after the review of the AdGuard installer found real flaws
in the older pattern:

- Everything an installer creates carries the label `homelab.installer=<service>`. A failed run removes only the container
  and network IDs that run created, each re-checked for the label; an existing install that turns out unsafe is stopped,
  never removed; no installer runs a project-wide `compose down`; no installer's removal path includes a data volume.
  Runs are serialised with `flock`.
- Tailscale Serve is read as JSON (`python3` is needed). An occupied port is refused with nothing changed; after
  publishing, Serve's whole setup must equal the old one plus the one new entry; a bad result withdraws only the
  installer's own entry, after checking the port still holds exactly what it published. Funnel anywhere means no publishing.
- Compose files are validated (`config -q`) before anything is created, and every probe checks its exit status.
- Secrets are generated on the Lenovo into root-only files and mounted as files, so `docker inspect` does not show them.

Tailnet ports for Tailscale Serve: Mission Control 443, Uptime Kuma 3443, Jellyfin 8920, n8n 5443, AdGuard Home admin page 4443 (its DNS is host port 53, loopback first then the Tailscale address, onto port 5353 in the container; not Serve),
Umami 6443, SearXNG 7443, Stirling PDF 9443, Home Assistant 8123. Loopback ports on the Lenovo: 8080 Mission Control, 3001 Kuma, 8096 Jellyfin, 5678 n8n,
3000 AdGuard admin, 3100 Umami, 8888 SearXNG, 8081 Stirling PDF, 8123 Home Assistant.
