"""Opt-in, observational network collector. Standard library only."""

from __future__ import annotations

import argparse
import errno
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import http.client
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import ssl
import statistics
import struct
import subprocess
import threading
import time
import uuid

from transport import TemporaryTransportError, exchange, load_config

SLUG = re.compile(r"[a-z][a-z0-9-]{0,31}")
HOST = re.compile(r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}")
LOCAL = tuple(map(ipaddress.IPv4Network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))
TAIL = ipaddress.IPv4Network("100.64.0.0/10")
METHODS = {
    "gateway": ("icmp", "tcp"), "internet": ("icmp", "tcp"), "device": ("icmp", "tcp"),
    "dns": ("dns",), "wifi": ("windows_wifi",), "tailscale": ("tailscale_status",),
    "speed": ("https_transfer",),
}
DNS_QUESTION = b"\x07example\x03com\x00\x00\x01\x00\x01"


def load_targets(path):
    with open(path, encoding="utf-8") as handle:
        content = handle.read(16385)
    if len(content) > 16384:
        raise ValueError("target file exceeds the size limit")
    raw = json.loads(content)
    if not isinstance(raw, dict) or len(raw) > 8:
        raise ValueError("invalid targets")
    for key, spec in raw.items():
        if not SLUG.fullmatch(key) or not isinstance(spec, dict):
            raise ValueError("invalid target")
        kind, method = spec.get("kind"), spec.get("method")
        if not isinstance(kind, str) or method not in METHODS.get(kind, ()):
            raise ValueError("invalid method")
        fields = {"kind", "method"}
        if kind not in ("wifi", "tailscale"):
            fields.add("ip")
            ip = ipaddress.IPv4Address(spec.get("ip"))
            private = any(ip in net for net in LOCAL)
            public = ip.is_global and not ip.is_multicast and not ip.is_reserved
            allowed = {"gateway": private, "device": private or ip in TAIL,
                       "dns": private or public, "internet": public, "speed": public}
            if not allowed[kind] or str(ip) != spec["ip"]:
                raise ValueError("target address is outside its approved scope")
        if method == "tcp":
            fields.add("port")
            if type(spec.get("port")) is not int or not 1 <= spec["port"] <= 65535:
                raise ValueError("invalid port")
        if kind in ("tailscale", "speed"):
            fields.add("host")
            if not isinstance(spec.get("host"), str) or not HOST.fullmatch(spec["host"]):
                raise ValueError("invalid host")
            if kind == "tailscale" and not spec["host"].endswith(".ts.net"):
                raise ValueError("invalid tailnet name")
        if set(spec) != fields:
            raise ValueError("unexpected target fields")
    return raw


def command(executable, args, timeout):
    if os.name != "nt":
        return None
    try:
        with subprocess.Popen([str(executable), *args], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              shell=False, creationflags=subprocess.CREATE_NO_WINDOW) as child:
            chunks = []

            def read():
                chunks.append(child.stdout.read(262145))
                if len(chunks[0]) > 262144:
                    child.kill()

            reader = threading.Thread(target=read, daemon=True)
            reader.start()
            try:
                child.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                child.kill()
                return None
            finally:
                child.wait()
                reader.join()
            return chunks[0].decode("utf-8", errors="replace") if chunks and len(chunks[0]) <= 262144 else None
    except OSError:
        return None

def ping(spec, timeout, deadline):
    root = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32"
    values = []
    for left in (3, 2, 1):
        budget = min(timeout, (deadline - time.monotonic()) / left)
        if budget <= 0:
            return {"status": "unavailable", "reason": "skipped"}
        output = command(root / "ping.exe", ["-4", "-n", "1", "-w", str(max(1, int(budget * 800))), spec["ip"]], budget)
        match = re.search(r"time([=<])(\d+)\s*ms.*TTL=\d+", output or "", re.I)
        if match:
            values.append(0.5 if match[1] == "<" else float(match[2]))
        elif output and ("request timed out" in output.lower() or "destination host unreachable" in output.lower()):
            values.append(None)
        else:
            return {"status": "unavailable", "reason": "unsupported"}
    pairs = [abs(a - b) for a, b in zip(values, values[1:]) if a is not None and b is not None]
    seen = [value for value in values if value is not None]
    packet = {"sent": 3, "received": len(seen), "pairs": len(pairs)}
    if pairs:
        packet["jitterMs"] = round(statistics.mean(pairs), 2)
    if seen:
        return {"status": "ok", "packet": packet, "rttMs": round(statistics.mean(seen), 2)}
    return {"status": "failed", "reason": "timeout", "packet": packet}


