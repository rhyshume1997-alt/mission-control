"""Pure parsers. They return None when the source text is not a real sensor reading."""

from __future__ import annotations


def _number(value: str) -> float | None:
    text = value.strip()
    if not text or text.upper() in {"N/A", "[N/A]", "NA", "[NOT SUPPORTED]"}:
        return None
    try:
        return bounded_number(text)
    except ValueError:
        return None


def parse_nvidia_smi(text: str) -> dict | None:
    """CSV from `nvidia-smi --format=csv,noheader,nounits`.

    Columns: name, temperature.gpu, utilization.gpu, power.draw, memory.used, memory.total.
    Memory values are MiB. None means the command did not return a GPU row.
    """
    line = ""
    for raw in text.splitlines():
        stripped = raw.strip()
        if not stripped or stripped.lower().startswith("nvidia-smi") or "failed" in stripped.lower() and "," not in stripped:
            continue
        line = stripped
        break
    if not line or "," not in line:
        return None
    parts = [part.strip() for part in line.split(",")]
    if len(parts) < 6:
        return None
    used = _number(parts[4])
    total = _number(parts[5])
    return {
        "name": parts[0] or None,
        "tempC": _number(parts[1]),
        "utilPercent": _number(parts[2]),
        "powerW": _number(parts[3]),
        "vramUsedBytes": None if used is None else int(used * 1024 * 1024),
        "vramTotalBytes": None if total is None else int(total * 1024 * 1024),
        "source": "nvidia-smi",
    }


def parse_meminfo(text: str) -> dict | None:
    rows: dict[str, int] = {}
    for line in text.splitlines():
        if ":" not in line:
            continue
        key, rest = line.split(":", 1)
        number = rest.strip().split()
        if not number:
            continue
        try:
            rows[key] = int(number[0]) * 1024
        except ValueError:
            continue
    total = rows.get("MemTotal")
    available = rows.get("MemAvailable")
    if total is None or available is None:
        return None
    return {"totalBytes": total, "usedBytes": max(0, total - available)}


def parse_df(text: str) -> list[dict] | None:
    lines = [line for line in text.splitlines() if line.strip()]
    if len(lines) < 2 or not lines[0].lower().startswith("filesystem"):
        return None
    disks = []
    for line in lines[1:]:
        parts = line.split()
        if len(parts) < 6:
            continue
        try:
            total = int(parts[1])
            used = int(parts[2])
        except ValueError:
            continue
        disks.append({"mount": parts[5], "usedBytes": used, "totalBytes": total})
    return disks


def parse_thermal(text: str) -> float | None:
    try:
        raw = int(text.strip())
    except ValueError:
        return None
    if raw < -40000 or raw > 125000:
        return None
    return raw / 1000


def parse_uptime(text: str) -> float | None:
    part = text.strip().split()
    if not part:
        return None
    try:
        return float(part[0])
    except ValueError:
        return None


def cpu_percent(first: str, second: str) -> float | None:
    def row(text: str) -> list[int] | None:
        for line in text.splitlines():
            if line.startswith("cpu "):
                try:
                    return [int(piece) for piece in line.split()[1:]]
                except ValueError:
                    return None
        return None

    a = row(first)
    b = row(second)
    if not a or not b or len(a) < 4 or len(b) < 4:
        return None
    idle_a = a[3] + (a[4] if len(a) > 4 else 0)
    idle_b = b[3] + (b[4] if len(b) > 4 else 0)
    total_a = sum(a)
    total_b = sum(b)
    delta_total = total_b - total_a
    delta_idle = idle_b - idle_a
    if delta_total <= 0 or any(new < old for old,new in zip(a,b)) or not 0 <= delta_idle <= delta_total:
        return None
    return round(max(0.0, min(100.0, (1 - delta_idle / delta_total) * 100)), 1)


