"""Supervise the Windows collector without opening a task-start console.

The GUI Python entry point acquires its named, kill-on-close Job Object
before starting any child. A task stop ends its descendants, and a new
launcher must wait for the old job to be gone before entering its own.
"""

import ctypes as ct
from datetime import datetime, timezone
from ctypes import wintypes as win
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time


class BasicLimits(ct.Structure):
    _fields_ = [
        ("PerProcessUserTimeLimit", ct.c_int64),
        ("PerJobUserTimeLimit", ct.c_int64),
        ("LimitFlags", win.DWORD),
        ("MinimumWorkingSetSize", ct.c_size_t),
        ("MaximumWorkingSetSize", ct.c_size_t),
        ("ActiveProcessLimit", win.DWORD),
        ("Affinity", ct.c_size_t),
        ("PriorityClass", win.DWORD),
        ("SchedulingClass", win.DWORD),
    ]


class JobAccounting(ct.Structure):
    _fields_ = [
        ("TotalUserTime", ct.c_int64),
        ("TotalKernelTime", ct.c_int64),
        ("ThisPeriodTotalUserTime", ct.c_int64),
        ("ThisPeriodTotalKernelTime", ct.c_int64),
        ("TotalPageFaultCount", win.DWORD),
        ("TotalProcesses", win.DWORD),
        ("ActiveProcesses", win.DWORD),
        ("TotalTerminatedProcesses", win.DWORD),
    ]


class IoCounters(ct.Structure):
    _fields_ = [(name, ct.c_uint64) for name in (
        "ReadOperations", "WriteOperations", "OtherOperations",
        "ReadBytes", "WriteBytes", "OtherBytes",
    )]


class ExtendedLimits(ct.Structure):
    _fields_ = [
        ("BasicLimitInformation", BasicLimits),
        ("IoInfo", IoCounters),
        ("ProcessMemoryLimit", ct.c_size_t),
        ("JobMemoryLimit", ct.c_size_t),
        ("PeakProcessMemoryUsed", ct.c_size_t),
        ("PeakJobMemoryUsed", ct.c_size_t),
    ]


JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9
JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
ERROR_ALREADY_EXISTS = 183
# After assignment, keep this handle until process exit. Closing it here
# would terminate the launcher and could replace its intended exit status.
_job_handle = None


def windows_api():
    api = ct.WinDLL("kernel32", use_last_error=True)
    signatures = [
        ("GetConsoleWindow", (), win.HWND),
        ("GetCurrentProcess", (), win.HANDLE),
        ("CreateJobObjectW", (ct.c_void_p, win.LPCWSTR), win.HANDLE),
        ("SetInformationJobObject", (win.HANDLE, ct.c_int, ct.c_void_p, win.DWORD), win.BOOL),
        ("AssignProcessToJobObject", (win.HANDLE, win.HANDLE), win.BOOL),
        ("QueryInformationJobObject", (win.HANDLE, ct.c_int, ct.c_void_p, win.DWORD, ct.c_void_p), win.BOOL),
        ("CloseHandle", (win.HANDLE,), win.BOOL),
    ]
    for name, args, result in signatures:
        call = getattr(api, name)
        call.argtypes, call.restype = args, result
    return api


def enter_windowless_job(api, config):
    global _job_handle
    scope = hashlib.sha256(os.path.normcase(str(config)).encode("utf-8")).hexdigest()
    job_name = "Local\\MissionControl.CollectorLauncher." + scope
    deadline = time.monotonic() + 30
    while True:
        ct.set_last_error(0)
        job = api.CreateJobObjectW(None, job_name)
        code = ct.get_last_error()
        if not job:
            raise ct.WinError(code)
        if code != ERROR_ALREADY_EXISTS:
            break
        if not api.CloseHandle(job):
            raise ct.WinError(ct.get_last_error())
        if time.monotonic() >= deadline:
            raise TimeoutError("previous collector launcher job is still active")
        time.sleep(0.1)
    limits = ExtendedLimits()
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    try:
        if not api.SetInformationJobObject(job, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                                           ct.byref(limits), ct.sizeof(limits)):
            raise ct.WinError(ct.get_last_error())
        if not api.AssignProcessToJobObject(job, api.GetCurrentProcess()):
            raise ct.WinError(ct.get_last_error())
    except OSError:
        api.CloseHandle(job)
        raise
    _job_handle = job


def ready_to_restart(api, result, retries):
    # A clean exit and the collector's duplicate refusal are terminal.
    if result in (0, 3) or retries >= 3:
        return False
    # Keep the original job handle alive during the delay. Scheduler stop
    # therefore cancels the retry and still closes the job on all descendants.
    time.sleep(60)
    accounting = JobAccounting()
    if not api.QueryInformationJobObject(_job_handle, 1, ct.byref(accounting),
                                         ct.sizeof(accounting), None):
        raise ct.WinError(ct.get_last_error())
    # Only this supervisor may remain. Exit and let kill-on-close clean up
    # if any probe from the previous generation is still running.
    return accounting.ActiveProcesses == 1


def write_status(status, message):
    stamp = datetime.now(timezone.utc).isoformat()
    status.write(f"{stamp} [{os.getpid()}] {message}\n".encode("ascii"))

def main():
    if os.name != "nt" or len(sys.argv) != 3 or sys.argv[1] != "-ConfigFile":
        return 2
    config = Path(sys.argv[2]).resolve(strict=True)
    if config.name.lower() != "supervisor-collector.json":
        return 2
    with (config.parent / "supervisor-collector.log").open("ab", buffering=0) as status:
        try:
            cfg = json.loads(config.read_text(encoding="utf-8-sig"))
            cwd = Path(cfg["workingDirectory"]).resolve(strict=True)
            log_dir = Path(cfg["logDirectory"]).resolve(strict=True)
            exe = Path(cfg["exe"])
            script = (cwd / "windows_collector.py").resolve(strict=True)
            argument = Path(cfg["arguments"].strip('"'))
            if (cfg["name"] != "collector" or log_dir != config.parent or cwd != log_dir.parent
                    or not exe.is_absolute() or not exe.is_file() or script.parent != cwd
                    or cfg.get("outputFile") or (cwd / argument).resolve() != script):
                raise ValueError("unexpected collector launcher configuration")
            api = windows_api()
            if api.GetConsoleWindow():
                raise RuntimeError("collector launcher was not started windowless")
            enter_windowless_job(api, config)
            write_status(status, "Windowless collector supervisor: no console; kill-on-close job active.")
            with (log_dir / "collector-output.log").open("ab", buffering=0) as output:
                for retries in range(4):
                    with subprocess.Popen(
                        [str(exe), str(script)], cwd=cwd,
                        stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT,
                        # Unlike CREATE_NO_WINDOW, detach the core process from any console.
                        # It still inherits our Job Object; do not request job breakaway.
                        shell=False, creationflags=subprocess.DETACHED_PROCESS,
                    ) as child:
                        write_status(status, f"Started collector child {child.pid}.")
                        result = child.wait()
                    write_status(status, f"Collector exited with code {result}.")
                    if not ready_to_restart(api, result, retries):
                        return result
                    write_status(status, "Restarting collector in the existing job.")
        except (OSError, RuntimeError, ValueError, KeyError, TypeError) as error:
            write_status(status, f"Windowless collector refused or failed: {type(error).__name__}.")
            return 4


if __name__ == "__main__":
    raise SystemExit(main())