def elapsed(start):
    return round((time.monotonic() - start) * 1000, 2)


def answer_records(raw, start, count):
    if count > 64:
        raise ValueError("too many DNS answers")
    ipv4 = False
    for _ in range(count):
        labels = 0
        while True:
            label = raw[start]
            start += 1
            if label == 0:
                break
            if label & 0xC0 == 0xC0:
                offset = ((label & 0x3F) << 8) | raw[start]
                if not 12 <= offset < start - 1:
                    raise ValueError("invalid DNS compression pointer")
                start += 1
                break
            if label > 63 or labels + label + 1 > 255:
                raise ValueError("invalid DNS label")
            start += label
            labels += label + 1
        rr_type, rr_class, _, size = struct.unpack_from("!HHIH", raw, start)
        start += 10
        if start + size > len(raw):
            raise ValueError("truncated DNS answer")
        ipv4 |= rr_type == rr_class == 1 and size == 4
        start += size
    return ipv4


def probe(spec, timeout):
    method = spec["method"]
    start = time.monotonic()
    if method == "icmp":
        return ping(spec, timeout, start + timeout)
    if method == "windows_wifi":
        root = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32"
        output = command(root / "netsh.exe", ["wlan", "show", "interfaces"], timeout)
        values = re.findall(r"^\s*Signal\s*:\s*(\d{1,3})\s*%", output or "", re.I | re.M)
        return ({"status": "ok", "wifiPercent": int(values[0])} if len(values) == 1 and int(values[0]) <= 100
                else {"status": "unavailable", "reason": "unsupported"})
    if method == "tailscale_status":
        root = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Tailscale"
        output = command(root / "tailscale.exe", ["status", "--json"], timeout)
        try:
            state = json.loads(output or "{}")
            if state["BackendState"] != "Running":
                raise ValueError()
            peers = [p for p in state["Peer"].values()
                     if p.get("DNSName", "").rstrip(".").lower() == spec["host"]]
            if len(peers) != 1 or type(peers[0].get("Online")) is not bool:
                raise ValueError()
            peer = peers[0]
        except (ValueError, KeyError, TypeError, AttributeError):
            return {"status": "unavailable", "reason": "no_observation"}
        if not peer["Online"]:
            return {"status": "failed", "reason": "peer_offline"}
        path = "unknown"
        if peer.get("Active") is True:
            if peer.get("CurAddr"):
                path = "direct"
            elif peer.get("Relay") or peer.get("PeerRelay"):
                path = "relay"
        return {"status": "ok", "path": path}
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM if method == "dns" else socket.SOCK_STREAM) as client:
            client.settimeout(timeout)
            if method == "tcp":
                client.connect((spec["ip"], spec["port"]))
            else:
                client.connect((spec["ip"], 53))
                marker = os.urandom(2)
                client.send(marker + b"\x01\x00\x00\x01\x00\x00\x00\x00\x00\x00" + DNS_QUESTION)
                raw = client.recv(4096)
                if len(raw) < 12 + len(DNS_QUESTION) or raw[:2] != marker or raw[12:12 + len(DNS_QUESTION)] != DNS_QUESTION:
                    return {"status": "unavailable", "reason": "no_observation"}
                flags, questions, answers = struct.unpack("!HHH", raw[2:8])
                if flags & 0xFA00 != 0x8000 or questions != 1:
                    return {"status": "unavailable", "reason": "no_observation"}
                try:
                    address_present = answer_records(raw, 12 + len(DNS_QUESTION), answers)
                except (ValueError, IndexError, struct.error):
                    return {"status": "unavailable", "reason": "no_observation"}
                if flags & 15 or not address_present:
                    reason = {2: "dns_servfail", 3: "dns_nxdomain"}.get(flags & 15, "dns_error")
                    return {"status": "failed", "reason": reason, "rttMs": elapsed(start)}
        return {"status": "ok", "rttMs": elapsed(start)}
    except TimeoutError:
        return {"status": "failed", "reason": "timeout"}
    except PermissionError:
        return {"status": "unavailable", "reason": "permission"}
    except OSError:
        return {"status": "failed", "reason": "connection_failed"}


