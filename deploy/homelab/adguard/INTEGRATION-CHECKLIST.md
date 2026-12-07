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
8. `sudo HOMELAB_ADGUARD_TEST_DEVICE=<DEV> deploy/homelab/adguard/install.sh --apply-seed`. Expected: `DNS seed written and read back: encrypted upstreams only ... and AdGuard answers only <DEV>`, then the run's checks, `Upstream DNS: the reviewed encrypted set only`, `Who it answers: <DEV> 127.0.0.1 ::1 only.`, and `DNS is NOT on the Tailscale address yet. Why: ... ingress table ... is not loaded`.
9. Print, check and load the ingress rules (README, "Ingress filter"). `sudo deploy/homelab/adguard/install.sh --check-ingress`. Expected: `OK: Docker's direct routing is off` and `OK: the reviewed ingress table is loaded for <DEV> and <TS>.`
10. Apply `tailnet-grants.example.hujson` (with your addresses) in the Tailscale admin console; its `tests` must pass.
11. `sudo deploy/homelab/adguard/install.sh`. Expected: `Starting AdGuard Home (admin page on loopback; DNS on <TS>)`, `Private: Docker publishes 127.0.0.1:3000 and <TS>:53 ...`, `Done. Point ONE device (<DEV>) at <TS>`.

## 4. Real source address and access
12. Set the test device's DNS to `<TS>` only (README). On it: `nslookup example.com <TS>` and `dig +tcp example.com @<TS>`. Expected: both answer (TCP and UDP).
13. Wait two minutes, then `sudo HOMELAB_ADGUARD_TEST_DEVICE=<DEV> deploy/homelab/adguard/install.sh --check-clients`. Expected: `OK: AdGuard logged queries from <DEV> itself, with no other client address`. If `NOT OK`, DNS goes back to loopback: apply README "Client addresses" and repeat from step 11. Never allow the gateway or a subnet.
14. From the **other device**: `nslookup example.com <TS>`. Expected: no answer (timeout), twice, TCP and UDP. From `<LAN>`: `nslookup example.com <TS>` and `nslookup example.com <Lenovo's home address>`. Expected: no answer.
15. Upstream connectivity: on the test device `nslookup example.org <TS>` answers, and the admin page's Query Log shows it answered by Quad9 or Cloudflare. A name that does not exist gives NXDOMAIN, not a timeout.
16. Malicious-domain blocking: in the admin page, Filters, DNS blocklists, enable a reviewed list (AdGuard DNS filter is on by default), then look up a domain from its published test page. Expected: refused or `0.0.0.0`, and the Query Log marks it Blocked. (Pick the test name from the list's own documentation; none is hard-coded here.)
17. Independence: `resolvectl query example.com` on the Lenovo answers through systemd-resolved with AdGuard stopped (step 19) too.

## 5. Stop, restore, reboot
18. Put the test device's DNS back to Automatic (README). Check it browses normally. This is the original-DNS restore.
19. `sudo deploy/homelab/adguard/install.sh --stop`. Expected: `AdGuard is stopped (checked).` and the data volume kept. Run `install.sh` again: it comes back with the same settings.
20. Back up and restore into a new volume and back (README, "Restore"); record it.
21. Install the unit (README, "Start at boot"). `systemctl status homelab-adguard.service`.
22. **Reboot, only when you choose to** (`sudo reboot`). After login: `systemctl status homelab-adguard.service` (active, exited), `sudo docker ps` (running), `sudo ss -lntu 'sport = :53'` (only `<TS>`, 127.0.0.1 and the stubs), the lookup from the test device (if you pointed it back), `sudo deploy/homelab/adguard/install.sh --check-ingress` (the table is gone after a reboot unless you made it permanent; see the note below).

   Note for step 22: `boot.sh` will not start a container that publishes DNS on `<TS>` while the ingress table is not loaded (a reboot clears a table loaded by hand); it says so and leaves AdGuard stopped. Make the table permanent in your firewall's own configuration to have it come back by itself; otherwise load it and run `install.sh`.

## If it will not start
The first real start with every capability dropped may fail with `operation not permitted` in `sudo docker logs adguard-adguard-1` (the binary's file capability). Do not add capabilities or `privileged`. Use the fallback: `sudo docker build -t homelab-adguard:v1.0.1-nocap deploy/homelab/adguard/image`, record the base digest (in the Dockerfile) and the image ID, add `compose.nocap.yml` as a third `-f` file and review `install.sh`'s pinned-image checks before using it. The fallback itself is NOT RUN.

## If the page cannot be reached after the wizard
You set the wrong web port in the wizard. Stop, then edit `http.address` in the volume's `conf/AdGuardHome.yaml` to `0.0.0.0:3000` while stopped (`sudo docker run --rm -v adguard_adguard-data:/data alpine vi ...`), or restore the backup. `install.sh` refuses to start with a config whose ports are not 3000 and 5353 and tells you which are set.
