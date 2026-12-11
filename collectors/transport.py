"""HTTP helpers. No telemetry is invented here."""

from __future__ import annotations

import errno
from contextlib import ExitStack, contextmanager
from pathlib import Path
import json
import math
import os
import sys
import time
import urllib.parse
import urllib.error
import urllib.request

import kuma


def load_config() -> dict:
    path = os.environ.get("MC_COLLECTOR_CONFIG", "collector.json")
    with open(path, encoding="utf-8") as handle:
        data = json.load(handle)
    if not isinstance(data, dict):
        raise SystemExit("collector.json must be an object")
    base = str(data.get("baseUrl") or "").rstrip("/")
    token = str(data.get("token") or "")
    interval = int(data.get("intervalSec") or 30)
    url = urllib.parse.urlsplit(base)
    if (not url.hostname or url.username is not None or url.password is not None
            or url.path or url.query or url.fragment
            or (url.scheme != "https" and not (url.scheme == "http" and url.hostname in
                                               ("127.0.0.1", "::1", "localhost")))):
        raise SystemExit("baseUrl must be an HTTPS origin (HTTP is accepted on loopback for testing)")
    if len(token) < 20:
        raise SystemExit("token is missing. Issue one in Mission Control and paste it once.")
    if interval < 5 or interval > 300:
        raise SystemExit("intervalSec must be between 5 and 300")
    hardware_interval = int(data.get("hardwareIntervalSec", 60))
    hardware_budget = int(data.get("hardwareDailyBytes", 10 * 1024 * 1024))
    if not 30 <= hardware_interval <= 300 or not 65536 <= hardware_budget <= 32 * 1024 * 1024:
        raise SystemExit("Invalid hardware collection interval or payload budget")
    try:
        uptime_kuma = kuma.config_section(data.get("uptimeKuma"))
        security = _security_section(data.get("windowsSecurity"))
        sources = _sources_section(data.get("sysSources"))
    except ValueError as error:
        raise SystemExit(str(error)) from None
    return {"baseUrl": base, "token": token, "intervalSec": interval,
            "hardwareIntervalSec": hardware_interval, "hardwareDailyBytes": hardware_budget, "uptimeKuma": uptime_kuma,
            "windowsSecurity": security, "sysSources": sources}


def _security_section(raw):
    """Only the Windows collector ships windows_security.py, so it is imported only when the section is present."""
    if raw is None:
        return None
    try:
        import windows_security
    except ImportError:
        raise ValueError("windowsSecurity is read only by the Windows collector") from None
    return windows_security.config_section(raw)


def _sources_section(raw):
    """sys_sources.py is imported only when the section is present, so an older install without it is unaffected."""
    if raw is None:
        return None
    try:
        import sys_sources
    except ImportError:
        raise ValueError("sysSources needs sys_sources.py: reinstall the collector") from None
    return sys_sources.config_section(raw)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class TemporaryTransportError(Exception):
    pass


def post(config: dict, path: str, payload: dict) -> dict:
    return exchange(config, path, payload)


def exchange(config: dict, path: str, payload: dict | None = None) -> dict:
    body = None if payload is None else compact(payload)
    request = urllib.request.Request(
        f"{config['baseUrl']}{path}",
        data=body,
        method="GET" if payload is None else "POST",
        headers={
            "authorization": f"Bearer {config['token']}",
            "content-type": "application/json",
            "user-agent": "mission-control-collector",
        },
    )
    try:
        # Direct connection. Avoid exporting credentials through proxy environment variables.
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
        with opener.open(request, timeout=15) as response:
            return json.loads(response.read(32_000).decode("utf-8"))
    except urllib.error.HTTPError as error:
        error.close()
        if error.code == 429 or 500 <= error.code < 600:
            raise TemporaryTransportError(f"Server returned HTTP {error.code}") from None
        raise SystemExit(f"Server rejected {path}: HTTP {error.code}") from None
    except (OSError, ValueError) as error:
        raise TemporaryTransportError(type(error).__name__) from None


