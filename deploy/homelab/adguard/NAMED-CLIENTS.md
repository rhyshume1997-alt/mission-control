# Named clients | owner procedure | all live steps NOT RUN

No rollout is approved. Keep the original pilot checklist, isolation checks and recovery path. This extends only the client list and evidence. It does not change the Lenovo's resolver, Tailscale, DHCP or router. Never point the Lenovo at itself. Before any shared DNS decision check its resolver and Tailscale DNS preference locally. If it accepts tailnet DNS, Rhys must first arrange independent upstream DNS and opt the host out with `tailscale set --accept-dns=false`, verifying ordinary resolution with AdGuard stopped. Keep it independent during rollback too. Stop if this would break required private names.

## Admin access before the pilot

For a new Lenovo installation follow the [owner checklist](INTEGRATION-CHECKLIST.md) with `sudo HOMELAB_ADGUARD_WEB_PORT=3010 deploy/homelab/adguard/install.sh`. Leave the service on 3000 untouched. Use `ssh -L 3010:127.0.0.1:3010 <lenovo>` and `http://localhost:3010`. The wizard still requires **web port 3000, DNS 5353** inside the container. Confirm `127.0.0.1:3010:3000` and `/etc/homelab-adguard/web-port` before adding devices. Existing installations without a record use 3000.

The following commands reuse that record, as do boot, recovery and seed rollback. Preserve it outside the data volume. Stop if the record, published binding or environment disagrees. Restore client DNS and the original host state before retrying. The client grant remains DNS-only.

## Migration and source review

Follow [Adding a device](README.md#adding-a-device) for both migration and later changes.
Use the protected list even for one device. The old address variables, test-device record and
version 1 and 2 evidence no longer authorise access. Reapply the seed, confirm the new grant and
prove each source. Keep the list with the host state, separately from the Docker volume.

Check the source in the query log for each challenge. Never allow the Docker gateway.
Repeat the unauthorised, LAN, direct routing, restart and original-DNS restore checks in
[the checklist](INTEGRATION-CHECKLIST.md). Renew each proof before seven days and repeat after
any topology, ownership, grant, address, container or volume change. Revoke lost devices at once.
Restore client DNS, stop AdGuard, remove the old grant and move the grant confirmation and
client-source files out of the protected state directory. Reapply the smaller list and check every
remaining device. Keep the service stopped if no clients remain.

## Exit nodes and later Override DNS

For the initial tests change only the named clients. Leave Override DNS off. When separately combining the two designs, review the AdGuard Tailscale nameserver's **Use with exit node** setting in DNS. Enable it only for the reviewed configuration so clients using the exit retain that resolver. Without it exit-node DNS can take over. Test normal system lookups, not just explicit server queries, both with and without the exit. If a proxy hides the source or filtering disappears, stop and restore the earlier settings.

Tailnet-wide **Override DNS** is a separate later decision. It affects clients accepting Tailscale DNS, including any outside the list. Do not enable it unless every affected client is authorised and tested or explicitly opted out. A public secondary may answer in parallel or be selected first and bypass filtering. Use an independently tested second filtered resolver or rehearse this manual recovery before relying on one server.

1. Keep an independent connection to the admin console. Disable Override DNS and restore the saved nameservers, split domains and Use with exit node choices.
2. Restore each device's original DNS and previous acceptance setting, deselect the exit if applicable, reconnect and verify public and private names. Confirm the Lenovo resolves independently.
3. Only then withdraw the grant and stop AdGuard. No router changes or public fallback in the filtering configuration.

See [exit DNS behaviour](https://tailscale.com/docs/features/exit-nodes/use?tab=ios) and [Tailscale DNS](https://tailscale.com/docs/reference/dns-in-tailscale).
