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

from parsers import (bounded_number, counter_rate, cpu_percent, hardware_envelope, hardware_row, identity_token,
                     local_salt, opaque_id, parse_df, parse_df_detail, parse_docker_ps, parse_meminfo, parse_net_delta,
                     parse_thermal, parse_uptime)
from transport import Collection, Deadline, run_collector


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


def collect() -> dict:
    """Legacy v0.4 envelope. Hardware collection never changes what this reports."""
    started = time.monotonic()
    errors: list[str] = []
    stat_a = _read("/proc/stat")
    net_a = _read("/proc/net/dev")
    time.sleep(0.4)
    stat_b = _read("/proc/stat")
    net_b = _read("/proc/net/dev")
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
    df_text = _run(["df", "-B1", "-P"])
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


_salt_cache = {}
RUN_ID = opaque_id(__import__("uuid").uuid4())
# Local filesystems only. Remote, pseudo and overlay mounts are never queried or reported.
LOCAL_DF = ["/usr/bin/df", "-B1", "-P", "-l", "-x", "tmpfs", "-x", "devtmpfs", "-x", "squashfs",
            "-x", "overlay", "-x", "efivarfs"]


def _salt():
    if "salt" not in _salt_cache:
        directory = Path(os.environ.get("MC_COLLECTOR_CONFIG", "collector.json")).resolve().parent
        _salt_cache["salt"] = local_salt(directory)
    return _salt_cache["salt"]


