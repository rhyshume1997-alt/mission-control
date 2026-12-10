# AdGuard owner session: the real checks (ALL NOT RUN)

Nothing below has been run. It needs the Lenovo (Ubuntu, Docker, Tailscale, sudo) and two tailnet devices: the **test
device** (call its address `<DEV>`) and a second one, the **other device** (`<OTHER>`), plus a machine on the home network
that is not in the tailnet (`<LAN>`). Lenovo's Tailscale address: `<TS>`. Do the steps in order and stop at the first one
that does not match. Record each result in `docs/TESTING.md` with the date, commit and versions; leave NOT RUN what you did not do.
"Expected" lines are the script's own wording, shortened.

Before: write down the test device's current DNS setting and the tailnet policy (copy it out of the admin console).

## 1. Loopback first
1. `sudo deploy/homelab/adguard/install.sh`. Expected: `Starting AdGuard Home (admin page on loopback; DNS on 127.0.0.1, loopback only)`, `Answering: HTTP 2xx/3xx`, `Private: Docker publishes 127.0.0.1:3000 and 127.0.0.1:53 ... only`, `Least privilege: ... every capability dropped and none added, no sysctls`, `Restart policy: no`, `Admin account: not created yet`.
2. `sudo docker ps --format '{{.Names}} {{.Ports}}'`. Expected: `127.0.0.1:3000->3000/tcp` and `127.0.0.1:53->5353/tcp, 127.0.0.1:53->5353/udp`, nothing on `0.0.0.0`.
3. `sudo ss -lntu 'sport = :53'`. Expected: systemd-resolved's 127.0.0.53 and 127.0.0.54 and `127.0.0.1:53`; no other address.
4. From another computer on the home network: `nslookup example.com <Lenovo's home address>`. Expected: no answer (connection refused or timeout).

## 2. Wizard through the tunnel
5. `ssh -L 3000:127.0.0.1:3000 <lenovo>`, open `http://localhost:3000`. Make the admin account. Web port **3000**, DNS port **5353**.
6. Reload `http://localhost:3000`. Expected: the login page (not the wizard, not a blank page).
7. Run `sudo deploy/homelab/adguard/install.sh` again. Expected: `Admin account: exists.` and `NOT the reviewed DNS config: ... Run --apply-seed.`

## 3. Seed, restrictions
8. `sudo HOMELAB_ADGUARD_TEST_DEVICE=<DEV> deploy/homelab/adguard/install.sh --apply-seed`. Expected: `DNS seed written and read back: encrypted upstreams only ... and AdGuard answers only <DEV>`, then the run's checks, `Upstream DNS: the reviewed encrypted set only, no upstream file, no fallbacks, no per-client overrides (typed check)`, `Who it answers: exactly one tailnet device (<DEV>) and its own loopback.`, and `DNS is NOT on the Tailscale address yet. Why: ...`. If it says the config could not be read safely, record the exact reason: the strict reader refused a construct in the real config (README, "Design notes").
9. `sudo deploy/homelab/adguard/install.sh --validate`. Expected: `OK: adguard-adguard-1 may start as it is (loopback bindings, config, direct routing, restart policy).` Any `NOT OK:` line names what to fix. Direct routing: also record `ps -eo args= | grep dockerd` and `/etc/docker/daemon.json` (if present).
10. Apply `tailnet-grants.example.hujson` (with your addresses) in the Tailscale admin console; its `tests` must pass.
11. **Prove the grant, before DNS is published.** Nothing listens on `<TS>` yet. From the **test device**: `nc -vz <TS> 53` (or `nslookup example.com <TS>`). Expected: **connection refused** (the Lenovo answers, nothing is there). From the **other device**: the same. Expected: **timeout**, not refused (Tailscale drops it). A refusal from the other device means the grant does NOT block it: fix the policy and repeat. Only then: `sudo HOMELAB_ADGUARD_TEST_DEVICE=<DEV> deploy/homelab/adguard/install.sh --confirm-grant`. Expected: `Recorded: you have confirmed that the Tailscale access rules let ONLY <DEV> reach <TS> on port 53`.

