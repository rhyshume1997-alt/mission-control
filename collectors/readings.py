"""Readings in Mission Control's shared reading model (docs/COMMAND-CENTRE.md).

Three real, local, read-only sources feed the Windows workstation's `readings` block:

* nvidia-smi: GPU use, temperature, power, memory, clocks, fan and thermal margin, from the one query the collector
  already makes. It is never called more often than every NVIDIA_MIN_INTERVAL seconds.
* Windows CIM and counters: CPU, memory, disks and network. These stay in the collector's original fields; the host
  maps them into the model, so nothing is measured or posted twice.
* HWiNFO64 shared memory ("Global\\HWiNFO_SENS_SM2"): CPU temperature, package power, clocks, fans, pump, coolant
  and drive temperatures. This file only READS an existing mapping. It never starts HWiNFO, never creates the
  mapping, never writes, and never changes any HWiNFO or system setting. When the mapping is absent it reports
  "unavailable: HWiNFO shared memory not enabled".

A source that gives nothing is reported as such. No value is ever estimated, defaulted or carried over from an earlier
cycle without its original measurement time.
"""
from __future__ import annotations

import re
import struct
import sys
import time

NVIDIA_MIN_INTERVAL = 10.0  # seconds between nvidia-smi calls, however fast the collector cycles

# Columns, in order. The first six are the legacy query (see parsers.parse_nvidia_smi); the rest are new.
NVIDIA_QUERY = ("name,temperature.gpu,utilization.gpu,power.draw,memory.used,memory.total,"
                "clocks.current.graphics,clocks.current.memory,fan.speed,temperature.gpu.tlimit")

HWINFO_MAP_NAME = "Global\\HWiNFO_SENS_SM2"
HWINFO_ABSENT = "HWiNFO shared memory not enabled"
HWINFO_EXPECTED = ("cpu.temp", "cpu.power", "cpu.clock", "gpu.hotspot", "pump.rpm", "coolant.temp")

_MIB = 1024 * 1024


def _num(token: str):
    token = token.strip()
    if not token or token.startswith("[") or token.upper() in ("N/A", "NAN", "NOT SUPPORTED"):
        return None
    try:
        value = float(token)
    except ValueError:
        return None
    return value if value == value and abs(value) < 1e13 else None


def _why(token: str) -> str:
    return "unsupported" if "not supported" in token.lower() else "unavailable"


def parse_nvidia_readings(text: str, at_ms: int) -> dict:
    """One reading group from `nvidia-smi --query-gpu=<NVIDIA_QUERY> --format=csv,noheader,nounits`.

    "[N/A]" means the driver gave no value (unavailable); "[Not Supported]" means the GPU cannot (unsupported). A GPU
    hotspot temperature is not an nvidia-smi field at all, so it is always reported unsupported here; HWiNFO may
    supply it. The thermal margin (temperature.gpu.tlimit) is degrees BELOW the thermal limit, not a temperature.
    """
    line = ""
    for raw in (text or "").splitlines():
        stripped = raw.strip()
        if stripped and "," in stripped and not stripped.lower().startswith(("nvidia-smi", "failed")):
            line = stripped
            break
    parts = [p.strip() for p in line.split(",")] if line else []
    if len(parts) < 6:
        keys = ("gpu.util", "gpu.temp", "gpu.power", "gpu.vram_used", "gpu.vram_total", "gpu.vram_util", "gpu.clock",
                "gpu.clock_mem", "gpu.fan", "gpu.tlimit", "gpu.hotspot")
        return {"source": "nvidia_smi", "at": at_ms, "state": "unavailable", "reason": "nvidia-smi gave no GPU row",
                "values": {}, "missing": {k: "unavailable" for k in keys}}
    parts += ["N/A"] * (10 - len(parts))
    layout = [("gpu.temp", 1, 1), ("gpu.util", 2, 1), ("gpu.power", 3, 1), ("gpu.vram_used", 4, _MIB), ("gpu.vram_total", 5, _MIB),
              ("gpu.clock", 6, 1), ("gpu.clock_mem", 7, 1), ("gpu.fan", 8, 1), ("gpu.tlimit", 9, 1)]
    values: dict = {}
    missing: dict = {}
    for key, index, scale in layout:
        value = _num(parts[index])
        if value is None:
            values[key] = None
            missing[key] = _why(parts[index])
        else:
            values[key] = int(value * scale) if scale != 1 else value
    used, total = values["gpu.vram_used"], values["gpu.vram_total"]
    if used is not None and total:
        values["gpu.vram_util"] = round(min(100.0, used / total * 100), 1)
    else:
        values["gpu.vram_util"] = None
        missing["gpu.vram_util"] = "unavailable"
    values["gpu.hotspot"] = None
    missing["gpu.hotspot"] = "unsupported"
    return {"source": "nvidia_smi", "at": at_ms, "state": "live", "values": values, "missing": missing}


