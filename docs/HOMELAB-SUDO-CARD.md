# Lenovo homelab session card

One owner session, over SSH, from the repository folder on the Lenovo. These steps need `sudo`. When `sudo` asks, type it at the prompt.

This card uses only commands printed in the READMEs. Placeholders in angle brackets are theirs. Put the real host name or address there. No password is written here. Type each password at the prompt.

Sources: shared homelab README; Umami, SearXNG and Stirling-PDF from `claude/homelab-services` at `ae92bb9`; n8n from `claude/homelab-n8n` at `937b174`; AdGuard from `claude/homelab-adguard` at `e1ba628`.

> **Lead's additions (7 Dec 2026, 19:30).** Written by Grok from the installer READMEs; every one of its 95 commands was checked by the lead against those READMEs and found word for word. The lead then resolved the two biggest UNCLEAR items:
>
> **Where to run each installer.** Each branch is checked out in its own folder on the Lenovo (the live `~/mission-control` checkout is untouched):
>
> | Service | First run this | Branch, commit |
> |---|---|---|
> | Umami, SearXNG, Stirling-PDF | `cd ~/homelab-services` | `claude/homelab-services`, `ae92bb9` |
> | n8n | `cd ~/homelab-n8n` | `claude/homelab-n8n`, `937b174` |
> | AdGuard Home | `cd ~/homelab-adguard` | `claude/homelab-adguard`, `e1ba628` |
>
> **Termius on a phone instead of `ssh -L`.** In Termius: Port Forwarding, New, Local. Host: the Lenovo. Local port and destination: the same port on `127.0.0.1` (for example 3100 to 127.0.0.1:3100). Start it, then open `http://localhost:<port>` in the phone's browser.
>
> Everything else marked UNCLEAR is still unclear in the READMEs: skip that step or ask the lead.

## Before you start

Checks from the shared README. It gives no shell command.

- You install each service yourself. Installs need `sudo`.
- Each service listens on the Lenovo's loopback only.
- You reach it through Tailscale Serve, on the tailnet.
- Never Funnel. Never a router port forward. Never public DNS.
- Images stay pinned. An upgrade is a reviewed change to the file.
- No Docker socket. No privileged mode. Memory, CPU, processes and logs stay bounded.
- Each service has its own data volume. Stopping keeps that data.
- Nothing in these folders deletes that data.
- No installer runs a project-wide `compose down`.
- Umami, SearXNG and Stirling-PDF: anything an installer creates carries `homelab.installer=<service>`. A failed first run removes only the container and network IDs that run created. An existing install that is unsafe is stopped, and kept. Runs take a lock with `flock`.
- Serve is read as JSON. `python3` is needed. An occupied port is refused, and nothing is changed. After a good publish, Serve must equal the old setup plus the one new entry. A bad result withdraws only that installer's own entry. Funnel anywhere means no publishing.
- Each compose file is validated (`config -q`) before anything is created.

Tailnet ports already reserved: Mission Control 443, Uptime Kuma 3443, Jellyfin 8920, n8n 5443, AdGuard admin 4443, Umami 6443, SearXNG 7443, Stirling-PDF 9443.

Loopback ports: Mission Control 8080, Kuma 3001, Jellyfin 8096, n8n 5678, AdGuard admin 3000, Umami 3100, SearXNG 8888, Stirling-PDF 8081.

The shared README's house order is Uptime Kuma, Jellyfin, n8n, then Umami, SearXNG and Stirling-PDF, then AdGuard. This sheet uses the order at the end. It does not install Kuma or Jellyfin.

UNCLEAR: no README gives a command to check that `python3` is installed. Umami, SearXNG and Stirling-PDF say it is on Ubuntu Server. n8n also needs `flock`, and says both come with Ubuntu.

Leave these unset if a shell already has them. The service READMEs say `sudo` will not pass them on unless you name them: `HOMELAB_STATE_DIR`, `HOMELAB_LOCK_DIR`, `HOMELAB_SERVE_BACKUP_DIR`, `HOMELAB_BACKUP_DIR`, `HOMELAB_N8N_STATE_DIR`, `HOMELAB_N8N_SERVE_BACKUP_DIR`.

