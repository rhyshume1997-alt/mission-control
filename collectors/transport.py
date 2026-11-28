"""HTTP helpers. No telemetry is invented here."""

from __future__ import annotations

import json
import os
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
    if not base.startswith("http://") and not base.startswith("https://"):
        raise SystemExit("baseUrl must be http or https")
    if len(token) < 20:
        raise SystemExit("token is missing. Issue one in Mission Control and paste it once.")
    if interval < 5 or interval > 300:
        raise SystemExit("intervalSec must be between 5 and 300")
    return {"baseUrl": base, "token": token, "intervalSec": interval}


def post(config: dict, path: str, payload: dict) -> dict:
    body = json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(
        f"{config['baseUrl']}{path}",
        data=body,
        method="POST",
        headers={
            "authorization": f"Bearer {config['token']}",
            "content-type": "application/json",
            "user-agent": "mission-control-collector",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", errors="replace")
        raise SystemExit(f"Server rejected {path}: {error.code} {detail}") from error
