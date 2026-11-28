# Resource and hosting budget

These are planning estimates from vendor documentation and typical container footprints. They are not measurements from the IdeaPad. The first week on the real machine replaces this table.

## Memory

The machine has 8 GB. Leave at least 1.5 GB free for the kernel, page cache, and a spike. Mission Control is already capped at 768 MiB and is expected to sit well under that for the current schema.

| Piece | Planning RAM | With Mission Control on the Lenovo |
| --- | --- | --- |
| Ubuntu Server 24.04, no desktop | 0.4–0.8 GB | Required |
| Tailscale | under 0.1 GB | Yes |
| Docker engine | 0.1–0.3 GB | Yes |
| Mission Control | cap 0.75 GB, likely 0.2–0.5 GB | Yes |
| Uptime Kuma | about 0.1 GB | Yes |
| Speed-test CLI every 6 hours | negligible between runs | Yes |
| AdGuard Home | about 0.1–0.3 GB | Only with a second DNS path |
| n8n | often 0.4–0.8 GB | One extra service, then measure |
| Home Assistant Container | often 0.5–1.5 GB | One extra service, then measure |
| Nextcloud, PHP, MariaDB, Redis | 1.5–3 GB or more | No, not in the first combination |
| Ollama with a loaded model | several GB of RAM plus VRAM | Desktop only |
| Frigate or camera recording | high and spiky | Not on this laptop |

Safe set before any measurement: operating system, Tailscale, Docker, Mission Control, Uptime Kuma, and a timer for speed tests.

After a week of `free` and container stats, add either n8n or Home Assistant, not both, and not Nextcloud. If the 7-day minimum available memory falls under 1 GB, stop adding services.

Nextcloud's own manual asks for at least 512 MB per PHP process and treats SQLite as a test database. That is a software floor, not a licence to share the laptop with a photo library.

## Disk

256 GB internal, shared with the operating system.

| Use | Budget |
| --- | --- |
| Ubuntu and Docker images | plan 40 GB, alert at 70% used |
| Mission Control SQLite, WAL, and one pre-restore copy | stay under 1 GB by retention, alert at 256 MB |
| Container logs | already capped in Compose |
| Photos, Nextcloud, model weights | not on this disk |
| Backup repository | external disk or off-site, not the only internal copy |

Historical detail is the growth risk, not the current 200-sample cap. See [08-data-and-events.md](08-data-and-events.md).

## Network and power

Wi-Fi only in the office until a cable or a mesh backhaul exists. Do not design a NAS or a 4K game stream as if a wired gigabit link were present.

The IdeaPad battery can ride through a short cut to the laptop. It does not keep the Hyperhub, the ONT, or the desktop up. It is also a poor way to run a server all year: heat and battery wear. A small UPS for the ONT, router, and Lenovo is the resilience purchase, after you confirm what must stay up.

Electricity cost of the homelab is unknown until a proper meter exists. Do not convert a GPU software power sensor into a bill.

## Placement

| Workload | Where |
| --- | --- |
| Dashboard, sessions, light monitors | Lenovo |
| Models, image generation, video, Sunshine | Desktop, and offline when it is off |
| Large files and backup repository | External SSD, later a NAS |
| Off-site copy | A disk that does not live in the same room, or a service you explicitly approve |
| Customer apps | Their existing hosts. Mission Control only reads status |

## Expansion

1. Commission v0.1.0 and record a week of RAM and disk.
2. Add one integration service and repeat the week.
3. Add a 2 TB external SSD before any private cloud.
4. Add RAM or a NAS only after the week of data says the laptop is the limit. Do not buy a NAS to solve a problem that has not been measured.