# ---- HWiNFO shared memory, the documented "SM2" layout (HWiNFO SDK, hwisenssm2.h, packed) ----
_HEADER = struct.Struct("<IIIqIIIIII")        # signature, version, revision, poll_time, then offset/size/count x2: 44 bytes
_SENSOR = struct.Struct("<II128s128s")         # id, instance, original name, user name: 264 bytes
_READING = struct.Struct("<III128s128s16sdddd")  # type, sensor index, id, original label, user label, unit, value, min, max, avg: 316 bytes
HW_LIVE, HW_DEAD = b"HWiS", b"DEAD"
T_TEMP, T_VOLT, T_FAN, T_CURRENT, T_POWER, T_CLOCK, T_USAGE, T_OTHER = 1, 2, 3, 4, 5, 6, 7, 8


def _text(raw: bytes) -> str:
    return raw.split(b"\0", 1)[0].decode("utf-8", "replace").strip()


def parse_hwinfo(buffer: bytes) -> dict:
    """Decode a copy of the mapping. Returns {"status": "ok", "pollTime", "sensors", "readings"} or {"status": <reason>}.

    Statuses other than "ok": "closed" (HWiNFO is shutting down, signature DEAD), "bad_signature", "bad_layout".
    Every offset and count is checked against the buffer before it is used.
    """
    if len(buffer) < _HEADER.size:
        return {"status": "bad_layout"}
    sig, _ver, _rev, poll, so, ss, sn, ro, rs, rn = _HEADER.unpack_from(buffer, 0)
    magic = struct.pack("<I", sig)
    if magic == HW_DEAD:
        return {"status": "closed"}
    if magic != HW_LIVE:
        return {"status": "bad_signature"}
    if ss < _SENSOR.size or rs < _READING.size or sn > 512 or rn > 4096 or so + ss * sn > len(buffer) or ro + rs * rn > len(buffer):
        return {"status": "bad_layout"}
    sensors = []
    for i in range(sn):
        _id, _inst, orig, user = _SENSOR.unpack_from(buffer, so + i * ss)
        sensors.append(_text(user) or _text(orig))
    readings = []
    for i in range(rn):
        kind, index, _rid, orig, user, unit, value, _mn, _mx, _avg = _READING.unpack_from(buffer, ro + i * rs)
        readings.append({"type": kind, "sensor": sensors[index] if index < len(sensors) else "", "label": _text(user) or _text(orig),
                         "unit": _text(unit), "value": value if value == value and abs(value) < 1e13 else None})
    return {"status": "ok", "pollTime": poll, "sensors": sensors, "readings": readings}


_NOT_CPU_TEMP = re.compile(r"coolant|liquid|water|pump|vrm|soc|ia cores|gt cores|margin|distance|tjmax|limit|ccd|chipset|motherboard|system", re.I)
_CPU_TEMP_ORDER = (r"^CPU \(Tctl/Tdie\)$", r"^CPU Package$", r"^CPU Die \(average\)$", r"^CPU \(Tdie\)$", r"^CPU Tdie$")
_CPU_CLOCK_ORDER = (r"^Core Clocks \(avg\)$", r"^Average Effective Clock$")


def _slug(text: str) -> str:
    return (re.sub(r"[^a-z0-9]+", "_", text.lower()).strip("_") or "x")[:20]


def _drive_name(sensor: str) -> str:
    # HWiNFO names a drive sensor "S.M.A.R.T.: <model> (<serial>)". The serial is dropped here and never leaves.
    name = re.sub(r"\([^)]*\)", "", re.sub(r"^(S\.M\.A\.R\.T\.|Drive):\s*", "", sensor)).strip()
    return name[:40]


