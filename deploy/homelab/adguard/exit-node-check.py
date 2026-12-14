#!/usr/bin/env python3
"""Local inspection only. Output contains private network topology. Never upload it."""
import json
from pathlib import Path
import socket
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


def snapshot(root=Path("/proc/sys/net")):
    """Read individual paths so dots in interface names remain literal."""
    links = dict(socket.if_nameindex())
    names = set(links.values())
    if not names or len(names) != len(links) or names & {"all", "default"}:
        raise ValueError("invalid link inventory")

    def read(path, values):
        value = path.read_text(encoding="ascii").strip()
        if value not in values:
            raise ValueError("unexpected kernel value")
        return int(value)

    result = {"links": {str(i): name for i, name in links.items()},
              "ip_forward": read(root / "ipv4/ip_forward", ("0", "1"))}
    for family, fields in (
        ("ipv4", ("forwarding", "accept_redirects", "send_redirects", "rp_filter")),
        ("ipv6", ("forwarding", "accept_ra", "accept_redirects", "disable_ipv6")),
    ):
        base = root / family / "conf"
        if {p.name for p in base.iterdir()} != names | {"all", "default"}:
            raise ValueError("incomplete interface coverage")
        records = {}
        for name in sorted(names | {"all", "default"}):
            interface = base / name
            values = {}
            for key in fields:
                allowed = ("0", "1", "2") if key in ("accept_ra", "rp_filter") else ("0", "1")
                values[key] = read(interface / key, allowed)
            if family == "ipv6":
                # Absence on older kernels is distinct from zero and from an unreadable file.
                files = {p.name for p in interface.iterdir()}
                values["force_forwarding"] = (read(interface / "force_forwarding", ("0", "1"))
                                               if "force_forwarding" in files else None)
            records[name] = values
        result[family] = records
    if dict(socket.if_nameindex()) != links:
        raise ValueError("interfaces changed during inspection")
    return result


def inspect(args):
    try:
        state = snapshot()
        if state != snapshot():
            raise ValueError("unstable readings")
        if args == ["--snapshot"]:
            print(json.dumps(state, sort_keys=True, indent=2))
        if args == ["--verify"]:
            baseline = json.load(sys.stdin)
            if json.dumps(baseline, sort_keys=True) != json.dumps(state, sort_keys=True):
                raise ValueError("settings or interfaces differ from the baseline")
        if (state["ip_forward"] != 1 or state["ipv4"]["all"]["forwarding"] != 1
                or state["ipv6"]["all"]["forwarding"] != 1):
            raise ValueError("global forwarding change requires separate recovery review")
        support = [v["force_forwarding"] is not None for v in state["ipv6"].values()]
        if any(support) and not all(support):
            raise ValueError("partial force_forwarding support")
        if args == ["--verify"]:
            print("Recorded kernel settings and interface identities match.")
        return 0
    except (OSError, ValueError) as exc:
        print("STOP - incomplete or unsafe baseline:", exc, file=sys.stderr)
        return 1


def main():
    args = sys.argv[1:]
    if args in (["--snapshot"], ["--verify"]):
        return inspect(args)
    if args:
        return 2
    missing = inspect(["--snapshot"]) != 0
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