@contextmanager
def run_lock(state):
    lock = state.with_suffix(".lock")
    # Lock a stable file. The OS releases the lock on process exit or restart.
    with os.fdopen(os.open(lock, os.O_CREAT | os.O_RDWR, 0o600), "r+b") as handle:
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            if error.errno in (errno.EACCES, errno.EAGAIN, errno.EDEADLK):
                raise FileExistsError("collector is already running") from None
            raise
        yield


def compact(payload):
    """The exact bytes sent. Budget accounting uses the same encoding, so the guard matches the wire."""
    return json.dumps(payload, separators=(",", ":")).encode("utf-8")


HARDWARE_DEADLINE_SECONDS = 8.0
MAX_REPORT_BYTES = 16 * 1024          # The server's hard report cap.
SEND_OVERHEAD_BYTES = 1024            # Conservative allowance for headers and framing.
REJECTION_CODES = {"invalid_hardware", "hardware_time", "hardware_size", "hardware_cadence",
                   "hardware_storage", "hardware_identity", "hardware_internal"}


class Deadline:
    """A real monotonic execution deadline for one hardware cycle.

    Every optional probe asks for a slice of the remaining time. When too little remains the probe is
    skipped and reported, and subprocesses are killed at their slice rather than after the whole cycle.
    """

    def __init__(self, seconds=HARDWARE_DEADLINE_SECONDS, clock=None):
        self._clock = clock or time.monotonic
        self.seconds = seconds
        self.started = self._clock()

    def elapsed(self):
        return max(0.0, self._clock() - self.started)

    def remaining(self):
        return max(0.0, self.seconds - self.elapsed())

    @property
    def expired(self):
        return self.remaining() <= 0.0

    def slice(self, wanted, minimum=0.25):
        """Seconds a probe may use, or None when too little time remains to start it."""
        left = self.remaining()
        return None if left < minimum else min(wanted, left)


class Collection:
    """What a cycle did not do. Nothing optional is dropped silently."""

    def __init__(self, deadline):
        self.deadline = deadline
        self.skipped = []
        self.timeouts = []
        self.truncated = set()

    def skip(self, probe, reason):
        if {"probe": probe, "reason": reason} not in self.skipped and len(self.skipped) < 16:
            self.skipped.append({"probe": probe, "reason": reason})

    def timeout(self, *probes):
        for probe in probes:
            if probe not in self.timeouts and len(self.timeouts) < 16:
                self.timeouts.append(probe)

    def truncate(self, what):
        self.truncated.add(what)

    def report(self):
        return {"deadlineMs": max(1, round(self.deadline.seconds * 1000)),
                "elapsedMs": min(600_000, round(self.deadline.elapsed() * 1000)),
                "skipped": list(self.skipped), "timeouts": list(self.timeouts),
                "truncated": sorted(self.truncated)[:8]}