def classify_hwinfo(parsed: dict) -> tuple[dict, dict]:
    """Map HWiNFO's readings onto Mission Control's sensors. Returns (values, labels).

    The rules are deliberately narrow. A CPU temperature must come from a sensor group named "CPU [#n]" with a label on
    the allow-list; anything mentioning coolant, liquid, water, a pump, VRM, SoC or a margin is excluded, so a coolant
    temperature can never be reported as the CPU temperature, and a pump speed is only ever a fan-type reading whose
    label says "pump". A sensor that is not there is simply not in the result.
    """
    values: dict = {}
    labels: dict = {}
    rows = parsed["readings"]
    cpu = [r for r in rows if r["sensor"].startswith("CPU [#")]
    for pattern in _CPU_TEMP_ORDER:
        hit = next((r for r in cpu if r["type"] == T_TEMP and re.search(pattern, r["label"]) and not _NOT_CPU_TEMP.search(r["label"])), None)
        if hit:
            values["cpu.temp"] = hit["value"]
            break
    hit = next((r for r in cpu if r["type"] == T_POWER and r["label"] == "CPU Package Power"), None)
    if hit:
        values["cpu.power"] = hit["value"]
    for pattern in _CPU_CLOCK_ORDER:
        hit = next((r for r in cpu if r["type"] == T_CLOCK and re.search(pattern, r["label"])), None)
        if hit:
            values["cpu.clock"] = hit["value"]
            break
    hit = next((r for r in rows if r["sensor"].startswith("GPU [#") and r["type"] == T_TEMP and re.search(r"hot ?spot", r["label"], re.I)), None)
    if hit:
        values["gpu.hotspot"] = hit["value"]
    hit = next((r for r in rows if r["type"] == T_TEMP and re.search(r"coolant|liquid|water", r["label"], re.I) and not re.search(r"cpu|gpu", r["label"], re.I)), None)
    if hit:
        values["coolant.temp"] = hit["value"]
    hit = next((r for r in rows if r["type"] == T_FAN and re.search(r"pump", r["label"], re.I)), None)
    if hit:
        values["pump.rpm"] = hit["value"]
    taken: set = set()
    for r in rows:
        if len(taken) >= 8:
            break
        if r["type"] == T_FAN and not re.search(r"pump", r["label"], re.I):
            key = f"fan.{_slug(r['label'])}"
            n = 2
            while key in taken:
                key, n = f"fan.{_slug(r['label'])[:17]}_{n}", n + 1
            taken.add(key)
            values[key] = r["value"]
            labels[key] = r["label"][:40]
    drives = 0
    seen: set = set()
    for r in rows:
        if drives >= 6:
            break
        if r["type"] == T_TEMP and re.match(r"^Drive Temperature$", r["label"]) and re.match(r"^(S\.M\.A\.R\.T\.|Drive):", r["sensor"]) and r["sensor"] not in seen:
            seen.add(r["sensor"])
            key = f"drive.temp.d{drives}"
            values[key] = r["value"]
            labels[key] = _drive_name(r["sensor"])
            drives += 1
    return values, labels


def hwinfo_group(opener, now_ms: int, platform: str | None = None) -> dict:
    """The HWiNFO reading group. `opener()` returns ("ok", bytes) or (reason_code, detail) and must only read."""
    expected = {k: "unavailable" for k in HWINFO_EXPECTED}
    if (platform or sys.platform) != "win32":
        return {"source": "hwinfo", "at": now_ms, "state": "unsupported", "reason": "HWiNFO is a Windows program", "values": {}, "missing": {k: "unsupported" for k in HWINFO_EXPECTED}}
    status, payload = opener()
    reasons = {
        "absent": HWINFO_ABSENT,
        "denied": "HWiNFO shared memory exists but this account may not read it",
        "error": "HWiNFO shared memory could not be read",
        "unstable": "HWiNFO shared memory changed while it was being read",
    }
    if status != "ok":
        return {"source": "hwinfo", "at": now_ms, "state": "unavailable", "reason": reasons.get(status, reasons["error"]), "values": {}, "missing": expected}
    parsed = parse_hwinfo(payload)
    if parsed["status"] == "closed":
        return {"source": "hwinfo", "at": now_ms, "state": "unavailable", "reason": "HWiNFO shared memory is closed (HWiNFO is shutting down)", "values": {}, "missing": expected}
    if parsed["status"] != "ok":
        return {"source": "hwinfo", "at": now_ms, "state": "unavailable", "reason": "HWiNFO shared memory is in a layout this collector does not understand", "values": {}, "missing": expected}
    # HWiNFO stamps each poll. That time, not ours, is when the readings were measured, so a paused HWiNFO goes stale.
    at = min(now_ms, int(parsed["pollTime"]) * 1000) if parsed["pollTime"] > 0 else now_ms
    values, labels = classify_hwinfo(parsed)
    missing = {k: "unsupported" for k in HWINFO_EXPECTED if values.get(k) is None}
    group = {"source": "hwinfo", "at": at, "state": "live", "values": values}
    for k in list(values):
        if values[k] is None:
            missing.setdefault(k, "unavailable")
    if missing:
        group["missing"] = missing
    if labels:
        group["labels"] = labels
    return group


