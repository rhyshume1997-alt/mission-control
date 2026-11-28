"""HTTP helpers. No telemetry is invented here."""

from __future__ import annotations

import errno
from contextlib import contextmanager
from pathlib import Path
import json
import os
import sys
import time
import urllib.parse
import urllib.error
import urllib.request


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
    return {"baseUrl": base, "token": token, "intervalSec": interval,
            "hardwareIntervalSec": hardware_interval, "hardwareDailyBytes": hardware_budget}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class TemporaryTransportError(Exception):
    pass


def post(config: dict, path: str, payload: dict) -> dict:
    return exchange(config, path, payload)


def exchange(config: dict, path: str, payload: dict | None = None) -> dict:
    body = None if payload is None else json.dumps(payload).encode("utf-8")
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


def charge_hardware_payload(state, payload, budget):
    day = int(time.time() // 86400)
    total = 0
    if state.exists():
        with state.open(encoding="utf-8") as handle:
            previous = json.loads(handle.read(256))
        if not isinstance(previous, dict) or type(previous.get("day")) is not int or type(previous.get("bytes")) is not int:
            raise ValueError("invalid hardware budget state")
        if previous["day"] > day or previous["bytes"] < 0:
            return False
        total = previous["bytes"] if previous["day"] == day else 0
    total += len(json.dumps(payload).encode()) + 1024  # Conservative per-send overhead allowance.
    if total > budget:
        return False
    pending = state.with_suffix(".pending")
    with pending.open("w", encoding="utf-8") as handle:
        json.dump({"day":day,"bytes":total}, handle)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(pending,state)
    return True


def run_collector(collect, once: bool, hardware_collect=None) -> int:
    config = load_config()
    while True:
        try:
            enabled = False
            if hardware_collect and os.environ.get("MC_HARDWARE_COLLECTOR") == "1":
                try:
                    enabled = exchange(config, "/api/v1/hardware-policy").get("enabled") is True
                except (TemporaryTransportError, SystemExit):
                    pass  # An older host can continue receiving the legacy envelope.
            if enabled:
                directory = Path(os.environ.get("MC_COLLECTOR_CONFIG", "collector.json")).resolve().parent
                state = directory / "hardware-usage.json"
                with run_lock(state):
                    payload = hardware_collect()
                    payload["hardware"]["cadenceSec"] = max(config["hardwareIntervalSec"],config["intervalSec"])
                    try:
                        funded = charge_hardware_payload(state,payload,config["hardwareDailyBytes"])
                    except (OSError, ValueError):
                        funded = False
                    if not funded:
                        payload.pop("hardware",None)
                    post(config, "/api/v1/telemetry",payload)
            else:
                post(config, "/api/v1/telemetry",collect())
        except (TemporaryTransportError, OSError, ValueError) as error:
            print(f"Telemetry unavailable: {type(error).__name__}", file=sys.stderr)
            if once:
                return 1
        if once:
            return 0
        time.sleep(max(config["hardwareIntervalSec"] if enabled else 5, config["intervalSec"]))
