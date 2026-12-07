# AdGuard for the whole household (a later decision; NOT approved)

**Needs your separate approval, stage by stage.** Nothing in this folder changes the router, DHCP or any device other than
the one test device. The one-device test must have passed (INTEGRATION-CHECKLIST.md, all steps, including the restore
and the reboot) and you must have said so in so many words before stage 2.

## Stages
1. **One device** (what is prepared): the test device only, over Tailscale. Exit: every checklist item passed, a week of
   normal use, the original-DNS restore rehearsed on the test device, and the Lenovo's backup restore rehearsed.
2. **A few devices**, still over Tailscale: add each device's address to the allowlist (this needs a reviewed change:
   today `install.sh` accepts exactly one; the tailnet grant, the evidence checks and the allowlist name the same few), and each is
   checked with the "other device" refusal test. Exit: two weeks, no device left without DNS after a Lenovo restart.
3. **The router hands it out (DHCP DNS)**: needs the Lenovo on a fixed home address (a router reservation), AdGuard
   published on that address too (a changed `compose.dns.yml` and changed port checks in `validate.sh`; today they refuse anything
   but loopback and the Tailscale address), the allowlist widened to the home network (still never the Docker gateway),
   and the router able to change its DNS setting at all (some ISP routers cannot).

## Risks
- **Single point of failure.** Lenovo off, rebooting, updating or AdGuard crashed: every device using it loses name
  resolution, which looks like "the internet is down". A second DNS server handed out by the router would let devices
  use it at random and bypass filtering; a router fallback is better.
- **DHCP.** Changes reach devices at lease renewal (often hours), and so does the rollback. Never run AdGuard's DHCP at the
  same time as the router's.
- **Privacy.** Every household device's lookups would appear in the query log; decide retention and who can see it first.
- **Bypass.** Private DNS, iCloud Private Relay, browser DNS over HTTPS and hard-coded device DNS skip it. IPv6 router
  advertisements may bypass the IPv4 setting.

## Rollback (rehearse it in stage 1 before stage 2 is considered)
Written down BEFORE changing anything: the router's current DNS/DHCP settings (screenshots), the test device's setting.
- Stage 1 or 2: set each device's DNS back to Automatic (README, "Put the test device back"). Rehearsed on the test device
  in checklist step 18, which is what "tested" means here.
- Stage 3: put the router's original DNS setting back, then wait one lease time or restart devices; keep AdGuard running
  until every device has moved off it, then `--stop`.
Never stop AdGuard before devices are moved off.

## Before approving
A time when nobody depends on the internet, the Lenovo's backup restored once, the router's original settings recorded,
and the decision on query-log retention.