def open_hwinfo_windows():
    """Open the existing HWiNFO mapping read-only. Never creates it (Python's mmap with a tag name would)."""
    import ctypes
    from ctypes import c_size_t, c_void_p, wintypes
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenFileMappingW.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.LPCWSTR]
    kernel.OpenFileMappingW.restype = c_void_p
    kernel.MapViewOfFile.argtypes = [c_void_p, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, c_size_t]
    kernel.MapViewOfFile.restype = c_void_p
    kernel.UnmapViewOfFile.argtypes = [c_void_p]
    kernel.CloseHandle.argtypes = [c_void_p]
    file_map_read = 0x0004
    handle = kernel.OpenFileMappingW(file_map_read, False, HWINFO_MAP_NAME)
    if not handle:
        return ("absent", None) if ctypes.get_last_error() in (2, 3) else ("denied", None) if ctypes.get_last_error() == 5 else ("error", None)
    try:
        view = kernel.MapViewOfFile(handle, file_map_read, 0, 0, 0)
        if not view:
            return ("error", None)
        try:
            for _ in range(3):
                head = ctypes.string_at(view, _HEADER.size)
                _s, _v, _r, poll, so, ss, sn, ro, rs, rn = _HEADER.unpack(head)
                total = max(so + ss * sn, ro + rs * rn)
                if not 0 < total <= 4 * 1024 * 1024:
                    return ("error", None)
                data = ctypes.string_at(view, total)
                if _HEADER.unpack_from(ctypes.string_at(view, _HEADER.size))[3] == poll:  # unchanged while copied
                    return ("ok", data)
            return ("unstable", None)
        finally:
            kernel.UnmapViewOfFile(view)
    finally:
        kernel.CloseHandle(handle)


# ---- read-only process-name checks (no command lines, no window titles, no process ids leave the machine) ----
RESOLVE_NAMES = ("resolve.exe",)


def process_names_windows() -> set | None:
    """Lower-case executable names of the running processes, from the toolhelp snapshot: one in-process call, no
    subprocess. None when the snapshot cannot be taken, including on any platform other than Windows."""
    if sys.platform != "win32":
        return None
    import ctypes
    from ctypes import wintypes

    class ProcessEntry(ctypes.Structure):
        _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD), ("th32ProcessID", wintypes.DWORD),
                    ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wintypes.DWORD), ("cntThreads", wintypes.DWORD),
                    ("th32ParentProcessID", wintypes.DWORD), ("pcPriClassBase", wintypes.LONG), ("dwFlags", wintypes.DWORD),
                    ("szExeFile", wintypes.WCHAR * 260)]

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateToolhelp32Snapshot.restype = ctypes.c_void_p
    kernel.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    kernel.Process32FirstW.argtypes = [ctypes.c_void_p, ctypes.POINTER(ProcessEntry)]
    kernel.Process32NextW.argtypes = [ctypes.c_void_p, ctypes.POINTER(ProcessEntry)]
    kernel.CloseHandle.argtypes = [ctypes.c_void_p]
    snap = kernel.CreateToolhelp32Snapshot(0x2, 0)  # TH32CS_SNAPPROCESS
    if not snap or snap == ctypes.c_void_p(-1).value:
        return None
    names: set = set()
    try:
        entry = ProcessEntry()
        entry.dwSize = ctypes.sizeof(ProcessEntry)
        ok = kernel.Process32FirstW(snap, ctypes.byref(entry))
        while ok:
            names.add(entry.szExeFile.lower())
            ok = kernel.Process32NextW(snap, ctypes.byref(entry))
    finally:
        kernel.CloseHandle(snap)
    return names


def process_group(running: set | None, game_names: tuple, at: int) -> dict:
    """DaVinci Resolve and "a game" as yes/no readings. `game_names` is the owner's own list (MC_GAME_PROCESSES);
    with none configured, "a game is running" is reported unavailable, never as "no"."""
    if running is None:
        return {"source": "windows_processes", "at": at, "state": "unavailable", "reason": "The process list could not be read",
                "values": {}, "missing": {"app.resolve": "unavailable", "app.game": "unavailable"}}
    values = {"app.resolve": 1 if any(n in running for n in RESOLVE_NAMES) else 0}
    group = {"source": "windows_processes", "at": at, "state": "live", "values": values}
    if game_names:
        values["app.game"] = 1 if any(n in running for n in game_names) else 0
    else:
        values["app.game"] = None
        group["missing"] = {"app.game": "unavailable"}
    return group


def parse_game_names(text: str | None) -> tuple:
    return tuple(sorted({n.strip().lower() for n in (text or "").split(",") if re.fullmatch(r"[A-Za-z0-9._ -]{1,60}\.exe", n.strip())}))[:40]


def now_ms() -> int:
    return int(time.time() * 1000)
