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

from parsers import bounded_number, counter_rate, hardware_envelope, hardware_row, opaque_id, cpu_percent, parse_df, parse_docker_ps, parse_meminfo, parse_net_delta, parse_thermal, parse_uptime
from transport import run_collector


def _read(path: str) -> str | None:
    try:
        return Path(path).read_text(encoding="utf-8")
    except OSError:
        return None


def _run(argv: list[str], timeout=15) -> str | None:
    try:
        completed = subprocess.run(argv, check=False, capture_output=True, text=True, timeout=timeout)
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


def collect(hardware=False) -> dict:
    started = time.monotonic()
    disk_a = _read("/proc/diskstats") if hardware else None
    page_a = _read("/proc/vmstat") if hardware else None
    errors: list[str] = []
    stat_a = _read("/proc/stat")
    net_a = _read("/proc/net/dev")
    time.sleep(0.4)
    stat_b = _read("/proc/stat")
    net_b = _read("/proc/net/dev")
    disk_b = _read("/proc/diskstats") if hardware else None
    page_b = _read("/proc/vmstat") if hardware else None
    elapsed = time.monotonic() - started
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
    df_text = _run(["/usr/bin/df", "-B1", "-P", "-l"], timeout=4) if hardware else _run(["df", "-B1", "-P"])
    storage = parse_df(df_text) if df_text and not df_text.startswith("failed") else None
    if storage is None:
        errors.append("Storage counters unavailable")
    network = parse_net_delta(net_a or "", net_b or "", elapsed) if net_a and net_b else None
    if network is None:
        errors.append("Network counters unavailable")
        network = {"rxBytesPerSec": None, "txBytesPerSec": None}
    uptime_text = _read("/proc/uptime")
    uptime = parse_uptime(uptime_text) if uptime_text else None
    if uptime is None:
        errors.append("Uptime unavailable")
    temperatures, thermal_errors = _temperatures()
    errors.extend(thermal_errors)
    docker_text = None if hardware else _run(["docker", "ps", "--format", "{{json .}}"])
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
    result = {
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

    if hardware:
        rows = hardware_readings(stat_a,stat_b,memory,storage,uptime,cpu_temp,disk_a,disk_b,page_a,page_b,elapsed)
        result["hardware"] = hardware_envelope(rows,(_read("/proc/sys/kernel/random/boot_id") or "").strip(),elapsed)
        result["errors"] = []  # Hardware contract carries bounded per-field capability codes.
        result["temperatures"] = None
    return result


def hardware_readings(stat_a,stat_b,memory,storage,uptime,temp,disk_a,disk_b,page_a,page_b,elapsed):
    import re
    rows = []

    def add(metric,value=None,resource="system",source="procfs",missing="unavailable"):
        rows.append(hardware_row(metric,resource,source,value,missing))

    def cpu_rows(text):
        result = {}
        for line in (text or "").splitlines():
            fields = line.split(maxsplit=1)
            if len(fields) == 2 and re.fullmatch(r"cpu[0-9]{0,3}",fields[0]):
                result[fields[0]] = "cpu " + " ".join(fields[1].split()[:8])
        return result

    add("cpuTemp", bounded_number(temp,200),"cpu","sysfs")
    add("cpuThrottle",resource="cpu",source="sysfs",missing="unsupported")
    frequency = _read("/sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq")
    mhz = bounded_number(frequency)
    add("cpuClock",mhz/1000 if mhz is not None else None,"cpu-0","sysfs")
    first,second = cpu_rows(stat_a),cpu_rows(stat_b)
    for key in ["cpu", *sorted(set(first) & set(second) - {"cpu"})[:64]]:
        add("cpuUtil",cpu_percent(first[key],second[key]) if key in first and key in second else None,
            "cpu" if key == "cpu" else "cpu-" + key[3:])
    add("uptime",bounded_number(uptime))
    supply = []
    for path in sorted(Path("/sys/class/power_supply").glob("*"))[:8]:
        supply_type = (_read(str(path / "type")) or "").strip()
        if supply_type in ("Mains","USB","USB_C"):
            online = (_read(str(path / "online")) or "").strip()
            if online in ("0","1"):
                supply.append(online)
    add("power","ac" if "1" in supply else "external_power_disconnected" if supply else None,source="sysfs")
    # The Linux collector has no supported NVIDIA reader. This does not assert hardware absence.
    add("gpuUtil",resource="gpu-0",source="sysfs",missing="unsupported")
    total = bounded_number(memory.get("totalBytes"))
    used = bounded_number(memory.get("usedBytes"))
    add("ramTotal",total)
    add("ramUsed",used)
    add("ramAvailable",total-used if total is not None and used is not None and used <= total else None)
    pressure = _read("/proc/pressure/memory") or ""
    match = re.search(r"^some avg10=([0-9.]+)",pressure,re.M)
    add("memoryPressure",bounded_number(match[1],100) if match else None)

    def pages(text):
        relevant = [line.split() for line in (text or "").splitlines() if line.startswith(("pswpin ","pswpout "))]
        values = [bounded_number(line[1]) for line in relevant if len(line)==2]
        return sum(values) if len(values)==2 and all(value is not None for value in values) else None

    add("paging",counter_rate(pages(page_a),pages(page_b),elapsed))
    for volume in (storage or [])[:16]:
        resource = "volume-" + opaque_id(volume["mount"])
        total,used = bounded_number(volume["totalBytes"]),bounded_number(volume["usedBytes"])
        add("diskTotal",total,resource,"linux_statvfs")
        add("diskFree",total-used if total is not None and used is not None and used <= total else None,resource,"linux_statvfs")
        add("storageClass","unknown",resource,"linux_statvfs")

    def diskstats(text):
        return {fields[2]:fields for line in (text or "").splitlines()
                if len(fields := line.split()) >= 14 and re.fullmatch(r"(sd[a-z]+|vd[a-z]+|nvme[0-9]+n[0-9]+|mmcblk[0-9]+)",fields[2])}
    first,second = diskstats(disk_a),diskstats(disk_b)
    for device, fields in sorted(second.items())[:12]:
        resource = "drive-" + opaque_id(device + ":" + ":".join(fields[:2]))
        sectors = bounded_number(_read("/sys/block/" + device + "/size"))
        add("diskTotal",sectors*512 if sectors is not None and sectors < 2**44 else None,resource,"sysfs")
        for metric,index in (("diskRead",5),("diskWrite",9)):
            old = first.get(device)
            rate = counter_rate(bounded_number(old[index]),bounded_number(fields[index]),elapsed) if old and old[:2] == fields[:2] else None
            add(metric,rate*512 if rate is not None else None,resource)
        removable = (_read("/sys/block/" + device + "/removable") or "").strip()
        add("storageClass","removable" if removable == "1" else "unknown",resource,"sysfs")
        add("diskHealth",resource=resource,source="sysfs",missing="unsupported")
        runtime = (_read("/sys/block/" + device + "/device/power/runtime_status") or "").strip()
        temperatures = sorted(Path("/sys/block/" + device + "/device/hwmon").glob("hwmon*/temp1_input"))
        sensor = _read(str(temperatures[0])) if runtime == "active" and len(temperatures) == 1 else None
        add("diskTemp",bounded_number(parse_thermal(sensor),200) if sensor else None,resource,"sysfs",
            "unsupported" if not temperatures else "unavailable")
    return rows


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
    return run_collector(collect, args.once, lambda: collect(hardware=True))


if __name__ == "__main__":
    raise SystemExit(main())