def parse_net_delta(first: str, second: str, elapsed: float) -> dict | None:
    def totals(text: str) -> tuple[int, int] | None:
        rx = 0
        tx = 0
        seen = False
        for line in text.splitlines():
            if ":" not in line:
                continue
            name, rest = line.split(":", 1)
            if name.strip() == "lo":
                continue
            parts = rest.split()
            if len(parts) < 9:
                continue
            try:
                rx += int(parts[0])
                tx += int(parts[8])
            except ValueError:
                return None
            seen = True
        return (rx, tx) if seen else None

    a = totals(first)
    b = totals(second)
    if not a or not b or elapsed <= 0:
        return None
    return {
        "rxBytesPerSec": max(0, (b[0] - a[0]) / elapsed),
        "txBytesPerSec": max(0, (b[1] - a[1]) / elapsed),
    }


def parse_docker_ps(text: str) -> list[dict] | None:
    stripped = text.strip()
    if not stripped:
        return []
    if stripped.lower().startswith("failed") or "cannot connect" in stripped.lower():
        return None
    rows = []
    for line in stripped.splitlines():
        line = line.strip()
        if not line.startswith("{"):
            return None
        import json

        try:
            item = json.loads(line)
        except json.JSONDecodeError:
            return None
        name = str(item.get("Names") or item.get("Name") or "").strip()
        status = str(item.get("Status") or item.get("State") or "").strip()
        if not name or not status:
            continue
        health = item.get("Health")
        rows.append({"name": name[:80], "status": status[:40], "health": None if health is None else str(health)[:40]})
    return rows


def bounded_number(value, maximum=2**53 - 1):
    import math

    try:
        number = float(value) if not isinstance(value, bool) else float("nan")
    except (TypeError, ValueError, OverflowError):
        return None
    return number if math.isfinite(number) and 0 <= number <= maximum else None


def counter_rate(before, after, elapsed):
    if before is None or after is None or elapsed <= 0 or after < before:
        return None
    return bounded_number((after - before) / elapsed)


def hardware_row(metric, resource, source, value, missing="unavailable"):
    return {"metric": metric, "resource": resource, "source": source,
            "state": "measured" if value is not None else missing, "value": value}


def opaque_id(value):
    import hashlib
    return hashlib.sha256(str(value).encode()).hexdigest()[:16]


def identity_token(salt, kind, *parts):
    """Stable private identity for one hardware component.

    The token is a truncated SHA-256 over a per-installation secret salt, the resource kind and the
    supplied identifiers (serial number, UUID, model, size). The salt never leaves this machine, so a
    token cannot be recomputed from a known serial and the raw identifier is never transmitted.
    """
    import hashlib
    digest = hashlib.sha256()
    digest.update(bytes(salt or b""))
    for part in (kind, *parts):
        digest.update(b"\0")
        digest.update(str(part).encode("utf-8", "replace"))
    return digest.hexdigest()[:16]


def local_salt(directory):
    """Per-installation salt, created once beside the collector configuration (mode 0600).

    Returns None when it cannot be created or read, in which case callers fall back to slot-based
    identities and say so. A random per-process salt would silently start a new epoch on every restart.
    """
    import os
    import secrets
    from pathlib import Path

    path = Path(directory) / "hardware-identity.key"
    try:
        try:
            descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            data = path.read_bytes()
            return data if len(data) >= 32 else None
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(secrets.token_bytes(32))
            handle.flush()
            os.fsync(handle.fileno())
        return path.read_bytes()
    except OSError:
        return None


def hardware_envelope(rows, boot, elapsed, collection=None, run=None, identities=None):
    import json
    import uuid

    report = {"version": 1, "id": str(uuid.uuid4()), "boot": opaque_id(boot) if boot else None,
              "windowMs": max(0, min(8000, round(elapsed * 1000))), "readings": rows[:180]}
    if run:
        report["run"] = run
    truncated = []
    if len(rows) > 180:
        truncated.append("readings")
    kept = {row["resource"] for row in report["readings"]}
    if identities:
        report["identities"] = [{"resource": resource, "basis": basis}
                                for resource, basis in list(identities.items())[:48] if resource in kept]
    if collection is not None:
        report["collection"] = collection
    while len(json.dumps(report, separators=(",", ":")).encode()) > 15500 and len(report["readings"]) > 1:
        report["readings"].pop()
        if "readings" not in truncated:
            truncated.append("readings")
    if collection is not None:
        report["collection"]["truncated"] = sorted(set(report["collection"].get("truncated", [])) | set(truncated))[:8]
    return report


