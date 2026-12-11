"""Measure what one Windows collector cycle costs this machine: CPU time, peak memory and disk I/O, for the collector
and every process it starts (PowerShell, nvidia-smi), using a Windows job object. Reads only; posts nothing.

    python measure_overhead.py [cycles]

It reports the whole cycle and, separately, the part this collector adds for the Command Centre (the nvidia-smi
query and the HWiNFO shared-memory read), so the cost of the new readings is not hidden inside the old ones.
"""
from __future__ import annotations

import ctypes
import sys
import time
from ctypes import wintypes

kernel = ctypes.WinDLL("kernel32", use_last_error=True)


class BasicAccounting(ctypes.Structure):
    _fields_ = [("TotalUserTime", ctypes.c_int64), ("TotalKernelTime", ctypes.c_int64), ("ThisPeriodTotalUserTime", ctypes.c_int64),
                ("ThisPeriodTotalKernelTime", ctypes.c_int64), ("TotalPageFaultCount", wintypes.DWORD), ("TotalProcesses", wintypes.DWORD),
                ("ActiveProcesses", wintypes.DWORD), ("TotalTerminatedProcesses", wintypes.DWORD)]


class IoCounters(ctypes.Structure):
    _fields_ = [(n, ctypes.c_uint64) for n in ("ReadOperationCount", "WriteOperationCount", "OtherOperationCount", "ReadTransferCount", "WriteTransferCount", "OtherTransferCount")]


class BasicAndIo(ctypes.Structure):
    _fields_ = [("Basic", BasicAccounting), ("Io", IoCounters)]


class Limits(ctypes.Structure):
    _fields_ = [("PerProcessUserTimeLimit", ctypes.c_int64), ("PerJobUserTimeLimit", ctypes.c_int64), ("LimitFlags", wintypes.DWORD),
                ("MinimumWorkingSetSize", ctypes.c_size_t), ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", wintypes.DWORD),
                ("Affinity", ctypes.c_size_t), ("PriorityClass", wintypes.DWORD), ("SchedulingClass", wintypes.DWORD)]


class Extended(ctypes.Structure):
    _fields_ = [("Basic", Limits), ("Io", IoCounters), ("ProcessMemoryLimit", ctypes.c_size_t), ("JobMemoryLimit", ctypes.c_size_t),
                ("PeakProcessMemoryUsed", ctypes.c_size_t), ("PeakJobMemoryUsed", ctypes.c_size_t)]


def job() -> int:
    kernel.CreateJobObjectW.restype = ctypes.c_void_p
    handle = kernel.CreateJobObjectW(None, None)
    kernel.GetCurrentProcess.restype = ctypes.c_void_p
    kernel.AssignProcessToJobObject.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    if not kernel.AssignProcessToJobObject(ctypes.c_void_p(handle), ctypes.c_void_p(kernel.GetCurrentProcess())):
        raise SystemExit(f"could not put this process in a job object (error {ctypes.get_last_error()})")
    return handle


def snapshot(handle: int) -> dict:
    kernel.QueryInformationJobObject.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD, ctypes.c_void_p]
    basic = BasicAndIo()
    kernel.QueryInformationJobObject(ctypes.c_void_p(handle), 8, ctypes.byref(basic), ctypes.sizeof(basic), None)
    ext = Extended()
    kernel.QueryInformationJobObject(ctypes.c_void_p(handle), 9, ctypes.byref(ext), ctypes.sizeof(ext), None)
    return {"cpu_s": (basic.Basic.TotalUserTime + basic.Basic.TotalKernelTime) / 1e7, "procs": basic.Basic.TotalProcesses,
            "read": basic.Io.ReadTransferCount, "write": basic.Io.WriteTransferCount, "peak": ext.PeakJobMemoryUsed}


def main() -> int:
    cycles = int(sys.argv[1]) if len(sys.argv) > 1 else 5
    handle = job()
    import windows_collector as w
    import readings as r
    rows = {"whole cycle": [], "new readings only (nvidia-smi + HWiNFO)": []}
    for _ in range(cycles):
        a, t0 = snapshot(handle), time.perf_counter()
        w._NVIDIA_LAST.update(mono=None, wall_ms=None, text=None)
        w.collect()
        b, t1 = snapshot(handle), time.perf_counter()
        rows["whole cycle"].append((b["cpu_s"] - a["cpu_s"], t1 - t0, b["procs"] - a["procs"], b["read"] + b["write"] - a["read"] - a["write"], b["peak"]))
        time.sleep(1)
    for _ in range(cycles):
        a, t0 = snapshot(handle), time.perf_counter()
        w._NVIDIA_LAST.update(mono=None, wall_ms=None, text=None)
        text = w._nvidia()
        w._collect_readings(text)
        b, t1 = snapshot(handle), time.perf_counter()
        rows["new readings only (nvidia-smi + HWiNFO)"].append((b["cpu_s"] - a["cpu_s"], t1 - t0, b["procs"] - a["procs"], b["read"] + b["write"] - a["read"] - a["write"], b["peak"]))
        time.sleep(1)
    for name, data in rows.items():
        n = len(data)
        print(f"{name}: {n} cycles")
        print(f"  CPU time per cycle (collector and children): mean {sum(d[0] for d in data) / n:.3f} s, max {max(d[0] for d in data):.3f} s")
        print(f"  wall time per cycle: mean {sum(d[1] for d in data) / n:.2f} s, max {max(d[1] for d in data):.2f} s")
        print(f"  processes started per cycle: {data[-1][2]}")
        print(f"  disk I/O per cycle (read+write transfer): mean {sum(d[3] for d in data) / n / 1024:.0f} KiB")
        print(f"  peak memory of the job so far: {max(d[4] for d in data) / 1048576:.1f} MiB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