UNCLEAR: how to get the right branch onto the Lenovo. No README gives a clone, fetch, checkout or pull command. No README gives the repository path, or a `cd` command. Every install line below is relative. Run it from the repository folder. If you are not in that folder, stop.

UNCLEAR: Termius on a phone. The tunnel commands are written for a desktop. The browser steps open `http://localhost:<port>` on that desktop. No README describes the phone browser.

## Umami

Private website analytics for the sites you manage, kept on the Lenovo, and reached only through the tailnet.

Status: prepared and tested with stand-in commands, not yet installed. Nothing in that folder has run on real Docker, real Umami or real PostgreSQL.

| Step | Command (exact) | What you should see | Stop and roll back if |
|---|---|---|---|
| 1 | `sudo docker version --format '{{.Server.Version}}'` | 28.0 or newer. Leave `allow-direct-routing` off. | Older than 28.0. `install.sh` refuses. UNCLEAR: no command is given to check that option. |
| 2 | `ssh -L 3100:127.0.0.1:3100 <lenovo>` | UNCLEAR: no success text is quoted. | UNCLEAR: no rollback is given. |
| 3 | `sudo deploy/homelab/umami/install.sh` | Nothing is published yet. It waits up to four minutes for Umami's heartbeat. UNCLEAR: the success line is not quoted. | A check fails. A first install removes only the containers and networks that run created. An older install is stopped, never removed. The volume and the secrets stay. It never runs `docker compose down`. |
| 4 | No shell command. On the desktop open `http://localhost:3100`. Sign in as `admin`. Type the password at the prompt. Change it under Settings, then Profile. Type the new password at the prompt. | The login page loads. The default login then fails. | Do not run `--serve` while the default login still works. UNCLEAR: no rollback command for this step. |
| 5 | No shell command. Settings, Websites, Add website. Copy the tracking snippet. | UNCLEAR: no success text is quoted. | A public collection address is not set up. A visitor's browser on the internet cannot send page views to the tailnet address. |
| 6 | `sudo deploy/homelab/umami/backup-db.sh` | A checked, checksummed dump in `/var/backups/homelab-umami`. | UNCLEAR: no rollback if the backup fails. Older dumps are never deleted. |
| 7 | `sudo install -d -m 700 -o root -g root ~/umami-backups` | UNCLEAR: no success text is quoted. | UNCLEAR. |
| 8 | `sudo cp -a /etc/homelab-umami/app_secret /etc/homelab-umami/db_password.umami /etc/homelab-umami/db_password.postgres ~/umami-backups/` | Three secret files, copied. Do not open them on this phone. | UNCLEAR. |
| 9 | `sudo deploy/homelab/umami/install.sh --serve` | Published at `https://<lenovo>:6443`. | Refuses while the default admin login works. If it cannot tell, and you have changed the password, the README says add `--admin-password-changed`. UNCLEAR: the full combined line is not printed. That flag is yours. No agent may pass it. A bad publish withdraws only its own entry. |
| 10 | UNCLEAR: no command. In the tailnet grants, limit port 6443 on the Lenovo to your own devices. | UNCLEAR. | UNCLEAR. |
| 11 | UNCLEAR: no shell command. In Uptime Kuma add HTTP(s) - Keyword, name `Umami`, URL `http://127.0.0.1:3100/api/heartbeat`, keyword `"ok":true`, interval 60 s, retries 2. | Instructions only. The installer does not apply them. | UNCLEAR. |

### Health check

`curl -s http://127.0.0.1:3100/api/heartbeat`

The Kuma keyword is `"ok":true`. The measurement row says NOT MEASURED. UNCLEAR: no sample reply is printed.

`sudo docker ps` shows both healthy. `sudo docker logs umami-app` shows no "read-only file system" error.

`sudo ss -ltn` shows nothing on 5432.

`sudo docker inspect umami-app --format '{{.Config.Env}}'` shows no secret name.

