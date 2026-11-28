#!/usr/bin/env python3
"""Windows 11 collector. Posts only values the OS or nvidia-smi actually returned.

CPU temperature is left null. These commands do not expose it, and this agent
will not invent one. LibreHardwareMonitor is not queried.
"""

from __future__ import annotations

import argparse
import json
import math
import subprocess
import sys
import time

from parsers import parse_nvidia_smi
from transport import run_collector


def _powershell(script: str) -> str | None:
    try:
        completed = subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
            check=False,
            capture_output=True,
            text=True,
            timeout=20,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        return f"failed: {error}"
    if completed.returncode != 0:
        return f"failed: {completed.stderr.strip() or completed.stdout.strip()}"
    return completed.stdout


def _nvidia() -> str | None:
    try:
        completed = subprocess.run(
            [
                "nvidia-smi",
                "--query-gpu=name,temperature.gpu,utilization.gpu,power.draw,memory.used,memory.total",
                "--format=csv,noheader,nounits",
            ],
            check=False,
            capture_output=True,
            text=True,
            timeout=15,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        return f"failed: {error}"
    if completed.returncode != 0:
        return f"failed: {completed.stderr.strip() or completed.stdout.strip()}"
    return completed.stdout


def _bytes(script: str) -> int | None:
    text = _powershell(script)
    if not text or text.startswith("failed"):
        return None
    try:
        return int(float(text.strip()))
    except (ValueError, OverflowError):
        return None


def _network() -> dict | None:
    script = "(Get-NetAdapterStatistics | Measure-Object -Property {0} -Sum).Sum"
    first_rx = _bytes(script.format("ReceivedBytes"))
    first_tx = _bytes(script.format("SentBytes"))
    if first_rx is None or first_tx is None:
        return None
    time.sleep(0.4)
    second_rx = _bytes(script.format("ReceivedBytes"))
    second_tx = _bytes(script.format("SentBytes"))
    if second_rx is None or second_tx is None:
        return None
    return {
        "rxBytesPerSec": max(0, (second_rx - first_rx) / 0.4),
        "txBytesPerSec": max(0, (second_tx - first_tx) / 0.4),
    }


def collect() -> dict:
    errors: list[str] = []
    cpu_value = None
    cpu_text = _powershell(
        "(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average"
    )
    if cpu_text is None or cpu_text.startswith("failed"):
        errors.append("CPU utilisation unavailable")
    else:
        try:
            candidate = float(cpu_text.strip())
            if not math.isfinite(candidate):
                raise ValueError("CPU counter is not finite")
            cpu_value = candidate
        except ValueError:
            errors.append("CPU utilisation unavailable")
    memory = {"usedBytes": None, "totalBytes": None}
    memory_text = _powershell(
        "Get-CimInstance Win32_OperatingSystem | Select-Object TotalVisibleMemorySize,FreePhysicalMemory | ConvertTo-Json"
    )
    if memory_text and not memory_text.startswith("failed"):
        try:
            row = json.loads(memory_text)
            if not isinstance(row, dict):
                raise ValueError("Invalid memory response")
            total_kb = row.get("TotalVisibleMemorySize")
            free_kb = row.get("FreePhysicalMemory")
            if isinstance(total_kb, (int, float)) and isinstance(free_kb, (int, float)):
                memory = {
                    "totalBytes": int(total_kb) * 1024,
                    "usedBytes": max(0, int(total_kb - free_kb) * 1024),
                }
            else:
                errors.append("Memory counters unavailable")
        except (ValueError, OverflowError):
            errors.append("Memory counters unavailable")
    else:
        errors.append("Memory counters unavailable")
    storage = None
    disk_text = _powershell(
        'Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | Select-Object DeviceID,Size,FreeSpace | ConvertTo-Json'
    )
    if disk_text and not disk_text.startswith("failed"):
        try:
            rows = json.loads(disk_text)
            if isinstance(rows, dict):
                rows = [rows]
            if not isinstance(rows, list):
                raise ValueError("Invalid storage response")
            storage = []
            for row in rows:
                if not isinstance(row, dict):
                    continue
                size = row.get("Size")
                free = row.get("FreeSpace")
                name = row.get("DeviceID")
                if not name or not isinstance(size, (int, float)) or not isinstance(free, (int, float)):
                    continue
                storage.append(
                    {
                        "mount": str(name),
                        "totalBytes": int(size),
                        "usedBytes": max(0, int(size - free)),
                    }
                )
        except (ValueError, OverflowError):
            errors.append("Storage counters unavailable")
            storage = None
    else:
        errors.append("Storage counters unavailable")
    network = _network()
    if network is None:
        errors.append("Network counters unavailable")
        network = {"rxBytesPerSec": None, "txBytesPerSec": None}
    host = _powershell("$env:COMPUTERNAME")
    hostname = None if not host or host.startswith("failed") else host.strip()[:80] or None
    gpu = None
    gpu_text = _nvidia()
    if gpu_text and not gpu_text.startswith("failed"):
        gpu = parse_nvidia_smi(gpu_text)
        if gpu is None:
            errors.append("nvidia-smi returned no GPU row")
    else:
        errors.append("nvidia-smi unavailable")
    errors.append("CPU temperature not available from this collector")
    return {
        "collectedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "hostname": hostname,
        "cpu": {"percent": cpu_value, "tempC": None},
        "memory": memory,
        "storage": storage,
        "network": network,
        "gpu": gpu,
        "uptimeSec": None,
        "temperatures": None,
        "docker": None,
        "errors": errors,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Mission Control Windows collector")
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--dry-run", action="store_true", help="Print one sample and do not post it")
    args = parser.parse_args()
    if args.dry_run:
        json.dump(collect(), sys.stdout, indent=2)
        sys.stdout.write("\n")
        return 0
    return run_collector(collect, args.once)


if __name__ == "__main__":
    raise SystemExit(main())
