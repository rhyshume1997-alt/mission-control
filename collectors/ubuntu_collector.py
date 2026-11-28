#!/usr/bin/env python3
"""Ubuntu collector. Reads /proc and sysfs. Does not open the Docker socket itself.

`docker ps` is attempted only as a CLI command. If it fails, docker is null and
the error is reported. Missing thermal zones are omitted, not replaced with a guess.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

from parsers import cpu_percent, parse_df, parse_docker_ps, parse_meminfo, parse_net_delta, parse_thermal, parse_uptime
from transport import load_config, post


def _read(path: str) -> str | None:
    try:
        return Path(path).read_text(encoding="utf-8")
    except OSError:
        return None


def _run(argv: list[str]) -> str | None:
    try:
        completed = subprocess.run(argv, check=False, capture_output=True, text=True, timeout=15)
    except (OSError, subprocess.TimeoutExpired) as error:
        return f"failed: {error}"
    if completed.returncode != 0:
        return f"failed: {completed.stderr.strip() or completed.stdout.strip()}"
    return completed.stdout


def _temperatures() -> tuple[list[dict] | None, list[str]]:
    root = Path("/sys/class/thermal")
    if not root.is_dir():
        return None, ["Temperature sysfs is not available"]
    rows = []
    errors = []
    zones = sorted(root.glob("thermal_zone*"))
    if not zones:
        return None, ["No thermal zones were present"]
    for zone in zones:
        label = _read(str(zone / "type")) or zone.name
        raw = _read(str(zone / "temp"))
        if raw is None:
            errors.append(f"{label.strip()} unreadable")
            continue
        celsius = parse_thermal(raw)
        if celsius is None:
            errors.append(f"{label.strip()} rejected")
            continue
        rows.append({"label": label.strip()[:40], "celsius": celsius})
    return (rows or None), errors


def collect() -> dict:
    errors: list[str] = []
    stat_a = _read("/proc/stat")
    net_a = _read("/proc/net/dev")
    time.sleep(0.4)
    stat_b = _read("/proc/stat")
    net_b = _read("/proc/net/dev")
    cpu = None
    if stat_a and stat_b:
        cpu = cpu_percent(stat_a, stat_b)
    if cpu is None:
        errors.append("CPU utilisation unavailable")
    memory = None
    meminfo = _read("/proc/meminfo")
    if meminfo:
        memory = parse_meminfo(meminfo)
    if memory is None:
        errors.append("Memory counters unavailable")
        memory = {"usedBytes": None, "totalBytes": None}
    df_text = _run(["df", "-B1", "-P"])
    storage = parse_df(df_text) if df_text and not df_text.startswith("failed") else None
    if storage is None:
        errors.append("Storage counters unavailable")
    network = parse_net_delta(net_a or "", net_b or "", 0.4) if net_a and net_b else None
    if network is None:
        errors.append("Network counters unavailable")
        network = {"rxBytesPerSec": None, "txBytesPerSec": None}
    uptime_text = _read("/proc/uptime")
    uptime = parse_uptime(uptime_text) if uptime_text else None
    if uptime is None:
        errors.append("Uptime unavailable")
    temperatures, thermal_errors = _temperatures()
    errors.extend(thermal_errors)
    docker_text = _run(["docker", "ps", "--format", "{{json .}}"])
    if docker_text is None or docker_text.startswith("failed"):
        docker = None
        errors.append("Docker CLI unavailable or refused")
    else:
        docker = parse_docker_ps(docker_text)
        if docker is None:
            errors.append("Docker CLI output was not container JSON")
    cpu_temp = None
    if temperatures:
        for row in temperatures:
            label = row["label"].lower()
            if "cpu" in label or "pkg" in label or "core" in label:
                cpu_temp = row["celsius"]
                break
    hostname = None
    host_text = _read("/etc/hostname")
    if host_text:
        hostname = host_text.strip()[:80] or None
    return {
        "collectedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "hostname": hostname,
        "cpu": {"percent": cpu, "tempC": cpu_temp},
        "memory": memory,
        "storage": storage,
        "network": network,
        "gpu": None,
        "uptimeSec": uptime,
        "temperatures": temperatures,
        "docker": docker,
        "errors": errors,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Mission Control Ubuntu collector")
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    if args.dry_run:
        if os.name == "nt":
            json.dump({"ok": False, "error": "This collector is for Ubuntu and was not run."}, sys.stdout)
            sys.stdout.write("\n")
            return 1
        json.dump(collect(), sys.stdout, indent=2)
        sys.stdout.write("\n")
        return 0
    config = load_config()
    while True:
        post(config, "/api/v1/telemetry", collect())
        if args.once:
            return 0
        time.sleep(config["intervalSec"])


if __name__ == "__main__":
    raise SystemExit(main())