`sudo docker stats --no-stream umami-app umami-db` a few minutes after start. UNCLEAR: no pass figure is given. The estimate is app 200-350 MB idle, PostgreSQL 60-120 MB.

From another LAN device, `http://<lenovo LAN address>:3100` must fail.

### Roll back

`sudo deploy/homelab/umami/install.sh --stop`

`sudo tailscale serve --https=6443 off`

That stop keeps the containers, networks, data and secrets. To point Umami back at the original database after a restore:

`sudo HOMELAB_UMAMI_DB_NAME=umami deploy/homelab/umami/install.sh`

Later, only if you mean to remove the containers and networks:

`sudo docker rm umami-app umami-db`

`sudo docker network rm umami_umami_front umami_umami_back`

The volume `umami_pgdata` and the secrets stay. Nothing in the folder deletes them.

## SearXNG

A private metasearch engine for one user. The engines see the Lenovo, not your phone. Reached only through the tailnet.

Status: prepared and tested with stand-in commands, not yet installed. Nothing in that folder has run on real Docker or real SearXNG.

There is no account. The tailnet grant is the only gate.

| Step | Command (exact) | What you should see | Stop and roll back if |
|---|---|---|---|
| 1 | `sudo docker version --format '{{.Server.Version}}'` | 28.0 or newer. | Older than 28.0. `install.sh` refuses. |
| 2 | `tailscale serve status` | The host in Mission Control's address. It ends in `.ts.net`. | The name is missing, or it does not end in `.ts.net`. `install.sh` refuses. |
| 3 | `sudo HOMELAB_SEARXNG_TAILNET_HOST=<lenovo>.<tailnet>.ts.net deploy/homelab/searxng/install.sh` | Nothing is published yet. It waits for `/healthz`. UNCLEAR: the success line is not quoted. | A check fails. A first install is removed (container and network that run created). An existing install is stopped, never removed. It never runs `docker compose down`. There is no volume. |
| 4 | `ssh -L 8888:127.0.0.1:8888 <lenovo>` | Then open `http://localhost:8888`. A search through the tunnel returns results from more than one engine. That row is NOT MEASURED until you see it. | UNCLEAR: no rollback for a failed tunnel. |
| 5 | `sudo deploy/homelab/searxng/install.sh --serve` | Published at `https://<lenovo>:7443`. | Funnel on anywhere, or port 7443 already in use: it changes nothing. A bad publish withdraws only its own entry. |
| 6 | UNCLEAR: no command. In the tailnet grants, limit port 7443 on the Lenovo to your own devices. | UNCLEAR. | Do this. There is no other gate. UNCLEAR: no rollback command. |
| 7 | No shell command. Optional browser search engine: `https://<lenovo>:7443/search?q=%s` | UNCLEAR. | You can skip this. |
| 8 | UNCLEAR: no shell command. In Uptime Kuma add HTTP(s) - Keyword, name `SearXNG`, URL `http://127.0.0.1:8888/healthz`, keyword `OK`, interval 60 s, retries 2. | Instructions only. Not applied by the installer. | UNCLEAR. |

### Health check

The installer waits for `/healthz`. UNCLEAR: no `curl` line is given. Do not invent one. The Kuma keyword is `OK`.

`sudo docker ps` healthy. `sudo docker logs searxng` shows no "read-only file system" error.

`sudo docker inspect searxng --format '{{.Config.Env}}'` shows no key.

`sudo docker stats --no-stream searxng` a few minutes after start. UNCLEAR: no pass figure. The estimate is about 150-300 MB.

From another LAN device, `http://<lenovo LAN address>:8888` must fail.

From a tailnet device, `https://<lenovo>:7443` works. With Tailscale off, it must fail.

### Roll back

`sudo deploy/homelab/searxng/install.sh --stop`

`sudo tailscale serve --https=7443 off`

`--stop` keeps the container, network and settings. To remove the container and network later:

`sudo docker rm searxng && sudo docker network rm searxng_searxng`

`/etc/homelab-searxng` stays.

## Stirling-PDF

