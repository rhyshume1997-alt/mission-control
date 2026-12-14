# Named clients | owner procedure | all live steps NOT RUN

No rollout is approved. Keep the original pilot checklist, isolation checks and recovery path. This extends only the client list and evidence. It does not change the Lenovo's resolver, Tailscale, DHCP or router. Never point the Lenovo at itself. Before any shared DNS decision check its resolver and Tailscale DNS preference locally. If it accepts tailnet DNS, Rhys must first arrange independent upstream DNS and opt the host out with `tailscale set --accept-dns=false`, verifying ordinary resolution with AdGuard stopped. Keep it independent during rollback too. Stop if this would break required private names.

## Admin access before the pilot

For a new Lenovo installation follow the [owner checklist](INTEGRATION-CHECKLIST.md) with `sudo HOMELAB_ADGUARD_WEB_PORT=3010 deploy/homelab/adguard/install.sh`. Leave the service on 3000 untouched. Use `ssh -L 3010:127.0.0.1:3010 <lenovo>` and `http://localhost:3010`. The wizard still requires **web port 3000, DNS 5353** inside the container. Confirm `127.0.0.1:3010:3000` and `/etc/homelab-adguard/web-port` before adding devices. Existing installations without a record use 3000.

The following commands reuse that record, as do boot, recovery and seed rollback. Preserve it outside the data volume. Stop if the record, published binding or environment disagrees. Restore client DNS and the original host state before retrying. The client grant remains DNS-only.

## Migration and source review

1. On each named device record its original DNS and prove how to restore it. Return existing clients to their independent DNS first. Save a protected config backup, the current grants and state. Match each Tailscale IPv4 address to its device and owner in the inventory. Use one to five unique addresses, in the same order throughout. No CIDRs, aliases, spaces, gateways, LAN addresses or server addresses. Start with one device and add one at a time after the pilot passes.
2. Finish the existing loopback wizard and Docker checks. Stop DNS access from clients during changes. Use this example from the checkout, replacing both addresses. Leave the old TEST_DEVICE variable unset.

```bash
clients=100.101.2.9,100.101.2.10
installer=deploy/homelab/adguard/install.sh
sudo HOMELAB_ADGUARD_CLIENTS="$clients" "$installer" --apply-seed
```