@contextmanager
def run_lock(state):
    lock = state.with_suffix(".lock")
    # Lock a stable file. The OS releases the lock on process exit or restart.
    with os.fdopen(os.open(lock, os.O_CREAT | os.O_RDWR, 0o600), "r+b") as handle:
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            if error.errno in (errno.EACCES, errno.EAGAIN, errno.EDEADLK):
                raise FileExistsError("collector is already running") from None
            raise
        yield


def reserve(state, amount, budget, now):
    records = []
    if state.exists():
        with state.open(encoding="utf-8") as handle:
            records = json.loads(handle.read(2048))
        if (not isinstance(records, list) or len(records) > 2 or
                any(not isinstance(row, list) or len(row) != 2 or type(row[0]) not in (int, float)
                    or not 0 < row[0] <= now or type(row[1]) is not int or not 0 < row[1] <= 128 * 1024 * 1024
                    for row in records)):
            raise ValueError("invalid speed budget state")
        records.sort()
    records = [(t, n) for t, n in records if t > now - 86400]
    if len(records) >= 2 or (records and records[-1][0] > now - 21600) or sum(n for _, n in records) + amount > budget:
        return False
    temp = state.with_suffix(".pending")
    with open(temp, "w", encoding="utf-8") as handle:
        json.dump([*records, (now, amount)], handle)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temp, state)
    return True


def transfer(spec, size, timeout):
    context = ssl.create_default_context()
    start = time.monotonic()
    active = []
    expired = threading.Event()

    def stop():
        expired.set()
        for conn in list(active):
            try:
                socket.socket.shutdown(conn, socket.SHUT_RDWR)
            except OSError:
                pass

    timer = threading.Timer(timeout, stop)
    timer.daemon = True
    timer.start()
    try:
        rates = []
        for action in ("download", "upload"):
            if expired.is_set():
                raise TimeoutError()
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as raw:
                active.append(raw)
                remaining = timeout - (time.monotonic() - start)
                if remaining <= 0 or expired.is_set():
                    raise TimeoutError()
                raw.settimeout(remaining)
                raw.connect((spec["ip"], 443))
                with context.wrap_socket(raw, server_hostname=spec["host"], do_handshake_on_connect=False) as tls:
                    active[:] = [tls]
                    if expired.is_set():
                        raise TimeoutError()
                    tls.do_handshake()
                    began = time.monotonic()
                    verb = "GET" if action == "download" else "POST"
                    framing = f"Content-Length: {size}\r\n" if action == "upload" else ""
                    tls.sendall(f"{verb} /{action} HTTP/1.1\r\nHost: {spec['host']}\r\nConnection: close\r\nAccept-Encoding: identity\r\n{framing}\r\n".encode("ascii"))
                    if action == "upload":
                        block = bytes(16384)
                        for offset in range(0, size, len(block)):
                            if expired.is_set():
                                raise TimeoutError()
                            tls.sendall(block[:min(size - offset, len(block))])
                    response = http.client.HTTPResponse(tls)
                    with response:
                        response.begin()
                        if response.status != 200 or response.getheader("Transfer-Encoding") or response.getheader("Content-Encoding") not in (None, "identity"):
                            raise ValueError()
                        if action == "download":
                            if response.headers.get_all("Content-Length") != [str(size)]:
                                raise ValueError()
                            remaining = size
                            while remaining:
                                data = response.read1(min(16384, remaining))
                                if not data or expired.is_set():
                                    raise TimeoutError()
                                remaining -= len(data)
                        elif response.headers.get_all("X-Received-Bytes") != [str(size)] or response.headers.get_all("Content-Length") != ["0"]:
                            raise ValueError()
                    rates.append(min(100_000_000_000, round(size * 8 / max(time.monotonic() - began, 0.000001))))
                active.clear()
        if expired.is_set() or time.monotonic() - start >= timeout:
            raise TimeoutError()
        return {"status": "ok", "downloadBps": rates[0], "uploadBps": rates[1], "transferredBytes": size * 2}
    except (OSError, ValueError, http.client.HTTPException) as error:
        return {"status": "failed", "reason": "timeout" if expired.is_set() or isinstance(error, TimeoutError) else "connection_failed",
                "transferredBytes": size * 2}
    finally:
        timer.cancel()