Private PDF tools on the Lenovo, so a document is not sent to a website. Reached only through the tailnet.

Status: prepared and tested with stand-in commands, not yet installed. Nothing in that folder has run on real Docker or real Stirling-PDF.

There is no account. The tailnet grant is the only gate.

| Step | Command (exact) | What you should see | Stop and roll back if |
|---|---|---|---|
| 1 | `sudo docker version --format '{{.Server.Version}}'` | 28.0 or newer. | Older than 28.0. `install.sh` refuses. |
| 2 | `free -h` | UNCLEAR: no pass figure is given. The container may use up to 1.5 GB while it works. Idle is about 300-500 MB. | The README says Jellyfin is paused. If Jellyfin is running, a large conversion can be killed. The work is lost. The container restarts. |
| 3 | `sudo deploy/homelab/stirling-pdf/install.sh` | Nothing is published yet. It waits up to four minutes for `/api/v1/info/status`, then checks Java is uid 10063. UNCLEAR: the success line is not quoted. | A failed first install removes the container and network that run created. The volume is kept. An older install is stopped, never removed. Never `docker compose down`. |
| 4 | `ssh -L 8081:127.0.0.1:8081 <lenovo>` | Open `http://localhost:8081`. Run one PDF through one tool. The result opens. That row is NOT MEASURED until you see it. | UNCLEAR: no rollback for a failed tunnel. |
| 5 | `sudo deploy/homelab/stirling-pdf/install.sh --serve` | Published at `https://<lenovo>:9443`. | Same Serve rule as Umami. Funnel on, or port 9443 in use: nothing is changed. A bad publish withdraws only its own entry. |
| 6 | UNCLEAR: no command. In the tailnet grants, limit port 9443 on the Lenovo to your own devices. | UNCLEAR. | Do this before you rely on it. There is no login. |
| 7 | UNCLEAR: no shell command. In Uptime Kuma add HTTP(s) - Keyword, name `Stirling PDF`, URL `http://127.0.0.1:8081/api/v1/info/status`, keyword `UP`, interval 60 s, retries 2. | Instructions only. Not applied. | UNCLEAR. |

### Health check

`sudo docker ps` healthy. `sudo docker logs stirling-pdf` shows no abort in the start script.

`sudo docker top stirling-pdf -eo uid,args` shows every Java process as uid 10063. `install.sh` prints this too. If it is not 10063, `install.sh` stops it.

Telemetry, the one the README tells you to run:

`sudo docker logs stirling-pdf`

No analytics or update-check calls.

`sudo nsenter -t $(sudo docker inspect -f '{{.State.Pid}}' stirling-pdf) -n ss -tn`

While you use the tools, only your own browser's connection should appear.

`sudo docker exec stirling-pdf df -h /tmp /storage` shows `tmpfs`.

`sudo docker stats --no-stream stirling-pdf` idle, and during a large compression. UNCLEAR: no pass figure.

From another LAN device, `http://<lenovo LAN address>:8081` must fail.

From a tailnet device, `https://<lenovo>:9443` works. With Tailscale off, it must fail.

Merge two PDFs and compress one. The result opens.

### Roll back

`sudo deploy/homelab/stirling-pdf/install.sh --stop`

`sudo tailscale serve --https=9443 off`

To remove the container and network later:

`sudo docker rm stirling-pdf && sudo docker network rm stirling-pdf_stirling-pdf`

The volume `stirling-pdf_configs` stays. Nothing here deletes it.

## n8n

Workflow automation for Digital Growth Studio, on the Lenovo, reached only through the tailnet.

Status: installer review fixes done at 937b174; not yet run on real Docker.

