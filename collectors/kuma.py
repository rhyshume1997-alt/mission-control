"""Uptime Kuma reader for Sys. Optional, off unless collector.json has an `uptimeKuma` section.

Reads one approved status page from Kuma on this machine's loopback, validates it, and counts the monitors itself, so
Mission Control shows measured figures without any model in the loop. Only Kuma's public, read-only status page JSON
is used: no Kuma account, password or API key exists here.

Never reports missing data as healthy. Each monitor is exactly one of:
  online       its latest heartbeat is recent and up
  offline      its latest heartbeat is recent and down
  pending      its latest heartbeat is recent and pending (Kuma is retrying)
  maintenance  its latest heartbeat is recent and in maintenance
  stale        its latest heartbeat is older than staleAfterSec (paused, or Kuma stopped checking)
  unknown      no heartbeat, or one that could not be read
  unmonitored  named in `expect` but not on the status page
Names come from Kuma and are untrusted text: control characters are removed and the length is capped.
"""

from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

# Fixed: the address is never taken from configuration, so the collector can only ever read Kuma on this machine.
ORIGIN = "http://127.0.0.1:3001"
TIMEOUT_SEC = 3
MAX_BYTES = 256 * 1024
MAX_MONITORS = 50
# The report rides in the telemetry request beside hardware (16 KiB) under the host's 32,000-byte limit, so it is
# capped well below that: monitors are dropped from the end, and the report says so, rather than risk the request.
MAX_REPORT_BYTES = 8 * 1024
MAX_EXPECTED = 50
NAME_MAX = 60
FUTURE_SKEW_SEC = 300
SCHEMA = 1
SLUG = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?")
STATES = ("online", "offline", "pending", "maintenance", "stale", "unknown", "unmonitored")
BEAT_STATE = {0: "offline", 1: "online", 2: "pending", 3: "maintenance"}
KUMA_TIME = re.compile(r"(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(Z|\+00:00)?")


class Invalid(Exception):
    """The response was not the shape Kuma 2.5 sends."""


def config_section(raw) -> dict | None:
    """Validate the optional `uptimeKuma` section of collector.json. None when absent. Raises ValueError when wrong."""
    if raw is None:
        return None
    if not isinstance(raw, dict) or set(raw) - {"statusPage", "staleAfterSec", "expect"}:
        raise ValueError("uptimeKuma must be an object with statusPage, and optionally staleAfterSec and expect")
    slug = raw.get("statusPage")
    if not isinstance(slug, str) or not SLUG.fullmatch(slug):
        raise ValueError("uptimeKuma.statusPage must be a status page slug (lower-case letters, digits and hyphens)")
    stale = raw.get("staleAfterSec", 600)
    if not isinstance(stale, int) or isinstance(stale, bool) or not 120 <= stale <= 3600:
        raise ValueError("uptimeKuma.staleAfterSec must be a whole number of seconds from 120 to 3600")
    expect = raw.get("expect", [])
    if (not isinstance(expect, list) or len(expect) > MAX_EXPECTED
            or not all(isinstance(name, str) and clean_name(name) for name in expect)):
        raise ValueError(f"uptimeKuma.expect must be a list of up to {MAX_EXPECTED} monitor names")
    return {"statusPage": slug, "staleAfterSec": stale, "expect": [clean_name(name) for name in expect]}


def clean_name(value) -> str:
    """Untrusted text from Kuma: printable characters only, single spaces, capped."""
    if not isinstance(value, str):
        return ""
    text = " ".join("".join(ch if ch.isprintable() else " " for ch in value).split())
    # Capped in UTF-16 units, as Mission Control measures it, and trimmed after the cut so it never ends in a space.
    while len(text.encode("utf-16-le")) // 2 > NAME_MAX:
        text = text[:-1]
    return text.strip()


