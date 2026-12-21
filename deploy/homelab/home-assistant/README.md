# Home Assistant: your electricity on your tablet

Shows how much electricity and gas the house uses, and what it costs, by hour, day, month and year. The readings come from your own
smart meter through **Bright**, a free UK app that works whoever your supplier is (E.ON included).

**Status: prepared, not installed on the Lenovo.** Tested on a PC with the real Home Assistant and a pretend Bright. It has **not** been
tried with a real Bright account, because that needs your sign-in.

## Set it up

You need a **smart meter**. Without one, stop here: there is nothing for this to read.

1. **Bright app.** Install "Bright" on your phone, make an account and connect your meter in it. Wait until the app itself shows your
   usage. That can take a day or so. If Bright cannot show it, this cannot either.
2. **Install.** On the Lenovo, from the repository folder: `sudo deploy/homelab/home-assistant/install.sh`. The download is about 700 MB.
3. **Make your account.** On your PC run `ssh -L 8123:127.0.0.1:8123 <lenovo>`, leave it open, and open <http://localhost:8123>. Choose a
   strong password. On the questions after that, leave data sharing off.
4. **Publish it to your own devices.** `sudo deploy/homelab/home-assistant/install.sh --serve`. It is then at `https://<lenovo>.<tailnet>.ts.net:8123`.
   This is refused until step 3 is done, because until then the first person to open the page would own it.
5. **Add the meter.** In Home Assistant: **Settings > Devices & services > Add integration**, search for **Bright smart meter**, and sign in
   with your Bright email address and password. It brings in up to the last 90 days.
6. **Fill in the Energy page.** **Settings > Dashboards > Energy**:
   - **Add grid connection**: choose **Electricity usage**. Under cost tracking choose **Use an entity tracking the total costs**, then **Electricity cost**.
   - **Add gas source** (if you have gas): **Gas usage**, then **Gas cost** the same way.
7. **On the tablet.** Turn Tailscale on, open the address from step 4 in Chrome, sign in with **Keep me logged in** ticked, tap **Energy**, then
   Chrome's menu > **Add to Home screen**.

If your access rules (grants) in Tailscale name ports, add 8123 for your own devices.

## What to expect

- **It is not live.** Smart meter readings reach Bright late: often some hours, sometimes a day or more. "Electricity readings up to" shows how
  far they go. Live numbers need Hildebrand's paid Glow display, which this does not read.
- **Gaps fill themselves in.** Every hour it checks at least the last 10 days again and puts late readings on the day they belong to.
  If the Lenovo was off, it goes back as far as it needs to (90 days at most).
- **Costs are Bright's**, from the tariff it holds for your meter. They can be wrong after a price change. Your E.ON bill is the truth.
- Solar export and a car charger are not included. They can be added later as their own integrations.
- **Mission Control's own Energy page does not show this yet.** It wants a live power reading, or an energy counter less than two hours old,
  and these readings are usually older than that.

## Why the meter reader was written here

Two public add-ons read Bright. One (`HandyHat/ha-hildebrandglow-dcc`) says it is abandoned. The other (`McDon22/hildebrand-glow-ha`, read on
21 December 2026) asks only for today's readings, so yesterday's late ones are lost, and does not ask Bright to mark missing readings. This
one is small (`custom_components/bright_meter`), only reads, talks only to `api.glowmarkt.com`, needs no extra packages, and never logs your
sign-in. Home Assistant prints one warning at each start that it is a custom integration it has not tested; that is expected.

## How it is kept private

| | |
|---|---|
| Image | `homeassistant/home-assistant:2026.12.3`, pinned by digest |
| Addresses | `127.0.0.1:8123` on the Lenovo; Tailscale Serve HTTPS port 8123 after `--serve`. Never Funnel, never a router port |
| Runs as | id 10064, which is no account on the Lenovo; read-only system; no capability; no Docker socket; no devices; nothing mounted from the Lenovo |
| Data | volume `home-assistant_config`: your account, the Bright sign-in, settings, history |
| Your Bright password | Home Assistant keeps it readable inside that volume (it has no other way). Treat backups like a password, and do not reuse it elsewhere |
| Wrong passwords | an address is locked out after 10. Through Serve that is one device, not everyone |

The price of not running as root: add-ons that download extra Python packages cannot install, and devices on the home network are not found by
themselves (add them by address). Home Assistant Cloud, Bluetooth and network discovery are not switched on.

### Web settings

This version tries out any `http:` settings in `configuration.yaml` for five minutes and then **undoes them** unless someone presses Confirm. That would
have broken the Serve address shortly after install. So `install.sh` writes them, already confirmed, into Home Assistant's own store on a
first install (`config/http.json`). Do not add an `http:` section to `configuration.yaml`.

### If `--serve` is refused

- *"You have not made your account yet"*: do step 3.
- *"It refuses requests passed on by Tailscale Serve"*: its Docker network was given an address outside `172.16.0.0/12`. See it with
  `sudo docker network inspect home-assistant_home-assistant`, then add that range in Home Assistant's own network settings through the `ssh -L` address, and press Confirm.

## Run, stop, back up, upgrade

- **Check or update:** run `install.sh` again. Your settings are never overwritten; the meter reader is replaced if it changed.
- **Stop:** `install.sh --stop`. Everything is kept.
- **Back up:** stop it, then `deploy/homelab/backup/homelab-backup.sh home-assistant <folder>` (encrypted only), then run `install.sh`.
- **Upgrade:** a reviewed change to `compose.yml`, never automatic. Back up first: Home Assistant changes its database on upgrade and cannot go
  back. Read the release notes and repeat the checks below.
- **Uptime Kuma monitor (not applied):** HTTP(s) - Keyword, `http://127.0.0.1:8123/manifest.json`, keyword `Home Assistant`, every 60 s.
- **Remove, keeping data:** `install.sh --stop`, `sudo tailscale serve --https=8123 off`, `sudo docker rm home-assistant`,
  `sudo docker network rm home-assistant_home-assistant`.

## Does it fit?

Limit 640 MB of memory (about 235 MB seen). The image is 3.7 GB unpacked. From the Lenovo's inspection on 21 December 2026: disk would go from 69% to 73%, and
memory in use to about 48%. `check-fits.sh` also asks what happens if every container hits its limit, and seven running ones have no limit. Counting
256 MB for each of those (the largest used 139 MB) gives 78%, just under the 80% stop. Stop something else before adding another service.

## What was checked, and what was not

Checked on 21 December 2026 on a Windows PC (Docker Desktop 29.10.1) with the pinned image:

- `install.sh` for real: first install, `--serve` refused before an account exists, a second run, replacing an older meter reader while keeping edited
  settings, `--stop`. (The one stand-in was a small replacement for the `ss` command.) `--serve` itself only ran against stand-ins.
- The meter reader inside that Home Assistant, against a pretend Bright: 90 days imported; a 6 hour gap and 30 hours of late readings filled in later; running totals right
  throughout; nothing changed on a re-run; an expired sign-in renewed; a wrong password refused; a changed password asks you to sign in again.
- The Energy page showed usage and cost for both, with no repairs pending.

| NOT MEASURED until you install it | How |
|---|---|
| A real Bright account | step 5, then compare one full day with the Bright app |
| Through Tailscale Serve | open it on the tablet |
| Not on the home network | `http://<lenovo LAN address>:8123` from another device must fail |
| Memory over a week | `sudo docker stats --no-stream home-assistant` |
| After a reboot | it comes back by itself |
