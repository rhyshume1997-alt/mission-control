#!/usr/bin/env python3
"""Local inspection only. Output contains private network topology. Never upload it."""
import subprocess
import sys

READS = (
    ("sysctl", "net.ipv4.ip_forward", "net.ipv6.conf.all.forwarding",
     "net.ipv6.conf.default.forwarding"),
    ("ip", "-4", "route", "show", "table", "all"),
    ("ip", "-6", "route", "show", "table", "all"),
    ("ip", "-6", "addr", "show"),
    ("ss", "-lntu"),
    ("nft", "list", "ruleset"),
    ("iptables-save",),
    ("ip6tables-save",),
    ("docker", "--host", "unix:///var/run/docker.sock", "ps", "--format", "{{.Names}} {{.Ports}}"),
    ("tailscale", "ip"),
    ("tailscale", "serve", "status"),
)


def main():
    if len(sys.argv) != 1:
        return 2
    missing = False
    for args in READS:
        print("$", *args, flush=True)
        try:
            subprocess.run(args, stdin=subprocess.DEVNULL, check=True, timeout=15)
        except (OSError, subprocess.SubprocessError):
            missing = True
            print("INCOMPLETE - review this check locally", file=sys.stderr)
    print("Inspection only. No approval or configuration change.")
    return int(missing)


if __name__ == "__main__":
    sys.exit(main())