def kuma_time(value) -> float | None:
    """Seconds since the epoch for a Kuma heartbeat time (UTC 'YYYY-MM-DD HH:MM:SS.mmm', or ISO with Z)."""
    if not isinstance(value, str):
        return None
    match = KUMA_TIME.fullmatch(value.strip())
    if not match:
        return None
    try:
        moment = datetime.strptime(f"{match[1]} {match[2]}", "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc)
    except ValueError:
        return None
    return moment.timestamp() + (float("0." + match[3]) if match[3] else 0.0)


def iso(seconds: float | None) -> str | None:
    if seconds is None:
        return None
    return datetime.fromtimestamp(seconds, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _monitors(page) -> tuple[list[dict], bool, set[str]]:
    if not isinstance(page, dict) or not isinstance(page.get("publicGroupList"), list):
        raise Invalid("the status page has no monitor groups")
    seen: dict[int, dict] = {}
    truncated = False
    names: set[str] = set()  # every name on the page, including any beyond the cap
    for group in page["publicGroupList"]:
        if not isinstance(group, dict) or not isinstance(group.get("monitorList"), list):
            raise Invalid("a monitor group is not in the expected shape")
        for monitor in group["monitorList"]:
            if not isinstance(monitor, dict):
                raise Invalid("a monitor is not in the expected shape")
            ident = monitor.get("id")
            if not isinstance(ident, int) or isinstance(ident, bool) or ident < 1:
                raise Invalid("a monitor has no valid id")
            if ident in seen:  # the same monitor shown in two groups is one monitor
                continue
            name = clean_name(monitor.get("name")) or f"Monitor {ident}"
            names.add(name.casefold())
            if len(seen) >= MAX_MONITORS:
                truncated = True
                continue
            seen[ident] = {"id": ident, "name": name}
    return list(seen.values()), truncated, names


def _beats(heartbeat) -> tuple[dict, dict]:
    if not isinstance(heartbeat, dict):
        raise Invalid("the heartbeat response is not an object")
    beats, uptime = heartbeat.get("heartbeatList"), heartbeat.get("uptimeList")
    if not isinstance(beats, dict) or not isinstance(uptime, dict):
        raise Invalid("the heartbeat response has no heartbeat or uptime list")
    return beats, uptime


def classify(monitor: dict, beats: dict, uptime: dict, now: float, stale_after: int) -> dict:
    """One monitor's state from its own heartbeats. Kuma lists them oldest first."""
    row = {**monitor, "state": "unknown", "lastBeatAt": None, "lastOnlineAt": None, "uptime24": None}
    ratio = uptime.get(f"{monitor['id']}_24")
    if isinstance(ratio, (int, float)) and not isinstance(ratio, bool) and 0 <= ratio <= 1:
        row["uptime24"] = round(float(ratio), 4)  # 4 places never prints in exponent form
    history = beats.get(str(monitor["id"]))
    if not isinstance(history, list) or not history:
        return row  # no heartbeat recorded: unknown, never healthy
    for beat in reversed(history):
        if (isinstance(beat, dict) and beat.get("status") == 1 and (at := kuma_time(beat.get("time"))) is not None
                and at <= now + FUTURE_SKEW_SEC):
            row["lastOnlineAt"] = iso(at)
            break
    latest = history[-1]
    if not isinstance(latest, dict):
        return row
    status, at = latest.get("status"), kuma_time(latest.get("time"))
    if at is None or isinstance(status, bool) or status not in BEAT_STATE or at > now + FUTURE_SKEW_SEC:
        return row
    row["lastBeatAt"] = iso(at)
    row["state"] = "stale" if now - at > stale_after else BEAT_STATE[status]
    return row


def summarise(page, heartbeat, now: float, section: dict) -> dict:
    """The report for one observation. Raises Invalid when either response is not Kuma's shape."""
    monitors, truncated, present = _monitors(page)
    beats, uptime = _beats(heartbeat)
    rows = [classify(m, beats, uptime, now, section["staleAfterSec"]) for m in monitors]
    # Expected monitors missing from the page come first, so cutting the report to size never hides them.
    missing = []
    for name in section["expect"]:
        if name.casefold() not in present:
            missing.append({"id": None, "name": name, "state": "unmonitored", "lastBeatAt": None, "lastOnlineAt": None,
                            "uptime24": None})
            present.add(name.casefold())
    while True:
        listed = missing + rows
        report = {**_report(section, now, "ok", None), "monitors": listed, "truncated": truncated,
                  "counts": {state: sum(1 for row in listed if row["state"] == state) for state in STATES}}
        if len(json.dumps(report, separators=(",", ":"))) <= MAX_REPORT_BYTES or not listed:
            return report
        if rows:
            rows = rows[:-1]
        else:
            missing = missing[:-1]
        truncated = True


def _report(section: dict, now: float, state: str, reason: str | None) -> dict:
    return {"schema": SCHEMA, "source": "uptime-kuma", "statusPage": section["statusPage"], "observedAt": iso(now),
            "staleAfterSec": section["staleAfterSec"], "state": state, "reason": reason, "monitors": [],
            "truncated": False, "counts": {s: 0 for s in STATES}}


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = urllib.request.build_opener(_NoRedirect, urllib.request.ProxyHandler({}))


def fetch(path: str, opener=None) -> object:
    """GET one JSON document from Kuma on loopback, bounded in time and size. Raises OSError or Invalid."""
    request = urllib.request.Request(ORIGIN + path, headers={"Accept": "application/json"})
    with (opener or _OPENER).open(request, timeout=TIMEOUT_SEC) as response:
        if response.status != 200:
            raise OSError(f"HTTP {response.status}")
        body = response.read(MAX_BYTES + 1)
    if len(body) > MAX_BYTES:
        raise Invalid("the response was larger than 256 KiB")
    try:
        return json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise Invalid("the response was not JSON") from error


def observe(section: dict, now=None, opener=None) -> dict:
    """One bounded observation. Never raises: an unreachable or malformed Kuma is reported as such."""
    at = (now or time.time)()
    slug = section["statusPage"]
    try:
        page = fetch(f"/api/status-page/{slug}", opener)
        heartbeat = fetch(f"/api/status-page/heartbeat/{slug}", opener)
        return summarise(page, heartbeat, at, section)
    except urllib.error.HTTPError as error:
        reason = "the status page was not found" if error.code == 404 else f"Kuma answered HTTP {error.code}"
        return _report(section, at, "unavailable", reason)
    except Invalid as error:
        return _report(section, at, "invalid", str(error))
    except (OSError, ValueError) as error:  # refused, timed out, reset; ValueError covers odd URL errors
        return _report(section, at, "unavailable", f"Kuma did not answer on 127.0.0.1:3001 ({type(error).__name__})")