def _bounded(argv, timeout):
    """(stdout, state) for a fixed command. state is measured, unavailable or timeout."""
    try:
        completed = subprocess.run(argv, check=False, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return None, "timeout"
    except OSError:
        return None, "unavailable"
    return (completed.stdout, "measured") if completed.returncode == 0 else (None, "unavailable")


def filesystem_uuids():
    """Map /dev nodes to filesystem UUIDs from /dev/disk/by-uuid, readable without root."""
    result = {}
    try:
        for entry in Path("/dev/disk/by-uuid").iterdir():
            result[os.path.realpath(entry)] = entry.name
    except OSError:
        pass
    return result


def collect_hardware(deadline=None) -> dict:
    """One bounded hardware cycle: procfs, sysfs and a local-only df. Never opens Docker."""
    deadline = deadline or Deadline()
    collection = Collection(deadline)
    started = time.monotonic()
    salt = _salt()
    identities: dict = {}
    stat_a, disk_a, page_a = _read("/proc/stat"), _read("/proc/diskstats"), _read("/proc/vmstat")
    if deadline.remaining() > 1.0:
        time.sleep(0.4)
        stat_b, disk_b, page_b = _read("/proc/stat"), _read("/proc/diskstats"), _read("/proc/vmstat")
    else:
        stat_b = disk_b = page_b = None  # Deltas need a second sample. Reported, never zero-filled.
        collection.skip("cpu", "deadline")
        collection.skip("storage", "deadline")
    elapsed = max(time.monotonic() - started, 1e-6)
    memory = parse_meminfo(_read("/proc/meminfo") or "") or {"usedBytes": None, "totalBytes": None}
    allowance = deadline.slice(4)
    storage = None
    if allowance is None:
        collection.skip("storage", "deadline")
    else:
        text, state = _bounded(LOCAL_DF, allowance)
        if state == "timeout":
            collection.timeout("storage")
        storage = parse_df_detail(text) if text else None
    uptime_text = _read("/proc/uptime")
    uptime = parse_uptime(uptime_text) if uptime_text else None
    temp = None
    if not deadline.expired:
        zones, _ = _temperatures()
        for row in zones or []:
            label = row["label"].lower()
            if "cpu" in label or "pkg" in label or "core" in label:
                temp = row["celsius"]
                break
    else:
        collection.skip("sensors", "deadline")
    rows = hardware_readings(stat_a, stat_b, memory, storage, uptime, temp, disk_a, disk_b, page_a, page_b, elapsed,
                             salt=salt, identities=identities, collection=collection, deadline=deadline)
    boot = (_read("/proc/sys/kernel/random/boot_id") or "").strip()
    return hardware_envelope(rows, boot, time.monotonic() - started, collection.report(), RUN_ID, identities)


def drive_identity(device, fields, salt):
    """(resource id, basis) for a block device. Serial numbers are read to be hashed, never reported."""
    model = (_read("/sys/block/" + device + "/device/model") or "").strip()[:80]
    serial = ""
    for name in ("device/serial", "device/wwid", "wwid"):
        serial = (_read("/sys/block/" + device + "/" + name) or "").strip()
        if serial:
            break
    sectors = (_read("/sys/block/" + device + "/size") or "").strip()
    if salt is not None and serial:
        return "drive-" + identity_token(salt, "drive", serial, model), "hardware"
    if salt is not None:
        return "drive-" + identity_token(salt, "drive-slot", device, model, sectors, fields[0], fields[1]), "slot"
    return "drive-" + opaque_id(device + ":" + ":".join(fields[:2])), "slot"


def volume_identity(volume, uuids, salt, taken):
    uuid = uuids.get(os.path.realpath(volume.get("filesystem", "")), "") if volume.get("filesystem", "").startswith("/dev/") else ""
    if salt is not None and uuid:
        resource = "volume-" + identity_token(salt, "volume", uuid)
        if resource not in taken:
            return resource, "hardware"
    if salt is not None:
        return "volume-" + identity_token(salt, "volume-slot", volume["mount"], volume.get("filesystem", ""), volume["totalBytes"]), "slot"
    return "volume-" + opaque_id(volume["mount"]), "slot"


def hardware_readings(stat_a,stat_b,memory,storage,uptime,temp,disk_a,disk_b,page_a,page_b,elapsed,
                      salt=None,identities=None,collection=None,deadline=None):
    import re
    rows = []
    identities = identities if identities is not None else {}

    def add(metric,value=None,resource="system",source="procfs",missing="unavailable"):
        rows.append(hardware_row(metric,resource,source,value,missing))

    def cpu_rows(text):
        result = {}
        for line in (text or "").splitlines():
            fields = line.split(maxsplit=1)
            if len(fields) == 2 and re.fullmatch(r"cpu[0-9]{0,3}",fields[0]):
                result[fields[0]] = "cpu " + " ".join(fields[1].split()[:8])
        return result

    def late(probe):
        """True (and reported) when the cycle deadline has passed before an optional read."""
        if deadline is not None and deadline.expired:
            if collection is not None:
                collection.skip(probe,"deadline")
            return True
        return False

    add("cpuTemp", bounded_number(temp,200),"cpu","sysfs")
    add("cpuThrottle",resource="cpu",source="sysfs",missing="unsupported")
    frequency = None if late("sensors") else _read("/sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq")
    mhz = bounded_number(frequency)
    add("cpuClock",mhz/1000 if mhz is not None else None,"cpu-0","sysfs")
    first,second = cpu_rows(stat_a),cpu_rows(stat_b)
    cores = sorted(set(first) & set(second) - {"cpu"})
    if len(cores) > 64 and collection is not None:
        collection.truncate("cores")
    for key in ["cpu", *cores[:64]]:
        add("cpuUtil",cpu_percent(first[key],second[key]) if key in first and key in second else None,
            "cpu" if key == "cpu" else "cpu-" + key[3:])
    add("uptime",bounded_number(uptime))
    supply = []
    if not late("power"):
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
    volumes = list(storage or [])
    if len(volumes) > 16 and collection is not None:
        collection.truncate("volumes")
    uuids = filesystem_uuids() if volumes else {}
    taken = set()
    for volume in volumes[:16]:
        resource, basis = volume_identity(volume, uuids, salt, taken)
        taken.add(resource)
        identities[resource] = basis
        total,used = bounded_number(volume["totalBytes"]),bounded_number(volume["usedBytes"])
        add("diskTotal",total,resource,"linux_statvfs")
        add("diskFree",total-used if total is not None and used is not None and used <= total else None,resource,"linux_statvfs")
        add("storageClass","unknown",resource,"linux_statvfs")

    def diskstats(text):
        return {fields[2]:fields for line in (text or "").splitlines()
                if len(fields := line.split()) >= 14 and re.fullmatch(r"(sd[a-z]+|vd[a-z]+|nvme[0-9]+n[0-9]+|mmcblk[0-9]+)",fields[2])}
    first,second = diskstats(disk_a),diskstats(disk_b)
    if len(second) > 12 and collection is not None:
        collection.truncate("drives")
    seen = set()
    for device, fields in sorted(second.items())[:12]:
        resource, basis = drive_identity(device, fields, salt)
        if resource in seen:  # Two paths to one disk (multipath) must not double count its capacity.
            continue
        seen.add(resource)
        identities[resource] = basis
        sectors = bounded_number(_read("/sys/block/" + device + "/size"))
        add("diskTotal",sectors*512 if sectors is not None and sectors < 2**44 else None,resource,"sysfs")
        for metric,index in (("diskRead",5),("diskWrite",9)):
            old = first.get(device)
            rate = counter_rate(bounded_number(old[index]),bounded_number(fields[index]),elapsed) if old and old[:2] == fields[:2] else None
            add(metric,rate*512 if rate is not None else None,resource)
        removable = (_read("/sys/block/" + device + "/removable") or "").strip()
        add("storageClass","removable" if removable == "1" else "unknown",resource,"sysfs")
        add("diskHealth",resource=resource,source="sysfs",missing="unsupported")
        if late("sensors"):
            add("diskTemp",resource=resource,source="sysfs",missing="unavailable")
            continue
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
    return run_collector(collect, args.once, collect_hardware)


if __name__ == "__main__":
    raise SystemExit(main())