| Step | Command (exact) | What you should see | Stop and roll back if |
|---|---|---|---|
| 1 | `sudo docker version --format '{{.Server.Version}}'` | 28.0 or newer. Leave `allow-direct-routing` off. Leave `DOCKER_INSECURE_NO_IPTABLES_RAW` off. | Older than 28.0. `install.sh` refuses. UNCLEAR: no command is given to check those two settings. |
| 2 | `tailscale serve status` | A host ending in `.ts.net`, as in `https://<lenovo>.<tailnet>.ts.net`. | Missing, or not ending in `.ts.net`. `install.sh` refuses. |
| 3 | `ssh -L 5678:127.0.0.1:5678 <lenovo>` | UNCLEAR: no success text. Pause Mission Control's agents until two-factor authentication is on. UNCLEAR: no command is given for that pause. | UNCLEAR: no rollback for a failed tunnel. |
| 4 | `sudo HOMELAB_N8N_TAILNET_HOST=<lenovo>.<tailnet>.ts.net /bin/bash deploy/homelab/n8n/install.sh` | Nothing is published yet. It waits up to 3 minutes for `/healthz`. UNCLEAR: the success line is not quoted. | A check fails. It undoes only what that run created. It never runs a project-wide `compose down`. The volume and the key file stay together. If it is exposed beyond loopback, or it fails a privilege or mount check, a pre-existing container is stopped and kept. |
| 5 | No shell command. On the desktop, in Chrome, Edge or Firefox, open `http://localhost:5678`. Create the owner account. Type the password at the prompt. Use `localhost` for this step. | The owner setup screen, then you are the owner. | If the page asks you to sign in, the owner already exists. Stop. Do not save a credential. Do not run `--serve`. Run the block under this table. |
| 6 | No shell command. Settings, Personal, Two-factor authentication. Type the code at the prompt if it asks. | Two-factor authentication is on. | Then allow Mission Control's agents again. UNCLEAR: no command for that switch. |
| 7 | `sudo install -d -m 700 -o root -g root /var/backups/homelab-n8n` | The folder exists, root only. | Do this before any credential is saved in n8n. |
| 8 | `sudo install -m 600 -o root -g root /etc/homelab-n8n/n8n.env /var/backups/homelab-n8n/n8n-key.env` | A root-only copy of the key file. | To read it for an off-machine copy, the README gives `sudo cat /etc/homelab-n8n/n8n.env` on a screen nobody else can see. Never paste it into a chat, an issue, an agent or a log. |
| 9 | `sudo /bin/bash deploy/homelab/n8n/install.sh --serve` | Published at `https://<lenovo>:5443`. Funnel still off. | It refuses while owner setup is still waiting. If it cannot tell, and you have created the owner: `sudo /bin/bash deploy/homelab/n8n/install.sh --serve --owner-account-exists`. That flag is yours. No agent may pass it. A bad result withdraws only n8n's handler. |
| 10 | UNCLEAR: no command. In the tailnet grants, limit port 5443 on the Lenovo to your own devices. | UNCLEAR. | UNCLEAR. |
| 11 | UNCLEAR: no shell command. In Uptime Kuma add HTTP(s) - Keyword, `http://127.0.0.1:5678/healthz`, keyword `"status":"ok"`, every 60 s. | Instructions only. | UNCLEAR. The README does not say "retries 2" for n8n. |

After step 9, read `tailscale serve status` yourself. Mission Control, Kuma, Jellyfin and n8n are listed. Funnel is off.

If step 5 shows a sign-in, and not owner setup, run these in this order. The copy comes first. They remove n8n's container and data.

`sudo /bin/bash deploy/homelab/n8n/install.sh --stop`

`sudo MC_DATA_VOLUME=n8n_n8n-data deploy/volume-backup.sh /var/backups/homelab-n8n`

`sudo install -m 600 -o root -g root /etc/homelab-n8n/n8n.env /var/backups/homelab-n8n/n8n-key-exposed.env`

`sudo docker rm n8n-n8n-1`

`sudo docker volume rm n8n_n8n-data`

`sudo rm /etc/homelab-n8n/n8n.env /etc/homelab-n8n/data-volume`

Then run step 4 again, with the agents still paused. UNCLEAR: those exposed-key lines do not create the backup folder. The volume-backup line is what the README puts first.

Never run `sudo docker inspect n8n-n8n-1` with no `--format`. Never run `sudo docker compose -f deploy/homelab/n8n/compose.yml config`. Both print the key.

### Health check

