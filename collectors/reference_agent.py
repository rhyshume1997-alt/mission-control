#!/usr/bin/env python3
"""Phase 2 reference collector. Not started by Mission Control.

Prints one JSON document to stdout and exits.
Does not open a socket, read the Docker socket, or send the snapshot anywhere.
"""

from __future__ import annotations

import json
import sys


def main() -> int:
    try:
        import psutil  # type: ignore
    except ImportError:
        json.dump(
            {
                "ok": False,
                "error": "psutil is not installed. This reference agent will not invent metrics.",
            },
            sys.stdout,
        )
        sys.stdout.write("\n")
        return 1

    payload = {
        "ok": True,
        "source": "local-psutil",
        "cpu_percent": psutil.cpu_percent(interval=0.2),
        "memory_percent": psutil.virtual_memory().percent,
        "disks": [
            {"mount": part.mountpoint, "percent": psutil.disk_usage(part.mountpoint).percent}
            for part in psutil.disk_partitions(all=False)
            if part.fstype
        ],
        "note": "Reference snapshot only. No GPU query and no network post.",
    }
    json.dump(payload, sys.stdout)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
