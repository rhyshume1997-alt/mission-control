# Sunshine, Moonlight and Wake-on-LAN for the workstation: design only

Written 11 December 2026. **Design only. Nothing was installed, started or changed on this PC or any other machine**, no firewall rule or
router setting was touched, and no stream was tested. Every step below is OWNER APPROVAL REQUIRED and is for the owner to run.

What it is: **Sunshine** (host software on the Windows RTX 5080 desktop, free and open source) encodes the screen with the GPU. **Moonlight**
(client apps for phone, tablet, laptop, TV) plays it. **Wake-on-LAN** powers the desktop on remotely so it need not run all day.

## Principles

1. **Tailscale only.** Moonlight connects to the desktop's Tailscale address. No router port forward, no UPnP, no public DNS name. Sunshine's
   own "UPnP" option stays **off**.
2. **Windows Firewall:** Sunshine's ports (documented defaults: TCP 47984, 47989, 47990 (web admin), 48010 and UDP 47998 to 48000, 48002, 48010; check
   the version you install) are allowed **only from the Tailscale range `100.64.0.0/10`** (and from `127.0.0.1` for the admin page). Rule
   scope: "Remote IP addresses 100.64.0.0/10", profile Private only. No rule for the LAN range, none for Any.
3. **Authentication.** Sunshine's web admin page needs a username and password set on first run (set it before anything else; use a
   password manager; the admin page listens on localhost and the tailnet address only). Each Moonlight client is **paired with a one-time PIN**
   typed by you in the admin page: no PIN, no stream. Unpair devices you stop using.
4. **Least exposure from Tailscale itself.** A tailnet ACL/grant lets only the tag of your own phone, tablet and laptop reach the desktop on those ports.
5. **No clipboard or file sharing** beyond what you need, and no "run any command" feature: Sunshine's command-entries stay empty except the
   defaults, since a paired client could otherwise start anything.
6. **The compute plane keeps its job.** A stream shares the GPU with agent jobs and model runs. Decide a rule (for example: no streaming
   while a long GPU job runs; hardware encoder uses a different engine than CUDA compute, but VRAM and power are shared).

## Wake-on-LAN, safely

- WoL works only on the **same LAN** (a magic packet is a broadcast). From outside, something already awake on the LAN must send it: the
  Lenovo (always on) can, over Tailscale: `wakeonlan <desktop-MAC>` (or `etherwake`), run via SSH over the tailnet. That keeps WoL off the
  internet entirely.
- Windows side: enable "Wake on Magic Packet" in the network adapter's properties and the BIOS/UEFI option (names vary), and turn off "Fast Startup".
  Wi-Fi adapters mostly cannot wake from off; use Ethernet.
- The magic packet carries no secret; anyone on your LAN could send it. That is acceptable (worst case: the PC wakes) but it is one reason to keep
  the LAN guarded and to put the PC to sleep again afterwards.
- Windows sleep versus shutdown: wake from **sleep** is reliable; from full shutdown it depends on the board. Test from a phone on mobile data: SSH
  to the Lenovo over Tailscale, send the packet, wait, then connect Moonlight.

## Owner steps (not run; each one reversible)

1. Install Sunshine from its official release page; verify the checksum. Rollback: uninstall; delete its config folder; remove the firewall rules.
2. First run: set the admin account. Leave UPnP off. Confirm the web admin is not reachable from another LAN device (`https://<lan-ip>:47990` should fail).
3. Add the firewall rule scoped to `100.64.0.0/10`. Rollback: delete the rule. Check: from the LAN (not tailnet) a Moonlight connect must fail.
4. Pair one client with a PIN; stream over Tailscale. Rollback: unpair in the admin page.
5. Set up WoL as above; test via the Lenovo. Rollback: disable the adapter option.
Before and after: `tailscale status` shows the desktop connected, and SSH/RDP routes you rely on still work (see `NETWORK.md` section 4).

## Not decided here

Whether the Lenovo should hold the WoL helper (a tiny script plus the MAC address, which is not a secret but is identifying); whether
the tablet or TV client is worth the extra enrolled device; encoder and bitrate settings (measure on your network).