`curl -s http://127.0.0.1:5678/healthz` answers `{"status":"ok"}`.

From another device on the home network, `http://<lenovo LAN address>:5678` must fail.

From a tailnet device, `https://<lenovo>:5443` signs in. With Tailscale off, it must fail.

`sudo docker logs n8n-n8n-1` shows no telemetry or version-check errors. In n8n, About shows no update banner.

`sudo docker stats --no-stream n8n-n8n-1` a few minutes after start. The estimate is about 200-400 MB idle.

`sudo docker exec n8n-n8n-1 du -sh /home/node/.cache /home/node/.n8n-files`

Expected about 40-60 MB, and nearly 0. Limits 128 MB and 64 MB.

A manual workflow with a Code node runs, and its execution is saved.

### Roll back

`sudo /bin/bash deploy/homelab/n8n/install.sh --stop`

That keeps the container, the data and the key. It prints a backup command. Run the printed command. For the usual volume the README shows:

`sudo MC_DATA_VOLUME=n8n_n8n-data deploy/volume-backup.sh /var/backups/homelab-n8n`

Withdraw only n8n's handler:

`sudo tailscale serve --https=5443 --set-path=/ off`

To move back onto the original volume after a restore:

`sudo HOMELAB_N8N_DATA_VOLUME=n8n_n8n-data /bin/bash deploy/homelab/n8n/install.sh`

If a Serve address that was there before is gone:

`sudo cat /var/backups/homelab-n8n/tailscale-serve-before-<time>.json`

`tailscale serve status`

Withdraw n8n as above. Put back a missing one the way it was first published:

`sudo tailscale serve --bg http://127.0.0.1:8080`

`sudo tailscale serve --bg --https=3443 http://127.0.0.1:3001`

`sudo tailscale serve --bg --https=8920 http://127.0.0.1:8096`

Then `tailscale serve status` should match the saved copy.

If the key file is lost and you have a copy, put that copy back:

`sudo install -d -m 700 -o root -g root /etc/homelab-n8n`

`sudo install -m 600 -o root -g root <your key backup> /etc/homelab-n8n/n8n.env`

If there is no copy, the README's "If the key file is lost" block is three commands. The middle one is long, it has not been run anywhere, and it writes the key into the file. Copy it from that README section. Do not rebuild it from memory. Then:

`sudo HOMELAB_N8N_TAILNET_HOST=<lenovo>.<tailnet>.ts.net /bin/bash deploy/homelab/n8n/install.sh`

## AdGuard Home

A DNS server on the Lenovo that blocks adverts and trackers, for one device of yours, over Tailscale.

Status: one test device only, no household DNS change.

The AdGuard README also says: prepared and tested with stand-in commands, not yet installed. The shared README says "Not prepared yet."

UNCLEAR: those two READMEs disagree. The steps below are the AdGuard README's. The full expected output is in `INTEGRATION-CHECKLIST.md`. That file is not in `inputs/`. Where this README does not say what you see, the cell says UNCLEAR.

The household router, its DNS and DHCP, other devices, and Tailscale's own DNS settings stay as they are. The Lenovo's own DNS stays on `systemd-resolved`. The firewall is not changed. There is no firewall step. Do not add one.

