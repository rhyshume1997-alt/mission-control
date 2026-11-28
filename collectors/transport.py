"""HTTP helpers. No telemetry is invented here."""

from __future__ import annotations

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
    return {"baseUrl": base, "token": token, "intervalSec": interval}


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


def run_collector(collect, once: bool) -> int:
    config = load_config()
    while True:
        try:
            post(config, "/api/v1/telemetry", collect())
        except TemporaryTransportError as error:
            print(f"Telemetry unavailable: {error}", file=sys.stderr)
            if once:
                return 1
        if once:
            return 0
        time.sleep(config["intervalSec"])
