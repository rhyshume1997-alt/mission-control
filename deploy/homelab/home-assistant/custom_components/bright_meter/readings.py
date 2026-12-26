"""The sums, kept free of Home Assistant so they can be tested on their own.

Times are whole seconds since 1970 (UTC). Every reading starts at its time and covers the half hour after it.
"""

from __future__ import annotations

import math
from collections.abc import Iterable
from datetime import date, datetime, tzinfo

HOUR = 3600


def clean(data: object, units: object) -> dict[int, float]:
    """Bright's [time, value] pairs as {time: value}. Missing readings are left out and never become zero."""
    scale = 0.01 if units == "pence" else 1.0
    out: dict[int, float] = {}
    for pair in data if isinstance(data, list) else []:
        if not isinstance(pair, list) or len(pair) < 2:
            continue
        when, value = pair[0], pair[1]
        if isinstance(when, bool) or isinstance(value, bool):
            continue
        if not isinstance(when, (int, float)) or not isinstance(value, (int, float)):
            continue
        if not math.isfinite(when) or not math.isfinite(value) or value < 0:
            continue
        out[int(when)] = value * scale
    return out


def by_hour(readings: dict[int, float]) -> dict[int, float]:
    """Half hours added up into the hours Home Assistant stores."""
    out: dict[int, float] = {}
    for when, value in sorted(readings.items()):
        hour = when - when % HOUR
        out[hour] = out.get(hour, 0.0) + value
    return out


def running_total(
    stored: Iterable[tuple[int, float, float]], fresh: dict[int, float], total_before: float
) -> list[tuple[int, float, float]]:
    """Rows of (hour, used in that hour, running total) to write.

    stored: the rows already saved from the start of the re-checked period on, as (hour, used, total).
    fresh: what Bright says now for the same period.
    total_before: the last saved total, used only when nothing is stored inside the period.

    A late reading changes every total after it, so the whole period is written again. A stored hour that Bright no
    longer reports is kept, and a zero never replaces a real reading.
    """
    rows = sorted(stored)
    total = rows[0][2] - rows[0][1] if rows else total_before
    hours = {when: used for when, used, _ in rows}
    for when, used in fresh.items():
        if used > 0 or not hours.get(when):
            hours[when] = used
    out = []
    for when in sorted(hours):
        total += hours[when]
        out.append((when, round(hours[when], 6), round(total, 6)))
    return out


def on_day(readings: dict[int, float], day: date, zone: tzinfo) -> float | None:
    """The total for one calendar day at home, or None if there is no reading for it at all."""
    values = [v for when, v in readings.items() if datetime.fromtimestamp(when, zone).date() == day]
    return round(sum(values), 3) if values else None
