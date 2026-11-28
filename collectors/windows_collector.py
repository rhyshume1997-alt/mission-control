#!/usr/bin/env python3
"""Windows 11 collector. Posts only values the OS or nvidia-smi actually returned.

CPU temperature is left null. These commands do not expose it, and this agent
will not invent one. LibreHardwareMonitor is not queried.
"""

from __future__ import annotations

import argparse
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import time

from parsers import (NVIDIA_FIELDS, bounded_number, counter_rate, hardware_envelope, hardware_row, opaque_id,
                     parse_nvidia_smi, parse_nvidia_hardware)
from transport import run_collector


def _powershell(script: str) -> str | None:
    try:
        completed = subprocess.run(
            [str(Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"), "-NoProfile", "-NonInteractive", "-Command", script],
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
                str(Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32/nvidia-smi.exe"),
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
    started = time.monotonic()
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
        "rxBytesPerSec": counter_rate(first_rx, second_rx, time.monotonic() - started),
        "txBytesPerSec": counter_rate(first_tx, second_tx, time.monotonic() - started),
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


# Query only fixed native classes. All mappings and identifiers stay local.
HARDWARE_QUERY = r"""
$ErrorActionPreference='Stop'
$result=@{}
try {$os=Get-CimInstance Win32_OperatingSystem
$result.boot=[string]$os.LastBootUpTime.ToUniversalTime().Ticks
$result.uptime=([DateTime]::UtcNow-$os.LastBootUpTime.ToUniversalTime()).TotalSeconds
$result.ramTotal=$os.TotalVisibleMemorySize
$result.ramAvailable=$os.FreePhysicalMemory} catch {$result.osError=[string]$_.CategoryInfo.Category}
try {$result.cpu=@(Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor | Select-Object -First 65 Name,PercentProcessorTime)
$result.clock=(Get-CimInstance Win32_Processor | Select-Object -First 1).CurrentClockSpeed} catch {$result.cpuError=[string]$_.CategoryInfo.Category}
try {$result.mem=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory | Select-Object PagesInputPersec,PagesOutputPersec,PercentCommittedBytesInUse} catch {}
try {$result.volumes=@(Get-CimInstance Win32_LogicalDisk | Where-Object {$_.DriveType -in 2,3,4} | Select-Object -First 16 DeviceID,DriveType,Size,FreeSpace)} catch {}
try {$result.io=@(Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk | Select-Object -First 13 Name,DiskReadBytesPersec,DiskWriteBytesPersec)} catch {}
try {$result.network=@(Get-NetAdapterStatistics | Select-Object -First 32 Name,ReceivedBytes,SentBytes)} catch {}
if (__WORKLOAD__) {
try {
$result.engines=@(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine |
    Where-Object {$_.UtilizationPercentage -gt 0} | Select-Object -First 128 Name,UtilizationPercentage)
$ids=@($result.engines | ForEach-Object {if($_.Name -match '^pid_([0-9]{1,9})_') {[int]$Matches[1]}} | Select-Object -Unique)
if($ids.Count -gt 0){$result.processes=@(Get-Process -Id $ids -ErrorAction SilentlyContinue | Select-Object Id,ProcessName)}
} catch {}
}
try {$result.power=[string](Get-CimInstance Win32_Battery | Select-Object -First 1 -ExpandProperty BatteryStatus)} catch {}
if (__INVENTORY__ -or ($result.boot -and $result.boot -ne '__LAST_BOOT__')) {
try {$result.drives=@(Get-CimInstance Win32_DiskDrive | Select-Object -First 12 Index,Size,InterfaceType)} catch {}
try {$result.video=@(Get-CimInstance Win32_VideoController | Select-Object -First 8 -ExpandProperty AdapterCompatibility)} catch {}
}
$result | ConvertTo-Json -Depth 4 -Compress
"""


def windows_read(argv, timeout, maximum=65536):
    """Bounded output without exposing stderr or native error strings."""
    import tempfile
    with tempfile.TemporaryFile() as output:
        try:
            with subprocess.Popen(argv, stdout=output, stderr=subprocess.DEVNULL, shell=False) as child:
                deadline = time.monotonic() + timeout
                while child.poll() is None:
                    if time.monotonic() >= deadline or output.seek(0, 2) > maximum:
                        child.kill()
                        return None, "unavailable"
                    time.sleep(0.015)
                if child.returncode:
                    return None, "unavailable"
            output.seek(0)
            raw = output.read(maximum + 1)
            return (raw.decode("utf-8"), "measured") if len(raw) <= maximum else (None, "unavailable")
        except PermissionError:
            return None, "permission_denied"
        except (OSError, UnicodeError):
            return None, "unavailable"


_inventory = {"at": float("-inf"), "boot": None}
_network_sample = {"at":None,"boot":None,"values":{}}


def workload_mapping(raw):
    import re

    try:
        data = json.loads(raw) if 0 < len(raw) <= 2048 else {}
    except ValueError:
        return {}
    if not isinstance(data, dict) or len(data)>24:
        return {}
    return {name.lower(): category for name, category in data.items()
            if re.fullmatch(r"[A-Za-z0-9_.-]{1,48}",name) and category in ("ai","game","other")}


def workload_classification(engines, processes, mapping):
    import re

    pids = set()
    for engine in engines:
        name = re.match(r"^pid_([0-9]{1,9})_",str(engine.get("Name")))
        utilisation = bounded_number(engine.get("UtilizationPercentage"),100)
        if name and utilisation is not None and utilisation > 0:
            pids.add(int(name[1]))
    categories = {mapping.get(str(process.get("ProcessName")).lower()) for process in processes
                  if bounded_number(process.get("Id"),999999999) in pids}
    if {"ai","game"}.issubset(categories):
        return "ai and game"
    return "ai" if "ai" in categories else "game" if "game" in categories else "other" if "other" in categories else None


def collect_hardware():
    started = time.monotonic()
    root = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32"
    inventory_due = started - _inventory["at"] >= 21600
    old_boot = str(_inventory["boot"] or "")
    mapping = workload_mapping(os.environ.get("MC_HARDWARE_WORKLOADS",""))
    text, native_state = windows_read(
        [str(root / "WindowsPowerShell/v1.0/powershell.exe"), "-NoProfile", "-NonInteractive",
         "-Command", HARDWARE_QUERY.replace("__INVENTORY__", "$true" if inventory_due else "$false")
          .replace("__LAST_BOOT__", old_boot if old_boot.isascii() and old_boot.isdigit() else "")
          .replace("__WORKLOAD__", "$true" if mapping else "$false")], 4)
    try:
        data = json.loads(text or "{}")
        if not isinstance(data, dict):
            data = {}
    except ValueError:
        data = {}
    boot = data.get("boot")
    if boot != _inventory["boot"]:
        _inventory.clear()
        _inventory.update(at=float("-inf"),boot=boot)
    if "drives" in data or "video" in data:
        _inventory.update(at=started,drives=data.get("drives"),video=data.get("video"))
    rows = []

    def add(metric, value=None, resource="system", source="windows_cim", missing=None):
        rows.append(hardware_row(metric, resource, source, value,
                                 missing or ("permission_denied" if native_state == "permission_denied" else "unavailable")))

    def objects(key, limit):
        values = data.get(key)
        return [row for row in values[:limit] if isinstance(row, dict)] if isinstance(values, list) else []

    def scaled(value, multiplier):
        number = bounded_number(value, (2**53 - 1) / multiplier)
        return number * multiplier if number is not None else None

    cpu = None
    for counters in objects("cpu",65):
        name = str(counters.get("Name"))
        value = bounded_number(counters.get("PercentProcessorTime"),100)
        if name == "_Total":
            cpu = value
        elif name.isascii() and name.isdigit() and len(name) <= 3:
            add("cpuUtil",value,"cpu-" + name,"windows_counters")
    add("cpuUtil",cpu,"cpu","windows_counters",
        "permission_denied" if data.get("cpuError") == "PermissionDenied" else None)
    add("cpuClock",bounded_number(data.get("clock")),"cpu")
    add("cpuTemp",resource="cpu",missing="unsupported")
    add("cpuThrottle",resource="cpu",missing="unsupported")
    uptime = bounded_number(data.get("uptime"))
    add("uptime",uptime)
    power = {"1":"battery","2":"ac","3":"charged","6":"charging","7":"charging",
             "8":"charging","9":"charging"}.get(str(data.get("power")))
    add("power",power)
    add("workload",workload_classification(objects("engines",128),objects("processes",128),mapping),
        source="windows_counters",missing="unsupported" if not mapping else "unavailable")
    total, available = (scaled(data.get(key),1024) for key in ("ramTotal","ramAvailable"))
    if total is not None and available is not None and available > total:
        available = None
    os_state = "permission_denied" if data.get("osError") == "PermissionDenied" else None
    add("ramTotal",total,missing=os_state)
    add("ramAvailable",available,missing=os_state)
    add("ramUsed",total-available if total is not None and available is not None else None,missing=os_state)
    memory = data.get("mem") if isinstance(data.get("mem"),dict) else {}
    # Commit percentage is a pressure proxy and is never described as physical RAM utilisation.
    add("memoryPressure",bounded_number(memory.get("PercentCommittedBytesInUse"),100),source="windows_counters")
    read, write = (bounded_number(memory.get(key)) for key in ("PagesInputPersec","PagesOutputPersec"))
    add("paging",read+write if read is not None and write is not None else None,source="windows_counters")

    storage = []
    for volume in objects("volumes",16):
        identity = volume.get("DeviceID")
        if not isinstance(identity,str) or len(identity) != 2 or identity[1] != ":":
            continue
        resource = "volume-" + opaque_id(identity)
        size, free = (bounded_number(volume.get(key)) for key in ("Size","FreeSpace"))
        if size is not None and free is not None and free > size:
            free = None
        add("diskTotal",size,resource)
        add("diskFree",free,resource)
        classification = {"2":"removable","4":"network"}.get(str(volume.get("DriveType")),"unknown")
        add("storageClass",classification,resource)
        if volume.get("DriveType") == 3 and size is not None and free is not None:
            storage.append({"mount":identity,"totalBytes":size,"usedBytes":size-free})
    disk_io = {}
    for item in objects("io",13):
        name = str(item.get("Name")).split(maxsplit=1)
        if name and name[0].isascii() and name[0].isdigit():
            disk_io[int(name[0])] = item
    data["drives"] = _inventory.get("drives")
    for drive in objects("drives",12):
        index = bounded_number(drive.get("Index"),9999)
        if index is None:
            continue
        resource = "drive-" + opaque_id(index)
        add("diskTotal",bounded_number(drive.get("Size")),resource)
        add("storageClass","removable" if drive.get("InterfaceType") == "USB" else "unknown",resource)
        for metric in ("diskTemp","diskHealth"):
            add(metric,resource=resource,missing="unsupported")
        for metric,field in (("diskRead","DiskReadBytesPersec"),("diskWrite","DiskWriteBytesPersec")):
            add(metric,bounded_number(disk_io.get(index,{}).get(field)),resource,"windows_counters")

    video = _inventory.get("video")
    no_nvidia = isinstance(video,list) and bool(video) and all(isinstance(item,str) for item in video) and not any(
        "nvidia" in item.lower() for item in video)
    gpu_rows = []
    if not no_nvidia:
        gpu_text, gpu_state = windows_read([str(root / "nvidia-smi.exe"),
            "--query-gpu=" + ",".join(field for field,_ in NVIDIA_FIELDS), "--format=csv,noheader,nounits"], 3)
        gpu_rows = parse_nvidia_hardware(gpu_text)
        if not gpu_rows:
            basic, _ = windows_read([str(root / "nvidia-smi.exe"),
                "--query-gpu=" + ",".join(field for field,_ in NVIDIA_FIELDS[:8]), "--format=csv,noheader,nounits"],
                max(0,min(2,7.6-(time.monotonic()-started))))
            if basic:
                gpu_rows = parse_nvidia_hardware("\n".join(line + ", N/A, N/A, N/A, N/A" for line in basic.splitlines()))
    if not gpu_rows:
        add("gpuUtil",resource="gpu-0",source="nvidia_smi",missing="unsupported" if no_nvidia else gpu_state)
    rates = {"rxBytesPerSec":None,"txBytesPerSec":None}
    adapters = {}
    for item in objects("network",32):
        name = item.get("Name")
        rx,tx = (bounded_number(item.get(field)) for field in ("ReceivedBytes","SentBytes"))
        if isinstance(name,str) and rx is not None and tx is not None:
            adapters[name] = (rx,tx)
    previous = _network_sample["values"]
    if boot and boot == _network_sample["boot"] and adapters and adapters.keys() == previous.keys():
        for i,key in enumerate(rates):
            parts = [counter_rate(previous[name][i],row[i],started-_network_sample["at"]) for name,row in adapters.items()]
            if all(part is not None for part in parts):
                rates[key] = sum(parts)
    _network_sample.update(at=started,boot=boot,values=adapters)
    priority = [row for row in rows if not row["resource"].startswith("cpu-")]
    cores = [row for row in rows if row["resource"].startswith("cpu-")]
    rows = [*gpu_rows,*priority,*cores]
    first_gpu = {row["metric"]:row["value"] for row in gpu_rows if row["resource"] == gpu_rows[0]["resource"]}
    return {"collectedAt":time.strftime("%Y-%m-%dT%H:%M:%SZ",time.gmtime()),"cpu":{"percent":cpu,"tempC":None},
            "memory":{"totalBytes":total,"usedBytes":total-available if total is not None and available is not None else None},
            "storage":storage,"network":rates,"uptimeSec":uptime,"gpu":({"name":first_gpu.get("gpuModel"),"tempC":first_gpu.get("gpuTemp"),
              "vramUsedBytes":first_gpu.get("vramUsed"),"vramTotalBytes":first_gpu.get("vramTotal"),
              "utilPercent":first_gpu.get("gpuUtil"),"powerW":first_gpu.get("gpuPower"),"source":"nvidia-smi"} if first_gpu else None),
            "errors":[],"hardware":hardware_envelope(rows,data.get("boot"),time.monotonic()-started)}


def main() -> int:
    parser = argparse.ArgumentParser(description="Mission Control Windows collector")
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--dry-run", action="store_true", help="Print one sample and do not post it")
    args = parser.parse_args()
    if args.dry_run:
        json.dump(collect(), sys.stdout, indent=2)
        sys.stdout.write("\n")
        return 0
    return run_collector(collect, args.once, collect_hardware)


if __name__ == "__main__":
    raise SystemExit(main())
