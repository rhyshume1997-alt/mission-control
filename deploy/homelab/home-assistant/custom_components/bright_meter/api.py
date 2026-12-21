"""Reads the owner's own meter readings from Bright (Hildebrand's Glowmarkt service). It only ever reads.

Nothing here logs the email address, the password, the sign-in token or an answer's contents.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import aiohttp

from .const import API, APPLICATION_ID, MAX_DAYS_PER_REQUEST, SERIES
from .readings import clean

TIMEOUT = aiohttp.ClientTimeout(total=30)


class BrightError(Exception):
    """Bright could not be reached or gave an answer that makes no sense."""


class BrightLoginError(BrightError):
    """Bright refused the email address or password."""


class BrightClient:
    """One Bright account."""

    def __init__(self, session: aiohttp.ClientSession, username: str, password: str) -> None:
        self._session = session
        self._username = username
        self._password = password
        self._token: str | None = None

    async def _send(self, method: str, path: str, **kwargs: Any) -> tuple[int, Any]:
        headers = {"applicationId": APPLICATION_ID}
        if self._token:
            headers["token"] = self._token
        try:
            async with self._session.request(
                method, f"{API}/{path}", headers=headers, timeout=TIMEOUT, allow_redirects=False, **kwargs
            ) as answer:
                if answer.status != 200:
                    return answer.status, None
                return 200, await answer.json(content_type=None)
        except (aiohttp.ClientError, TimeoutError, ValueError) as err:
            raise BrightError(f"could not reach Bright ({type(err).__name__})") from None

    async def sign_in(self) -> None:
        self._token = None
        status, body = await self._send(
            "POST", "auth", json={"username": self._username, "password": self._password}
        )
        if status in (400, 401, 403):
            raise BrightLoginError("Bright refused the sign-in")
        if status != 200 or not isinstance(body, dict):
            raise BrightError(f"Bright's sign-in answered with status {status}")
        if not body.get("valid") or not isinstance(body.get("token"), str):
            raise BrightLoginError("Bright refused the sign-in")
        self._token = body["token"]

    async def _get(self, path: str, params: dict[str, Any] | None = None) -> Any:
        if not self._token:
            await self.sign_in()
        status, body = await self._send("GET", path, params=params)
        if status == 401:  # the sign-in lasts about a week
            await self.sign_in()
            status, body = await self._send("GET", path, params=params)
        if status != 200:
            raise BrightError(f"Bright answered with status {status}")
        return body

    async def find_series(self) -> dict[str, str]:
        """Which readings this account has: {our key: Bright's id}. The first meter of each kind is used."""
        found: dict[str, str] = {}
        homes = await self._get("virtualentity")
        for home in homes if isinstance(homes, list) else []:
            if not isinstance(home, dict) or not home.get("veId"):
                continue
            body = await self._get(f"virtualentity/{home['veId']}/resources")
            for item in body.get("resources") or [] if isinstance(body, dict) else []:
                known = SERIES.get(item.get("classifier"))
                if known and item.get("resourceId"):
                    found.setdefault(known[0], item["resourceId"])
        return found

    async def ask_for_newer(self, resource_id: str) -> None:
        """Ask Bright to fetch newer readings from the meter network. It helps when it works and does no harm when not."""
        try:
            await self._get(f"resource/{resource_id}/catchup")
        except BrightLoginError:
            raise
        except BrightError:
            pass

    async def readings(self, resource_id: str, start: datetime, end: datetime) -> dict[int, float]:
        """Half-hourly readings from start to end, as {time: kWh or pounds}."""
        out: dict[int, float] = {}
        while start < end:
            stop = min(start + timedelta(days=MAX_DAYS_PER_REQUEST), end)
            body = await self._get(
                f"resource/{resource_id}/readings",
                {
                    "from": start.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S"),
                    "to": stop.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S"),
                    "period": "PT30M",
                    "offset": 0,
                    "function": "sum",
                    "nulls": 1,  # without this a missing reading looks like "used nothing"
                },
            )
            if not isinstance(body, dict):
                raise BrightError("Bright's readings were not in the expected form")
            out.update(clean(body.get("data"), body.get("units")))
            start = stop
        return out