| Step | Command (exact) | What you should see | Stop and roll back if |
|---|---|---|---|
| 1 | `sudo docker version --format '{{.Server.Version}}'` | 28.0 or newer. | Older than 28.0. `install.sh` refuses. |
| 2 | `tailscale ip -4` | A 100.x address. This is `<TS>`. | No Tailscale address. `install.sh` refuses. |
| 3 | On the one test device: the Tailscale app, or `tailscale ip -4` on a computer. | That device's own 100.x address. | UNCLEAR: no rollback. Do not pick a second device. |
| 4 | No shell command. Read `dns-seed.yaml`, `compose.yml`, `validate.sh` and `tailnet-grants.example.hujson`. | UNCLEAR: no command is given for the reading. | Stop if you have not read them. |
| 5 | `ssh -L 3000:127.0.0.1:3000 <lenovo>` | UNCLEAR: no success text. | UNCLEAR. |
| 6 | `sudo deploy/homelab/adguard/install.sh` | Admin page and DNS on loopback only. Nothing is on the tailnet. Nothing uses it as DNS. UNCLEAR: the success line is not quoted. | A failed check on a first install removes only the container and network it created. Never the data volume. A dropped SSH session runs that same cleanup. |
| 7 | No shell command. Open `http://localhost:3000`. Use the first-run wizard. Type the password at the prompt. Set the web interface port to 3000 and the DNS server port to 5353. Listen on all interfaces inside the container. | The login page still loads through the tunnel. | The README says a page that cannot be reached after the wizard has no way back. Stop. UNCLEAR: no recovery command. |
| 8 | `sudo HOMELAB_ADGUARD_TEST_DEVICE=<the test device's 100.x address> deploy/homelab/adguard/install.sh --apply-seed` | Encrypted upstreams, and only that one device plus loopback. Still on loopback. | If the write fails, the old settings stay and AdGuard is started again. UNCLEAR: the printed line is not quoted. |
| 9 | From a tailnet device the grant does not allow: `nslookup example.com <TS>` or `nc -vz <TS> 53` | A timeout. "Refused" means the grant does not block. | Fix the policy until it times out. Do not run `--confirm-grant` before that. UNCLEAR: no command is given to apply `tailnet-grants.example.hujson`. Nothing applies it for you. |
| 10 | `sudo HOMELAB_ADGUARD_TEST_DEVICE=<100.x> deploy/homelab/adguard/install.sh --confirm-grant` | It records that you proved the grant. The script cannot see the policy. | UNCLEAR: no success line is quoted. |
| 11 | `sudo HOMELAB_ADGUARD_TEST_DEVICE=<100.x> deploy/homelab/adguard/install.sh --check-clients` | It prints a name and `nslookup <nonce>.adguard-check.invalid <TS>`. Run that on the test device. It can wait up to 5 minutes. | Exit 0: that query came from the device's own 100.x address. DNS stays on the Tailscale address. Exit 1, NOT OK: the query was from another address. DNS goes back to loopback. Exit 1, NOT YET: the name was not found. DNS goes back to loopback. |
| 12 | No shell command. Point only that device at `<TS>`. The lines are under this table. Leave the alternate DNS empty. | Lookups work. The admin Query Log shows them. Settings, DNS settings, lists Quad9 and Cloudflare. | If the device has no internet, put it back at once. See Roll back. |
| 13 | `nslookup example.com <TS>` or `dig @<TS> example.com` | An answer. The README also says `dig +tcp`. UNCLEAR: it does not print the full `dig +tcp` command. | No answer: put the device back. |
| 14 | `sudo deploy/homelab/adguard/install.sh --serve` | Optional. Admin page at `https://<lenovo>:4443`. | Refused until the account exists. If the result is wrong, the entry is left in place and reported. This installer does not withdraw it by port. |
| 15 | UNCLEAR: no command. Limit port 4443 to your own devices. | UNCLEAR. | UNCLEAR. |
| 16 | UNCLEAR: no command. Edit `ExecStart=` in `homelab-adguard.service` so it points at this repository. | UNCLEAR: no path is printed. | Stop if you cannot set that path. A wrong unit will not start the right file. |
| 17 | `sudo cp deploy/homelab/adguard/homelab-adguard.service /etc/systemd/system/` | UNCLEAR: no success text. | UNCLEAR. |
| 18 | `sudo systemctl daemon-reload` | UNCLEAR: no success text. | UNCLEAR. |
| 19 | `sudo systemctl enable --now homelab-adguard.service` | It starts now if it is not running. | The unit starts it again at the next boot until you disable it. |

Point one device. `<TS>` is the Lenovo address from step 2.

iPhone or iPad: Settings, Wi-Fi, the (i) beside the network, Configure DNS, Manual. Delete the existing servers. Add `<TS>`. Save. This is per Wi-Fi network. It does not apply on mobile data.

