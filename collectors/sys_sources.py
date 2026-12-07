"""Sys's network inventory: the devices on the tailnet and the ports this machine listens on. Optional, off unless
collector.json has a `sysSources` section:

    "sysSources": { "intervalSec": 300, "tailnet": true, "listeningPorts": true }

Read-only and unprivileged. Nothing here changes Tailscale, the firewall or any setting.
  tailnet         `tailscale status --json`, as the collector's own account. Per device: Tailscale's stable node ID,
                  host name, the first label of its MagicDNS name, operating system, online flag and creation date.
                  Never keys, addresses, traffic counters, user names or anything else in the status.
  listeningPorts  Linux only: /proc/net/tcp, tcp6, udp and udp6, which any account can read. Per socket: protocol,
                  port and the kind of address it is bound to (loopback, any, tailnet, private or public). Never
                  process names (another account's sockets need root to attribute) and never remote addresses.
Sys compares both against lists the owner approves in Mission Control. A reading that could not be taken says so;
it is never an empty list.
"""

from __future__ import annotations

import ipaddress
import json
import os
import platform as host_platform
import shutil
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path

from kuma import clean_name

SCHEMA = 1
SOURCE = "sys-sources"
DEFAULT_INTERVAL_SEC = 300
TIMEOUT_SEC = 8
MAX_OUTPUT_BYTES = 256 * 1024
MAX_DEVICES = 60
MAX_PORTS = 80
MAX_REPORT_BYTES = 8 * 1024
STATES = ("ok", "not_configured", "unavailable", "invalid")
TAILNET_V4 = ipaddress.ip_network("100.64.0.0/10")
TAILNET_V6 = ipaddress.ip_network("fd7a:115c:a1e0::/48")
TCP_LISTEN = "0A"
UDP_UNCONNECTED = "07"