class Budget:
    """Durable UTC-day payload budget. Fails closed on corrupt state or a rewound clock."""

    def __init__(self, path, daily, wall=None):
        self.path = Path(path)
        self.daily = daily
        self._wall = wall

    def _day(self):
        return int((self._wall or time.time)() // 86400)

    def _write(self, day, total):
        pending = self.path.with_suffix(".pending")
        with pending.open("w", encoding="utf-8") as handle:
            json.dump({"day": day, "bytes": total}, handle)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(pending, self.path)

    def _used(self):
        """Bytes already spent today. Raises ValueError for state that must be treated as exhausted."""
        day = self._day()
        if not self.path.exists():
            return 0
        with self.path.open(encoding="utf-8") as handle:
            previous = json.loads(handle.read(256))
        if not isinstance(previous, dict) or type(previous.get("day")) is not int or type(previous.get("bytes")) is not int \
                or previous["bytes"] < 0:
            raise ValueError("invalid hardware budget state")
        if previous["day"] > day:
            raise ValueError("clock earlier than recorded budget day")
        return previous["bytes"] if previous["day"] == day else 0

    def remaining(self):
        """Bytes still available today; zero when the state cannot be trusted."""
        try:
            return max(0, self.daily - self._used())
        except (OSError, ValueError):
            return 0

    def can_afford(self, reserve):
        return self.remaining() >= reserve

    def charge(self, nbytes):
        """Durably reserve nbytes before the payload is sent. False means nothing was reserved."""
        try:
            total = self._used() + nbytes
        except (OSError, ValueError):
            self._heal()
            return False
        if total > self.daily:
            return False
        try:
            self._write(self._day(), total)
        except OSError:
            return False
        return True

    def _heal(self):
        """Replace unreadable state with an exhausted record for today so it expires at the next UTC day."""
        try:
            previous = json.loads(self.path.read_text(encoding="utf-8")[:256])
            if isinstance(previous, dict) and type(previous.get("day")) is int and previous["day"] - self._day() > 1:
                self._write(self._day(), self.daily)  # A far-future day cannot be allowed to lock hardware out.
            return
        except (OSError, ValueError):
            pass
        try:
            self._write(self._day(), self.daily)
        except OSError:
            pass


def charge_hardware_payload(state, payload, budget):
    """Compatibility wrapper used by earlier tests and tooling."""
    return Budget(state, budget).charge(len(compact(payload)) + SEND_OVERHEAD_BYTES)


def _note(payload, text):
    errors = payload.setdefault("errors", [])
    if isinstance(errors, list) and len(errors) < 20 and text not in errors:
        errors.append(text)


class HardwareCycle:
    """Attach the optional hardware section to the unchanged legacy cycle.

    The legacy envelope is collected and posted every intervalSec regardless of anything here. Hardware
    is added only when its own monotonic interval has elapsed, the server policy allows it, the daily
    budget can afford a worst-case report, and no other cycle holds the lock. Each refusal is reported.
    """

    def __init__(self, config, directory, hardware_collect, clock=None, wall=None):
        self.config = config
        self.directory = Path(directory)
        self.collect = hardware_collect
        self.clock = clock or time.monotonic
        self.wall = wall
        self.next_due = self.clock()
        self.reports = 0

    def cadence(self):
        """Effective spacing between hardware reports in seconds, as the server will observe it."""
        legacy, wanted = self.config["intervalSec"], self.config["hardwareIntervalSec"]
        return max(30, min(300, math.ceil(wanted / legacy) * legacy))

    def attach(self, payload):
        """Optional boundary. Whatever goes wrong here (lock, budget file, permissions, filesystem, a probe),
        the legacy payload is returned untouched and is still posted by the caller."""
        try:
            return self._attach(payload)
        except Exception as error:  # SystemExit and KeyboardInterrupt still propagate.
            print(f"Hardware collection unavailable: {type(error).__name__}", file=sys.stderr)
            payload.pop("hardware", None)
            _note(payload, "Hardware collection skipped: local storage or permission problem")
            self.next_due = self.clock() + self.config["hardwareIntervalSec"]
            return False

    def _attach(self, payload):
        if not self.collect or os.environ.get("MC_HARDWARE_COLLECTOR") != "1" or self.clock() < self.next_due:
            return False
        self.next_due = self.clock() + self.config["hardwareIntervalSec"]
        try:
            if exchange(self.config, "/api/v1/hardware-policy").get("enabled") is not True:
                return False
        except (TemporaryTransportError, SystemExit):
            self.next_due = self.clock()  # An older or unreachable host: retry on the next legacy cycle.
            return False
        state = self.directory / "hardware-usage.json"
        budget = Budget(state, self.config["hardwareDailyBytes"], self.wall)
        # Reserve against the worst case before any expensive probe runs.
        if not budget.can_afford(MAX_REPORT_BYTES + SEND_OVERHEAD_BYTES):
            _note(payload, "Hardware collection skipped: daily payload budget exhausted")
            return False
        try:
            with run_lock(state):
                try:
                    report = self.collect(Deadline(HARDWARE_DEADLINE_SECONDS, self.clock))
                except Exception as error:  # A failing optional probe set must never stop monitoring.
                    print(f"Hardware collection failed: {type(error).__name__}", file=sys.stderr)
                    _note(payload, "Hardware collection failed this cycle")
                    return False
                if not isinstance(report, dict):
                    return False
                report["cadenceSec"] = self.cadence()
                size = len(compact(report)) + SEND_OVERHEAD_BYTES
                if size > MAX_REPORT_BYTES + SEND_OVERHEAD_BYTES or not budget.charge(size):
                    _note(payload, "Hardware report dropped: daily payload budget exhausted")
                    return False
        except FileExistsError:
            _note(payload, "Hardware collection skipped: another cycle is running")
            return False
        payload["hardware"] = report
        self.reports += 1
        return True

    def settle(self, result):
        """Log a rejection by fixed code only, and back off when the host reports storage trouble."""
        try:
            self._settle(result)
        except Exception:
            pass  # Reporting is best effort and never affects monitoring.

    def _settle(self, result):
        outcome = result.get("hardware") if isinstance(result, dict) else None
        if not isinstance(outcome, dict) or outcome.get("stored") is not False or outcome.get("duplicate"):
            return
        code = outcome.get("error")
        if code in REJECTION_CODES:
            print(f"Hardware report not stored: {code}", file=sys.stderr)
            if code in ("hardware_storage", "hardware_identity", "hardware_internal"):
                self.next_due = self.clock() + max(300, self.config["hardwareIntervalSec"])


# The host reads at most 32,000 bytes per telemetry request; monitoring is only added while the whole request stays
# under this, so it can never push the core telemetry over the limit.
REQUEST_BUDGET_BYTES = 30_000


def _size(payload: dict) -> int:
    return len(json.dumps(payload, separators=(",", ":")).encode("utf-8"))


def attach_monitoring(config: dict, payload: dict, observe=None) -> None:
    """Optional, like hardware: whatever goes wrong here, the legacy payload is still posted unchanged."""
    section = config.get("uptimeKuma")
    if not section:
        return
    try:
        payload["monitoring"] = (observe or kuma.observe)(section)
        if _size(payload) > REQUEST_BUDGET_BYTES:
            # Say so in a few bytes rather than risk the request; Sys then shows monitoring as unavailable.
            payload["monitoring"] = kuma._report(section, time.time(), "unavailable",
                                                 "the report did not fit in the telemetry request this time")
            if _size(payload) > REQUEST_BUDGET_BYTES:
                payload.pop("monitoring", None)
    except Exception as error:  # SystemExit and KeyboardInterrupt still propagate.
        print(f"Monitoring collection unavailable: {type(error).__name__}", file=sys.stderr)
        payload.pop("monitoring", None)


class SecurityCycle:
    """Sys's Windows security reading, on its own slower cadence (intervalSec, default 300 s).

    The reading is taken after a cycle's telemetry has been posted and rides on the next request, so PowerShell (up to
    12 seconds) never delays the core telemetry. It is attached only while the whole request still fits
    REQUEST_BUDGET_BYTES, and whatever goes wrong, the legacy payload is still posted unchanged. The host treats a
    missing reading as unavailable once it is older than twice the interval plus a minute, never as secure.
    """

    def __init__(self, config: dict, observe=None, clock=None):
        self.section = config.get("windowsSecurity")
        self.observe = observe
        self.clock = clock or time.monotonic
        self.next_due = self.clock()
        self.pending = None

    def read(self) -> None:
        """Take a reading if one is due. Called after the post; never raises."""
        if not self.section or not self.observe or self.clock() < self.next_due:
            return
        self.next_due = self.clock() + self.section["intervalSec"]
        try:
            reading = self.observe(self.section)
            self.pending = reading if isinstance(reading, dict) else None
        except Exception as error:  # SystemExit and KeyboardInterrupt still propagate.
            print(f"Windows security reading unavailable: {type(error).__name__}", file=sys.stderr)
            self.pending = None

    def attach(self, payload: dict) -> bool:
        """Attach the waiting reading, once. Its observedAt stays the time it was actually read."""
        reading, self.pending = self.pending, None
        if reading is None:
            return False
        try:
            payload["windowsSecurity"] = reading
            if _size(payload) > REQUEST_BUDGET_BYTES:
                import windows_security
                payload["windowsSecurity"] = windows_security.unavailable(
                    self.section, time.time(), "the reading did not fit in the telemetry request this time")
                if _size(payload) > REQUEST_BUDGET_BYTES:
                    payload.pop("windowsSecurity", None)
                    return False
            return True
        except Exception as error:
            print(f"Windows security reading not attached: {type(error).__name__}", file=sys.stderr)
            payload.pop("windowsSecurity", None)
            return False


class SourcesCycle:
    """Sys's network inventory (tailnet devices, listening ports), on its own cadence, exactly as SecurityCycle: read
    after a post, sent with the next request, attached only while the request fits, never at the cost of telemetry."""

    def __init__(self, config: dict, observe=None, clock=None):
        self.section = config.get("sysSources")
        self.observe = observe
        self.clock = clock or time.monotonic
        self.next_due = self.clock()
        self.pending = None

    def read(self) -> None:
        if not self.section or self.clock() < self.next_due:
            return
        self.next_due = self.clock() + self.section["intervalSec"]
        try:
            if self.observe is None:
                import sys_sources
                self.observe = sys_sources.observe
            reading = self.observe(self.section)
            self.pending = reading if isinstance(reading, dict) else None
        except Exception as error:  # SystemExit and KeyboardInterrupt still propagate.
            print(f"Sys sources reading unavailable: {type(error).__name__}", file=sys.stderr)
            self.pending = None

    def attach(self, payload: dict) -> bool:
        reading, self.pending = self.pending, None
        if reading is None:
            return False
        try:
            payload["sysSources"] = reading
            if _size(payload) > REQUEST_BUDGET_BYTES:
                import sys_sources
                payload["sysSources"] = sys_sources.unavailable(self.section, time.time())
                if _size(payload) > REQUEST_BUDGET_BYTES:
                    payload.pop("sysSources", None)
                    return False
            return True
        except Exception as error:
            print(f"Sys sources reading not attached: {type(error).__name__}", file=sys.stderr)
            payload.pop("sysSources", None)
            return False


def run_collector(collect, once: bool, hardware_collect=None, clock=None, sleep=None, security_observe=None,
                  sources_observe=None) -> int:
    config = load_config()
    clock = clock or time.monotonic
    sleep = sleep or time.sleep
    directory = Path(os.environ.get("MC_COLLECTOR_CONFIG", "collector.json")).resolve().parent
    if once:
        return _collect_loop(config, directory, collect, once, hardware_collect, clock, sleep, security_observe, sources_observe)
    # One long-running collector per configuration folder. The lock is held by the OS for as long as this process lives and is
    # released the instant it ends however it ends, so a killed collector never leaves a stale lock and a restart never
    # runs two copies. `--once` (the installer's enrolment check) does not take it, so it can run beside the service.
    with ExitStack() as stack:
        try:
            stack.enter_context(run_lock(directory / "collector-instance.json"))
        except FileExistsError:
            print("Another collector is already running for this configuration; this one is exiting", file=sys.stderr)
            return 3
        except OSError as error:
            # Telemetry matters more than the guard: a folder this process cannot lock in must not stop it reporting.
            print(f"Single-instance lock unavailable ({type(error).__name__}); continuing without it", file=sys.stderr)
        return _collect_loop(config, directory, collect, once, hardware_collect, clock, sleep, security_observe, sources_observe)


def _collect_loop(config, directory, collect, once, hardware_collect, clock, sleep, security_observe, sources_observe) -> int:
    cycle = HardwareCycle(config, directory, hardware_collect, clock)
    security = SecurityCycle(config, security_observe, clock)
    sources = SourcesCycle(config, sources_observe, clock)
    next_start = clock()
    while True:
        try:
            payload = collect()
            cycle.attach(payload)
            attach_monitoring(config, payload)
            security.attach(payload)
            sources.attach(payload)
            cycle.settle(post(config, "/api/v1/telemetry", payload))
        except (TemporaryTransportError, OSError, ValueError) as error:
            print(f"Telemetry unavailable: {type(error).__name__}", file=sys.stderr)
            if once:
                return 1
        if once:
            return 0
        security.read()  # after the post, so it never holds up core telemetry; sent with the next request
        sources.read()
        # Legacy cadence is fixed. A slow cycle starts the next one immediately but never queues extras.
        next_start = max(next_start + config["intervalSec"], clock())
        sleep(max(0.0, next_start - clock()))