Android: Settings, Network and internet. Private DNS must be Off, or Automatic. Then Wi-Fi, that network, Advanced, IP settings Static, DNS 1 `<TS>`. Copy the other fields from the same screen.

Windows: Settings, Network and internet, your adapter, DNS server assignment, Edit, Manual, IPv4 on, preferred DNS `<TS>`, alternate empty, Save.

macOS: System Settings, Network, your connection, Details, DNS. Remove the listed servers. Add `<TS>`.

Linux: in the network manager, for that connection, set the DNS server to `<TS>`. The README says not by editing `/etc/resolv.conf`.

If `--check-clients` is NOT OK: do not allow the Docker gateway, and do not allow a subnet. The README's fix is `"userland-proxy": false` in `/etc/docker/daemon.json`, then restart Docker. That affects every container. `install.sh` never edits it. UNCLEAR: no command is given for the edit or the restart. Stop there.

### Health check

`sudo deploy/homelab/adguard/install.sh --validate`

This is read-only.

`systemctl status homelab-adguard.service`

`sudo docker ps`

After the device is pointed: `nslookup example.com <TS>` or `dig @<TS> example.com` answers. In the admin page, Query Log shows the device, and DNS settings list Quad9 and Cloudflare.

The README does not give a Kuma line for AdGuard. Do not invent one.

### Roll back

On the test device, set DNS back to Automatic before you stop AdGuard.

iOS: Configure DNS, Automatic. Android: IP settings DHCP. Windows: DNS server assignment, Automatic (DHCP). macOS: remove `<TS>`. Linux: set that connection's DNS back to automatic.

If the device already has no internet: set DNS back to Automatic, then turn Wi-Fi off and on, or restart the device. To bring AdGuard back instead:

`sudo systemctl start homelab-adguard.service`

or `sudo docker start adguard-adguard-1`

Then, on the Lenovo:

`sudo deploy/homelab/adguard/install.sh --stop`

It keeps the container and the volume `adguard_adguard-data`, and it checks that the container stopped.

If you enabled the unit:

`sudo systemctl disable homelab-adguard.service`

If you published the admin page:

`sudo tailscale serve --https=4443 off`

Remove the grant from the tailnet policy. UNCLEAR: no command is given.

To go back to the original volume after a restore:

`sudo HOMELAB_ADGUARD_DATA_VOLUME=adguard_adguard-data deploy/homelab/adguard/install.sh`

`--stop` prints a backup command. Run that printed command. The README shows:

`sudo MC_DATA_VOLUME=adguard_adguard-data deploy/volume-backup.sh ~/adguard-backups`

Start again with `sudo deploy/homelab/adguard/install.sh`

If a Serve address goes missing, look first:

`sudo cat /var/backups/homelab-adguard/tailscale-serve-before-<time>.json`

`tailscale serve status`

Withdraw AdGuard:

`sudo tailscale serve --https=4443 off`

Put Mission Control back with:

`sudo tailscale serve --bg http://127.0.0.1:8080`

Then `tailscale serve status` should match the saved copy.

Removing the volume is not offered. Do not do it in this session.

## Order and pacing

Do one service. Finish its health check. Only then start the next.

The order for this sheet is:

1. Umami
2. SearXNG
3. Stirling-PDF
4. n8n
5. AdGuard Home

AdGuard is last because it is the one that serves DNS. One test device only. No household DNS change.

If a health check fails, stop. Use that service's roll back. Do not start the next service.

Do not reboot between services. The READMEs list `sudo reboot` as a later measurement. UNCLEAR: they do not say to reboot after each one. If you reboot, do it after the services you have finished.

n8n's restart policy is `unless-stopped`. AdGuard's is `no`. After a reboot, AdGuard stays stopped unless `homelab-adguard.service` is enabled. UNCLEAR: the Umami, SearXNG and Stirling-PDF owner steps do not name their restart policy. Their measurement is that they answer again after `sudo reboot` without being started by hand.

A device pointed at AdGuard has no DNS while AdGuard is stopped. Put that device back before `--stop`, and before you switch the Lenovo off.