## 4. Real source address and access
12. `sudo HOMELAB_ADGUARD_TEST_DEVICE=<DEV> deploy/homelab/adguard/install.sh --check-clients`. Expected: `DNS is published on <TS> FOR THIS CHECK ONLY`, a line `NOW, from the test device, look up this name:   nslookup <nonce>.adguard-check.invalid <TS>`, and `Waiting up to 300s ...`. Run that exact command on the test device within five minutes (point nothing else at it yet). Expected: `OK: the query for <nonce>.adguard-check.invalid came from <DEV> itself, and from no other address. Evidence stored for 7 days ...`. Record the real query-log line if you can (`sudo docker run --rm -v adguard_adguard-data:/data:ro --entrypoint sh adguard/adguardhome:v1.0.1 -c 'tail -n 3 /data/work/data/querylog.json'` is an option) to confirm the field names `IP` and `QH`. If `NOT OK`: DNS is back on loopback; apply README "Client addresses" and repeat. If `NOT YET`: look the name up again and repeat. Never allow the gateway or a subnet.
13. Negative check: run `--check-clients` again and do NOT look the name up. Expected: `NOT YET: that query was not found ... nothing is proven`, DNS back on loopback (`sudo docker ps` shows `127.0.0.1:53`), and `/etc/homelab-adguard/client-source.json` gone. Then repeat step 12 so DNS is on `<TS>` with evidence again.
14. Set the test device's DNS to `<TS>` only (README). On it: `nslookup example.com <TS>` and `dig +tcp example.com @<TS>`. Expected: both answer (TCP and UDP). From the **other device**: `nslookup example.com <TS>`. Expected: no answer (timeout), twice, TCP and UDP. From `<LAN>`: `nslookup example.com <TS>` and `nslookup example.com <Lenovo's home address>`. Expected: no answer.
15. Upstream connectivity: on the test device `nslookup example.org <TS>` answers, and the admin page's Query Log shows it answered by Quad9 or Cloudflare. A name that does not exist gives NXDOMAIN, not a timeout.
16. Malicious-domain blocking: in the admin page, Filters, DNS blocklists, enable a reviewed list (AdGuard DNS filter is on by default), then look up a domain from its published test page. Expected: refused or `0.0.0.0`, and the Query Log marks it Blocked. (Pick the test name from the list's own documentation; none is hard-coded here.)
17. Independence: `resolvectl query example.com` on the Lenovo answers through systemd-resolved with AdGuard stopped (step 19) too.

## 5. Stop, restore, reboot
18. Put the test device's DNS back to Automatic (README). Check it browses normally. This is the original-DNS restore.
19. `sudo deploy/homelab/adguard/install.sh --stop`. Expected: `AdGuard is stopped (checked).` and the data volume kept. Run `install.sh` again: it comes back with the same settings.
20. Back up and restore into a new volume and back (README, "Restore"); record it.
21. Install the unit (README, "Start at boot"). `systemctl status homelab-adguard.service`.
22. **Reboot, only when you choose to** (`sudo reboot`). After login: `systemctl status homelab-adguard.service` (active, exited), `sudo docker ps` (running), `sudo ss -lntu 'sport = :53'` (only `<TS>`, 127.0.0.1 and the stubs), the lookup from the test device (if you pointed it back), `sudo deploy/homelab/adguard/install.sh --validate` (OK).

   Note for step 22: `boot.sh` runs the shared validator before it starts anything. A container published on `<TS>` is started only with your confirmed grant and unexpired `--check-clients` evidence for this very container; otherwise it stays stopped and says why. To test the refusal (optional): `sudo mv /etc/homelab-adguard/client-source.json /tmp/` then `sudo systemctl restart homelab-adguard.service`. Expected: the unit fails, `sudo docker ps` does not list AdGuard, and the journal (`journalctl -u homelab-adguard.service`) names the missing evidence. Put the file back afterwards.
23. After the first week: the evidence expires after 7 days; `--validate` then says `NOT OK: no valid, unexpired client-source evidence`. Run steps 12 again to renew.

## If it will not start
The first real start with every capability dropped may fail with `operation not permitted` in `sudo docker logs adguard-adguard-1` (the binary's file capability). Do not add capabilities or `privileged`. Use the fallback: `sudo docker build -t homelab-adguard:v1.0.1-nocap deploy/homelab/adguard/image`, record the base digest (in the Dockerfile) and the image ID, add `compose.nocap.yml` as a third `-f` file and review `install.sh`'s and `validate.sh`'s pinned-image checks before using it. Tried for real on Docker Desktop 29.10.1 (a test PC, not the Lenovo, 10 December 2026): the stock image does fail with `operation not permitted` when every capability is dropped; the first version of the fallback (a COPY) did not help, because BuildKit keeps the file capability, so the Dockerfile now rewrites the binary with `cat` instead, and that image starts as 10060 with every capability dropped and `no-new-privileges`. Also found: on its very first launch AdGuard refuses to start unless it is root or holds the bind capability (`this is the first launch of adguard home; you must run it as administrator`), and `no-new-privileges` stops the file capability helping. The first-run wizard therefore cannot run in the hardened container. It worked when the wizard alone was run once as root with `NET_BIND_SERVICE`, `DAC_OVERRIDE` and `CHOWN` added, on loopback, then the volume was handed to 10060 and the hardened container started from the saved config. `install.sh` does not do this yet: it needs the owner's decision (a one-off wizard container with those three capabilities, or another way to make the first account), and it still has to review its pinned-image checks for `homelab-adguard:v1.0.1-nocap`. The fallback on the Lenovo itself is NOT RUN.

## If the page cannot be reached after the wizard
You set the wrong web port in the wizard. Stop, then edit `http.address` in the volume's `conf/AdGuardHome.yaml` to `0.0.0.0:3000` while stopped (`sudo docker run --rm -v adguard_adguard-data:/data alpine vi ...`), or restore the backup. `install.sh` refuses to start with a config whose ports are not 3000 and 5353 and tells you which are set.
