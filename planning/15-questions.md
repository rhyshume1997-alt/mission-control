# Questions and blockers

## Blockers

- The Lenovo is not commissioned here. Until it is, every hosting estimate is a paper estimate.
- The desktop CPU, RAM, and disks are unknown, so model fit is only "16 GB VRAM exists".
- The inverter is unidentified, so no solar adapter can be chosen honestly.
- Tariffs are unknown, so cost and "free solar" claims are forbidden.
- There is no external disk, so Nextcloud and a serious backup repository wait.
- Office Ethernet does not exist, so streaming and a NAS are Wi-Fi-limited until measured.
- No customer credentials will be created in the planning phase.

## Questions that need an answer before the matching release

1. After Ubuntu is installed, what do `free -h` and a week of idle memory show?
2. What is printed on the inverter, and is there a battery?
3. What are the import and export rates, and do they change by time of day?
4. Should the first extra service on the Lenovo be Home Assistant or n8n, once memory is known? The plan refuses to assume both.
5. Do you want Syncthing for a few folders before Nextcloud, or will you wait for the SSD and a full cloud?
6. Is a forecast provider acceptable, or should solar stay measured-only?
7. Which websites are in the first uptime list?
8. Is the tablet allowed to stay awake on a schedule, or must it sleep overnight?
9. Where does the off-site backup copy go?
10. The assistant's privacy default is local only, with no cloud fallback. The plan assumes yes. The display name is already decided: Ozo, unless you change that setting.

## Not questions

These stay decided unless you reopen [DECISIONS.md](DECISIONS.md): no public ports, no Funnel, no inverter writes, no smart plug on the desktop or the Lenovo, no Grok broker, no second database by default, and no merge of this branch into `main` as if it were a release.
