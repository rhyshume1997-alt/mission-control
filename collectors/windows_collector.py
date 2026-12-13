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

from parsers import (NVIDIA_FIELDS, bounded_number, counter_rate, hardware_envelope, hardware_row, identity_token,
                     local_salt, opaque_id, parse_nvidia_smi, parse_nvidia_hardware)
from transport import Collection, Deadline, run_collector
import readings as readings_model


# An interactive scheduled task must not open a console for each sampling command.
_NO_CONSOLE = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def _powershell(script: str) -> str | None:
    try:
        completed = subprocess.run(
            [str(Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"), "-NoProfile", "-NonInteractive", "-Command", script],
            check=False,
            capture_output=True,
            text=True,
            timeout=20,
            creationflags=_NO_CONSOLE,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        return f"failed: {error}"
    if completed.returncode != 0:
        return f"failed: {completed.stderr.strip() or completed.stdout.strip()}"
    return completed.stdout


# nvidia-smi is a process start and a driver call, so it is never run more often than readings_model.NVIDIA_MIN_INTERVAL
# however quickly the collector cycles. A cached answer keeps its ORIGINAL measurement time, so the host sees its true age.
_NVIDIA_LAST: dict = {"mono": None, "wall_ms": None, "text": None}


def _nvidia() -> str | None:
    now = time.monotonic()
    last = _NVIDIA_LAST["mono"]
    if last is not None and now - last < readings_model.NVIDIA_MIN_INTERVAL and _NVIDIA_LAST["text"] is not None:
        return _NVIDIA_LAST["text"]
    try:
        completed = subprocess.run(
            [
                str(Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32/nvidia-smi.exe"),
                "--query-gpu=" + readings_model.NVIDIA_QUERY,
                "--format=csv,noheader,nounits",
            ],
            check=False,
            capture_output=True,
            text=True,
            timeout=15,
            creationflags=_NO_CONSOLE,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        return f"failed: {error}"
    if completed.returncode != 0:
        return f"failed: {completed.stderr.strip() or completed.stdout.strip()}"
    _NVIDIA_LAST.update(mono=now, wall_ms=readings_model.now_ms(), text=completed.stdout)
    return completed.stdout


def _collect_readings(gpu_text: str | None) -> list:
    """The shared-model readings this collector adds to the legacy payload. Never raises: a failure here must not cost the
    cycle its CPU, memory, disk and network readings."""
    groups: list = []
    try:
        measured = _NVIDIA_LAST["wall_ms"] if gpu_text is not None and _NVIDIA_LAST["text"] is gpu_text else readings_model.now_ms()
        groups.append(readings_model.parse_nvidia_readings(gpu_text or "", measured or readings_model.now_ms()))
    except Exception:  # noqa: BLE001 - isolation boundary
        pass
    try:
        groups.append(readings_model.process_group(readings_model.process_names_windows(),
                                                   readings_model.parse_game_names(os.environ.get("MC_GAME_PROCESSES")), readings_model.now_ms()))
    except Exception:  # noqa: BLE001 - isolation boundary
        pass
    try:
        groups.append(readings_model.hwinfo_group(readings_model.open_hwinfo_windows, readings_model.now_ms()))
    except Exception:  # noqa: BLE001 - isolation boundary
        pass
    return groups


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
        "readings": _collect_readings(gpu_text),
    }


# Query only fixed native classes. All mappings and identifiers stay local. Lists select one more row
# than the contract keeps so that overflow is detected and reported instead of silently dropped.
HARDWARE_QUERY = r"""
$ErrorActionPreference='Stop'
$result=@{}
try {$os=Get-CimInstance Win32_OperatingSystem
$result.boot=[string]$os.LastBootUpTime.ToUniversalTime().Ticks
$result.uptime=([DateTime]::UtcNow-$os.LastBootUpTime.ToUniversalTime()).TotalSeconds
$result.ramTotal=$os.TotalVisibleMemorySize
$result.ramAvailable=$os.FreePhysicalMemory} catch {$result.osError=[string]$_.CategoryInfo.Category}
try {$result.cpu=@(Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor | Select-Object -First 66 Name,PercentProcessorTime)
$result.clock=(Get-CimInstance Win32_Processor | Select-Object -First 1).CurrentClockSpeed} catch {$result.cpuError=[string]$_.CategoryInfo.Category}
try {$result.mem=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory | Select-Object PagesInputPersec,PagesOutputPersec,PercentCommittedBytesInUse} catch {}
try {$result.volumes=@(Get-CimInstance Win32_LogicalDisk | Where-Object {$_.DriveType -in 2,3,4} | Select-Object -First 17 DeviceID,DriveType,Size,FreeSpace,VolumeSerialNumber,FileSystem)} catch {}
try {$result.io=@(Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk | Select-Object -First 14 Name,DiskReadBytesPersec,DiskWriteBytesPersec)} catch {}
try {$result.dfp=@(Get-CimInstance Win32_DiskDrive | Select-Object -First 13 Index,Size,PNPDeviceID)} catch {}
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
__INVENTORY_BODY__
}
$result | ConvertTo-Json -Depth 4 -Compress
"""
# Serial numbers are read here only to be hashed locally with a private salt. They are never sent.
INVENTORY_BODY = r"""try {$result.drives=@(Get-CimInstance Win32_DiskDrive | Select-Object -First 13 Index,Size,InterfaceType,SerialNumber,Model,PNPDeviceID)} catch {}
try {$result.video=@(Get-CimInstance Win32_VideoController | Select-Object -First 8 -ExpandProperty AdapterCompatibility)} catch {}"""
INVENTORY_QUERY = "$ErrorActionPreference='Stop'\n$result=@{}\n" + INVENTORY_BODY + "\n$result | ConvertTo-Json -Depth 4 -Compress\n"


def windows_read(argv, timeout, maximum=65536):
    """Bounded output without exposing stderr or native error strings.

    Returns (text, state). The state is measured, unavailable, permission_denied, or timeout. A child
    that outlives `timeout` is killed and reaped, so one slow native query cannot extend the cycle.
    """
    import tempfile
    with tempfile.TemporaryFile() as output:
        try:
            with subprocess.Popen(
                argv, stdout=output, stderr=subprocess.DEVNULL, shell=False, creationflags=_NO_CONSOLE,
            ) as child:
                deadline = time.monotonic() + timeout
                while child.poll() is None:
                    if time.monotonic() >= deadline:
                        child.kill()
                        child.wait()
                        return None, "timeout"
                    if output.seek(0, 2) > maximum:
                        child.kill()
                        child.wait()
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


_inventory = {"at": float("-inf"), "boot": None, "fp": None}
_native = {"seconds": 0.0}
_salt_cache = {}
RUN_ID = opaque_id(__import__("uuid").uuid4())


def _salt():
    """Private identity salt. None means identities fall back to slot position and are labelled so."""
    if "salt" not in _salt_cache:
        directory = Path(os.environ.get("MC_COLLECTOR_CONFIG", "collector.json")).resolve().parent
        _salt_cache["salt"] = local_salt(directory)
    return _salt_cache["salt"]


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


def fingerprint(rows):
    """Local-only digest input for change detection. PNPDeviceID can embed a serial, so it never leaves here."""
    return sorted((int(row.get("Index")), int(row.get("Size") or 0), str(row.get("PNPDeviceID") or ""))
                  for row in rows if isinstance(row, dict) and isinstance(row.get("Index"), int))


def drive_identity(drive, salt):
    """(resource id, basis) for one physical drive without exposing the serial number."""
    index = bounded_number(drive.get("Index"), 9999)
    serial = str(drive.get("SerialNumber") or "").strip()
    model = str(drive.get("Model") or "").strip()[:80]
    if salt is not None and serial:
        return "drive-" + identity_token(salt, "drive", serial, model), "hardware"
    if salt is not None:
        return "drive-" + identity_token(salt, "drive-slot", index, model, drive.get("Size"), drive.get("InterfaceType")), "slot"
    return "drive-" + opaque_id(index), "slot"


def volume_identity(volume, salt, taken):
    """(resource id, basis). A drive letter alone is not an identity: letters are reused after remapping."""
    letter = volume.get("DeviceID")
    serial = str(volume.get("VolumeSerialNumber") or "").strip()
    if salt is not None and serial:
        resource = "volume-" + identity_token(salt, "volume", serial, volume.get("FileSystem") or "")
        if resource not in taken:
            return resource, "hardware"
    if salt is not None:
        return "volume-" + identity_token(salt, "volume-slot", letter, volume.get("Size")), "slot"
    return "volume-" + opaque_id(letter), "slot"


def collect_hardware(deadline=None):
    """One bounded hardware cycle. Returns the hardware envelope only; legacy telemetry is separate."""
    deadline = deadline or Deadline()
    collection = Collection(deadline)
    started = time.monotonic()
    salt = _salt()
    identities = {}
    root = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32"
    powershell = str(root / "WindowsPowerShell/v1.0/powershell.exe")
    inventory_due = started - _inventory["at"] >= 21600
    old_boot = str(_inventory["boot"] or "")
    mapping = workload_mapping(os.environ.get("MC_HARDWARE_WORKLOADS",""))
    # WDDM engine enumeration is the most expensive optional probe. A slow previous cycle drops it.
    workload = bool(mapping) and _native["seconds"] < 3.0
    if mapping and not workload:
        collection.skip("workload", "deadline")
    script = (HARDWARE_QUERY.replace("__INVENTORY_BODY__", INVENTORY_BODY)
              .replace("__INVENTORY__", "$true" if inventory_due else "$false")
              .replace("__LAST_BOOT__", old_boot if old_boot.isascii() and old_boot.isdigit() else "")
              .replace("__WORKLOAD__", "$true" if workload else "$false"))
    allowance = deadline.slice(4)
    if allowance is None:
        text, native_state = None, "timeout"
        collection.skip("cpu", "deadline")
    else:
        native_started = time.monotonic()
        text, native_state = windows_read([powershell, "-NoProfile", "-NonInteractive", "-Command", script], allowance)
        _native["seconds"] = time.monotonic() - native_started
    if native_state == "timeout":
        collection.timeout("cpu", "memory", "storage", "power")
    try:
        data = json.loads(text or "{}")
        if not isinstance(data, dict):
            data = {}
    except ValueError:
        data = {}
    boot = data.get("boot")
    if boot != _inventory["boot"]:
        _inventory.update(at=float("-inf"), boot=boot, fp=None, drives=None, video=None)
    if "drives" in data or "video" in data:
        _inventory.update(at=started, drives=data.get("drives"), video=data.get("video"),
                          fp=fingerprint(data["drives"]) if isinstance(data.get("drives"), list) else None)
    # Physical drives can be swapped or remapped between six-hourly inventories. A cheap fingerprint is
    # read every cycle, and a change forces an immediate inventory so a cached index never names the wrong disk.
    observed = fingerprint(data["dfp"]) if isinstance(data.get("dfp"), list) else None
    drives_trusted = True
    if observed is not None and _inventory.get("fp") != observed and "drives" not in data:
        slot = deadline.slice(3, minimum=1.0)
        refreshed = None
        if slot is not None:
            raw, state = windows_read([powershell, "-NoProfile", "-NonInteractive", "-Command", INVENTORY_QUERY], slot)
            if state == "timeout":
                collection.timeout("inventory")
            try:
                refreshed = json.loads(raw or "{}") if raw else None
            except ValueError:
                refreshed = None
        else:
            collection.skip("inventory", "deadline")
        if isinstance(refreshed, dict) and isinstance(refreshed.get("drives"), list):
            _inventory.update(at=started, drives=refreshed["drives"], video=refreshed.get("video", _inventory.get("video")),
                              fp=fingerprint(refreshed["drives"]))
        else:
            drives_trusted = False  # Attribution to a physical drive is unknown this cycle.
    rows = []

    def add(metric, value=None, resource="system", source="windows_cim", missing=None):
        rows.append(hardware_row(metric, resource, source, value,
                                 missing or ("permission_denied" if native_state == "permission_denied" else "unavailable")))

    def objects(key, limit, label=None):
        values = data.get(key)
        if not isinstance(values, list):
            return []
        if len(values) > limit and label:
            collection.truncate(label)
        return [row for row in values[:limit] if isinstance(row, dict)]

    def scaled(value, multiplier):
        number = bounded_number(value, (2**53 - 1) / multiplier)
        return number * multiplier if number is not None else None

    cpu = None
    for counters in objects("cpu", 65, "cores"):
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
    add("workload",workload_classification(objects("engines",128),objects("processes",128),mapping) if workload else None,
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

    taken = set()
    for volume in objects("volumes", 16, "volumes"):
        letter = volume.get("DeviceID")
        if not isinstance(letter,str) or len(letter) != 2 or letter[1] != ":":
            continue
        resource, basis = volume_identity(volume, salt, taken)
        taken.add(resource)
        identities[resource] = basis
        size, free = (bounded_number(volume.get(key)) for key in ("Size","FreeSpace"))
        if size is not None and free is not None and free > size:
            free = None
        add("diskTotal",size,resource)
        add("diskFree",free,resource)
        classification = {"2":"removable","4":"network"}.get(str(volume.get("DriveType")),"unknown")
        add("storageClass",classification,resource)
    disk_io = {}
    for item in objects("io", 13, "drives"):
        name = str(item.get("Name")).split(maxsplit=1)
        if name and name[0].isascii() and name[0].isdigit():
            disk_io[int(name[0])] = item
    drives = _inventory.get("drives")
    for drive in ([row for row in drives[:12] if isinstance(row, dict)] if isinstance(drives, list) and drives_trusted else []):
        index = bounded_number(drive.get("Index"),9999)
        if index is None:
            continue
        resource, basis = drive_identity(drive, salt)
        identities[resource] = basis
        add("diskTotal",bounded_number(drive.get("Size")),resource)
        add("storageClass","removable" if drive.get("InterfaceType") == "USB" else "unknown",resource)
        for metric in ("diskTemp","diskHealth"):
            add(metric,resource=resource,missing="unsupported")
        for metric,field in (("diskRead","DiskReadBytesPersec"),("diskWrite","DiskWriteBytesPersec")):
            add(metric,bounded_number(disk_io.get(int(index),{}).get(field)),resource,"windows_counters")
    if isinstance(drives, list) and len(drives) > 12:
        collection.truncate("drives")
    if not drives_trusted:
        collection.skip("storage", "cached")

    video = _inventory.get("video")
    no_nvidia = isinstance(video,list) and bool(video) and all(isinstance(item,str) for item in video) and not any(
        "nvidia" in item.lower() for item in video)
    gpu_rows = []
    gpu_state = "unavailable"
    notes = set()
    if not no_nvidia:
        allowance = deadline.slice(3)
        if allowance is None:
            collection.skip("gpu", "deadline")
            gpu_state = "unavailable"
        else:
            gpu_text, gpu_state = windows_read([str(root / "nvidia-smi.exe"),
                "--query-gpu=" + ",".join(field for field,_ in NVIDIA_FIELDS), "--format=csv,noheader,nounits"], allowance)
            if gpu_state == "timeout":
                collection.timeout("gpu")
            gpu_rows = parse_nvidia_hardware(gpu_text, salt, identities, notes)
            fallback = deadline.slice(2, minimum=0.5) if not gpu_rows and gpu_state != "timeout" else None
            if fallback is not None:
                basic, _ = windows_read([str(root / "nvidia-smi.exe"),
                    "--query-gpu=" + ",".join(field for field,_ in NVIDIA_FIELDS[:9]), "--format=csv,noheader,nounits"],
                    fallback)
                if basic:
                    gpu_rows = parse_nvidia_hardware("\n".join(line + ", N/A, N/A, N/A, N/A" for line in basic.splitlines()),
                                                     salt, identities, notes)
    for note in notes:
        collection.truncate(note)
    if not gpu_rows:
        add("gpuUtil",resource="gpu-0",source="nvidia_smi",
            missing="unsupported" if no_nvidia else "unavailable" if gpu_state in ("timeout", "unavailable") else gpu_state)
    priority = [row for row in rows if not row["resource"].startswith("cpu-")]
    cores = [row for row in rows if row["resource"].startswith("cpu-")]
    rows = [*gpu_rows,*priority,*cores]
    return hardware_envelope(rows, data.get("boot"), time.monotonic() - started, collection.report(), RUN_ID, identities)


def observe_security(section: dict) -> dict:
    """Sys's optional Windows security reading (windows_security.py), unelevated, through the bounded reader above."""
    import windows_security  # only when the section is on, so an older install without the file still runs

    powershell = str(Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe")
    return windows_security.observe(section, windows_read, powershell=powershell)


def main() -> int:
    parser = argparse.ArgumentParser(description="Mission Control Windows collector")
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--dry-run", action="store_true", help="Print one sample and do not post it")
    parser.add_argument("--security-dry-run", action="store_true",
                        help="Print one Windows security reading and do not post it (needs no collector.json)")
    args = parser.parse_args()
    if args.dry_run:
        json.dump(collect(), sys.stdout, indent=2)
        sys.stdout.write("\n")
        return 0
    if args.security_dry_run:
        json.dump(observe_security({"intervalSec": 300}), sys.stdout, indent=2)
        sys.stdout.write("\n")
        return 0
    return run_collector(collect, args.once, collect_hardware, security_observe=observe_security)


if __name__ == "__main__":
    raise SystemExit(main())