3. In the existing DNS-only grant example replace the source array with exactly the same devices. Keep the single destination and TCP and UDP port 53 only. Repeat the tests for each address, plus an excluded device. Remove overlapping broad grants. Before publication check permitted devices get a refusal at the unbound server, excluded devices time out on both protocols and nobody gains admin access. Confirmation is an owner assertion.
4. Only after checking the grants, run the following. Give each device **only its own** printed lookup. Each must make its own query during the five-minute window. Watch for AdGuard logging each random fully qualified name under just the matching original address. A negative DNS answer is expected. For phones, follow the [phone check](#phone-check) below during this window. Missing, mixed, swapped or rewritten sources fail the group and require loopback recovery. Never allow the Docker gateway.

```bash
sudo HOMELAB_ADGUARD_CLIENTS="$clients" "$installer" --confirm-grant
sudo HOMELAB_ADGUARD_CLIENTS="$clients" "$installer" --check-clients
sudo "$installer" --validate
```

5. Record the date, device name, address, matching challenge, resolver and result privately. From **every** member test UDP and TCP, permitted lookups and a blocked domain, with the query log confirming the source. Repeat the unauthorised, LAN, direct routing, restart and original-DNS restore checks in [the checklist](INTEGRATION-CHECKLIST.md). Repeat after any forwarding change. No automatic acceptance.

## Phone check

Prepare the settings screens first. Wait for the installer to print the challenge before switching DNS. Each device gets a different name for this run only. Keep Tailscale connected, select no exit node and turn **Use Tailscale DNS** off on the phone. Stay on the chosen Wi-Fi network. Record the original Wi-Fi, Tailscale and encrypted DNS settings first. Leave all other clients, the Lenovo and the tailnet DNS settings alone.

- **iOS** — Open Settings → Wi-Fi → ⓘ for this network → Configure DNS → Manual. Use just the Lenovo's Tailscale IPv4 address as the DNS server and save. In Safari enter the full printed URL, including `http://` and the last slash, then tap Go. A bare name may become a search.
- **Android** — Open the connected Wi-Fi network's edit or advanced settings. Use just the Lenovo's Tailscale IPv4 address for DNS. If the phone requires static IP settings, proceed only with known safe IP, gateway and prefix values. Leave the secondary DNS blank. A fixed Private DNS provider or browser Secure DNS can bypass the test. Use the network resolver temporarily if permitted. In Chrome enter the complete printed URL and tap Go.

The URL looks like `http://<nonce>.adguard-check.test/`. Use the actual printed value on that phone only. Do not preview it on another device. A page error is expected. No website, login or HTTP response is required. If local DNS maps this name to a site, stop. Only a complete A or AAAA log entry for the exact name from the intended source counts. Other traffic, even from the correct phone, proves nothing.

**If any check fails, times out or is interrupted, immediately restore Automatic DNS on every participating phone.** DNS returns to loopback on failure, or the service stops if recovery fails. On iOS choose Configure DNS → Automatic → Save. On Android restore the previous Wi-Fi configuration (normally DHCP with automatic DNS). Restore the original Tailscale and private/browser DNS preferences. Verify ordinary browsing. Run a new check to obtain fresh names before trying again.

## Evidence and renewal

Version 2 writes the whole proof atomically only after every probe passes. Evidence binds the ordered list, individual challenge names, container ID, volume and server address. The shared start gate still requires exact configuration, recorded grant, bindings, restart policy and Docker protections. Elapsed days alone cannot prevent a v2 restart. This trades periodic expiry for owner change control. It cannot detect a reassigned IP, changed live grant or new packet rewrite by itself. Review weekly and repeat all probes after any topology, ownership, grant, address, container or volume change. Revoke lost devices at once. To invalidate prior evidence first restore client DNS, stop with `sudo "$installer" --stop`, remove the old grant and move the proof and grant-confirmed files out of the protected state directory. Reapply the smaller list and re-prove every remaining device. Keep the service stopped if no clients remain.

Existing version 1 proofs still expire after seven days and never upgrade automatically. Before expiry run the procedure above with just the pilot address in HOMELAB_ADGUARD_CLIENTS, including the new challenge. Always use that explicit variable for rechecks, even for one address. Until migration succeeds the old expiry still applies.

## Exit nodes and later Override DNS

For the initial tests change only the named clients. Leave Override DNS off. When separately combining the two designs, review the AdGuard Tailscale nameserver's **Use with exit node** setting in DNS. Enable it only for the reviewed configuration so clients using the exit retain that resolver. Without it exit-node DNS can take over. Test normal system lookups, not just explicit server queries, both with and without the exit. If a proxy hides the source or filtering disappears, stop and restore the earlier settings.

Tailnet-wide **Override DNS** is a separate later decision. It affects clients accepting Tailscale DNS, including any outside the list. Do not enable it unless every affected client is authorised and tested or explicitly opted out. A public secondary may answer in parallel or be selected first and bypass filtering. Use an independently tested second filtered resolver or rehearse this manual recovery before relying on one server.

1. Keep an independent connection to the admin console. Disable Override DNS and restore the saved nameservers, split domains and Use with exit node choices.
2. Restore each device's original DNS and previous acceptance setting, deselect the exit if applicable, reconnect and verify public and private names. Confirm the Lenovo resolves independently.
3. Only then withdraw the grant and stop AdGuard. No router changes or public fallback in the filtering configuration.

See [exit DNS behaviour](https://tailscale.com/docs/features/exit-nodes/use?tab=ios) and [Tailscale DNS](https://tailscale.com/docs/reference/dns-in-tailscale).