def cycle(config, targets, speed, state):
    policy = exchange(config, "/api/v1/network/collector-policy")
    delay = max(60, min(3600, int(policy.get("intervalSec", 300))))
    if policy.get("enabled") is not True:
        return delay
    selected = [(item["id"], targets[item["id"]]) for item in policy["targets"]
                if item["id"] in targets and targets[item["id"]]["kind"] == item["kind"]
                and (item["kind"] == "speed") == speed]
    samples = []
    report_id = str(uuid.uuid4())

    def measure(pair):
        key, spec = pair
        try:
            data = probe(spec, max(250, min(5000, int(policy["timeoutMs"]))) / 1000)
        except (ValueError, OSError, TypeError):
            data = {"status": "unavailable", "reason": "collector_error"}
        return {"target": key, "kind": spec["kind"], "method": spec["method"], **data}

    if speed and policy.get("speedEnabled") is True and len(selected) == 1:
        key, spec = selected[0]
        size = max(1024, min(64 * 1024 * 1024, int(policy["speedBytesPerDirection"])))
        timeout = max(5, min(120, int(policy["speedTimeoutSec"])))
        with run_lock(state):
            if reserve(state, size * 2, min(256 * 1024 * 1024, int(policy["speedDailyBytes"])), time.time()):
                requested = time.monotonic()
                admission = exchange(config, "/api/v1/network/speed-admission", {
                    "id": report_id, "target": key, "directionBytes": size, "timeoutSec": timeout,
                })
                if (admission.get("id") == report_id and admission.get("windowMs") == (timeout + 30) * 1000
                        and time.monotonic() - requested < 15):
                    samples = [{"target": key, "kind": "speed", "method": spec["method"],
                                **transfer(spec, size, timeout)}]
    elif not speed and selected:
        with ThreadPoolExecutor(max_workers=max(1, min(4, int(policy["concurrency"])))) as workers:
            samples = list(workers.map(measure, selected))
    if samples:
        exchange(config, "/api/v1/network/reports", {"id": report_id, "version": 1,
                  "observedAt": int(time.time() * 1000), "samples": samples})
    return delay


def main():
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--once", action="store_true")
    mode.add_argument("--run", action="store_true")
    mode.add_argument("--speed", action="store_true")
    args = parser.parse_args()
    if os.environ.get("MC_NETWORK_COLLECTOR") != "1" or (args.speed and os.environ.get("MC_NETWORK_SPEED") != "1"):
        print("Network collection is disabled.")
        return 0
    try:
        targets_path = Path(os.environ["MC_NETWORK_TARGETS"]).resolve(strict=True)
        config, targets = load_config(), load_targets(targets_path)
        state = targets_path.parent / "network-speed-budget.json"
        while True:
            try:
                with run_lock(targets_path.parent / "network-cycle.json"):
                    delay = cycle(config, targets, args.speed, state)
            except (TemporaryTransportError, FileExistsError):
                if not args.run:
                    return 1
                delay = 300
            if not args.run:
                return 0
            time.sleep(delay)
    except (KeyError, OSError, ValueError, TypeError, SystemExit):
        print("Network collector unavailable. Check local configuration, permissions and locks.")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