def iso(seconds: float) -> str:
    return datetime.fromtimestamp(seconds, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def config_section(raw) -> dict | None:
    """Validate the optional `sysSources` section. None when absent. Raises ValueError when wrong."""
    if raw is None:
        return None
    if not isinstance(raw, dict) or set(raw) - {"intervalSec", "tailnet", "listeningPorts"}:
        raise ValueError("sysSources must be an object with intervalSec, tailnet and listeningPorts")
    interval = raw.get("intervalSec", DEFAULT_INTERVAL_SEC)
    if not isinstance(interval, int) or isinstance(interval, bool) or not 60 <= interval <= 3600:
        raise ValueError("sysSources.intervalSec must be a whole number of seconds from 60 to 3600")
    tailnet, ports = raw.get("tailnet", False), raw.get("listeningPorts", False)
    if not isinstance(tailnet, bool) or not isinstance(ports, bool) or not (tailnet or ports):
        raise ValueError("sysSources needs tailnet or listeningPorts set to true")
    return {"intervalSec": interval, "tailnet": tailnet, "listeningPorts": ports}


# ---- tailnet ---------------------------------------------------------------------------------------------------------

def _tailscale_binary() -> str | None:
    if os.name == "nt":
        path = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Tailscale" / "tailscale.exe"
        return str(path) if path.is_file() else None
    return shutil.which("tailscale")


def run_bounded(argv: list[str], timeout: float, maximum: int) -> str | None:
    """Run one read-only command without a shell. None if it fails, times out or says too much."""
    try:
        done = subprocess.run(argv, capture_output=True, timeout=timeout, check=False,
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except (OSError, subprocess.SubprocessError):
        return None
    if done.returncode != 0 or len(done.stdout) > maximum:
        return None
    return done.stdout.decode("utf-8", "replace")


def _created(value) -> str | None:
    if not isinstance(value, str) or len(value) < 20:
        return None
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if moment.tzinfo is None or moment.year < 2000:
        return None
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _device(node, is_self: bool) -> dict | None:
    if not isinstance(node, dict):
        return None
    ident = node.get("ID")
    if not isinstance(ident, str) or not 2 <= len(ident) <= 40 or not ident.isascii() or not ident.replace("-", "").isalnum():
        return None
    dns = node.get("DNSName")
    label = dns.split(".", 1)[0] if isinstance(dns, str) else ""
    online = node.get("Online")
    return {"id": ident, "name": clean_name(node.get("HostName")) or None, "dnsLabel": clean_name(label) or None,
            "os": clean_name(node.get("OS"))[:20] or None, "online": online if isinstance(online, bool) else None,
            "self": is_self, "createdAt": _created(node.get("Created"))}


def tailnet_from_status(text: str | None) -> dict:
    """The tailnet section from `tailscale status --json` text. Never raises."""
    if text is None:
        return {"state": "unavailable", "devices": [], "truncated": False}
    try:
        status = json.loads(text)
        if not isinstance(status, dict) or status.get("BackendState") != "Running":
            return {"state": "unavailable", "devices": [], "truncated": False}
        peers = status.get("Peer") or {}
        if not isinstance(peers, dict):
            raise ValueError()
        devices = []
        me = _device(status.get("Self"), True)
        if me:
            devices.append(me)
        for node in peers.values():
            device = _device(node, False)
            if device is None:
                raise ValueError()
            if all(d["id"] != device["id"] for d in devices):
                devices.append(device)
    except (ValueError, TypeError, AttributeError):
        return {"state": "invalid", "devices": [], "truncated": False}
    devices.sort(key=lambda d: (not d["self"], d["id"]))
    return {"state": "ok", "devices": devices[:MAX_DEVICES], "truncated": len(devices) > MAX_DEVICES}


def read_tailnet(run=run_bounded) -> dict:
    binary = _tailscale_binary()
    if binary is None:
        return {"state": "unavailable", "devices": [], "truncated": False}
    return tailnet_from_status(run([binary, "status", "--json"], TIMEOUT_SEC, MAX_OUTPUT_BYTES))


# ---- listening ports -------------------------------------------------------------------------------------------------

def _address(hex_ip: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address:
    raw = bytes.fromhex(hex_ip)
    if len(raw) == 4:
        return ipaddress.IPv4Address(raw[::-1])
    if len(raw) == 16:
        # /proc prints IPv6 as four little-endian 32-bit words.
        return ipaddress.IPv6Address(b"".join(raw[i:i + 4][::-1] for i in range(0, 16, 4)))
    raise ValueError("address length")


def scope(address) -> str:
    """Only the kind of address a socket is bound to, never the address itself."""
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
        address = address.ipv4_mapped
    if address.is_unspecified:
        return "any"
    if address.is_loopback:
        return "loopback"
    if address in (TAILNET_V4 if address.version == 4 else TAILNET_V6):
        return "tailnet"
    if address.is_private or address.is_link_local:
        return "private"
    return "public"


def ports_from_proc(tables: dict[str, str | None]) -> dict:
    """The listeningPorts section from the text of /proc/net/{tcp,tcp6,udp,udp6}. Never raises."""
    if any(text is None for text in tables.values()):
        return {"state": "unavailable", "ports": [], "truncated": False}
    found = set()
    try:
        for name, text in tables.items():
            protocol = "tcp" if name.startswith("tcp") else "udp"
            wanted = TCP_LISTEN if protocol == "tcp" else UDP_UNCONNECTED
            for line in text.splitlines()[1:]:
                fields = line.split()
                if len(fields) < 4:
                    continue
                if fields[3].upper() != wanted:
                    continue
                hex_ip, hex_port = fields[1].split(":")
                found.add((protocol, int(hex_port, 16), scope(_address(hex_ip))))
    except (ValueError, IndexError):
        return {"state": "invalid", "ports": [], "truncated": False}
    rows = [{"protocol": p, "port": n, "scope": s} for p, n, s in sorted(found) if 0 < n < 65536]
    return {"state": "ok", "ports": rows[:MAX_PORTS], "truncated": len(rows) > MAX_PORTS}


def _read_text(path: Path) -> str | None:
    try:
        with path.open(encoding="ascii", errors="replace") as handle:
            return handle.read(MAX_OUTPUT_BYTES)
    except OSError:
        return None


def read_ports(root: Path = Path("/proc/net")) -> dict:
    if host_platform.system() != "Linux" and root == Path("/proc/net"):
        return {"state": "unavailable", "ports": [], "truncated": False}
    return ports_from_proc({name: _read_text(root / name) for name in ("tcp", "tcp6", "udp", "udp6")})


# ---- report ----------------------------------------------------------------------------------------------------------

def _off(what: str) -> dict:
    return {"state": "not_configured", what: [], "truncated": False}


def report(section: dict, now: float, tailnet: dict | None, ports: dict | None) -> dict:
    body = {"schema": SCHEMA, "source": SOURCE, "observedAt": iso(now), "intervalSec": section["intervalSec"],
            "tailnet": tailnet or _off("devices"), "listeningPorts": ports or _off("ports")}
    # Never over budget: drop rows from the end and say so.
    while len(json.dumps(body, separators=(",", ":"))) > MAX_REPORT_BYTES:
        longest = max(("tailnet", "devices"), ("listeningPorts", "ports"), key=lambda k: len(body[k[0]][k[1]]))
        if not body[longest[0]][longest[1]]:
            break
        body[longest[0]][longest[1]].pop()
        body[longest[0]]["truncated"] = True
    return body


def observe(section: dict, now=None, run=run_bounded, proc_root: Path = Path("/proc/net")) -> dict:
    """One reading. Never raises."""
    at = (now or time.time)()
    tailnet = ports = None
    try:
        tailnet = read_tailnet(run) if section["tailnet"] else None
    except Exception:  # an optional source must never stop the collector
        tailnet = {"state": "unavailable", "devices": [], "truncated": False}
    try:
        ports = read_ports(proc_root) if section["listeningPorts"] else None
    except Exception:
        ports = {"state": "unavailable", "ports": [], "truncated": False}
    return report(section, at, tailnet, ports)


def unavailable(section: dict, now: float) -> dict:
    """Sent when the reading did not fit in the telemetry request."""
    return report(section, now, {"state": "unavailable", "devices": [], "truncated": False} if section["tailnet"] else None,
                  {"state": "unavailable", "ports": [], "truncated": False} if section["listeningPorts"] else None)
