# AdGuard owner session: the real checks (ALL NOT RUN)

Nothing below has been run. It needs the Lenovo (Ubuntu, Docker, Tailscale, sudo) and two tailnet devices: the **test
device** (call its address `<DEV>`) and a second one, the **other device** (`<OTHER>`), plus a machine on the home network
that is not in the tailnet (`<LAN>`). Lenovo's Tailscale address: `<TS>`. Do the steps in order and stop at the first one
that does not match. Record each result in `docs/TESTING.md` with the date, commit and versions; leave NOT RUN what you did not do.
"Expected" lines are the script's own wording, shortened.

Before: write down the test device's current DNS setting and the tailnet policy (copy it out of the admin console).

## 1. Loopback first
Leave the existing application on host port 3000 running. From the desktop open `ssh -L 3010:127.0.0.1:3010 <lenovo>`. Use that shell for step 1. If 3010 is occupied or cannot be checked, stop. Never repurpose another application's mapping.

1. `sudo HOMELAB_ADGUARD_WEB_PORT=3010 deploy/homelab/adguard/install.sh`, with the tunnel up. Expected first: `First run: AdGuard has no settings yet ... Starting its ONE-OFF setup container`, then it waits; do step 5 now. After the wizard: `The wizard is finished`, then `Starting AdGuard Home (admin page on loopback; DNS on 127.0.0.1, loopback only)`, `Answering: HTTP 2xx/3xx`, `Private: Docker publishes 127.0.0.1:3010 and 127.0.0.1:53 ... only`, `Least privilege: ... every capability dropped and none added, no sysctls`, `Restart policy: no`, `Admin account: exists`.
2. `sudo docker ps --format '{{.Names}} {{.Ports}}'`. Expected: `127.0.0.1:3010->3000/tcp` and `127.0.0.1:53->5353/tcp, 127.0.0.1:53->5353/udp`, nothing on `0.0.0.0`.
3. `sudo ss -lntu 'sport = :53'`. Expected: systemd-resolved's 127.0.0.53 and 127.0.0.54 and `127.0.0.1:53`; no other address.
4. From another computer on the home network: `nslookup example.com <Lenovo's home address>`. Expected: no answer (connection refused or timeout).

## 2. Wizard through the tunnel
5. With the same tunnel, open `http://localhost:3010`. Make the admin account. Web port **3000**, DNS port **5353**.
6. Check `sudo cat /etc/homelab-adguard/web-port` prints exactly `3010`. Reload `http://localhost:3010`. Expected: the login page (not the wizard, not a blank page).
7. Run `sudo deploy/homelab/adguard/install.sh` again. Expected: `Admin account: exists.` and `NOT the reviewed DNS config: ... Run --apply-seed.`

## 3. Seed, restrictions
8. `sudo HOMELAB_ADGUARD_TEST_DEVICE=<DEV> deploy/homelab/adguard/install.sh --apply-seed`. Expected: `DNS seed written and read back: encrypted upstreams only ... and AdGuard answers only <DEV>`, then the run's checks, `Upstream DNS: the reviewed encrypted set only, no upstream file, no fallbacks, no per-client overrides (typed check)`, `Who it answers: exactly one tailnet device (<DEV>) and its own loopback.`, and `DNS is NOT on the Tailscale address yet. Why: ...`. If it says the config could not be read safely, record the exact reason: the strict reader refused a construct in the real config (README, "Design notes").
9. `sudo deploy/homelab/adguard/install.sh --validate`. Expected: `OK: adguard-adguard-1 may start as it is (loopback bindings, config, direct routing, restart policy).` Any `NOT OK:` line names what to fix. Direct routing: also record `ps -eo args= | grep dockerd` and `/etc/docker/daemon.json` (if present).
10. Apply `tailnet-grants.example.hujson` (with your addresses) in the Tailscale admin console; its `tests` must pass.
11. **Prove the grant, before DNS is published.** Nothing listens on `<TS>` yet. From the **test device**: `nc -vz <TS> 53` (or `nslookup example.com <TS>`). Expected: **connection refused** (the Lenovo answers, nothing is there). From the **other device**: the same. Expected: **timeout**, not refused (Tailscale drops it). A refusal from the other device means the grant does NOT block it: fix the policy and repeat. Only then: `sudo HOMELAB_ADGUARD_TEST_DEVICE=<DEV> deploy/homelab/adguard/install.sh --confirm-grant`. Expected: `Recorded: you have confirmed that the Tailscale access rules let ONLY <DEV> reach <TS> on port 53`.