NVIDIA_FIELDS = (
    ("index", None), ("uuid", None), ("name", "gpuModel"), ("driver_version", "gpuDriver"),
    ("temperature.gpu", "gpuTemp"), ("utilization.gpu", "gpuUtil"), ("power.draw", "gpuPower"),
    ("memory.used", "vramUsed"), ("memory.total", "vramTotal"),
    ("clocks.current.graphics", "gpuClock"), ("clocks.current.memory", "gpuMemClock"),
    ("clocks_event_reasons.hw_thermal_slowdown", "gpuThermalLimit"),
    ("clocks_event_reasons.sw_power_cap", "gpuPowerLimit"),
)


def parse_nvidia_hardware(text, salt=None, identities=None, notes=None):
    """One row group per GPU. The resource id is a private identity token, never the raw UUID.

    With a local salt and a driver-reported UUID, the id follows the physical GPU through index changes
    (basis "hardware"). Otherwise the id is derived from index, model and dedicated capacity ("slot"):
    replacement by an identical card in the same slot cannot be detected, and the report says so.
    """
    import csv
    import re

    rows = []
    seen = set()
    for parts in csv.reader((text or "").splitlines()):
        if len(parts) != len(NVIDIA_FIELDS) or not re.fullmatch(r"[0-9]{1,3}", parts[0].strip()):
            continue
        index, uuid = parts[0].strip(), parts[1].strip()
        has_uuid = bool(re.fullmatch(r"GPU-[0-9a-fA-F-]{8,64}", uuid))
        if salt is None:
            gpu, basis = f"gpu-{int(index):x}", "slot"
        elif has_uuid:
            gpu, basis = "gpu-" + identity_token(salt, "gpu", uuid), "hardware"
        else:
            gpu, basis = "gpu-" + identity_token(salt, "gpu-slot", index, parts[2].strip(), parts[8].strip()), "slot"
        if gpu in seen:
            continue
        if len(seen) >= 4:  # Specification cap: four GPUs. Report it rather than dropping silently.
            if notes is not None:
                notes.add("gpus")
            break
        seen.add(gpu)
        if identities is not None:
            identities[gpu] = basis
        for (_, metric), raw in zip(NVIDIA_FIELDS[2:], parts[2:]):
            value = raw.strip()
            if metric in ("gpuModel", "gpuDriver"):
                value = value if re.fullmatch(r"[a-zA-Z0-9 ._()+-]{1,80}", value) else None
            elif metric.endswith("Limit"):
                value = {"Active": 1, "Not Active": 0}.get(value)
            else:
                value = bounded_number(value, 100 if metric == "gpuUtil" else 200 if metric == "gpuTemp" else 10**8)
                if value is not None and metric in ("vramUsed", "vramTotal"):
                    value *= 1024**2
            rows.append(hardware_row(metric, gpu, "nvidia_smi", value,
                                     "unsupported" if "supported" in raw.lower() or "n/a" in raw.lower() else "unavailable"))
        rows.append(hardware_row("gpuShared", gpu, "nvidia_smi", None, "unsupported"))
    return rows


def parse_df_detail(text):
    """Like parse_df but keeps the filesystem column, which identifies the volume locally only."""
    lines = [line for line in (text or "").splitlines() if line.strip()]
    if len(lines) < 2 or not lines[0].lower().startswith("filesystem"):
        return None
    disks = []
    for line in lines[1:]:
        parts = line.split()
        if len(parts) < 6:
            continue
        try:
            total, used = int(parts[1]), int(parts[2])
        except ValueError:
            continue
        disks.append({"filesystem": parts[0], "mount": parts[5], "usedBytes": used, "totalBytes": total})
    return disks