## 4. Real source address and access
12. Prepare the test device, then run `sudo HOMELAB_ADGUARD_TEST_DEVICE=<DEV> deploy/homelab/adguard/install.sh --check-clients`. Wait for `DNS is published on <TS> FOR THIS CHECK ONLY` and the printed challenge. Use only the designated device within five minutes. For a named group use [the multi-device procedure](NAMED-CLIENTS.md#phone-check) and each phone's own URL.

    - On a computer run the printed `nslookup <nonce>.adguard-check.test <TS>`.
    - On phones save the current settings, keep Tailscale connected with no exit node, turn **Use Tailscale DNS** off and stay on Wi-Fi. Use only `<TS>` as Wi-Fi DNS during the check.
    - **iOS** — Settings → Wi-Fi → ⓘ → Configure DNS → Manual → add only `<TS>` → Save. In Safari type the entire printed `http://<nonce>.adguard-check.test/` including the scheme and final slash. Tap Go.
    - **Android** — Edit the connected Wi-Fi network's DNS under Advanced. Leave DNS 2 blank. If static addressing is required, stop unless the correct address, prefix and gateway are known. Check Private DNS and browser Secure DNS are not overriding the network resolver. In Chrome enter the full printed URL and tap Go.
    - Expect a page error. Record whether the installer reports success. Confirm the AdGuard log has the matching `QH`, an A or AAAA `QT` and the expected `IP` only. An unrelated query, another device, a gateway or the old `.invalid` name must never pass. The single-device legacy path stores evidence for seven days. Keep all evidence private.
    - **Failure, timeout or interruption** — Restore Automatic DNS immediately on all participating phones. DNS returns to loopback on failure and may be unavailable. On iOS choose Configure DNS → Automatic → Save. On Android return to automatic DNS (normally DHCP) and restore the previous IP settings. Restore Tailscale and encrypted DNS preferences, verify normal browsing and retry only with a newly printed name.

13. Negative check: restore Automatic DNS on the phone first, then run `--check-clients` again and do NOT look the name up. Expected: `NOT YET: that query was not found ... nothing is proven`, DNS back on loopback (`sudo docker ps` shows `127.0.0.1:53`), and `/etc/homelab-adguard/client-source.json` gone. Then repeat step 12 so DNS is on `<TS>` with evidence again.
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

   After boot, restore or rollback, verify the same record, the exact `127.0.0.1:3010:3000` mapping and the login page through the tunnel. Check the existing service on 3000 still has its original binding. If Serve is used, confirm its 4443 proxy targets `http://127.0.0.1:3010`. Any mismatch fails acceptance. Restore the original record from backup and revalidate before starting. Legacy installs without a record retain the 3000 default.

   Note for step 22: `boot.sh` runs the shared validator before it starts anything. A container published on `<TS>` is started only with your confirmed grant and unexpired `--check-clients` evidence for this very container; otherwise it stays stopped and says why. To test the refusal (optional): `sudo mv /etc/homelab-adguard/client-source.json /tmp/` then `sudo systemctl restart homelab-adguard.service`. Expected: the unit fails, `sudo docker ps` does not list AdGuard, and the journal (`journalctl -u homelab-adguard.service`) names the missing evidence. Put the file back afterwards.
23. After the first week: the evidence expires after 7 days; `--validate` then says `NOT OK: no valid, unexpired client-source evidence`. Run steps 12 again to renew.

## If it will not start
`install.sh` builds and uses `homelab-adguard:v1.0.1-nocap` (the pinned image with its binary's file capability removed; `image/Dockerfile`), because the stock binary fails with `operation not permitted` when every capability is dropped (seen for real on Docker Desktop 29.10.1, 10 December 2026). If the image build fails, or the copy does not start as user 10060 with every capability dropped, it stops before creating anything. Do not add capabilities or `privileged` to the long-running container. The first-run wizard runs in a separate one-off setup container (root, `DAC_OVERRIDE` only, host port 3010 to container port 3000 on 127.0.0.1 only); if a leftover wizard still occupies 3010, stop and verify its identity and ownership before clearing that wizard alone. Do not stop a service just because it occupies a port. On the Lenovo itself the one-off flow is NOT RUN.

## If the page cannot be reached after the wizard
You set the wrong web port in the wizard. Stop, then edit `http.address` in the volume's `conf/AdGuardHome.yaml` to `0.0.0.0:3000` while stopped (`sudo docker run --rm -v adguard_adguard-data:/data alpine vi ...`), or restore the backup. `install.sh` refuses to start with a config whose ports are not 3000 and 5353 and tells you which are set.
